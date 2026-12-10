//! The photo vault: attachments live as individually encrypted files beside the
//! database, in `files/ab/abcdef…`.
//!
//! - Each file is encrypted with XChaCha20-Poly1305 using a key derived from the
//!   vault's master key (so a password change does not touch them).
//! - Its name is a keyed BLAKE3 fingerprint of the content: the same photo added
//!   twice is stored once, and the name reveals nothing without the key.
//! - Files are written once and never changed. Writing goes to a temp file and is
//!   read back and checked before it counts as stored.

use chacha20poly1305::{
    aead::{Aead, KeyInit, OsRng, Payload},
    XChaCha20Poly1305, XNonce,
};
use rand::RngCore;
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub const FILES_DIR: &str = "files";
pub const FOLDER_FILES_DIR: &str = "Ledgerly-files";
const MAGIC: &[u8; 4] = b"LGF1";

#[derive(Clone)]
pub struct FileKeys {
    enc: [u8; 32],
    name: [u8; 32],
}

impl FileKeys {
    pub fn from_master(master: &[u8; 32]) -> Self {
        Self {
            enc: blake3::derive_key("Ledgerly 2026-12 vault file encryption", master),
            name: blake3::derive_key("Ledgerly 2026-12 vault file names", master),
        }
    }

    pub fn name_for(&self, plain: &[u8]) -> String {
        blake3::keyed_hash(&self.name, plain).to_hex().to_string()
    }

    fn seal(&self, name: &str, plain: &[u8]) -> Result<Vec<u8>, String> {
        let cipher = XChaCha20Poly1305::new((&self.enc).into());
        let mut nonce = [0u8; 24];
        OsRng.fill_bytes(&mut nonce);
        let ct = cipher
            .encrypt(XNonce::from_slice(&nonce), Payload { msg: plain, aad: name.as_bytes() })
            .map_err(|_| "encryption failed".to_string())?;
        let mut out = Vec::with_capacity(4 + 24 + ct.len());
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    /// Decrypts and checks the fingerprint, so a damaged or swapped file is caught.
    pub fn open(&self, name: &str, sealed: &[u8]) -> Result<Vec<u8>, String> {
        if sealed.len() < 28 || &sealed[..4] != MAGIC {
            return Err(format!("file {} is damaged", short(name)));
        }
        let cipher = XChaCha20Poly1305::new((&self.enc).into());
        let plain = cipher
            .decrypt(XNonce::from_slice(&sealed[4..28]), Payload { msg: &sealed[28..], aad: name.as_bytes() })
            .map_err(|_| format!("file {} is damaged or from another vault", short(name)))?;
        if self.name_for(&plain) != name {
            return Err(format!("file {} does not match its fingerprint", short(name)));
        }
        Ok(plain)
    }
}

fn short(name: &str) -> &str {
    &name[..name.len().min(8)]
}

pub fn valid_name(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub fn blob_path(root: &Path, name: &str) -> Result<PathBuf, String> {
    if !valid_name(name) {
        return Err("bad file name".into());
    }
    Ok(root.join(&name[..2]).join(name))
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("part");
    {
        let mut f = fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Store content; returns its name. Already stored (and readable) = nothing written.
pub fn store(root: &Path, keys: &FileKeys, plain: &[u8]) -> Result<String, String> {
    let name = keys.name_for(plain);
    let p = blob_path(root, &name)?;
    if p.exists() && check(root, keys, &name).is_ok() {
        return Ok(name);
    }
    write_new(&p, &keys.seal(&name, plain)?)?;
    check(root, keys, &name)?; // read back before it counts
    Ok(name)
}

pub fn load(root: &Path, keys: &FileKeys, name: &str) -> Result<Vec<u8>, String> {
    let p = blob_path(root, name)?;
    let sealed = fs::read(&p).map_err(|_| format!("file {} is missing", short(name)))?;
    keys.open(name, &sealed)
}

pub fn check(root: &Path, keys: &FileKeys, name: &str) -> Result<(), String> {
    load(root, keys, name).map(|_| ())
}

/// Encrypted bytes as stored (for backups: copied as they are).
pub fn read_sealed(root: &Path, name: &str) -> Result<Vec<u8>, String> {
    fs::read(blob_path(root, name)?).map_err(|_| format!("file {} is missing", short(name)))
}

/// Put already-encrypted bytes in place (restore / folder copy) after checking them.
pub fn put_sealed(root: &Path, keys: &FileKeys, name: &str, sealed: &[u8]) -> Result<(), String> {
    keys.open(name, sealed)?;
    let p = blob_path(root, name)?;
    if p.exists() && check(root, keys, name).is_ok() {
        return Ok(());
    }
    write_new(&p, sealed)
}

/// Every stored name under `root`.
pub fn list(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(rd) = fs::read_dir(root) {
        for d in rd.flatten() {
            if !d.path().is_dir() {
                continue;
            }
            if let Ok(inner) = fs::read_dir(d.path()) {
                for f in inner.flatten() {
                    let n = f.file_name().to_string_lossy().to_string();
                    if valid_name(&n) {
                        out.push(n);
                    }
                }
            }
        }
    }
    out
}

/// Copy the files a folder backup is missing. Returns (safe, copied): how many of
/// `names` are now in the folder and readable, and how many were copied this time.
pub fn sync_to(src: &Path, dest: &Path, keys: &FileKeys, names: &[String]) -> (usize, usize) {
    let mut safe = 0;
    let mut copied = 0;
    for n in names {
        let Ok(dp) = blob_path(dest, n) else { continue };
        let ok_there = dp.exists() && fs::metadata(&dp).map(|m| m.len() > 28).unwrap_or(false);
        if ok_there {
            safe += 1;
            continue;
        }
        if let Ok(sealed) = read_sealed(src, n) {
            if keys.open(n, &sealed).is_ok() && write_new(&dp, &sealed).is_ok() && check(dest, keys, n).is_ok() {
                safe += 1;
                copied += 1;
            }
        }
    }
    (safe, copied)
}

/// Remove stored files that no attachment row (including the trash) refers to.
pub fn collect_garbage(root: &Path, referenced: &HashSet<String>) -> usize {
    let mut removed = 0;
    for n in list(root) {
        if !referenced.contains(&n) {
            if let Ok(p) = blob_path(root, &n) {
                if fs::remove_file(p).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ledgerly-files-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn store_dedups_encrypts_and_verifies() {
        let root = tmp("a");
        let k = FileKeys::from_master(&[3u8; 32]);
        let a = store(&root, &k, b"tax declaration scan").unwrap();
        let b = store(&root, &k, b"tax declaration scan").unwrap();
        assert_eq!(a, b);
        assert_eq!(list(&root).len(), 1);
        let raw = fs::read(blob_path(&root, &a).unwrap()).unwrap();
        assert!(!raw.windows(8).any(|w| w == b"tax decl"), "plaintext on disk");
        assert_eq!(load(&root, &k, &a).unwrap(), b"tax declaration scan");
        // another vault's key can't read it
        assert!(load(&root, &FileKeys::from_master(&[4u8; 32]), &a).is_err());
        // a damaged file is caught
        let mut bad = raw.clone();
        let last = bad.len() - 1;
        bad[last] ^= 1;
        fs::write(blob_path(&root, &a).unwrap(), &bad).unwrap();
        assert!(load(&root, &k, &a).is_err());
    }

    #[test]
    fn folder_sync_copies_only_missing_and_gc() {
        let (src, dst) = (tmp("s"), tmp("d"));
        let k = FileKeys::from_master(&[5u8; 32]);
        let names: Vec<String> = (0..3).map(|i| store(&src, &k, format!("photo {i}").as_bytes()).unwrap()).collect();
        assert_eq!(sync_to(&src, &dst, &k, &names), (3, 3));
        assert_eq!(sync_to(&src, &dst, &k, &names), (3, 0));
        let keep: HashSet<String> = names[..2].iter().cloned().collect();
        assert_eq!(collect_garbage(&src, &keep), 1);
        assert!(blob_path(&src, "../x").is_err());
    }
}
