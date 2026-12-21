//! Sync between computers through a cloud folder (OneDrive, Google Drive, Dropbox…).
//!
//! The live database never sits in the cloud folder. Sync clients copy files while
//! they change and can split a database from its journal, which is how SQLite files
//! get damaged (https://sqlite.org/howtocorrupt.html). Instead:
//! - Ledgerly keeps working on its own copy on this computer, as before.
//! - When it locks or closes (and every few minutes while open), it *publishes* a
//!   finished, encrypted copy into the sync folder: photos first, then the data
//!   (written to a temporary name and renamed), then a small "manifest" that says
//!   who saved it, when, and the copy's fingerprint.
//! - When it unlocks, it compares the folder's copy with the one it last saw. If the
//!   other computer saved something newer, it brings that in (keeping a backup of
//!   its own first).
//! - A small "open" note in the folder says which computer has Ledgerly open, so the
//!   other one can warn.
//!
//! Nothing here can read the data: everything copied is already encrypted.

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::files::{self, FileKeys};

/// Inside the sync folder.
pub const SYNC_DB: &str = "ledgerly.db";
pub const SYNC_VAULT: &str = "vault.json";
pub const SYNC_FILES: &str = "files";
pub const MANIFEST: &str = "ledgerly-sync.json";
pub const OPEN_NOTE: &str = "ledgerly-open.json";
/// On this computer, beside the vault.
pub const LOCAL_STATE: &str = "sync-state.json";
/// An "open" note not refreshed for this long means Ledgerly wasn't closed properly there.
pub const OPEN_STALE_SECS: i64 = 10 * 60;

type R<T> = Result<T, String>;

fn e<E: std::fmt::Display>(x: E) -> String {
    x.to_string()
}

pub fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

fn age_secs(stamp: &str) -> Option<i64> {
    let t = chrono::DateTime::parse_from_rfc3339(stamp).ok()?;
    Some(chrono::Local::now().signed_duration_since(t).num_seconds())
}

pub fn fingerprint(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

/// Windows: COMPUTERNAME; elsewhere the `hostname` command.
pub fn computer_name() -> String {
    if let Ok(n) = std::env::var("COMPUTERNAME") {
        if !n.trim().is_empty() {
            return n.trim().to_string();
        }
    }
    std::process::Command::new("hostname")
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().trim_end_matches(".local").to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "another computer".into())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> R<()> {
    // ".tmp" files are not uploaded by OneDrive, so only the finished file is synced.
    let tmp = path.with_extension(format!("{}.tmp", path.extension().and_then(|x| x.to_str()).unwrap_or("x")));
    {
        use std::io::Write;
        let mut f = fs::File::create(&tmp).map_err(e)?;
        f.write_all(bytes).map_err(e)?;
        f.sync_all().map_err(e)?;
    }
    // A sync client can hold the old file for a moment while it uploads: try a few times.
    let mut last = None;
    for i in 0..6 {
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(x) => last = Some(x),
        }
        std::thread::sleep(std::time::Duration::from_millis(250 * (i + 1)));
    }
    let _ = fs::remove_file(&tmp);
    Err(format!("Couldn't save {} in the sync folder: {}", path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), last.map(|x| x.to_string()).unwrap_or_default()))
}

// ---------- state on this computer ----------

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct LocalState {
    /// The sync folder, or None when sync is off.
    pub folder: Option<String>,
    /// Random id for this computer (names can repeat).
    pub device_id: String,
    /// Fingerprint of the data as it was last brought in or sent out.
    pub base: Option<String>,
    pub last_sync_at: Option<String>,
}

impl LocalState {
    pub fn load(dir: &Path) -> LocalState {
        let mut s: LocalState = fs::read_to_string(dir.join(LOCAL_STATE)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        if s.device_id.is_empty() {
            let mut b = [0u8; 12];
            rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut b);
            s.device_id = hex::encode(b);
            let _ = s.save(dir);
        }
        s
    }
    pub fn save(&self, dir: &Path) -> R<()> {
        write_atomic(&dir.join(LOCAL_STATE), serde_json::to_string_pretty(self).map_err(e)?.as_bytes())
    }
    pub fn folder(&self) -> Option<PathBuf> {
        self.folder.as_ref().filter(|f| !f.is_empty()).map(PathBuf::from)
    }
}

// ---------- files in the sync folder ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Manifest {
    pub saved_by: String,
    pub device_id: String,
    pub saved_at: String,
    pub db_hash: String,
    pub db_size: u64,
    pub vault_hash: String,
    pub app_version: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct OpenNote {
    pub computer: String,
    pub device_id: String,
    pub opened_at: String,
    pub seen_at: String,
}

pub fn read_manifest(folder: &Path) -> Option<Manifest> {
    serde_json::from_slice(&fs::read(folder.join(MANIFEST)).ok()?).ok()
}

fn read_open(folder: &Path) -> Option<OpenNote> {
    serde_json::from_slice(&fs::read(folder.join(OPEN_NOTE)).ok()?).ok()
}

/// Has Ledgerly data been published to this folder?
pub fn has_data(folder: &Path) -> bool {
    folder.join(MANIFEST).exists() || folder.join(SYNC_DB).exists()
}

/// Ledgerly's folder inside what the person picked: the folder itself when it already
/// holds Ledgerly data or is called "Ledgerly", otherwise a "Ledgerly" folder inside it.
pub fn resolve_folder(picked: &Path) -> PathBuf {
    let named = picked.file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case("ledgerly")).unwrap_or(false);
    if has_data(picked) || named {
        picked.to_path_buf()
    } else {
        picked.join("Ledgerly")
    }
}

/// Copies a sync client made when the same file changed in two places, e.g.
/// OneDrive's "ledgerly-WORK-PC.db" or Google Drive's "ledgerly (1).db".
pub fn conflict_copies(folder: &Path) -> Vec<String> {
    let known = [SYNC_DB, SYNC_VAULT, MANIFEST, OPEN_NOTE, SYNC_FILES];
    let mut out: Vec<String> = fs::read_dir(folder)
        .map(|rd| {
            rd.flatten()
                .map(|d| d.file_name().to_string_lossy().to_string())
                .filter(|n| {
                    let l = n.to_lowercase();
                    !known.contains(&n.as_str())
                        && !l.ends_with(".tmp")
                        && (l.starts_with("ledgerly") || l.starts_with("vault"))
                        && (l.ends_with(".db") || l.ends_with(".json"))
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

// ---------- status ----------

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Remote {
    /// Nothing published yet.
    Empty,
    /// The folder holds what this computer last saw.
    Same,
    /// Another computer saved newer data.
    Newer,
    /// A copy is there but its parts don't match yet: the sync client is still downloading.
    Syncing,
}

#[derive(Serialize, Clone, Debug)]
pub struct OtherOpen {
    pub computer: String,
    pub seen_at: String,
    pub minutes_ago: i64,
    /// Not refreshed for a while: it probably wasn't closed properly.
    pub stale: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct SyncStatus {
    pub enabled: bool,
    pub folder: Option<String>,
    pub folder_found: bool,
    pub this_computer: String,
    pub remote: Remote,
    pub saved_by: Option<String>,
    pub saved_at: Option<String>,
    /// Saved by this computer.
    pub saved_by_me: bool,
    /// The Ledgerly version that saved the folder's copy.
    pub saved_with: Option<String>,
    /// This computer has changes that haven't been sent yet.
    pub local_changes: bool,
    /// Both computers changed the data since they last matched.
    pub conflict: bool,
    pub other_open: Option<OtherOpen>,
    pub conflict_copies: Vec<String>,
    pub last_sync_at: Option<String>,
    /// The last problem sending or bringing in (set by the app).
    pub error: Option<String>,
    /// sync_now replaced the data with the other computer's newer copy.
    pub reloaded: bool,
}

impl SyncStatus {
    pub fn off(st: &LocalState) -> SyncStatus {
        SyncStatus {
            enabled: false,
            folder: None,
            folder_found: false,
            this_computer: computer_name(),
            remote: Remote::Empty,
            saved_by: None,
            saved_at: None,
            saved_by_me: false,
            saved_with: None,
            local_changes: false,
            conflict: false,
            other_open: None,
            conflict_copies: vec![],
            last_sync_at: st.last_sync_at.clone(),
            error: None,
            reloaded: false,
        }
    }
}

pub fn local_hash(local_db: &Path) -> Option<String> {
    fs::read(local_db).ok().map(|b| fingerprint(&b))
}

/// What the sync folder holds compared with this computer's copy (`local_db`).
pub fn inspect(st: &LocalState, local_db: &Path) -> SyncStatus {
    let mut s = SyncStatus::off(st);
    let Some(folder) = st.folder() else { return s };
    s.enabled = true;
    s.folder = Some(folder.to_string_lossy().to_string());
    s.folder_found = folder.is_dir();
    if !s.folder_found {
        return s;
    }
    let local = local_hash(local_db);
    s.local_changes = match (&local, &st.base) {
        (Some(l), Some(b)) => l != b,
        (Some(_), None) => true,
        _ => false,
    };
    s.conflict_copies = conflict_copies(&folder);
    if let Some(o) = read_open(&folder) {
        if o.device_id != st.device_id {
            let age = age_secs(&o.seen_at).unwrap_or(i64::MAX / 2);
            s.other_open = Some(OtherOpen { computer: o.computer, seen_at: o.seen_at, minutes_ago: (age.max(0) + 59) / 60, stale: age > OPEN_STALE_SECS });
        }
    }
    let m = read_manifest(&folder);
    s.remote = match &m {
        None if !folder.join(SYNC_DB).exists() => Remote::Empty,
        None => Remote::Syncing,
        Some(m) => {
            let db = fs::read(folder.join(SYNC_DB)).ok().map(|b| fingerprint(&b));
            let vault = fs::read(folder.join(SYNC_VAULT)).ok().map(|b| fingerprint(&b));
            if db.as_deref() != Some(m.db_hash.as_str()) || vault.as_deref() != Some(m.vault_hash.as_str()) {
                Remote::Syncing
            } else if Some(&m.db_hash) == st.base.as_ref() || Some(&m.db_hash) == local.as_ref() {
                Remote::Same
            } else {
                Remote::Newer
            }
        }
    };
    if let Some(m) = m {
        s.saved_by_me = m.device_id == st.device_id;
        s.saved_by = Some(m.saved_by);
        s.saved_with = Some(m.app_version);
        s.saved_at = Some(m.saved_at);
    }
    s.conflict = s.remote == Remote::Newer && s.local_changes;
    s
}

// ---------- sending and bringing in ----------

/// Publish this computer's data. The caller holds the database idle (no open
/// transaction), so the file on disk is complete.
/// `names` = vault files the data refers to.
pub fn publish(st: &mut LocalState, local_dir: &Path, db_file: &str, vault_file: &str, keys: &FileKeys, names: &[String], app_version: &str) -> R<()> {
    let folder = st.folder().ok_or("Sync is off.")?;
    fs::create_dir_all(&folder).map_err(e)?;
    let db = fs::read(local_dir.join(db_file)).map_err(e)?;
    let vault = fs::read(local_dir.join(vault_file)).map_err(e)?;
    let (db_hash, vault_hash) = (fingerprint(&db), fingerprint(&vault));
    // Photos first, so data never arrives on the other computer before its photos.
    let (safe, _) = files::sync_to(&local_dir.join(files::FILES_DIR), &folder.join(SYNC_FILES), keys, names);
    if safe < names.len() {
        return Err(format!("{} photo or file{} could not be copied to the sync folder.", names.len() - safe, if names.len() - safe == 1 { "" } else { "s" }));
    }
    if fs::read(folder.join(SYNC_VAULT)).ok().map(|b| fingerprint(&b)) != Some(vault_hash.clone()) {
        write_atomic(&folder.join(SYNC_VAULT), &vault)?;
    }
    write_atomic(&folder.join(SYNC_DB), &db)?;
    let m = Manifest {
        saved_by: computer_name(),
        device_id: st.device_id.clone(),
        saved_at: now(),
        db_hash: db_hash.clone(),
        db_size: db.len() as u64,
        vault_hash,
        app_version: app_version.into(),
    };
    write_atomic(&folder.join(MANIFEST), serde_json::to_string_pretty(&m).map_err(e)?.as_bytes())?;
    st.base = Some(db_hash);
    st.last_sync_at = Some(now());
    st.save(local_dir)
}

/// The folder's data and vault file, checked against the manifest.
pub fn read_remote(folder: &Path) -> R<(Manifest, Vec<u8>, Vec<u8>)> {
    let m = read_manifest(folder).ok_or("SYNC_WAITING")?;
    let db = fs::read(folder.join(SYNC_DB)).map_err(|_| "SYNC_WAITING")?;
    let vault = fs::read(folder.join(SYNC_VAULT)).map_err(|_| "SYNC_WAITING")?;
    if fingerprint(&db) != m.db_hash || fingerprint(&vault) != m.vault_hash {
        return Err("SYNC_WAITING".into());
    }
    Ok((m, db, vault))
}

/// Copy photos the folder has and this computer doesn't (each is checked with `keys`).
/// Returns how many could not be brought in.
pub fn bring_in_files(folder: &Path, local_dir: &Path, keys: &FileKeys) -> usize {
    let (src, dst) = (folder.join(SYNC_FILES), local_dir.join(files::FILES_DIR));
    let mut failed = 0;
    for n in files::list(&src) {
        if files::blob_path(&dst, &n).map(|p| p.exists()).unwrap_or(true) {
            continue;
        }
        match files::read_sealed(&src, &n) {
            Ok(sealed) => {
                if files::put_sealed(&dst, keys, &n, &sealed).is_err() {
                    failed += 1;
                }
            }
            Err(_) => failed += 1,
        }
    }
    failed
}

// ---------- "open on this computer" note ----------

pub fn mark_open(st: &LocalState, opened_at: &str) {
    if let Some(folder) = st.folder().filter(|f| f.is_dir()) {
        let n = OpenNote { computer: computer_name(), device_id: st.device_id.clone(), opened_at: opened_at.into(), seen_at: now() };
        if let Ok(j) = serde_json::to_string_pretty(&n) {
            let _ = write_atomic(&folder.join(OPEN_NOTE), j.as_bytes());
        }
    }
}

/// Remove the note if it is this computer's.
pub fn mark_closed(st: &LocalState) {
    if let Some(folder) = st.folder() {
        if read_open(&folder).map(|o| o.device_id == st.device_id).unwrap_or(false) {
            let _ = fs::remove_file(folder.join(OPEN_NOTE));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ledgerly-sync-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn pc(tag: &str, cloud: &Path, db: &[u8]) -> (PathBuf, LocalState) {
        let d = tmp(tag);
        fs::write(d.join("ledgerly.db"), db).unwrap();
        fs::write(d.join("vault.json"), b"{\"wrapped\":1}").unwrap();
        let mut st = LocalState::load(&d);
        st.folder = Some(cloud.to_string_lossy().to_string());
        (d, st)
    }

    #[test]
    fn home_and_work_take_turns() {
        let cloud = tmp("cloud");
        let k = FileKeys::from_master(&[9u8; 32]);
        let (home, mut hs) = pc("home", &cloud, b"v1");
        let photo = files::store(&home.join(files::FILES_DIR), &k, b"title scan").unwrap();
        assert_eq!(inspect(&hs, &home.join("ledgerly.db")).remote, Remote::Empty);
        publish(&mut hs, &home, "ledgerly.db", "vault.json", &k, &[photo.clone()], "t").unwrap();
        assert_eq!(inspect(&hs, &home.join("ledgerly.db")).remote, Remote::Same);

        // Work PC joins: newer data waiting, nothing changed locally yet (base None counts as change).
        let (work, mut ws) = pc("work", &cloud, b"old work data");
        let s = inspect(&ws, &work.join("ledgerly.db"));
        assert_eq!(s.remote, Remote::Newer);
        assert!(s.conflict, "unknown base counts as local changes");
        let (m, db, _vault) = read_remote(&cloud).unwrap();
        fs::write(work.join("ledgerly.db"), &db).unwrap();
        assert_eq!(bring_in_files(&cloud, &work, &k), 0);
        assert!(files::load(&work.join(files::FILES_DIR), &k, &photo).is_ok());
        ws.base = Some(m.db_hash);
        let s = inspect(&ws, &work.join("ledgerly.db"));
        assert_eq!((s.remote.clone(), s.local_changes, s.conflict), (Remote::Same, false, false));

        // Work edits and publishes; home sees newer, no conflict.
        fs::write(work.join("ledgerly.db"), b"v2 from work").unwrap();
        assert!(inspect(&ws, &work.join("ledgerly.db")).local_changes);
        publish(&mut ws, &work, "ledgerly.db", "vault.json", &k, &[photo.clone()], "t").unwrap();
        let s = inspect(&hs, &home.join("ledgerly.db"));
        assert_eq!((s.remote.clone(), s.conflict), (Remote::Newer, false));
        assert_eq!(s.saved_by_me, false);

        // Both edited: conflict.
        fs::write(home.join("ledgerly.db"), b"v2 from home").unwrap();
        assert!(inspect(&hs, &home.join("ledgerly.db")).conflict);
    }

    #[test]
    fn half_synced_copy_is_not_used() {
        let cloud = tmp("half");
        let k = FileKeys::from_master(&[1u8; 32]);
        let (home, mut hs) = pc("half-home", &cloud, b"v1");
        publish(&mut hs, &home, "ledgerly.db", "vault.json", &k, &[], "t").unwrap();
        // The manifest arrived but the data is still the previous version.
        fs::write(cloud.join(SYNC_DB), b"older").unwrap();
        let (work, ws) = pc("half-work", &cloud, b"x");
        assert_eq!(inspect(&ws, &work.join("ledgerly.db")).remote, Remote::Syncing);
        assert_eq!(read_remote(&cloud).unwrap_err(), "SYNC_WAITING");
    }

    #[test]
    fn open_note_and_conflict_copies() {
        let cloud = tmp("note");
        let (home, hs) = pc("note-home", &cloud, b"v1");
        let (work, ws) = pc("note-work", &cloud, b"v1");
        mark_open(&hs, &now());
        let s = inspect(&ws, &work.join("ledgerly.db"));
        let o = s.other_open.expect("home is open");
        assert!(!o.stale);
        assert!(inspect(&hs, &home.join("ledgerly.db")).other_open.is_none(), "own note is ignored");
        mark_closed(&ws); // not work's note: stays
        assert!(cloud.join(OPEN_NOTE).exists());
        mark_closed(&hs);
        assert!(!cloud.join(OPEN_NOTE).exists());
        fs::write(cloud.join("ledgerly-WORK-PC.db"), b"x").unwrap();
        fs::write(cloud.join("ledgerly.db.tmp"), b"x").unwrap();
        assert_eq!(conflict_copies(&cloud), vec!["ledgerly-WORK-PC.db".to_string()]);
    }

    #[test]
    fn folder_choice() {
        let root = tmp("pick");
        assert_eq!(resolve_folder(&root), root.join("Ledgerly"));
        let named = root.join("ledgerly");
        assert_eq!(resolve_folder(&named), named);
        fs::write(root.join(MANIFEST), b"{}").unwrap();
        assert_eq!(resolve_folder(&root), root);
    }
}
