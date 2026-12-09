// Storage adapter. In the desktop app every call goes to the Rust side, which
// holds the only key to the encrypted database. In a plain browser (used for
// development and automated tests only) an in-memory sql.js database stands in.

export type Row = Record<string, any>;
export type Param = string | number | null | boolean;
export interface Stmt { sql: string; params?: Param[] }

export interface VaultStatus { exists: boolean; unlocked: boolean; folder: string }

export interface Backend {
  isDesktop: boolean;
  status(): Promise<VaultStatus>;
  create(password: string): Promise<string>;
  unlock(password: string): Promise<void>;
  recover(recoveryKey: string, newPassword: string): Promise<void>;
  changePassword(oldPw: string, newPw: string): Promise<void>;
  newRecoveryKey(password: string): Promise<string>;
  lock(): Promise<void>;
  query(sql: string, params?: Param[]): Promise<Row[]>;
  execute(sql: string, params?: Param[]): Promise<{ changes: number; last_id: number }>;
  script(sql: string): Promise<void>;
  batch(stmts: Stmt[]): Promise<number>;
  attachmentPut(a: { id: string; asset_id: string | null; policy_id?: string | null; name: string; kind: string; mime: string; doc_date: string | null; data_b64: string }): Promise<void>;
  attachmentGet(id: string): Promise<string>;
  /** Open a mailto: link in the person's mail app. */
  openMail(url: string): Promise<void>;
  backupNow(folder?: string | null): Promise<string>;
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
  return s;
}

async function tauriBackend(): Promise<Backend> {
  const { invoke } = await import("@tauri-apps/api/core");
  const dialog = await import("@tauri-apps/plugin-dialog");
  return {
    isDesktop: true,
    status: () => invoke("vault_status"),
    create: (password) => invoke("vault_create", { password }),
    unlock: (password) => invoke("vault_unlock", { password }),
    recover: (recoveryKey, newPassword) => invoke("vault_recover", { recoveryKey, newPassword }),
    changePassword: (oldPassword, newPassword) => invoke("vault_change_password", { oldPassword, newPassword }),
    newRecoveryKey: (password) => invoke("vault_new_recovery_key", { password }),
    lock: () => invoke("vault_lock"),
    query: (sql, params = []) => invoke("db_query", { sql, params }),
    execute: (sql, params = []) => invoke("db_execute", { sql, params }),
    script: (sql) => invoke("db_exec_script", { sql }),
    batch: (statements) => invoke("db_batch", { statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })) }),
    attachmentPut: (a) => invoke("attachment_put", { id: a.id, assetId: a.asset_id, policyId: a.policy_id ?? null, name: a.name, kind: a.kind, mime: a.mime, docDate: a.doc_date, dataB64: a.data_b64 }),
    attachmentGet: (id) => invoke("attachment_get", { id }),
    openMail: (url) => invoke("open_mail", { url }),
    backupNow: (folder) => invoke("backup_now", { folder: folder ?? null }),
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
      need().run("INSERT INTO attachments (id, asset_id, policy_id, name, kind, mime, size, doc_date, data, added_at) VALUES (?,?,?,?,?,?,?,?,NULL,datetime('now'))", [
        a.id, a.asset_id, a.policy_id ?? null, a.name, a.kind, a.mime, Math.floor((a.data_b64.length * 3) / 4), a.doc_date,
      ]);
    },
    attachmentGet: async (id) => blobs.get(id) ?? "",
    openMail: async (url) => {
      window.location.href = url;
    },
    backupNow: async () => "(browser preview: backups are made in the desktop app)",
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
