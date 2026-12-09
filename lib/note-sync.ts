export type Content = { title: string; body: string };
export type Snapshot = Content & {
  id: string;
  days: number;
  expiresAt: number;
  version: number;
  protected: boolean;
};
export type Meta = Omit<Snapshot, keyof Content>;
export type ApiResult = { note?: Snapshot | Meta; token?: string | null; error?: string; status: number };

export const EMPTY: Content = { title: "", body: "" };

export function sameContent(a: Content, b: Content) {
  return a.title === b.title && a.body === b.body;
}

function changes(before: string, after: string) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = before.length;
  let tail = after.length;
  while (end > start && tail > start && before[end - 1] === after[tail - 1]) { end--; tail--; }
  return { start, end, text: after.slice(start, tail) };
}

export function mergeText(base: string, local: string, remote: string) {
  if (local === base) return remote;
  if (remote === base || local === remote) return local;

  const [first, second] = [changes(base, local), changes(base, remote)]
    .sort((a, b) => a.start - b.start || a.end - b.end);
  if (first.end > second.start || first.start === second.start) return null;
  return base.slice(0, first.start) + first.text + base.slice(first.end, second.start) +
    second.text + base.slice(second.end);
}

export function mergeContent(base: Content, local: Content, remote: Content): Content | null {
  const title = mergeText(base.title, local.title, remote.title);
  const body = mergeText(base.body, local.body, remote.body);
  if (title === null || body === null || title.length > 120 || body.length > 20_000) return null;
  return { title, body };
}

export function randomId(size: number) {
  return Array.from(crypto.getRandomValues(new Uint8Array(size)), x => x.toString(16).padStart(2, "0")).join("");
}

export function readLocal(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function setLocal(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Settings remain available in this tab. */ }
}
export function ownerStorageKey(id: string) { return `lembar:owner:${id}`; }
export function isSnapshot(note: ApiResult["note"]): note is Snapshot {
  return Boolean(note && "body" in note);
}

export async function requestNote(path: string, options?: {
  method?: string;
  payload?: unknown;
  token?: string | null;
}): Promise<ApiResult> {
  const headers = new Headers();
  if (options?.token) headers.set("Authorization", `Bearer ${options.token}`);
  if (options?.payload) headers.set("Content-Type", "application/json");
  const response = await fetch(`/api/notes${path}`, {
    method: options?.method,
    headers,
    body: options?.payload ? JSON.stringify(options.payload) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  return { ...(response.status === 204 ? {} : await response.json()), status: response.status };
}
