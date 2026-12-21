//! Ledgerly native side: an encrypted vault (SQLCipher database + wrapped key),
//! generic SQL access for the UI, attachments, backups and file I/O.
//! Nothing here opens a network connection.

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit, OsRng},
    XChaCha20Poly1305, XNonce,
};
use rand::RngCore;
use rusqlite::{params_from_iter, types::ValueRef, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, State};

mod files;
use files::{FileKeys, FILES_DIR, FOLDER_FILES_DIR};
pub mod capture;
mod prices;
mod sync;
use sync::{LocalState, Remote, SyncStatus};
use std::sync::Arc;
use tauri::Emitter;

const DB_FILE: &str = "ledgerly.db";
const VAULT_FILE: &str = "vault.json";
const BACKUP_MAGIC: &[u8] = b"LEDGERLY-BACKUP-1\n"; // data only
const BACKUP_MAGIC2: &[u8] = b"LEDGERLY-BACKUP-2\n"; // data + vault files
const AUTO_BACKUPS_KEPT: usize = 10;
const SYNC_BACKUPS_KEPT: usize = 10;

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

// ---------- key wrapping ----------

#[derive(Serialize, Deserialize, Clone)]
struct Wrapped {
    salt: String,
    nonce: String,
    data: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct VaultFile {
    version: u32,
    password: Wrapped,
    recovery: Wrapped,
}

fn derive(secret: &str, salt: &[u8]) -> CmdResult<[u8; 32]> {
    // Argon2id, 64 MiB, 3 passes: slow enough to resist guessing, ~0.5s on a laptop.
    let params = Params::new(64 * 1024, 3, 1, Some(32)).map_err(err)?;
    let a = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; 32];
    a.hash_password_into(secret.as_bytes(), salt, &mut out).map_err(err)?;
    Ok(out)
}

fn wrap(master: &[u8; 32], secret: &str) -> CmdResult<Wrapped> {
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let k = derive(secret, &salt)?;
    let cipher = XChaCha20Poly1305::new((&k).into());
    let mut nonce = [0u8; 24];
    OsRng.fill_bytes(&mut nonce);
    let data = cipher
        .encrypt(XNonce::from_slice(&nonce), master.as_ref())
        .map_err(|_| "encryption failed".to_string())?;
    Ok(Wrapped { salt: B64.encode(salt), nonce: B64.encode(nonce), data: B64.encode(data) })
}

fn unwrap(w: &Wrapped, secret: &str) -> CmdResult<[u8; 32]> {
    let salt = B64.decode(&w.salt).map_err(err)?;
    let nonce = B64.decode(&w.nonce).map_err(err)?;
    let data = B64.decode(&w.data).map_err(err)?;
    let k = derive(secret, &salt)?;
    let cipher = XChaCha20Poly1305::new((&k).into());
    let plain = cipher
        .decrypt(XNonce::from_slice(&nonce), data.as_ref())
        .map_err(|_| "WRONG_SECRET".to_string())?;
    let mut out = [0u8; 32];
    if plain.len() != 32 {
        return Err("corrupt vault".into());
    }
    out.copy_from_slice(&plain);
    Ok(out)
}

/// Recovery keys look like ABCD-EFGH-... (base32, no ambiguous characters).
fn new_recovery_key() -> String {
    const ALPHA: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut bytes = [0u8; 24];
    OsRng.fill_bytes(&mut bytes);
    let chars: Vec<char> = bytes.iter().map(|b| ALPHA[(*b as usize) % 32] as char).collect();
    chars.chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-")
}

fn normalize_recovery(k: &str) -> String {
    let clean: String = k.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_uppercase();
    clean.as_bytes().chunks(4).map(|c| String::from_utf8_lossy(c).to_string()).collect::<Vec<_>>().join("-")
}

fn open_db(path: &Path, master: &[u8; 32]) -> CmdResult<Connection> {
    let conn = Connection::open(path).map_err(err)?;
    conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex::encode(master))).map_err(err)?;
    // Fails here if the key is wrong or the file is not a Ledgerly database.
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0))
        .map_err(|_| "WRONG_SECRET".to_string())?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE;").map_err(err)?;
    Ok(conn)
}

// ---------- state ----------

struct Vault {
    conn: Option<Connection>,
    keys: Option<FileKeys>,
    dir: PathBuf,
    /// The key while unlocked.
    master: Option<[u8; 32]>,
    /// Kept after locking only when "Unlock with Touch ID / Windows Hello" is on;
    /// lives in memory only, so a restart always needs the password.
    quick: Option<[u8; 32]>,
    /// Sync through a cloud folder (see sync.rs).
    sync: LocalState,
    /// When this unlock began (for the "open on this computer" note).
    opened_at: Option<String>,
    /// The last sync problem, shown on the lock screen and in Settings.
    sync_error: Option<String>,
}

impl Vault {
    fn open_with(&mut self, conn: Connection, master: &[u8; 32]) {
        self.conn = Some(conn);
        self.keys = Some(FileKeys::from_master(master));
        if self.quick.map(|q| &q != master).unwrap_or(false) {
            self.quick = None; // a restored backup with another key: password needed again
        }
        self.master = Some(*master);
    }
    fn close(&mut self) {
        self.conn = None;
        self.keys = None;
        self.master = None;
    }
    fn files_root(&self) -> PathBuf {
        self.dir.join(FILES_DIR)
    }
}

struct AppState(Mutex<Vault>);
struct CaptureState(Mutex<Option<Arc<capture::Session>>>);

fn vault_dir(app: &tauri::AppHandle) -> CmdResult<PathBuf> {
    let d = app.path().app_data_dir().map_err(err)?;
    fs::create_dir_all(d.join("backups")).map_err(err)?;
    Ok(d)
}

fn read_vault_file(dir: &Path) -> CmdResult<VaultFile> {
    let s = fs::read_to_string(dir.join(VAULT_FILE)).map_err(err)?;
    serde_json::from_str(&s).map_err(err)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> CmdResult<()> {
    let tmp = path.with_extension("tmp");
    {
        let mut f = fs::File::create(&tmp).map_err(err)?;
        f.write_all(bytes).map_err(err)?;
        f.sync_all().map_err(err)?;
    }
    fs::rename(&tmp, path).map_err(err)
}

// ---------- vault commands ----------

#[derive(Serialize)]
struct Status {
    exists: bool,
    unlocked: bool,
    folder: String,
}

#[tauri::command]
fn vault_status(state: State<AppState>) -> CmdResult<Status> {
    let v = state.0.lock().map_err(err)?;
    Ok(Status {
        exists: v.dir.join(VAULT_FILE).exists() && v.dir.join(DB_FILE).exists(),
        unlocked: v.conn.is_some(),
        folder: v.dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
fn vault_create(state: State<AppState>, password: String) -> CmdResult<String> {
    let mut v = state.0.lock().map_err(err)?;
    if v.dir.join(VAULT_FILE).exists() {
        return Err("A vault already exists on this computer.".into());
    }
    if password.chars().count() < 8 {
        return Err("Use at least 8 characters.".into());
    }
    let mut master = [0u8; 32];
    OsRng.fill_bytes(&mut master);
    let recovery = new_recovery_key();
    let vf = VaultFile { version: 1, password: wrap(&master, &password)?, recovery: wrap(&master, &recovery)? };
    let _ = fs::remove_file(v.dir.join(DB_FILE));
    let conn = open_db(&v.dir.join(DB_FILE), &master)?;
    write_atomic(&v.dir.join(VAULT_FILE), serde_json::to_string_pretty(&vf).map_err(err)?.as_bytes())?;
    v.open_with(conn, &master);
    Ok(recovery)
}

#[tauri::command]
fn vault_unlock(state: State<AppState>, password: String, sync: Option<UnlockSync>) -> CmdResult<()> {
    let mut v = state.0.lock().map_err(err)?;
    let master = prepare_open(&mut v, Some(&password), None, &sync.unwrap_or_default())?;
    let conn = open_db(&v.dir.join(DB_FILE), &master)?;
    v.open_with(conn, &master);
    after_open(&mut v);
    Ok(())
}

#[tauri::command]
fn vault_recover(state: State<AppState>, recovery_key: String, new_password: String) -> CmdResult<()> {
    let mut v = state.0.lock().map_err(err)?;
    if new_password.chars().count() < 8 {
        return Err("Use at least 8 characters.".into());
    }
    let mut vf = read_vault_file(&v.dir)?;
    let master = unwrap(&vf.recovery, &normalize_recovery(&recovery_key))?;
    let conn = open_db(&v.dir.join(DB_FILE), &master)?;
    vf.password = wrap(&master, &new_password)?;
    write_atomic(&v.dir.join(VAULT_FILE), serde_json::to_string_pretty(&vf).map_err(err)?.as_bytes())?;
    v.open_with(conn, &master);
    after_open(&mut v);
    Ok(())
}

#[tauri::command]
fn vault_change_password(state: State<AppState>, old_password: String, new_password: String) -> CmdResult<()> {
    let v = state.0.lock().map_err(err)?;
    if new_password.chars().count() < 8 {
        return Err("Use at least 8 characters.".into());
    }
    let mut vf = read_vault_file(&v.dir)?;
    let master = unwrap(&vf.password, &old_password)?;
    vf.password = wrap(&master, &new_password)?;
    write_atomic(&v.dir.join(VAULT_FILE), serde_json::to_string_pretty(&vf).map_err(err)?.as_bytes())
}

#[tauri::command]
fn vault_new_recovery_key(state: State<AppState>, password: String) -> CmdResult<String> {
    let v = state.0.lock().map_err(err)?;
    let mut vf = read_vault_file(&v.dir)?;
    let master = unwrap(&vf.password, &password)?;
    let rk = new_recovery_key();
    vf.recovery = wrap(&master, &rk)?;
    write_atomic(&v.dir.join(VAULT_FILE), serde_json::to_string_pretty(&vf).map_err(err)?.as_bytes())?;
    Ok(rk)
}

#[tauri::command]
fn vault_lock(state: State<AppState>, cap: State<CaptureState>) -> CmdResult<()> {
    if let Some(s) = cap.0.lock().map_err(err)?.take() {
        s.stop(); // locking ends the phone session too
    }
    let mut v = state.0.lock().map_err(err)?;
    close_and_send(&mut v);
    Ok(())
}

// ---------- SQL ----------

fn to_sql(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as V;
    match v {
        Value::Null => V::Null,
        Value::Bool(b) => V::Integer(*b as i64),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                V::Integer(i)
            } else {
                V::Real(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => V::Text(s.clone()),
        other => V::Text(other.to_string()),
    }
}

fn run_query(conn: &Connection, sql: &str, params: &[Value]) -> CmdResult<Vec<Map<String, Value>>> {
    let mut stmt = conn.prepare(sql).map_err(err)?;
    let names: Vec<String> = stmt.column_names().map(|s| s.to_string()).collect();
    let mut rows = stmt.query(params_from_iter(params.iter().map(to_sql))).map_err(err)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        let mut m = Map::new();
        for (i, n) in names.iter().enumerate() {
            let v = match row.get_ref(i).map_err(err)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(x) => Value::from(x),
                ValueRef::Real(x) => Value::from(x),
                ValueRef::Text(t) => Value::from(String::from_utf8_lossy(t).to_string()),
                ValueRef::Blob(b) => Value::from(B64.encode(b)),
            };
            m.insert(n.clone(), v);
        }
        out.push(m);
    }
    Ok(out)
}

#[derive(Serialize)]
struct ExecResult {
    changes: usize,
    last_id: i64,
}

#[derive(Deserialize)]
struct Stmt {
    sql: String,
    #[serde(default)]
    params: Vec<Value>,
}

macro_rules! conn {
    ($v:expr) => {
        $v.conn.as_ref().ok_or_else(|| "LOCKED".to_string())?
    };
}

#[tauri::command]
fn db_query(state: State<AppState>, sql: String, params: Vec<Value>) -> CmdResult<Vec<Map<String, Value>>> {
    let v = state.0.lock().map_err(err)?;
    run_query(conn!(v), &sql, &params)
}

#[tauri::command]
fn db_execute(state: State<AppState>, sql: String, params: Vec<Value>) -> CmdResult<ExecResult> {
    let v = state.0.lock().map_err(err)?;
    let c = conn!(v);
    let changes = c.execute(&sql, params_from_iter(params.iter().map(to_sql))).map_err(err)?;
    Ok(ExecResult { changes, last_id: c.last_insert_rowid() })
}

#[tauri::command]
fn db_exec_script(state: State<AppState>, sql: String) -> CmdResult<()> {
    let v = state.0.lock().map_err(err)?;
    conn!(v).execute_batch(&sql).map_err(err)
}

/// Runs many statements in one transaction: all succeed or none do.
#[tauri::command]
fn db_batch(state: State<AppState>, statements: Vec<Stmt>) -> CmdResult<usize> {
    let mut v = state.0.lock().map_err(err)?;
    let c = v.conn.as_mut().ok_or_else(|| "LOCKED".to_string())?;
    let tx = c.transaction().map_err(err)?;
    let mut n = 0;
    for s in &statements {
        n += tx.execute(&s.sql, params_from_iter(s.params.iter().map(to_sql))).map_err(|e| format!("{e} in: {}", s.sql))?;
    }
    tx.commit().map_err(err)?;
    Ok(n)
}

// ---------- attachments: the photo vault ----------

macro_rules! keys {
    ($v:expr) => {
        $v.keys.as_ref().ok_or_else(|| "LOCKED".to_string())?
    };
}

#[tauri::command]
fn attachment_put(
    state: State<AppState>,
    id: String,
    asset_id: Option<String>,
    policy_id: Option<String>,
    name: String,
    kind: String,
    mime: String,
    doc_date: Option<String>,
    data_b64: String,
    thumb_b64: Option<String>,
) -> CmdResult<()> {
    let v = state.0.lock().map_err(err)?;
    let data = B64.decode(data_b64).map_err(err)?;
    let thumb = match thumb_b64 {
        Some(t) if !t.is_empty() => Some(B64.decode(t).map_err(err)?),
        _ => None,
    };
    let blob = files::store(&v.files_root(), keys!(v), &data)?;
    conn!(v)
        .execute(
            "INSERT INTO attachments (id, asset_id, policy_id, name, kind, mime, size, doc_date, data, blob, thumb, added_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,NULL,?9,?10, datetime('now'))",
            rusqlite::params![id, asset_id, policy_id, name, kind, mime, data.len() as i64, doc_date, blob, thumb],
        )
        .map_err(err)?;
    Ok(())
}

#[tauri::command]
fn attachment_get(state: State<AppState>, id: String) -> CmdResult<String> {
    let v = state.0.lock().map_err(err)?;
    let (blob, data): (Option<String>, Option<Vec<u8>>) = conn!(v)
        .query_row("SELECT blob, data FROM attachments WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(err)?;
    match (blob, data) {
        (Some(b), _) => Ok(B64.encode(files::load(&v.files_root(), keys!(v), &b)?)),
        (None, Some(d)) => Ok(B64.encode(d)), // not moved to the vault yet
        _ => Err("This file is missing.".into()),
    }
}

fn referenced_blobs(conn: &Connection) -> CmdResult<Vec<String>> {
    let mut st = conn.prepare("SELECT DISTINCT blob FROM attachments WHERE blob IS NOT NULL ORDER BY blob").map_err(err)?;
    let rows = st.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

#[derive(Serialize)]
struct MigrateResult {
    moved: usize,
    backup: Option<String>,
}

/// One-time move of attachments out of the database into the photo vault.
/// A full backup is made first; each file is verified before its copy in the database is removed.
#[tauri::command]
fn files_migrate(state: State<AppState>) -> CmdResult<MigrateResult> {
    let mut v = state.0.lock().map_err(err)?;
    let root = v.files_root();
    let keys = keys!(v).clone();
    let pending: Vec<(String, Vec<u8>)> = {
        let c = conn!(v);
        let mut st = c.prepare("SELECT id, data FROM attachments WHERE data IS NOT NULL").map_err(err)?;
        let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))).map_err(err)?;
        rows.filter_map(|r| r.ok()).collect()
    };
    if pending.is_empty() {
        return Ok(MigrateResult { moved: 0, backup: None });
    }
    let backup = v.dir.join("backups").join(format!("Before-photo-vault-{}", backup_name()));
    write_atomic(&backup, &make_backup_bytes(&v.dir)?)?;
    let mut done: Vec<(String, String)> = Vec::new();
    for (id, data) in &pending {
        let name = files::store(&root, &keys, data)?; // written, read back and checked
        if files::load(&root, &keys, &name)? != *data {
            return Err("A file did not verify; nothing was removed from the database.".into());
        }
        done.push((id.clone(), name));
    }
    let c = v.conn.as_mut().ok_or_else(|| "LOCKED".to_string())?;
    let tx = c.transaction().map_err(err)?;
    for (id, name) in &done {
        tx.execute("UPDATE attachments SET blob=?1, data=NULL WHERE id=?2", rusqlite::params![name, id]).map_err(err)?;
    }
    tx.commit().map_err(err)?;
    c.execute_batch("VACUUM;").map_err(err)?; // shrink ledgerly.db now the photos are out
    Ok(MigrateResult { moved: done.len(), backup: Some(backup.to_string_lossy().to_string()) })
}

#[derive(Serialize)]
struct FilesStatus {
    referenced: usize,
    present: usize,
    missing: Vec<String>,
    bytes: u64,
    db_bytes: u64,
}

/// Are all files the database refers to present and readable?
#[tauri::command]
fn files_status(state: State<AppState>, deep: bool) -> CmdResult<FilesStatus> {
    let v = state.0.lock().map_err(err)?;
    let root = v.files_root();
    let names = referenced_blobs(conn!(v))?;
    let keys = keys!(v);
    let mut present = 0;
    let mut missing = Vec::new();
    let mut bytes = 0u64;
    for n in &names {
        let p = files::blob_path(&root, n)?;
        let ok = if deep { files::check(&root, keys, n).is_ok() } else { p.exists() };
        if ok {
            present += 1;
            bytes += fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        } else {
            missing.push(n[..8].to_string());
        }
    }
    let db_bytes = fs::metadata(v.dir.join(DB_FILE)).map(|m| m.len()).unwrap_or(0);
    Ok(FilesStatus { referenced: names.len(), present, missing, bytes, db_bytes })
}

/// Empty the trash (files deleted more than 30 days ago) and remove stored files nothing refers to.
#[tauri::command]
fn files_gc(state: State<AppState>) -> CmdResult<usize> {
    let v = state.0.lock().map_err(err)?;
    let c = conn!(v);
    c.execute("DELETE FROM attachments WHERE deleted_at IS NOT NULL AND deleted_at < datetime('now', '-30 days')", []).map_err(err)?;
    let refs: std::collections::HashSet<String> = referenced_blobs(c)?.into_iter().collect();
    Ok(files::collect_garbage(&v.files_root(), &refs))
}

// ---------- Touch ID / Windows Hello ----------

#[derive(Serialize)]
struct QuickStatus {
    /// Touch ID / Windows Hello is set up on this computer
    available: bool,
    /// "Touch ID", "Windows Hello" or ""
    kind: String,
    /// The key is being kept so the next unlock can use it
    armed: bool,
    unlocked: bool,
}

#[tauri::command]
async fn quick_unlock_status(app: tauri::AppHandle) -> CmdResult<QuickStatus> {
    use tauri_plugin_biometry::BiometryExt;
    let (available, kind) = match app.biometry().status() {
        Ok(s) => (s.is_available, if cfg!(target_os = "windows") { "Windows Hello" } else if cfg!(target_os = "macos") { "Touch ID" } else { "" }.to_string()),
        Err(_) => (false, String::new()),
    };
    let state = app.state::<AppState>();
    let v = state.0.lock().map_err(err)?;
    Ok(QuickStatus { available, kind, armed: v.quick.is_some(), unlocked: v.conn.is_some() })
}

/// Turn quick unlock on or off for this run of Ledgerly (must be unlocked to turn it on).
#[tauri::command]
fn quick_unlock_set(state: State<AppState>, enabled: bool) -> CmdResult<bool> {
    let mut v = state.0.lock().map_err(err)?;
    v.quick = if enabled { Some(v.master.ok_or_else(|| "LOCKED".to_string())?) } else { None };
    Ok(v.quick.is_some())
}

/// Unlock after Touch ID / Windows Hello confirms it's you. The system shows the prompt;
/// the key never leaves this process.
#[tauri::command]
async fn vault_quick_unlock(app: tauri::AppHandle, sync: Option<UnlockSync>) -> CmdResult<()> {
    use tauri_plugin_biometry::{AuthOptions, BiometryExt};
    let master = {
        let state = app.state::<AppState>();
        let v = state.0.lock().map_err(err)?;
        v.quick.ok_or_else(|| "NEED_PASSWORD".to_string())?
    };
    app.biometry()
        .authenticate("unlock Ledgerly".into(), AuthOptions { allow_device_credential: Some(false), cancel_title: Some("Use password".into()), ..Default::default() })
        .map_err(|e| format!("QUICK_FAILED: {e}"))?;
    let state = app.state::<AppState>();
    let mut v = state.0.lock().map_err(err)?;
    let master = prepare_open(&mut v, None, Some(master), &sync.unwrap_or_default())?;
    let conn = open_db(&v.dir.join(DB_FILE), &master)?;
    v.open_with(conn, &master);
    after_open(&mut v);
    Ok(())
}

// ---------- add from iPhone (QR) ----------

fn new_id() -> String {
    let mut b = [0u8; 16];
    OsRng.fill_bytes(&mut b);
    hex::encode(b)
}

fn capture_sink(app: tauri::AppHandle) -> capture::Sink {
    Arc::new(move |r: &capture::Received| {
        let state = app.state::<AppState>();
        let v = state.0.lock().map_err(err)?;
        let keys = v.keys.as_ref().ok_or_else(|| "LOCKED".to_string())?;
        let c = v.conn.as_ref().ok_or_else(|| "LOCKED".to_string())?;
        if let Some(a) = &r.target.asset_id {
            // The asset may have been deleted while the phone page was open: keep the photo in the Inbox.
            let found: Option<i64> = c.query_row("SELECT 1 FROM assets WHERE id=?1", [a], |x| x.get(0)).ok();
            if found.is_none() {
                return Err("That asset isn't in Ledgerly any more. Pick another one on the phone.".into());
            }
        }
        let kind = r.kind.clone().unwrap_or_else(|| if r.mime == "application/pdf" { "PDF".into() } else { "Photo".into() });
        // Name from the asset ID: BANK-07-03-cert-1.jpg. Pages of a "one PDF" batch get -p1, -p2
        // (they are combined into BANK-07-03-cert-<n>.pdf and then removed).
        let ext = capture::ext_for(&r.mime, &r.name);
        let name = match (&r.base, &r.target.asset_id) {
            (Some(base), Some(asset)) if r.group.is_none() => {
                let mut st = c.prepare("SELECT name FROM attachments WHERE asset_id=?1 AND deleted_at IS NULL").map_err(err)?;
                let names: Vec<String> = st.query_map([asset], |x| x.get(0)).map_err(err)?.filter_map(|x| x.ok()).collect();
                capture::next_name(base, &ext, names.iter().map(|x| x.as_str()))
            }
            (Some(base), _) if r.group.is_some() => format!("{base}-p{}.{ext}", r.seq + 1),
            _ => r.name.clone(),
        };
        let blob = files::store(&v.files_root(), keys, &r.bytes)?;
        let id = new_id();
        c.execute(
            "INSERT INTO attachments (id, asset_id, policy_id, name, kind, mime, size, doc_date, data, blob, added_at) VALUES (?1,?2,NULL,?3,?4,?5,?6,NULL,NULL,?7, datetime('now'))",
            rusqlite::params![id, r.target.asset_id, name, kind, r.mime, r.bytes.len() as i64, blob],
        )
        .map_err(err)?;
        Ok(id)
    })
}

/// Show the QR: starts a session, or points the running one at another asset.
#[tauri::command]
fn capture_start(app: tauri::AppHandle, state: State<AppState>, cap: State<CaptureState>, asset_id: Option<String>, label: String, keep_original: bool) -> CmdResult<capture::Status> {
    {
        let v = state.0.lock().map_err(err)?;
        conn!(v);
    }
    let mut cur = cap.0.lock().map_err(err)?;
    let target = capture::Target { asset_id, label };
    if let Some(s) = cur.as_ref().filter(|s| !s.stopped()) {
        s.set_target(target);
        s.keep_original.store(keep_original, std::sync::atomic::Ordering::SeqCst);
        return Ok(s.status());
    }
    let ip = capture::lan_ip()?;
    let a2 = app.clone();
    let notify: capture::Notify = Arc::new(move |e| {
        let _ = a2.emit("capture", &e);
    });
    let s = capture::start(ip, target, keep_original, capture_sink(app), notify)?;
    let st = s.status();
    *cur = Some(s);
    Ok(st)
}

/// "Send iPhone photos here": same session, new destination. No new scan needed.
#[tauri::command]
fn capture_switch(cap: State<CaptureState>, asset_id: Option<String>, label: String) -> CmdResult<capture::Status> {
    let cur = cap.0.lock().map_err(err)?;
    let s = cur.as_ref().filter(|s| !s.stopped()).ok_or("The phone session has ended. Show a new code.")?;
    s.set_target(capture::Target { asset_id, label });
    Ok(s.status())
}

/// The asset list the phone can pick from (IDs, names and document labels; made by the app).
#[tauri::command]
fn capture_catalog(cap: State<CaptureState>, json: String) -> CmdResult<()> {
    if json.len() > capture::MAX_CATALOG {
        return Err("Too many assets to send to the phone.".into());
    }
    if let Some(s) = cap.0.lock().map_err(err)?.as_ref().filter(|s| !s.stopped()) {
        *s.catalog.lock().map_err(err)? = json;
    }
    Ok(())
}

#[tauri::command]
fn capture_stop(cap: State<CaptureState>) -> CmdResult<()> {
    if let Some(s) = cap.0.lock().map_err(err)?.take() {
        s.stop();
    }
    Ok(())
}

#[tauri::command]
fn capture_status(cap: State<CaptureState>) -> CmdResult<capture::Status> {
    let cur = cap.0.lock().map_err(err)?;
    Ok(match cur.as_ref().filter(|s| !s.stopped()) {
        Some(s) => s.status(),
        None => capture::Status { active: false, url: None, target: None, received: 0, idle_seconds: 0 },
    })
}

// ---------- backups ----------

fn make_backup_bytes(dir: &Path) -> CmdResult<Vec<u8>> {
    let vault = fs::read(dir.join(VAULT_FILE)).map_err(err)?;
    let db = fs::read(dir.join(DB_FILE)).map_err(err)?;
    Ok(backup_bytes_from(&vault, &db))
}

/// A data-only backup (format 1) from a vault file and database.
fn backup_bytes_from(vault: &[u8], db: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(db.len() + vault.len() + 64);
    out.extend_from_slice(BACKUP_MAGIC);
    out.extend_from_slice(&(vault.len() as u64).to_le_bytes());
    out.extend_from_slice(vault);
    out.extend_from_slice(db);
    out
}

/// "Everything" backup: data plus every vault file (copied still encrypted).
/// Returns the bytes and how many of the files were readable and included.
fn make_full_backup(dir: &Path, keys: &FileKeys, names: &[String]) -> CmdResult<(Vec<u8>, usize)> {
    let vault = fs::read(dir.join(VAULT_FILE)).map_err(err)?;
    let db = fs::read(dir.join(DB_FILE)).map_err(err)?;
    let root = dir.join(FILES_DIR);
    let mut out = Vec::with_capacity(db.len() + vault.len() + 64);
    out.extend_from_slice(BACKUP_MAGIC2);
    out.extend_from_slice(&(vault.len() as u64).to_le_bytes());
    out.extend_from_slice(&vault);
    out.extend_from_slice(&(db.len() as u64).to_le_bytes());
    out.extend_from_slice(&db);
    let mut items: Vec<(&String, Vec<u8>)> = Vec::new();
    for n in names {
        if let Ok(sealed) = files::read_sealed(&root, n) {
            if keys.open(n, &sealed).is_ok() {
                items.push((n, sealed));
            }
        }
    }
    out.extend_from_slice(&(items.len() as u64).to_le_bytes());
    for (n, sealed) in &items {
        out.extend_from_slice(n.as_bytes()); // always 64 bytes
        out.extend_from_slice(&(sealed.len() as u64).to_le_bytes());
        out.extend_from_slice(sealed);
    }
    Ok((out, items.len()))
}

fn backup_name() -> String {
    format!("Ledgerly-backup-{}.ledgerly", chrono::Local::now().format("%Y-%m-%d-%H%M%S"))
}

#[derive(Serialize)]
struct BackupResult {
    path: String,
    /// files the data refers to
    total: usize,
    /// of those, how many are safe in this backup
    safe: usize,
    /// newly copied this time (folder backups)
    copied: usize,
}

/// Daily / "Back up now".
/// - No folder: data-only copy in the app's own backups folder (the last 10 are kept).
/// - A folder (e.g. an external drive): a data copy there, plus any vault files the
///   folder doesn't have yet in `Ledgerly-files/`.
#[tauri::command]
fn backup_now(state: State<AppState>, folder: Option<String>) -> CmdResult<BackupResult> {
    let v = state.0.lock().map_err(err)?;
    let names = referenced_blobs(conn!(v))?; // must be unlocked, so the file is consistent
    let local = v.dir.join("backups");
    let target_dir = match folder {
        Some(f) if !f.is_empty() => PathBuf::from(f),
        _ => local.clone(),
    };
    fs::create_dir_all(&target_dir).map_err(err)?;
    let path = target_dir.join(backup_name());
    write_atomic(&path, &make_backup_bytes(&v.dir)?)?;
    if target_dir == local {
        prune_backups(&target_dir);
        // Daily copies hold the data only; the photos stay in the vault's files folder.
        let root = v.files_root();
        let safe = names.iter().filter(|n| files::blob_path(&root, n).map(|p| p.exists()).unwrap_or(false)).count();
        return Ok(BackupResult { path: path.to_string_lossy().to_string(), total: names.len(), safe, copied: 0 });
    }
    let (safe, copied) = files::sync_to(&v.files_root(), &target_dir.join(FOLDER_FILES_DIR), keys!(v), &names);
    Ok(BackupResult { path: path.to_string_lossy().to_string(), total: names.len(), safe, copied })
}

/// A copy kept before a database update (new tables or columns), e.g. "Before-update-v6-Ledgerly-backup-….ledgerly".
/// Never pruned, like the "Before-restore" copies.
#[tauri::command]
fn backup_before_update(state: State<AppState>, version: u32) -> CmdResult<String> {
    let v = state.0.lock().map_err(err)?;
    let _ = conn!(v); // must be unlocked
    let dir = v.dir.join("backups");
    fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join(format!("Before-update-v{}-{}", version, backup_name()));
    write_atomic(&path, &make_backup_bytes(&v.dir)?)?;
    Ok(path.to_string_lossy().to_string())
}

/// "Save a backup file…": one .ledgerly file, with everything (default) or the data only.
#[tauri::command]
fn backup_save(state: State<AppState>, path: String, everything: bool) -> CmdResult<BackupResult> {
    let v = state.0.lock().map_err(err)?;
    let names = referenced_blobs(conn!(v))?;
    let (bytes, safe) = if everything { make_full_backup(&v.dir, keys!(v), &names)? } else { (make_backup_bytes(&v.dir)?, 0) };
    write_atomic(Path::new(&path), &bytes)?;
    // Read it back: the check line reflects what is really in the file.
    let written = fs::read(&path).map_err(err)?;
    let parsed = parse_backup(&written)?;
    let safe = if everything { parsed.3.len().min(safe) } else { 0 };
    Ok(BackupResult { path, total: names.len(), safe, copied: 0 })
}

fn prune_backups(dir: &Path) {
    if let Ok(rd) = fs::read_dir(dir) {
        // Only the automatic copies; "Before-restore", "Before-photo-vault" and "Before-update" copies are kept.
        let mut files: Vec<PathBuf> = rd
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().map(|x| x == "ledgerly").unwrap_or(false))
            .filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("Ledgerly-backup-")).unwrap_or(false))
            .collect();
        files.sort();
        while files.len() > AUTO_BACKUPS_KEPT {
            let _ = fs::remove_file(files.remove(0));
        }
    }
}

/// Copies kept before sync replaced data on this computer: the newest few are enough,
/// since the other computer and the sync folder hold the rest.
fn prune_sync_backups(dir: &Path) {
    if let Ok(rd) = fs::read_dir(dir) {
        let mut files: Vec<PathBuf> = rd
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("Before-sync-")).unwrap_or(false))
            .collect();
        files.sort();
        while files.len() > SYNC_BACKUPS_KEPT {
            let _ = fs::remove_file(files.remove(0));
        }
    }
}

#[derive(Serialize)]
struct BackupInfo {
    path: String,
    size: u64,
}

#[tauri::command]
fn backup_list(state: State<AppState>) -> CmdResult<Vec<BackupInfo>> {
    let v = state.0.lock().map_err(err)?;
    let mut out: Vec<BackupInfo> = fs::read_dir(v.dir.join("backups"))
        .map_err(err)?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().map(|x| x == "ledgerly").unwrap_or(false))
        .map(|e| BackupInfo { path: e.path().to_string_lossy().to_string(), size: e.metadata().map(|m| m.len()).unwrap_or(0) })
        .collect();
    out.sort_by(|a, b| b.path.cmp(&a.path));
    Ok(out)
}

type Parsed<'a> = (VaultFile, Vec<u8>, &'a [u8], Vec<(String, &'a [u8])>);

fn take_u64(b: &[u8], at: &mut usize) -> CmdResult<usize> {
    if *at + 8 > b.len() {
        return Err("This backup file is incomplete.".into());
    }
    let mut x = [0u8; 8];
    x.copy_from_slice(&b[*at..*at + 8]);
    *at += 8;
    Ok(u64::from_le_bytes(x) as usize)
}

fn take<'a>(b: &'a [u8], at: &mut usize, n: usize) -> CmdResult<&'a [u8]> {
    if *at + n > b.len() {
        return Err("This backup file is incomplete.".into());
    }
    let s = &b[*at..*at + n];
    *at += n;
    Ok(s)
}

fn parse_backup(bytes: &[u8]) -> CmdResult<Parsed<'_>> {
    let v2 = bytes.starts_with(BACKUP_MAGIC2);
    if !v2 && !bytes.starts_with(BACKUP_MAGIC) {
        return Err("This is not a Ledgerly backup file.".into());
    }
    let mut at = BACKUP_MAGIC.len();
    let n = take_u64(bytes, &mut at)?;
    let vault_bytes = take(bytes, &mut at, n)?.to_vec();
    let vf: VaultFile = serde_json::from_slice(&vault_bytes).map_err(err)?;
    if !v2 {
        return Ok((vf, vault_bytes, &bytes[at..], Vec::new()));
    }
    let dn = take_u64(bytes, &mut at)?;
    let db = take(bytes, &mut at, dn)?;
    let count = take_u64(bytes, &mut at)?;
    let mut items = Vec::with_capacity(count);
    for _ in 0..count {
        let name = String::from_utf8_lossy(take(bytes, &mut at, 64)?).to_string();
        let len = take_u64(bytes, &mut at)?;
        items.push((name, take(bytes, &mut at, len)?));
    }
    Ok((vf, vault_bytes, db, items))
}

/// Restores a backup. The password must be the one that was in use when the backup was made.
/// The current data is saved as a backup first. Vault files come from the backup itself
/// ("Everything"), or from a Ledgerly-files folder beside it (folder backups).
#[tauri::command]
fn backup_restore(state: State<AppState>, path: String, password: String) -> CmdResult<()> {
    let mut v = state.0.lock().map_err(err)?;
    let mut bytes = Vec::new();
    fs::File::open(&path).map_err(err)?.read_to_end(&mut bytes).map_err(err)?;
    let (vf, vault_bytes, db_bytes, items) = parse_backup(&bytes)?;
    let master = unwrap(&vf.password, &password)?;
    // Verify the database opens before touching current data.
    let probe = v.dir.join("restore-probe.db");
    fs::write(&probe, db_bytes).map_err(err)?;
    let ok = open_db(&probe, &master);
    let _ = fs::remove_file(&probe);
    ok?;
    v.close();
    if v.dir.join(VAULT_FILE).exists() {
        let safety = make_backup_bytes(&v.dir)?;
        write_atomic(&v.dir.join("backups").join(format!("Before-restore-{}", backup_name())), &safety)?;
    }
    write_atomic(&v.dir.join(DB_FILE), db_bytes)?;
    write_atomic(&v.dir.join(VAULT_FILE), &vault_bytes)?;
    // Vault files: existing ones are kept (files never change), missing ones are added.
    let keys = FileKeys::from_master(&master);
    let root = v.dir.join(FILES_DIR);
    for (name, sealed) in &items {
        let _ = files::put_sealed(&root, &keys, name, sealed);
    }
    if let Some(side) = Path::new(&path).parent().map(|p| p.join(FOLDER_FILES_DIR)) {
        if side.is_dir() {
            for n in files::list(&side) {
                if let Ok(sealed) = files::read_sealed(&side, &n) {
                    let _ = files::put_sealed(&root, &keys, &n, &sealed);
                }
            }
        }
    }
    let conn = open_db(&v.dir.join(DB_FILE), &master)?;
    v.open_with(conn, &master);
    after_open(&mut v);
    Ok(())
}

// ---------- sync between computers (see sync.rs) ----------

/// Choices made on the lock screen after a sync warning.
#[derive(Deserialize, Default)]
#[serde(default)]
struct UnlockSync {
    /// Open even though Ledgerly looks open on the other computer.
    ignore_open: bool,
    /// Open this computer's copy although newer data is still downloading.
    ignore_waiting: bool,
    /// Open without syncing: the sync folder can't be found.
    ignore_missing: bool,
    /// Both computers changed the data: "theirs" or "mine".
    keep: Option<String>,
}

fn local_master(dir: &Path, password: Option<&str>, quick: Option<[u8; 32]>) -> CmdResult<[u8; 32]> {
    if let Some(q) = quick {
        return Ok(q);
    }
    unwrap(&read_vault_file(dir)?.password, password.unwrap_or(""))
}

/// The sync folder's data, checked to open with this password (or the Touch ID key).
fn fetch_remote(v: &Vault, password: Option<&str>, quick: Option<[u8; 32]>) -> CmdResult<(sync::Manifest, Vec<u8>, Vec<u8>, [u8; 32])> {
    let folder = v.sync.folder().ok_or("Sync is off.")?;
    let (m, db, vault) = sync::read_remote(&folder)?;
    let vf: VaultFile = serde_json::from_slice(&vault).map_err(err)?;
    let master = match quick {
        Some(q) => q,
        None => unwrap(&vf.password, password.unwrap_or(""))?,
    };
    let probe = v.dir.join("sync-probe.db");
    fs::write(&probe, &db).map_err(err)?;
    let ok = open_db(&probe, &master).map(drop);
    let _ = fs::remove_file(&probe);
    if ok.is_err() {
        // Touch ID holds this computer's key; data made with another key needs the password.
        return Err(if quick.is_some() { "NEED_PASSWORD".into() } else { "WRONG_SECRET".into() });
    }
    Ok((m, db, vault, master))
}

/// Replace this computer's data with the folder's (a backup of the current data is kept).
/// The database must be closed.
fn install_remote(v: &mut Vault, m: &sync::Manifest, db: &[u8], vault: &[u8], master: &[u8; 32]) -> CmdResult<usize> {
    let backups = v.dir.join("backups");
    fs::create_dir_all(&backups).map_err(err)?;
    if v.dir.join(VAULT_FILE).exists() && v.dir.join(DB_FILE).exists() {
        write_atomic(&backups.join(format!("Before-sync-{}", backup_name())), &make_backup_bytes(&v.dir)?)?;
        prune_sync_backups(&backups);
    }
    write_atomic(&v.dir.join(DB_FILE), db)?;
    write_atomic(&v.dir.join(VAULT_FILE), vault)?;
    let folder = v.sync.folder().ok_or("Sync is off.")?;
    let failed = sync::bring_in_files(&folder, &v.dir, &FileKeys::from_master(master));
    v.sync.base = Some(m.db_hash.clone());
    v.sync.last_sync_at = Some(sync::now());
    v.sync.save(&v.dir)?;
    Ok(failed)
}

/// "Keep this computer's data": the folder's copy is kept as a backup here, then replaced
/// at the next send.
fn keep_mine(v: &mut Vault) -> CmdResult<()> {
    let folder = v.sync.folder().ok_or("Sync is off.")?;
    let (m, db, vault) = sync::read_remote(&folder)?;
    let backups = v.dir.join("backups");
    fs::create_dir_all(&backups).map_err(err)?;
    let who: String = m.saved_by.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    write_atomic(&backups.join(format!("Before-sync-from-{}-{}", who, backup_name())), &backup_bytes_from(&vault, &db))?;
    v.sync.base = Some(m.db_hash);
    v.sync.save(&v.dir)
}

/// Before opening the database: bring in newer data from the sync folder when that's
/// safe, or stop with a SYNC_* code the lock screen explains. Returns the key to open with.
fn prepare_open(v: &mut Vault, password: Option<&str>, quick: Option<[u8; 32]>, choice: &UnlockSync) -> CmdResult<[u8; 32]> {
    if v.sync.folder().is_none() {
        return local_master(&v.dir, password, quick);
    }
    let s = sync::inspect(&v.sync, &v.dir.join(DB_FILE));
    if !s.folder_found {
        return if choice.ignore_missing { local_master(&v.dir, password, quick) } else { Err("SYNC_FOLDER_MISSING".into()) };
    }
    if s.other_open.as_ref().map(|o| !o.stale).unwrap_or(false) && !choice.ignore_open {
        return Err("SYNC_OPEN_ELSEWHERE".into());
    }
    match s.remote {
        Remote::Syncing if !choice.ignore_waiting => Err("SYNC_WAITING".into()),
        Remote::Newer => {
            if s.local_changes {
                match choice.keep.as_deref() {
                    Some("mine") => {
                        let master = local_master(&v.dir, password, quick)?;
                        keep_mine(v)?;
                        return Ok(master);
                    }
                    Some("theirs") => {}
                    _ => return Err("SYNC_CONFLICT".into()),
                }
            }
            let (m, db, vault, master) = fetch_remote(v, password, quick)?;
            v.sync_error = match install_remote(v, &m, &db, &vault, &master)? {
                0 => None,
                n => Some(format!("{n} photo or file{} from the sync folder could not be read.", if n == 1 { "" } else { "s" })),
            };
            Ok(master)
        }
        _ => local_master(&v.dir, password, quick),
    }
}

fn after_open(v: &mut Vault) {
    let t = sync::now();
    sync::mark_open(&v.sync, &t);
    v.opened_at = Some(t);
}

/// Send this computer's data to the sync folder if it changed. Needs the database open.
fn send(v: &mut Vault) -> CmdResult<()> {
    if v.sync.folder().is_none() || v.conn.is_none() {
        return Ok(());
    }
    let s = sync::inspect(&v.sync, &v.dir.join(DB_FILE));
    if !s.folder_found {
        return Err("SYNC_FOLDER_MISSING".into());
    }
    match s.remote {
        Remote::Newer => return Err("SYNC_CONFLICT".into()),
        Remote::Syncing => return Err("SYNC_WAITING".into()),
        Remote::Same if !s.local_changes => return Ok(()),
        _ => {}
    }
    let names = referenced_blobs(conn!(v))?;
    let keys = keys!(v).clone();
    let dir = v.dir.clone();
    sync::publish(&mut v.sync, &dir, DB_FILE, VAULT_FILE, &keys, &names, env!("CARGO_PKG_VERSION"))
}

/// Lock / quit: send the latest data, then say this computer no longer has it open.
fn close_and_send(v: &mut Vault) {
    if v.conn.is_some() {
        v.sync_error = send(v).err();
        sync::mark_closed(&v.sync);
    }
    v.opened_at = None;
    v.close();
}

fn status_of(v: &Vault) -> SyncStatus {
    let mut s = sync::inspect(&v.sync, &v.dir.join(DB_FILE));
    s.error = v.sync_error.clone();
    s
}

#[tauri::command]
fn sync_status(state: State<AppState>) -> CmdResult<SyncStatus> {
    let v = state.0.lock().map_err(err)?;
    Ok(status_of(&v))
}

/// Every few minutes while unlocked, and from "Sync now": keep the "open" note fresh,
/// send changes, and bring in the other computer's changes when this one has none.
#[tauri::command]
fn sync_now(state: State<AppState>) -> CmdResult<SyncStatus> {
    let mut v = state.0.lock().map_err(err)?;
    if v.sync.folder().is_none() || v.conn.is_none() {
        return Ok(status_of(&v));
    }
    let opened = v.opened_at.clone().unwrap_or_else(sync::now);
    sync::mark_open(&v.sync, &opened);
    let mut reloaded = false;
    let s = sync::inspect(&v.sync, &v.dir.join(DB_FILE));
    v.sync_error = if s.folder_found && s.remote == Remote::Newer && !s.local_changes {
        // The other computer saved newer data and nothing changed here: switch to it now.
        let master = v.master.ok_or("LOCKED")?;
        match fetch_remote(&v, None, Some(master)) {
            Ok((m, db, vault, master)) => {
                v.conn = None; // close the file before replacing it
                let r = install_remote(&mut v, &m, &db, &vault, &master);
                let conn = open_db(&v.dir.join(DB_FILE), &master)?;
                v.open_with(conn, &master);
                reloaded = r.is_ok();
                r.err()
            }
            Err(e) => Some(e),
        }
    } else {
        send(&mut v).err()
    };
    let mut out = status_of(&v);
    out.reloaded = reloaded;
    Ok(out)
}

#[derive(Serialize)]
struct FolderInfo {
    /// Where Ledgerly's files would go (a "Ledgerly" folder inside the one picked).
    folder: String,
    has_data: bool,
    saved_by: Option<String>,
    saved_at: Option<String>,
    /// The picked folder is Ledgerly's own folder on this computer: not allowed.
    inside_app: bool,
}

#[tauri::command]
fn sync_inspect_folder(state: State<AppState>, path: String) -> CmdResult<FolderInfo> {
    let v = state.0.lock().map_err(err)?;
    let folder = sync::resolve_folder(Path::new(&path));
    let m = sync::read_manifest(&folder);
    Ok(FolderInfo {
        folder: folder.to_string_lossy().to_string(),
        has_data: sync::has_data(&folder),
        saved_by: m.as_ref().map(|m| m.saved_by.clone()),
        saved_at: m.map(|m| m.saved_at),
        inside_app: folder.starts_with(&v.dir) || v.dir.starts_with(&folder),
    })
}

/// Turn sync on with `folder` (from sync_inspect_folder).
/// - mode "send": put this computer's data there (anything already there is kept as a backup here).
/// - mode "use": bring the folder's data to this computer (needs its password; works locked too,
///   e.g. on a computer that has no Ledgerly data yet).
#[tauri::command]
fn sync_setup(state: State<AppState>, folder: String, mode: String, password: Option<String>) -> CmdResult<SyncStatus> {
    let mut v = state.0.lock().map_err(err)?;
    let target = PathBuf::from(&folder);
    if target.starts_with(&v.dir) || v.dir.starts_with(&target) {
        return Err("Choose a folder outside Ledgerly's own folder, for example in OneDrive.".into());
    }
    let previous = v.sync.clone();
    v.sync.folder = Some(folder.clone());
    v.sync.base = None;
    let r = (|| -> CmdResult<()> {
        if mode == "use" {
            let (m, db, vault, master) = fetch_remote(&v, password.as_deref(), None)?;
            let was_open = v.conn.is_some();
            if was_open {
                sync::mark_closed(&previous);
                v.close();
            }
            install_remote(&mut v, &m, &db, &vault, &master)?;
            let conn = open_db(&v.dir.join(DB_FILE), &master)?;
            v.open_with(conn, &master);
            after_open(&mut v);
            Ok(())
        } else {
            let _ = conn!(v); // must be unlocked
            fs::create_dir_all(&target).map_err(err)?;
            if sync::has_data(&target) {
                keep_mine(&mut v)?;
            }
            v.sync.save(&v.dir)?;
            sync::mark_closed(&previous);
            send(&mut v)?;
            after_open(&mut v);
            Ok(())
        }
    })();
    if let Err(e) = r {
        if v.sync.base.is_none() {
            // Nothing was replaced: go back to how it was.
            v.sync = previous;
            let _ = v.sync.save(&v.dir);
        }
        return Err(e);
    }
    v.sync_error = None;
    Ok(status_of(&v))
}

/// Stop syncing on this computer. The data here and in the folder stay as they are.
#[tauri::command]
fn sync_off(state: State<AppState>) -> CmdResult<SyncStatus> {
    let mut v = state.0.lock().map_err(err)?;
    if v.conn.is_some() {
        let _ = send(&mut v);
    }
    sync::mark_closed(&v.sync);
    v.sync.folder = None;
    v.sync.base = None;
    v.sync_error = None;
    let dir = v.dir.clone();
    v.sync.save(&dir)?;
    Ok(status_of(&v))
}

// ---------- plain file I/O for import/export chosen through the system dialog ----------

#[tauri::command]
fn file_read(path: String) -> CmdResult<String> {
    Ok(B64.encode(fs::read(path).map_err(err)?))
}

#[tauri::command]
fn file_write(path: String, data_b64: String) -> CmdResult<()> {
    let bytes = B64.decode(data_b64).map_err(err)?;
    fs::write(path, bytes).map_err(err)
}

/// Look up a stock or crypto price online (see prices.rs). Only the symbol and date are sent.
#[tauri::command]
async fn price_fetch(source: String, symbol: String, date: String, latest: bool) -> CmdResult<String> {
    tauri::async_runtime::spawn_blocking(move || prices::fetch(&source, &symbol, &date, latest))
        .await
        .map_err(|e| e.to_string())?
}

/// Open a prepared email in the person's own mail app. Only mailto: links are accepted.
#[tauri::command]
fn open_mail(url: String) -> CmdResult<()> {
    if !url.starts_with("mailto:") || url.contains('\n') || url.contains('\r') {
        return Err("Not an email link.".into());
    }
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).spawn();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let r = std::process::Command::new("xdg-open").arg(&url).spawn();
    r.map(|_| ()).map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_biometry::init())
        .setup(|app| {
            let dir = vault_dir(app.handle())?;
            let sync = LocalState::load(&dir);
            app.manage(AppState(Mutex::new(Vault { conn: None, keys: None, dir, master: None, quick: None, sync, opened_at: None, sync_error: None })));
            app.manage(CaptureState(Mutex::new(None)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_status,
            vault_create,
            vault_unlock,
            vault_recover,
            vault_change_password,
            vault_new_recovery_key,
            vault_lock,
            sync_status,
            sync_now,
            sync_inspect_folder,
            sync_setup,
            sync_off,
            db_query,
            db_execute,
            db_exec_script,
            db_batch,
            attachment_put,
            attachment_get,
            files_migrate,
            files_status,
            files_gc,
            quick_unlock_status,
            quick_unlock_set,
            vault_quick_unlock,
            capture_start,
            capture_switch,
            capture_catalog,
            capture_stop,
            capture_status,
            open_mail,
            price_fetch,
            backup_now,
            backup_before_update,
            backup_save,
            backup_list,
            backup_restore,
            file_read,
            file_write
        ])
        .build(tauri::generate_context!())
        .expect("error while running Ledgerly")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Quitting: send the latest data to the sync folder and clear the "open" note.
                if let Ok(mut v) = app.state::<AppState>().0.lock() {
                    close_and_send(&mut v);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrap_roundtrip_and_wrong_password() {
        let mut m = [0u8; 32];
        OsRng.fill_bytes(&mut m);
        let w = wrap(&m, "correct horse").unwrap();
        assert_eq!(unwrap(&w, "correct horse").unwrap(), m);
        assert_eq!(unwrap(&w, "wrong").unwrap_err(), "WRONG_SECRET");
    }

    #[test]
    fn recovery_key_normalizes() {
        let k = new_recovery_key();
        assert_eq!(normalize_recovery(&k.to_lowercase().replace('-', " ")), k);
    }

    #[test]
    fn encrypted_db_rejects_wrong_key() {
        let dir = std::env::temp_dir().join(format!("ledgerly-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("t.db");
        let _ = fs::remove_file(&p);
        let k1 = [7u8; 32];
        let c = open_db(&p, &k1).unwrap();
        c.execute_batch("CREATE TABLE t(x); INSERT INTO t VALUES ('secret-value');").unwrap();
        drop(c);
        let raw = fs::read(&p).unwrap();
        assert!(!raw.windows(12).any(|w| w == b"secret-value"), "plaintext found on disk");
        assert!(open_db(&p, &[8u8; 32]).is_err());
        assert!(open_db(&p, &k1).is_ok());
    }

    #[test]
    fn full_backup_roundtrip() {
        let dir = std::env::temp_dir().join(format!("ledgerly-bk-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let m = [9u8; 32];
        let vf = VaultFile { version: 1, password: wrap(&m, "pw-123456").unwrap(), recovery: wrap(&m, "rk").unwrap() };
        fs::write(dir.join(VAULT_FILE), serde_json::to_vec(&vf).unwrap()).unwrap();
        fs::write(dir.join(DB_FILE), b"db-bytes").unwrap();
        let k = FileKeys::from_master(&m);
        let names: Vec<String> = ["a", "b"].iter().map(|x| files::store(&dir.join(FILES_DIR), &k, x.as_bytes()).unwrap()).collect();
        let mut with_missing = names.clone();
        with_missing.push("0".repeat(64));
        let (bytes, safe) = make_full_backup(&dir, &k, &with_missing).unwrap();
        assert_eq!(safe, 2);
        let (_, _, db, items) = parse_backup(&bytes).unwrap();
        assert_eq!(db, b"db-bytes");
        assert_eq!(items.len(), 2);
        // data-only backups still parse
        let plain = make_backup_bytes(&dir).unwrap();
        let (_, _, db1, items1) = parse_backup(&plain).unwrap();
        assert_eq!(db1, b"db-bytes");
        assert!(items1.is_empty());
        assert!(parse_backup(&bytes[..bytes.len() - 3]).is_err());
    }

    fn test_pc(tag: &str, cloud: &Path) -> Vault {
        let dir = std::env::temp_dir().join(format!("ledgerly-pc-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("backups")).unwrap();
        let mut sync = LocalState::load(&dir);
        sync.folder = Some(cloud.to_string_lossy().to_string());
        Vault { conn: None, keys: None, dir, master: None, quick: None, sync, opened_at: None, sync_error: None }
    }

    fn make_vault(v: &mut Vault, pw: &str) {
        let mut master = [0u8; 32];
        OsRng.fill_bytes(&mut master);
        let vf = VaultFile { version: 1, password: wrap(&master, pw).unwrap(), recovery: wrap(&master, "rk").unwrap() };
        fs::write(v.dir.join(VAULT_FILE), serde_json::to_vec(&vf).unwrap()).unwrap();
        let conn = open_db(&v.dir.join(DB_FILE), &master).unwrap();
        conn.execute_batch("CREATE TABLE t (x TEXT);").unwrap();
        v.open_with(conn, &master);
        // referenced_blobs needs an attachments table
        v.conn.as_ref().unwrap().execute_batch("CREATE TABLE attachments (id TEXT, blob TEXT);").unwrap();
    }

    fn rows(v: &Vault) -> Vec<String> {
        let c = v.conn.as_ref().unwrap();
        let mut st = c.prepare("SELECT x FROM t ORDER BY rowid").unwrap();
        let r = st.query_map([], |r| r.get::<_, String>(0)).unwrap().map(|x| x.unwrap()).collect();
        r
    }

    fn unlock(v: &mut Vault, pw: &str, choice: UnlockSync) -> CmdResult<()> {
        let master = prepare_open(v, Some(pw), None, &choice)?;
        let conn = open_db(&v.dir.join(DB_FILE), &master)?;
        v.open_with(conn, &master);
        after_open(v);
        Ok(())
    }

    #[test]
    fn two_computers_through_a_cloud_folder() {
        let cloud = std::env::temp_dir().join(format!("ledgerly-cloud-{}", std::process::id()));
        let _ = fs::remove_dir_all(&cloud);
        fs::create_dir_all(&cloud).unwrap();
        // Home: has data, turns sync on and sends.
        let mut home = test_pc("home", &cloud);
        make_vault(&mut home, "home-password");
        home.conn.as_ref().unwrap().execute("INSERT INTO t VALUES ('house')", []).unwrap();
        let photo = files::store(&home.files_root(), home.keys.as_ref().unwrap(), b"title scan").unwrap();
        home.conn.as_ref().unwrap().execute("INSERT INTO attachments VALUES ('a1', ?1)", [&photo]).unwrap();
        send(&mut home).unwrap();
        close_and_send(&mut home);

        // Work: its own older vault (other password); uses the folder's data.
        let mut work = test_pc("work", &cloud);
        make_vault(&mut work, "work-password");
        work.close();
        work.sync.base = None;
        assert_eq!(unlock(&mut work, "work-password", UnlockSync::default()).unwrap_err(), "SYNC_CONFLICT");
        assert_eq!(unlock(&mut work, "work-password", UnlockSync { keep: Some("theirs".into()), ..Default::default() }).unwrap_err(), "WRONG_SECRET");
        unlock(&mut work, "home-password", UnlockSync { keep: Some("theirs".into()), ..Default::default() }).unwrap();
        assert_eq!(rows(&work), vec!["house"]);
        assert!(files::load(&work.files_root(), work.keys.as_ref().unwrap(), &photo).is_ok(), "photo came along");
        assert!(fs::read_dir(work.dir.join("backups")).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("Before-sync-")));

        // Home tries to open while work has it open.
        assert_eq!(unlock(&mut home, "home-password", UnlockSync::default()).unwrap_err(), "SYNC_OPEN_ELSEWHERE");

        // Work edits and closes; home opens and gets the change.
        work.conn.as_ref().unwrap().execute("INSERT INTO t VALUES ('car')", []).unwrap();
        close_and_send(&mut work);
        assert!(work.sync_error.is_none(), "{:?}", work.sync_error);
        unlock(&mut home, "home-password", UnlockSync::default()).unwrap();
        assert_eq!(rows(&home), vec!["house", "car"]);

        // Both edit while home is open: work can't send over home's newer data.
        home.conn.as_ref().unwrap().execute("INSERT INTO t VALUES ('bonds')", []).unwrap();
        send(&mut home).unwrap();
        fs::write(work.dir.join(DB_FILE), b"pretend work changed").unwrap();
        let s = sync::inspect(&work.sync, &work.dir.join(DB_FILE));
        assert!(s.conflict);

        // While open, home sees work's newer copy only through sync_now (needs the app); here,
        // a half-arrived copy is refused.
        fs::write(cloud.join(sync::SYNC_DB), b"half").unwrap();
        close_and_send(&mut home);
        assert_eq!(home.sync_error.as_deref(), Some("SYNC_WAITING"));
        assert_eq!(unlock(&mut home, "home-password", UnlockSync::default()).unwrap_err(), "SYNC_WAITING");
        unlock(&mut home, "home-password", UnlockSync { ignore_waiting: true, ..Default::default() }).unwrap();
        assert_eq!(rows(&home), vec!["house", "car", "bonds"]);
    }
}
