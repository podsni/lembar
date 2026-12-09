import type { D1Database } from "@cloudflare/workers-types";

const DAY = 86_400_000;
const ID = /^[a-f0-9]{32}$/;
const KEY = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();

type Note = {
  id: string;
  owner_hash: string;
  title: string;
  body: string;
  days: number;
  expires_at: number;
  version: number;
  password_salt: string | null;
  password_hash: string | null;
  access_token: string | null;
};
type Input = Record<string, unknown>;

class RequestError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers });
}

function metadata(note: Note) {
  return {
    id: note.id,
    days: note.days,
    expiresAt: note.expires_at,
    version: note.version,
    protected: Boolean(note.password_hash),
  };
}
function snapshot(note: Note) {
  return { ...metadata(note), title: note.title, body: note.body };
}

function hex(bytes: ArrayBuffer | Uint8Array) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(data, value => value.toString(16).padStart(2, "0")).join("");
}
function randomKey(size: number) {
  return hex(crypto.getRandomValues(new Uint8Array(size)));
}
async function hash(text: string) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}
async function hashPassword(password: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations: 100_000,
  }, key, 256);
  return hex(bits);
}
function matches(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function input(request: Request): Promise<Input> {
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) {
    throw new RequestError(415, "invalid");
  }
  // Read in bounded chunks since JSON escaping can expand otherwise short notes.
  const stream = request.body?.getReader();
  if (!stream) throw new RequestError(400, "invalid");
  const decoder = new TextDecoder();
  let value = "";
  let size = 0;
  try {
    while (true) {
      const part = await stream.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 150_000) {
        await stream.cancel();
        throw new RequestError(413, "too_long");
      }
      value += decoder.decode(part.value, { stream: true });
    }
    const parsed = JSON.parse(value + decoder.decode());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, "invalid");
  }
}

function content(data: Input) {
  if (typeof data.title !== "string" || typeof data.body !== "string") throw new RequestError(400, "invalid");
  if (data.title.length > 120 || data.body.length > 20_000) throw new RequestError(413, "too_long");
  return { title: data.title, body: data.body };
}
function daysValue(value: unknown) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 30) {
    throw new RequestError(400, "invalid_days");
  }
  return value;
}
function passwordValue(value: unknown, allowEmpty = true) {
  if (typeof value !== "string" || value.length > 128 || ((!allowEmpty || value) && value.trim().length < 6)) {
    throw new RequestError(400, "invalid_password");
  }
  return value;
}
async function credentials(password: string) {
  if (!password) return { salt: null, verifier: null, token: null };
  const salt = randomKey(16);
  return { salt, verifier: await hashPassword(password, salt), token: randomKey(32) };
}
async function limit(db: D1Database, id: string, range: number, max: number) {
  const now = Date.now();
  const row = await db.prepare(
    "INSERT INTO rate_limits (id, attempts, expires_at) VALUES (?, 1, ?) " +
    "ON CONFLICT(id) DO UPDATE SET attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END, " +
    "expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END RETURNING attempts",
  ).bind(id, now + range, now, now).first<{ attempts: number }>();
  if (!row || row.attempts > max) throw new RequestError(429, "rate_limited");
}

async function create(db: D1Database, request: Request, address: string) {
  const data = await input(request);
  if (typeof data.id !== "string" || !ID.test(data.id) ||
      typeof data.ownerKey !== "string" || !KEY.test(data.ownerKey)) {
    throw new RequestError(400, "invalid");
  }
  const ownerHash = await hash(data.ownerKey);
  const existing = await db.prepare("SELECT * FROM notes WHERE id = ?").bind(data.id).first<Note>();
  if (existing) {
    if (existing.expires_at <= Date.now()) throw new RequestError(410, "expired");
    if (!matches(existing.owner_hash, ownerHash)) throw new RequestError(409, "id_taken");
    return reply({ note: snapshot(existing), token: existing.access_token });
  }

  const { title, body } = content(data);
  const days = daysValue(data.days);
  const password = passwordValue(data.password);
  await limit(db, `create:${address}`, 600_000, 45);
  const { salt, verifier, token } = await credentials(password);
  const now = Date.now();
  const note = await db.prepare(
    "INSERT INTO notes (id, owner_hash, title, body, days, expires_at, password_salt, password_hash, access_token) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING *",
  ).bind(data.id, ownerHash, title, body, days, now + days * DAY, salt, verifier, token).first<Note>();
  const result = note ?? await db.prepare("SELECT * FROM notes WHERE id = ?").bind(data.id).first<Note>();
  if (!result || !matches(result.owner_hash, ownerHash)) throw new RequestError(409, "id_taken");

  // Bounded cleanup keeps ordinary requests independent of the number of expired notes.
  await db.batch([
    db.prepare("DELETE FROM notes WHERE id IN (SELECT id FROM notes WHERE expires_at <= ? ORDER BY expires_at LIMIT 30)").bind(now),
    db.prepare("DELETE FROM rate_limits WHERE id IN (SELECT id FROM rate_limits WHERE expires_at <= ? ORDER BY expires_at LIMIT 30)").bind(now),
  ]).catch(() => {});
  return reply({ note: snapshot(result), token: result.access_token }, 201);
}

export async function notesApi(request: Request, db: D1Database) {
  try {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.headers.get("Sec-Fetch-Site") === "cross-site") {
      throw new RequestError(403, "forbidden");
    }
    const address = request.method === "POST"
      ? await hash(request.headers.get("CF-Connecting-IP") ?? "local")
      : "";
    if (url.pathname === "/api/notes" && request.method === "POST") return await create(db, request, address);
    const match = url.pathname.match(/^\/api\/notes\/([a-f0-9]{32})(?:\/(unlock|settings))?$/);
    if (!match) throw new RequestError(404, "missing");
    const [, id, action] = match;

    const note = await db.prepare("SELECT * FROM notes WHERE id = ?").bind(id).first<Note>();
    if (!note) throw new RequestError(404, "missing");
    if (note.expires_at <= Date.now()) {
      await db.prepare("DELETE FROM notes WHERE id = ? AND expires_at <= ?").bind(id, Date.now()).run();
      throw new RequestError(410, "expired");
    }

    if (action === "unlock" && request.method === "POST") {
      if (!note.password_hash || !note.password_salt) return reply({ note: snapshot(note) });
      const password = passwordValue((await input(request)).password, false);
      await limit(db, `unlock:${id}:${address}`, 300_000, 8);
      if (!matches(await hashPassword(password, note.password_salt), note.password_hash)) {
        throw new RequestError(401, "wrong_password");
      }
      const current = await db.prepare("SELECT * FROM notes WHERE id = ? AND expires_at > ?")
        .bind(id, Date.now()).first<Note>();
      if (!current || current.access_token !== note.access_token) throw new RequestError(409, "retry");
      return reply({ note: snapshot(current), token: current.access_token });
    }

    const authorization = request.headers.get("Authorization");
    if (note.access_token && !matches(authorization ?? "", `Bearer ${note.access_token}`)) {
      return reply({ error: "locked", note: metadata(note) }, 401);
    }

    if (!action && request.method === "GET") {
      if (url.searchParams.get("version") === String(note.version)) {
        return new Response(null, { status: 204, headers });
      }
      return reply({ note: snapshot(note) });
    }

    if (request.method !== "PUT" || (action && action !== "settings")) {
      throw new RequestError(405, "invalid");
    }
    const data = await input(request);
    if (data.version !== note.version) return reply({ error: "conflict", note: snapshot(note) }, 409);

    let updated: Note | null;
    if (action === "settings") {
      if (typeof data.ownerKey !== "string" || !KEY.test(data.ownerKey) ||
          !matches(await hash(data.ownerKey), note.owner_hash)) throw new RequestError(403, "owner_only");
      const days = data.days === undefined ? note.days : daysValue(data.days);
      const expiresAt = data.days === undefined ? note.expires_at : Date.now() + days * DAY;
      const protection = data.password === undefined
        ? { salt: note.password_salt, verifier: note.password_hash, token: note.access_token }
        : await credentials(passwordValue(data.password));
      updated = await db.prepare(
        "UPDATE notes SET days = ?, expires_at = ?, password_salt = ?, password_hash = ?, access_token = ?, " +
        "version = version + 1 WHERE id = ? AND version = ? AND expires_at > ? RETURNING *",
      ).bind(days, expiresAt, protection.salt, protection.verifier, protection.token, id, note.version, Date.now()).first<Note>();
    } else {
      const { title, body } = content(data);
      updated = await db.prepare(
        "UPDATE notes SET title = ?, body = ?, version = version + 1 " +
        "WHERE id = ? AND version = ? AND expires_at > ? RETURNING *",
      ).bind(title, body, id, note.version, Date.now()).first<Note>();
    }

    if (updated) {
      return reply(action === "settings"
        ? { note: snapshot(updated), token: updated.access_token }
        : { note: snapshot(updated) });
    }
    // The next read checks expiry and password changes before returning another snapshot.
    throw new RequestError(409, "retry");
  } catch (error) {
    if (error instanceof RequestError) return reply({ error: error.code }, error.status);
    console.error("Notes request failed", error);
    return reply({ error: "unavailable" }, 503);
  }
}
