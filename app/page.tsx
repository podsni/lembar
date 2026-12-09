"use client";

import {
  Check, ChevronDown, Clock3, Download, FileText, Link2, LockKeyhole, Moon, MoreHorizontal, Pencil, Plus,
  Settings2, Sun, X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  EMPTY, isSnapshot, mergeContent, ownerStorageKey, randomId, readLocal, requestNote, sameContent,
  setLocal, type ApiResult, type Content, type Meta, type Snapshot,
} from "../lib/note-sync";

type View = "draft" | "loading" | "ready" | "locked" | "missing" | "expired" | "unavailable";
type Sync = "idle" | "saving" | "saved" | "offline" | "error" | "conflict";
type Panel = "settings" | "export" | "share" | "conflict" | "title" | null;
type Identity = { id: string; ownerKey: string };
const noteUrl = (id: string) => `/?n=${id}`;
const SYNC_INTERVAL = 1_500;

const states: Record<Sync, string> = {
  idle: "Siap menulis", saving: "Menyimpan…", saved: "Tersinkron",
  offline: "Sinkronisasi tertunda", error: "Gagal menyimpan", conflict: "Perubahan bersamaan",
};
const errors: Record<string, string> = {
  invalid_password: "Gunakan 6–128 karakter untuk password.",
  wrong_password: "Password salah. Coba lagi.",
  rate_limited: "Terlalu banyak percobaan. Coba lagi beberapa menit lagi.",
  too_long: "Catatan melebihi batas karakter.",
  conflict: "Catatan baru saja diperbarui. Coba lagi.",
  retry: "Catatan baru saja diperbarui. Coba lagi.",
  owner_only: "Pengaturan hanya bisa diubah dari browser pembuat catatan.",
};
function errorText(result: ApiResult) { return errors[result.error ?? ""] ?? "Terjadi gangguan. Coba lagi."; }

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => { if (node?.open) node.close(); };
  }, []);
  return (
    <dialog ref={dialog} aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="dialog-content">
        <div className="dialog-heading">
          <h2 id="dialog-title">{title}</h2>
          <button className="icon-button" aria-label="Tutup" onClick={onClose}><X size={19} /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export default function Page() {
  const [theme, setTheme] = useState("dark");
  const [view, setViewState] = useState<View>("draft");
  const [draft, setDraftState] = useState<Content>(EMPTY);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [sync, setSync] = useState<Sync>("idle");
  const [panel, setPanel] = useState<Panel>(null);
  const [toast, setToast] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [hasOwner, setHasOwner] = useState(false);
  const [days, setDays] = useState(1);
  const [renew, setRenew] = useState(false);
  const [passwordMode, setPasswordMode] = useState("keep");
  const [password, setPassword] = useState("");
  const [conflict, setConflict] = useState<Snapshot | null>(null);
  const [shareUrl, setShareUrl] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);

  const currentView = useRef<View>("draft");
  const draftRef = useRef<Content>(EMPTY);
  const base = useRef<Snapshot | null>(null);
  const id = useRef("");
  const ownerKey = useRef("");
  const token = useRef<string | null>(null);
  const pendingIdentity = useRef<Identity | null>(null);
  const pendingCreate = useRef(false);
  const localWork = useRef(false);
  const writing = useRef(false);
  const reading = useRef(false);
  const heldConflict = useRef<Snapshot | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = useRef<ReturnType<typeof setTimeout> | null>(null);
  const composing = useRef(false);
  const settingsBusy = useRef(false);
  const settingsOpen = useRef(false);
  const createOptions = useRef({ days: 1, password: "" });

  function show(view: View) { currentView.current = view; setViewState(view); }
  function changeDraft(next: Content) { draftRef.current = next; setDraftState(next); }
  function updateConflict(next: Snapshot | null) { heldConflict.current = next; setConflict(next); }

  function notify(message: string) {
    setToast(message);
    if (flash.current) clearTimeout(flash.current);
    flash.current = setTimeout(() => setToast(""), 3000);
  }
  function apply(remote: Snapshot, next = remote) {
    base.current = remote;
    setMeta(remote);
    changeDraft({ title: next.title, body: next.body });
    localWork.current = !sameContent(remote, next);
    show("ready");
    setSync(localWork.current ? "saving" : "saved");
    if (localWork.current) scheduleSave(100);
  }
  function reconcile(remote: Snapshot, from: Content) {
    if (base.current && remote.version < base.current.version) return;
    if (heldConflict.current) {
      updateConflict(remote);
      setMeta(remote);
      return;
    }
    const merged = mergeContent(from, draftRef.current, remote);
    if (merged) {
      apply(remote, { ...remote, ...merged });
      return;
    }
    updateConflict(remote);
    setMeta(remote);
    setSync("conflict");
  }
  function stopAt(result: ApiResult) {
    if (result.status !== 401 && result.status !== 404 && result.status !== 410) return false;
    settingsOpen.current = false;
    const keepDraft = localWork.current || Boolean(heldConflict.current);
    if (!keepDraft) changeDraft(EMPTY);
    base.current = null;
    token.current = null;
    updateConflict(null);
    setMeta(result.note ?? null);
    setPanel(null);
    setMenuOpen(false);
    setMessage("");
    show(result.status === 401 ? "locked" : result.status === 410 ? "expired" : "missing");
    return true;
  }

  async function readNote(initial = false) {
    if (!id.current || reading.current || writing.current || settingsBusy.current) return;
    reading.current = true;
    const source = base.current;
    try {
      const result = await requestNote(`/${id.current}${source ? `?version=${source.version}` : ""}`, { token: token.current });
      if (writing.current || settingsBusy.current || source !== base.current) return;
      if (stopAt(result)) return;
      if (isSnapshot(result.note)) {
        if (source && localWork.current) reconcile(result.note, source);
        else apply(result.note);
        return;
      }
      if (result.status === 204) {
        if (!localWork.current && !heldConflict.current) setSync("saved");
        return;
      }
      if (initial) show("unavailable");
      else if (!heldConflict.current) setSync("offline");
    } catch {
      if (initial) show("unavailable");
      else if (!heldConflict.current) setSync("offline");
    } finally {
      reading.current = false;
    }
  }

  async function createNote(options?: { days: number; password: string }) {
    if (writing.current) return "";
    if (options) createOptions.current = options;
    if (!pendingIdentity.current) pendingIdentity.current = { id: randomId(16), ownerKey: randomId(32) };
    const identity = pendingIdentity.current;
    const sent = draftRef.current;
    writing.current = true;
    pendingCreate.current = true;
    setSync("saving");
    try {
      const result = await requestNote("", { method: "POST", payload: { ...identity, ...sent, ...createOptions.current } });
      if (!isSnapshot(result.note)) {
        if (result.error === "id_taken" || result.status === 410) pendingIdentity.current = null;
        setSync(result.status >= 500 ? "offline" : "error");
        setMessage(errorText(result));
        return "";
      }
      id.current = identity.id;
      ownerKey.current = identity.ownerKey;
      setLocal(ownerStorageKey(identity.id), identity.ownerKey);
      setHasOwner(true);
      pendingCreate.current = false;
      token.current = result.token ?? null;
      const url = noteUrl(identity.id);
      window.history.replaceState(null, "", url);
      reconcile(result.note, sent);
      return identity.id;
    } catch {
      setSync("offline");
      setMessage("Koneksi terputus. Coba lagi.");
      return "";
    } finally { writing.current = false; }
  }

  async function save() {
    if (writing.current || settingsBusy.current || composing.current || heldConflict.current) return;
    const previous = base.current;
    if (!previous) {
      if (currentView.current === "draft" && !settingsOpen.current && (draftRef.current.title || draftRef.current.body)) await createNote();
      return;
    }
    const sent = draftRef.current;
    if (sameContent(previous, sent)) { localWork.current = false; return; }
    writing.current = true;
    setSync("saving");
    try {
      const result = await requestNote(`/${id.current}`, {
        method: "PUT", token: token.current, payload: { ...sent, version: previous.version },
      });
      if (stopAt(result)) return;
      if (isSnapshot(result.note)) reconcile(result.note, result.status === 409 ? previous : sent);
      else if (result.status !== 409) setSync(result.status >= 500 ? "offline" : "error");
    } catch {
      setSync("offline");
    } finally { writing.current = false; }
  }

  function scheduleSave(delay = 450) {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => { debounce.current = null; void save(); }, delay);
  }
  function edit(field: keyof Content, value: string) {
    const next = { ...draftRef.current, [field]: value };
    changeDraft(next);
    localWork.current = base.current ? !sameContent(next, base.current) : Boolean(next.title || next.body);
    if (heldConflict.current) return;
    setSync(localWork.current ? "saving" : id.current ? "saved" : "idle");
    if (localWork.current) scheduleSave();
  }

  useEffect(() => {
    setTheme(readLocal("lembar:theme") === "light" ? "light" : "dark");
    const linkId = new URLSearchParams(window.location.search).get("n");
    if (linkId !== null) {
      if (/^[a-f0-9]{32}$/.test(linkId)) {
        id.current = linkId;
        ownerKey.current = readLocal(ownerStorageKey(linkId)) ?? "";
        setHasOwner(Boolean(ownerKey.current));
        show("loading");
        void readNote(true);
      } else show("missing");
    }

    async function refresh() {
      if (document.visibilityState === "hidden" || writing.current || settingsBusy.current || composing.current) return;
      if (currentView.current === "ready") await readNote();
      if (localWork.current && !debounce.current &&
          (currentView.current === "ready" || (currentView.current === "draft" && pendingCreate.current))) await save();
    }
    const interval = window.setInterval(refresh, SYNC_INTERVAL);
    const confirmLeave = (event: BeforeUnloadEvent) => {
      if (localWork.current || writing.current) { event.preventDefault(); event.returnValue = ""; }
    };
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (currentView.current === "ready" || currentView.current === "draft") void save();
      }
    };
    const flush = () => { if (document.visibilityState === "hidden" && localWork.current) void save(); else void refresh(); };
    window.addEventListener("beforeunload", confirmLeave);
    window.addEventListener("keydown", shortcut);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.clearInterval(interval);
      if (debounce.current) clearTimeout(debounce.current);
      if (flash.current) clearTimeout(flash.current);
      window.removeEventListener("beforeunload", confirmLeave);
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", flush);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointer(event: PointerEvent) {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      menuTrigger.current?.focus();
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  function menuAction(action: () => void) {
    setMenuOpen(false);
    menuTrigger.current?.focus();
    action();
  }

  function openTitle() {
    setEditTitle(draftRef.current.title);
    setPanel("title");
  }

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    setLocal("lembar:theme", next);
  }

  async function share() {
    const noteId = id.current || await createNote();
    if (!noteId) {
      notify(writing.current ? "Sedang membuat tautan. Coba sesaat lagi." : "Tautan belum tersedia. Coba lagi.");
      return;
    }
    const url = new URL(noteUrl(noteId), window.location.origin).href;
    setShareUrl(url);
    setPanel("share");
  }
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      notify("Tautan disalin");
    } catch {
      const field = document.getElementById("share-link") as HTMLInputElement | null;
      field?.select();
      if (document.execCommand("copy")) notify("Tautan disalin");
      else notify("Salin tautan dari kolom di atas.");
    }
  }

  function openSettings() {
    settingsOpen.current = true;
    setDays(meta?.days ?? 1);
    setRenew(!meta);
    setPasswordMode("keep");
    setPassword("");
    setMessage("");
    setPanel("settings");
  }

  function closeSettings() {
    settingsOpen.current = false;
    setPanel(null);
    if (localWork.current) scheduleSave();
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (writing.current || settingsBusy.current) { setMessage("Sedang menyimpan. Coba sesaat lagi."); return; }
    if (heldConflict.current) { setMessage("Selesaikan perubahan bersamaan sebelum mengubah pengaturan."); return; }
    if (passwordMode === "set" && password.trim().length < 6) { setMessage(errors.invalid_password); return; }
    const update: { days?: number; password?: string } = {};
    if (renew) update.days = days;
    if (passwordMode === "set") update.password = password;
    if (passwordMode === "remove") update.password = "";
    setBusy(true);
    settingsBusy.current = true;
    setMessage("");
    try {
      let previous = base.current;
      const recoveringCreation = pendingCreate.current;
      if (!previous) {
        if (!await createNote({ days, password: update.password ?? "" })) return;
        if (recoveringCreation) previous = base.current;
      }
      if (previous && Object.keys(update).length) {
        const result = await requestNote(`/${id.current}/settings`, {
          method: "PUT", token: token.current,
          payload: { ...update, version: previous.version, ownerKey: ownerKey.current },
        });
        if (stopAt(result)) return;
        if (result.status === 409 && isSnapshot(result.note)) reconcile(result.note, previous);
        if (result.status !== 200 || !isSnapshot(result.note)) { setMessage(errorText(result)); return; }
        token.current = result.token ?? null;
        reconcile(result.note, previous);
      }
      closeSettings();
      notify("Pengaturan disimpan");
    } catch { setMessage("Koneksi terputus. Coba lagi."); }
    finally { setBusy(false); settingsBusy.current = false; }
  }

  async function unlock(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const result = await requestNote(`/${id.current}/unlock`, { method: "POST", payload: { password } });
      if (result.status === 404 || result.status === 410) { stopAt(result); return; }
      if (!isSnapshot(result.note)) { setMessage(errorText(result)); return; }
      token.current = result.token ?? null;
      setPassword("");
      if (localWork.current) {
        const local = draftRef.current;
        apply(result.note, { ...result.note, ...local });
        if (debounce.current) { clearTimeout(debounce.current); debounce.current = null; }
        updateConflict(result.note);
        setSync("conflict");
      } else apply(result.note);
    } catch { setMessage("Koneksi terputus. Coba lagi."); }
    finally { setBusy(false); }
  }

  function exportNote(ext: "txt" | "md", content = draftRef.current) {
    const title = content.title.trim();
    const heading = title ? `${ext === "md" ? "# " : ""}${title}` : "";
    const fileName = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 72) || "catatan";
    const blobUrl = URL.createObjectURL(new Blob([[heading, content.body].filter(Boolean).join("\n\n")],
      { type: ext === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = `${fileName}.${ext}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    setPanel(null);
    notify(`Catatan diunduh sebagai ${ext.toUpperCase()}`);
  }
  function resolveConflict(keepLocal: boolean) {
    const remote = heldConflict.current;
    if (!remote) return;
    const chosen = keepLocal ? { ...remote, ...draftRef.current } : remote;
    updateConflict(null);
    apply(remote, chosen);
    setPanel(null);
  }

  const canWrite = view === "draft" || view === "ready";
  const count = (draft.title + " " + draft.body).trim().split(/\s+/).filter(Boolean).length;
  const expiry = meta ? new Intl.DateTimeFormat("id-ID", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(meta.expiresAt) : null;

  return (
    <div className="shell" data-theme={theme}>
      {canWrite ? (
        <main className="editor" aria-label="Editor catatan">
          {draft.title && <h1 className="published-title">
            <button type="button" onClick={openTitle} aria-label={`Edit judul: ${draft.title}`}>{draft.title}</button>
          </h1>}
          <textarea className="note-body" aria-label="Isi catatan" placeholder="Mulai menulis…" maxLength={20_000} value={draft.body}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; scheduleSave(); }}
            onChange={event => edit("body", event.target.value)} />
          {conflict && <div className="conflict-bar"><span>Ada perubahan bersamaan.</span>
            <button className="text-button" onClick={() => setPanel("conflict")}>Tinjau versi</button></div>}
        </main>
      ) : (
        <main className="state-area">
          <div className="state-card">
            <div className="state-icon">{view === "locked" ? <LockKeyhole size={24} /> : <FileText size={24} />}</div>
            <h1>{{
              loading: "Membuka catatan…", locked: "Catatan terkunci", missing: "Catatan tidak tersedia",
              expired: "Catatan kedaluwarsa", unavailable: "Catatan belum bisa dimuat",
            }[view]}</h1>
            {view === "locked" ? (
              <>
              <p>Masukkan password untuk membaca dan mengedit catatan.</p>
              <form className="stack" onSubmit={unlock}>
                <label className="field">Password<input autoFocus type="password" autoComplete="current-password" value={password}
                  onChange={event => setPassword(event.target.value)} maxLength={128} required /></label>
                {message && <p className="form-error" role="alert">{message}</p>}
                <button className="button primary" disabled={busy}>{busy ? "Membuka…" : "Buka catatan"}</button>
              </form>
              </>
            ) : view === "unavailable" ? (
              <><p>Periksa koneksi lalu coba kembali.</p><button className="button primary" onClick={() => { show("loading"); void readNote(true); }}>Coba lagi</button></>
            ) : view !== "loading" && (
              <><p>{view === "expired" ? "Masa aktif catatan ini sudah berakhir." : "Tautannya mungkin sudah kedaluwarsa atau keliru."}</p>
                {localWork.current && <button className="button secondary" onClick={() => exportNote("txt")}>Unduh perubahan lokal</button>}
                <a className="button primary" href="/">Buat catatan baru</a></>
            )}
          </div>
        </main>
      )}

      {canWrite && (
        <>
          <div className="sr-only" role="status">{states[sync]}</div>
          {(sync === "offline" || sync === "error") && <div className="sync-alert">{states[sync]}</div>}

          <div className="floating-controls" ref={menuRef} onBlur={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
          }}>
            <button className="menu-trigger" ref={menuTrigger} type="button" aria-label="Opsi catatan"
              aria-expanded={menuOpen} aria-controls={menuOpen ? "note-actions" : undefined}
              onClick={() => setMenuOpen(open => !open)}>
              {menuOpen ? <X size={22} aria-hidden="true" /> : <MoreHorizontal size={25} aria-hidden="true" />}
            </button>
            {menuOpen && <section className="note-actions" id="note-actions" aria-label="Tindakan catatan">
              <div className="action-list">
                <button onClick={() => menuAction(() => void share())}><Link2 size={18} />Bagikan tautan</button>
                <button onClick={() => menuAction(() => setPanel("export"))}><Download size={18} />Unduh catatan</button>
                <button onClick={() => menuAction(openTitle)}><Pencil size={18} />{draft.title ? "Edit judul" : "Tambahkan judul"}</button>
                {(view === "draft" || hasOwner) && <button onClick={() => menuAction(openSettings)}>
                  <Settings2 size={18} />Pengaturan catatan
                </button>}
                <button onClick={() => menuAction(toggleTheme)}>
                  {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}{theme === "dark" ? "Tema terang" : "Tema gelap"}
                </button>
                <a href="/"><Plus size={18} />Catatan baru</a>
              </div>
              <div className="action-details">
                <span><Clock3 size={15} />{expiry ? `Aktif sampai ${expiry}` : "Aktif 1 hari"}</span>
                {meta?.protected && <span><LockKeyhole size={15} />Dilindungi password</span>}
                <span className={`sync-status ${sync}`}><i />{states[sync]} · {count.toLocaleString("id-ID")} kata</span>
              </div>
            </section>}
          </div>
        </>
      )}

      {panel === "title" && <Modal title="Judul catatan" onClose={() => setPanel(null)}>
        <form className="stack" onSubmit={event => {
          event.preventDefault();
          edit("title", editTitle);
          setPanel(null);
        }}>
          <label className="field">Judul
            <input autoFocus value={editTitle} onChange={event => setEditTitle(event.target.value)} maxLength={120} placeholder="Tanpa judul" />
          </label>
          <button className="button primary">Simpan judul</button>
        </form>
      </Modal>}

      {panel === "share" && <Modal title="Bagikan catatan" onClose={() => setPanel(null)}>
        <p>{meta?.protected ? "Bagikan tautan dan sampaikan password secara terpisah." : "Siapa pun yang memiliki tautan dapat membaca dan mengedit catatan ini."}</p>
        <div className="share-row"><input id="share-link" aria-label="Tautan catatan" value={shareUrl} readOnly onFocus={event => event.target.select()} />
          <button className="button primary" onClick={() => void copyLink()}><Link2 size={16} />Salin</button></div>
        {toast && <p role="status" className="copy-status"><Check size={16} />{toast}</p>}
      </Modal>}

      {panel === "settings" && <Modal title="Pengaturan catatan" onClose={() => { if (!busy) closeSettings(); }}>
        <form className="stack" onSubmit={saveSettings}>
          <label className="field">Masa aktif
            <span className="select-wrap"><select value={days} onChange={event => { setDays(Number(event.target.value)); setRenew(true); }}>
              {Array.from({ length: 30 }, (_, index) => index + 1).map(day => <option key={day} value={day}>{day} hari</option>)}
            </select><ChevronDown size={17} /></span>
          </label>
          {meta && <label className="checkbox"><input type="checkbox" checked={renew} onChange={event => setRenew(event.target.checked)} />Hitung ulang masa aktif mulai sekarang</label>}
          <label className="field">Password
            <span className="select-wrap"><select value={passwordMode} onChange={event => setPasswordMode(event.target.value)}>
              <option value="keep">{meta?.protected ? "Pertahankan password" : "Tanpa password"}</option>
              <option value="set">{meta?.protected ? "Ganti password" : "Aktifkan password"}</option>
              {meta?.protected && <option value="remove">Hapus password</option>}
            </select><ChevronDown size={17} /></span>
          </label>
          {passwordMode === "set" && <label className="field">Password baru<input type="password" autoComplete="new-password"
            placeholder="Minimal 6 karakter" value={password} onChange={event => setPassword(event.target.value)} minLength={6} maxLength={128} required /></label>}
          {message && <p className="form-error" role="alert">{message}</p>}
          <button className="button primary" disabled={busy}>{busy ? "Menyimpan…" : "Simpan pengaturan"}</button>
        </form>
      </Modal>}

      {panel === "export" && <Modal title="Unduh catatan" onClose={() => setPanel(null)}>
        <div className="export-options">
          <button className="export-option" onClick={() => exportNote("txt")}><FileText size={20} /><span><strong>Teks biasa</strong><small>.txt</small></span><Download size={17} /></button>
          <button className="export-option" onClick={() => exportNote("md")}><FileText size={20} /><span><strong>Markdown</strong><small>.md</small></span><Download size={17} /></button>
        </div>
      </Modal>}

      {panel === "conflict" && conflict && <Modal title="Pilih versi catatan" onClose={() => setPanel(null)}>
        <p>Dua perubahan menyentuh bagian yang sama. Unduh versi lokal jika ingin menyimpannya sebelum memilih.</p>
        <div className="version-preview"><strong>Versi tersinkron</strong><span>{conflict.title || "Tanpa judul"}</span><pre>{conflict.body || "(Kosong)"}</pre></div>
        <div className="conflict-actions">
          <button className="button secondary" onClick={() => exportNote("txt")}>Unduh versi lokal</button>
          <button className="button secondary" onClick={() => resolveConflict(false)}>Pakai versi tersinkron</button>
          <button className="button primary" onClick={() => resolveConflict(true)}>Pakai versi saya</button>
        </div>
      </Modal>}

      {toast && panel !== "share" && <div className="toast" role="status"><Check size={17} />{toast}</div>}
    </div>
  );
}
