// Storage adapter. In the desktop app every call goes to the Rust side, which
// holds the only key to the encrypted database. In a plain browser (used for
// development and automated tests only) an in-memory sql.js database stands in.

export type Row = Record<string, any>;
export type Param = string | number | null | boolean;
export interface Stmt { sql: string; params?: Param[] }

export interface VaultStatus { exists: boolean; unlocked: boolean; folder: string }
/** What a backup holds: `safe` of `total` vault files are in it (or in its Ledgerly-files folder). */
export interface BackupResult { path: string; total: number; safe: number; copied: number }
export interface CaptureTarget { asset_id: string | null; label: string }
export interface CaptureStatus { active: boolean; url: string | null; target: CaptureTarget | null; received: number; idle_seconds: number }
export type CaptureEvent =
  | { type: "received"; id: string; asset_id: string | null }
  | { type: "group_done"; group: string; ids: string[]; asset_id: string | null; kind?: string | null; base?: string | null }
  | { type: "target"; asset_id: string | null; label: string }
  | { type: "ended"; reason: string };
/** Sync between computers through a cloud folder (src-tauri/src/sync.rs). */
export interface SyncStatus {
  enabled: boolean;
  folder: string | null;
  folder_found: boolean;
  this_computer: string;
  /** empty: nothing sent yet; same: up to date; newer: the other computer saved newer data; syncing: still downloading */
  remote: "empty" | "same" | "newer" | "syncing";
  saved_by: string | null;
  saved_at: string | null;
  saved_by_me: boolean;
  saved_with: string | null;
  local_changes: boolean;
  conflict: boolean;
  other_open: { computer: string; seen_at: string; minutes_ago: number; stale: boolean } | null;
  conflict_copies: string[];
  last_sync_at: string | null;
  error: string | null;
  reloaded: boolean;
}
/** Choices after a sync warning on the lock screen. */
export interface UnlockSync { ignore_open?: boolean; ignore_waiting?: boolean; ignore_missing?: boolean; keep?: "theirs" | "mine" }
export interface SyncFolderInfo { folder: string; has_data: boolean; saved_by: string | null; saved_at: string | null; inside_app: boolean }
export interface QuickStatus { available: boolean; kind: string; armed: boolean; unlocked: boolean }
export interface FilesStatus { referenced: number; present: number; missing: string[]; bytes: number; db_bytes: number }

export interface Backend {
  isDesktop: boolean;
  status(): Promise<VaultStatus>;
  create(password: string): Promise<string>;
  unlock(password: string, sync?: UnlockSync): Promise<void>;
  recover(recoveryKey: string, newPassword: string): Promise<void>;
  changePassword(oldPw: string, newPw: string): Promise<void>;
  newRecoveryKey(password: string): Promise<string>;
  lock(): Promise<void>;
  query(sql: string, params?: Param[]): Promise<Row[]>;
  execute(sql: string, params?: Param[]): Promise<{ changes: number; last_id: number }>;
  script(sql: string): Promise<void>;
  batch(stmts: Stmt[]): Promise<number>;
  attachmentPut(a: { id: string; asset_id: string | null; policy_id?: string | null; name: string; kind: string; mime: string; doc_date: string | null; data_b64: string; thumb_b64?: string | null }): Promise<void>;
  attachmentGet(id: string): Promise<string>;
  /** Move attachments still inside the database into the photo vault (once; backs up first). */
  filesMigrate(): Promise<{ moved: number; backup: string | null }>;
  filesStatus(deep?: boolean): Promise<FilesStatus>;
  /** Empty trash older than 30 days and remove unreferenced files. */
  filesGc(): Promise<number>;
  /** Touch ID / Windows Hello (kept for this run of the app only). */
  quickStatus(): Promise<QuickStatus>;
  quickSet(enabled: boolean): Promise<boolean>;
  quickUnlock(sync?: UnlockSync): Promise<void>;
  syncStatus(): Promise<SyncStatus>;
  /** Send changes / bring in the other computer's (while unlocked). */
  syncNow(): Promise<SyncStatus>;
  syncInspect(path: string): Promise<SyncFolderInfo>;
  /** "send": put this computer's data in the folder. "use": bring the folder's data here (needs its password). */
  syncSetup(folder: string, mode: "send" | "use", password?: string): Promise<SyncStatus>;
  syncOff(): Promise<SyncStatus>;
  /** Add from iPhone: show the QR (starts or retargets the session). */
  captureStart(assetId: string | null, label: string, keepOriginal: boolean): Promise<CaptureStatus>;
  captureSwitch(assetId: string | null, label: string): Promise<CaptureStatus>;
  captureStop(): Promise<void>;
  /** The asset list the phone can pick from (see lib/capturecatalog.ts). */
  captureCatalog(json: string): Promise<void>;
  captureStatus(): Promise<CaptureStatus>;
  onCapture(cb: (e: CaptureEvent) => void): Promise<() => void>;
  /** Open a mailto: link in the person's mail app. */
  openMail(url: string): Promise<void>;
  /** Price lookup through the app (lib/prices.ts); returns the service's answer as text. */
  priceFetch(source: "yahoo" | "coinbase", symbol: string, date: string, latest: boolean): Promise<string>;
  backupNow(folder?: string | null): Promise<BackupResult>;
  /** A kept copy made just before a database update to `version`. */
  backupBeforeUpdate(version: number): Promise<string>;
  /** One .ledgerly file: everything (with photos and files) or the data only. */
  backupSave(path: string, everything: boolean): Promise<BackupResult>;
  backupList(): Promise<{ path: string; size: number }[]>;
  backupRestore(path: string, password: string): Promise<void>;
  pickSavePath(defaultName: string, ext: string, label: string): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  pickOpenPath(exts: string[], label: string): Promise<string | null>;
  writeFile(path: string, b64: string): Promise<void>;
  readFile(path: string): Promise<string>;
  /** Browser-only fallback for saving a download. */
  download?(name: string, bytes: Uint8Array, mime: string): void;
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function friendlyError(e: unknown): string {
  const s = String((e as any)?.message ?? e);
  if (s.includes("WRONG_SECRET")) return "That password or key doesn't match.";
  if (s.includes("LOCKED")) return "Ledgerly is locked.";
  if (s.includes("NEED_PASSWORD")) return "Type your password this time.";
  if (s.includes("SYNC_FOLDER_MISSING")) return "The sync folder can't be found. Is OneDrive (or your cloud drive) running?";
  if (s.includes("SYNC_WAITING")) return "Newer data from your other computer is still downloading into the sync folder.";
  if (s.includes("SYNC_CONFLICT")) return "Both computers changed your data since they last matched. Lock Ledgerly and unlock again to choose which to keep.";
  if (s.includes("SYNC_OPEN_ELSEWHERE")) return "Ledgerly is open on your other computer.";
  if (s.includes("QUICK_FAILED")) return /cancel/i.test(s) ? "Cancelled. Type your password, or try again." : "That didn't work. Type your password, or try again.";
  return s;
}

async function tauriBackend(): Promise<Backend> {
  const { invoke } = await import("@tauri-apps/api/core");
  const dialog = await import("@tauri-apps/plugin-dialog");
  return {
    isDesktop: true,
    status: () => invoke("vault_status"),
    create: (password) => invoke("vault_create", { password }),
    unlock: (password, sync) => invoke("vault_unlock", { password, sync: sync ?? null }),
    recover: (recoveryKey, newPassword) => invoke("vault_recover", { recoveryKey, newPassword }),
    changePassword: (oldPassword, newPassword) => invoke("vault_change_password", { oldPassword, newPassword }),
    newRecoveryKey: (password) => invoke("vault_new_recovery_key", { password }),
    lock: () => invoke("vault_lock"),
    query: (sql, params = []) => invoke("db_query", { sql, params }),
    execute: (sql, params = []) => invoke("db_execute", { sql, params }),
    script: (sql) => invoke("db_exec_script", { sql }),
    batch: (statements) => invoke("db_batch", { statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })) }),
    attachmentPut: (a) => invoke("attachment_put", { id: a.id, assetId: a.asset_id, policyId: a.policy_id ?? null, name: a.name, kind: a.kind, mime: a.mime, docDate: a.doc_date, dataB64: a.data_b64, thumbB64: a.thumb_b64 ?? null }),
    attachmentGet: (id) => invoke("attachment_get", { id }),
    filesMigrate: () => invoke("files_migrate"),
    filesStatus: (deep = false) => invoke("files_status", { deep }),
    filesGc: () => invoke("files_gc"),
    openMail: (url) => invoke("open_mail", { url }),
    priceFetch: (source, symbol, date, latest) => invoke("price_fetch", { source, symbol, date, latest }),
    quickStatus: () => invoke("quick_unlock_status"),
    quickSet: (enabled) => invoke("quick_unlock_set", { enabled }),
    quickUnlock: (sync) => invoke("vault_quick_unlock", { sync: sync ?? null }),
    syncStatus: () => invoke("sync_status"),
    syncNow: () => invoke("sync_now"),
    syncInspect: (path) => invoke("sync_inspect_folder", { path }),
    syncSetup: (folder, mode, password) => invoke("sync_setup", { folder, mode, password: password ?? null }),
    syncOff: () => invoke("sync_off"),
    captureStart: (assetId, label, keepOriginal) => invoke("capture_start", { assetId, label, keepOriginal }),
    captureSwitch: (assetId, label) => invoke("capture_switch", { assetId, label }),
    captureStop: () => invoke("capture_stop"),
    captureCatalog: (json) => invoke("capture_catalog", { json }),
    captureStatus: () => invoke("capture_status"),
    onCapture: async (cb) => {
      const { listen } = await import("@tauri-apps/api/event");
      return listen<CaptureEvent>("capture", (e) => cb(e.payload));
    },
    backupNow: (folder) => invoke("backup_now", { folder: folder ?? null }),
    backupBeforeUpdate: (version) => invoke("backup_before_update", { version }),
    backupSave: (path, everything) => invoke("backup_save", { path, everything }),
    backupList: () => invoke("backup_list"),
    backupRestore: (path, password) => invoke("backup_restore", { path, password }),
    pickSavePath: async (defaultPath, ext, label) => (await dialog.save({ defaultPath, filters: [{ name: label, extensions: [ext] }] })) ?? null,
    pickFolder: async () => {
      const r = await dialog.open({ directory: true, multiple: false });
      return typeof r === "string" ? r : null;
    },
    pickOpenPath: async (exts, label) => {
      const r = await dialog.open({ multiple: false, filters: [{ name: label, extensions: exts }] });
      return typeof r === "string" ? r : null;
    },
    writeFile: (path, dataB64) => invoke("file_write", { path, dataB64 }),
    readFile: (path) => invoke("file_read", { path }),
  };
}

// ---------- development / test backend (browser only, data in memory) ----------
async function browserBackend(): Promise<Backend> {
  const initSqlJs = (await import("sql.js")).default;
  const wasmUrl = (await import("sql.js/dist/sql-wasm.wasm?url")).default;
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  let db: any = null;
  let password: string | null = null;
  let created = false;
  const blobs = new Map<string, string>();
  const need = () => {
    if (!db) throw new Error("LOCKED");
    return db;
  };
  const toRows = (res: any[]): Row[] =>
    res.length ? res[0].values.map((v: any[]) => Object.fromEntries(res[0].columns.map((c: string, i: number) => [c, v[i]]))) : [];
  const norm = (p: Param[] = []) => p.map((x) => (typeof x === "boolean" ? (x ? 1 : 0) : x));
  return {
    isDesktop: false,
    status: async () => ({ exists: created, unlocked: !!db, folder: "(browser preview: data is not saved)" }),
    create: async (pw) => {
      db = new SQL.Database();
      db.run("PRAGMA foreign_keys = ON");
      password = pw;
      created = true;
      return "TEST-ONLY-KEYX-XXXX";
    },
    unlock: async (pw) => {
      if (pw !== password) throw new Error("WRONG_SECRET");
      if (!db) throw new Error("WRONG_SECRET");
    },
    recover: async () => {},
    changePassword: async (o, n) => {
      if (o !== password) throw new Error("WRONG_SECRET");
      password = n;
    },
    newRecoveryKey: async () => "TEST-ONLY-KEYY-YYYY",
    lock: async () => {},
    query: async (sql, params) => toRows(need().exec(sql, norm(params))),
    execute: async (sql, params) => {
      need().run(sql, norm(params));
      return { changes: db.getRowsModified(), last_id: 0 };
    },
    script: async (sql) => {
      need().exec(sql);
    },
    batch: async (stmts) => {
      const d = need();
      d.exec("BEGIN");
      try {
        for (const s of stmts) d.run(s.sql, norm(s.params));
        d.exec("COMMIT");
      } catch (e) {
        d.exec("ROLLBACK");
        throw e;
      }
      return stmts.length;
    },
    attachmentPut: async (a) => {
      blobs.set(a.id, a.data_b64);
      need().run("INSERT INTO attachments (id, asset_id, policy_id, name, kind, mime, size, doc_date, data, blob, thumb, added_at) VALUES (?,?,?,?,?,?,?,?,NULL,?,?,datetime('now'))", [
        a.id, a.asset_id, a.policy_id ?? null, a.name, a.kind, a.mime, b64decode(a.data_b64).length, a.doc_date, "mem-" + a.id, a.thumb_b64 ? b64decode(a.thumb_b64) : null,
      ]);
    },
    attachmentGet: async (id) => blobs.get(id) ?? "",
    filesMigrate: async () => ({ moved: 0, backup: null }),
    filesStatus: async () => {
      const n = toRows(need().exec("SELECT count(DISTINCT blob) AS n FROM attachments WHERE blob IS NOT NULL"))[0]?.n ?? 0;
      return { referenced: n, present: n, missing: [], bytes: [...blobs.values()].reduce((s, x) => s + Math.floor((x.length * 3) / 4), 0), db_bytes: 0 };
    },
    filesGc: async () => {
      need().run("DELETE FROM attachments WHERE deleted_at IS NOT NULL AND deleted_at < datetime('now', '-30 days')");
      return 0;
    },
    priceFetch: async (source, symbol, date, latest) => {
      // Browser preview: try directly (Coinbase allows it; Yahoo doesn't, so stocks work only in the desktop app).
      const { priceUrl } = await import("./prices");
      const r = await fetch(priceUrl(source, symbol, date, latest));
      if (r.status === 404) throw new Error(`No price found for ${symbol}. Check the ticker.`);
      if (!r.ok) throw new Error(`The price service answered ${r.status}.`);
      return r.text();
    },
    openMail: async (url) => {
      window.location.href = url;
    },
    quickStatus: async () => ({ available: false, kind: "", armed: false, unlocked: !!db }),
    quickSet: async () => false,
    quickUnlock: async () => {
      throw new Error("NEED_PASSWORD");
    },
    syncStatus: async () => syncOffStatus,
    syncNow: async () => syncOffStatus,
    syncInspect: async () => {
      throw new Error("Sync works in the desktop app.");
    },
    syncSetup: async () => {
      throw new Error("Sync works in the desktop app.");
    },
    syncOff: async () => syncOffStatus,
    captureStart: async () => {
      throw new Error("Adding from iPhone works in the desktop app.");
    },
    captureSwitch: async () => {
      throw new Error("Adding from iPhone works in the desktop app.");
    },
    captureStop: async () => {},
    captureCatalog: async () => {},
    captureStatus: async () => ({ active: false, url: null, target: null, received: 0, idle_seconds: 0 }),
    onCapture: async () => () => {},
    backupNow: async () => ({ path: "(browser preview: backups are made in the desktop app)", total: 0, safe: 0, copied: 0 }),
    backupBeforeUpdate: async () => "(browser preview)",
    backupSave: async (path) => ({ path, total: 0, safe: 0, copied: 0 }),
    backupList: async () => [],
    backupRestore: async () => {
      throw new Error("Restore works in the desktop app.");
    },
    pickSavePath: async (name) => name,
    pickFolder: async () => null,
    pickOpenPath: async () => null,
    writeFile: async () => {},
    readFile: async () => "",
    download: (name, bytes, mime) => {
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
  };
}

const syncOffStatus: SyncStatus = {
  enabled: false, folder: null, folder_found: false, this_computer: "this browser", remote: "empty", saved_by: null, saved_at: null, saved_by_me: false, saved_with: null,
  local_changes: false, conflict: false, other_open: null, conflict_copies: [], last_sync_at: null, error: null, reloaded: false,
};

let backendP: Promise<Backend> | null = null;
export function backend(): Promise<Backend> {
  if (!backendP) backendP = isTauri ? tauriBackend() : browserBackend();
  return backendP;
}

export function b64encode(bytes: Uint8Array): string {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}
export function b64decode(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Tests only: plug in a backend directly. */
export function setBackendForTests(b: Backend) {
  backendP = Promise.resolve(b);
}
