//! "Add from iPhone": a small web page served on the home network only while the
//! QR code is on screen.
//!
//! - The QR holds http://<this computer>:<port>/c/<token>#k=<key>. The token picks the
//!   session; the key (after '#') never travels over the network. The phone encrypts
//!   every photo with it (NaCl secretbox) before sending, so the Wi-Fi only sees
//!   ciphertext. Page JavaScript does the encryption, so plain http is enough
//!   (Safari's WebCrypto needs https, but the bundled TweetNaCl does not).
//! - The page can only add files. To let one scan cover many assets, it learns the list of
//!   asset IDs and names (no values, numbers or notes), sealed with the same key.
//! - Each photo carries the asset it was taken for, so switching assets while photos are still
//!   sending can't put a photo on the wrong asset.
//! - Requests from outside private network ranges are refused.
//! - The session ends when Done is clicked, after 30 minutes without an upload, or
//!   when Ledgerly locks.

use crypto_secretbox::{
    aead::{Aead, KeyInit},
    Nonce, XSalsa20Poly1305,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::Read,
    net::{IpAddr, SocketAddr},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tiny_http::{Header, Method, Response, Server, StatusCode};

pub const IDLE_LIMIT: Duration = Duration::from_secs(30 * 60);
pub const MAX_CATALOG: usize = 4 * 1024 * 1024;
const MAX_UPLOAD: usize = 40 * 1024 * 1024;
const PAGE: &str = include_str!("../capture/page.html");
const NACL: &str = include_str!("../capture/nacl-fast.min.js");

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Target {
    pub asset_id: Option<String>, // None = Inbox
    pub label: String,
}

/// One file that arrived from the phone, already decrypted.
pub struct Received {
    pub target: Target,
    /// The label chosen on the phone ("Certificate"), if any.
    pub kind: Option<String>,
    /// Start of the file name chosen on the phone ("BANK-07-03-cert"), if any. Already cleaned.
    pub base: Option<String>,
    pub name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
    pub group: Option<String>,
    pub seq: u32,
    pub count: u32,
}

/// Where received files go. Returns the new attachment id, or Err("LOCKED") etc.
pub type Sink = Arc<dyn Fn(&Received) -> Result<String, String> + Send + Sync>;
/// Told about each stored file, and when a "combine into one PDF" group is complete.
pub type Notify = Arc<dyn Fn(Event) + Send + Sync>;

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    Received { id: String, asset_id: Option<String> },
    GroupDone { group: String, ids: Vec<String>, asset_id: Option<String>, kind: Option<String>, base: Option<String> },
    /// The phone picked another asset.
    Target { asset_id: Option<String>, label: String },
    Ended { reason: String },
}

#[derive(Deserialize)]
struct Meta {
    name: String,
    mime: String,
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    seq: u32,
    #[serde(default)]
    count: u32,
    /// The asset this photo was taken for: "" = Inbox, missing = the session's current target
    /// (older phone pages).
    #[serde(default)]
    asset: Option<String>,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    base: Option<String>,
}

#[derive(Deserialize)]
struct Pick {
    asset: String,
    label: String,
}

pub struct Session {
    pub token: String,
    key: [u8; 32],
    pub url: String,
    pub target: Mutex<Target>,
    pub keep_original: AtomicBool,
    last: Mutex<Instant>,
    pub received: Mutex<usize>,
    stop: AtomicBool,
    groups: Mutex<HashMap<String, Vec<(u32, String)>>>,
    /// Asset list for the phone (JSON made by the app), and a counter that changes whenever
    /// the computer points the session somewhere else.
    pub catalog: Mutex<String>,
    pub target_ver: std::sync::atomic::AtomicU64,
}

#[derive(Serialize)]
pub struct Status {
    pub active: bool,
    pub url: Option<String>,
    pub target: Option<Target>,
    pub received: usize,
    pub idle_seconds: u64,
}

impl Session {
    pub fn status(&self) -> Status {
        Status {
            active: !self.stop.load(Ordering::SeqCst),
            url: Some(self.url.clone()),
            target: Some(self.target.lock().unwrap().clone()),
            received: *self.received.lock().unwrap(),
            idle_seconds: self.last.lock().unwrap().elapsed().as_secs(),
        }
    }
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
    pub fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }
    /// The computer chose another asset ("Send iPhone photos here").
    pub fn set_target(&self, t: Target) {
        *self.target.lock().unwrap() = t;
        self.target_ver.fetch_add(1, Ordering::SeqCst);
    }
    fn touch(&self) {
        *self.last.lock().unwrap() = Instant::now();
    }
}

fn b64url(bytes: &[u8]) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Home / office network addresses only (and this computer itself).
pub fn is_local(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v.is_private() || v.is_link_local() || v.is_loopback(),
        IpAddr::V6(v) => {
            let s = v.segments()[0];
            v.is_loopback() || (s & 0xfe00) == 0xfc00 || (s & 0xffc0) == 0xfe80
                || v.to_ipv4_mapped().map(|x| x.is_private() || x.is_link_local() || x.is_loopback()).unwrap_or(false)
        }
    }
}

/// The computer's address on the home network.
pub fn lan_ip() -> Result<IpAddr, String> {
    let ip = local_ip_address::local_ip().map_err(|_| "This computer doesn't seem to be on a network. Connect to your home Wi-Fi first.".to_string())?;
    if !is_local(ip) || ip.is_loopback() {
        return Err("This computer isn't on a private home network, so the phone can't reach it safely.".into());
    }
    Ok(ip)
}

fn seal(key: &[u8; 32], plain: &[u8]) -> Vec<u8> {
    let cipher = XSalsa20Poly1305::new(key.into());
    let mut nonce = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let ct = cipher.encrypt(Nonce::from_slice(&nonce), plain).expect("encrypt");
    [nonce.to_vec(), ct].concat()
}

fn open(key: &[u8; 32], sealed: &[u8]) -> Result<Vec<u8>, String> {
    if sealed.len() < 24 + 16 {
        return Err("too short".into());
    }
    XSalsa20Poly1305::new(key.into())
        .decrypt(Nonce::from_slice(&sealed[..24]), &sealed[24..])
        .map_err(|_| "Couldn't read this photo (wrong or old code). Scan the new code.".to_string())
}

/// Start serving on `ip` (port picked by the system). Returns the session; the server
/// runs on its own thread until the session stops.
pub fn start(ip: IpAddr, target: Target, keep_original: bool, sink: Sink, notify: Notify) -> Result<Arc<Session>, String> {
    let server = Server::http(SocketAddr::new(ip, 0)).map_err(|e| format!("Couldn't open the connection for the phone: {e}"))?;
    let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("no port")?;
    let mut tok = [0u8; 16];
    let mut key = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut tok);
    rand::rngs::OsRng.fill_bytes(&mut key);
    let token = hex::encode(tok);
    let host = match ip {
        IpAddr::V6(v) => format!("[{v}]"),
        IpAddr::V4(v) => v.to_string(),
    };
    let url = format!("http://{host}:{port}/c/{token}#k={}", b64url(&key));
    let s = Arc::new(Session {
        token,
        key,
        url,
        target: Mutex::new(target),
        keep_original: AtomicBool::new(keep_original),
        last: Mutex::new(Instant::now()),
        received: Mutex::new(0),
        stop: AtomicBool::new(false),
        groups: Mutex::new(HashMap::new()),
        catalog: Mutex::new(r#"{"assets":[]}"#.into()),
        target_ver: std::sync::atomic::AtomicU64::new(1),
    });
    let sess = s.clone();
    std::thread::spawn(move || {
        let page = PAGE.replace("/*NACL*/", NACL);
        loop {
            if sess.stopped() {
                notify(Event::Ended { reason: "done".into() });
                break;
            }
            if sess.last.lock().unwrap().elapsed() > IDLE_LIMIT {
                sess.stop();
                notify(Event::Ended { reason: "idle".into() });
                break;
            }
            let req = match server.recv_timeout(Duration::from_millis(500)) {
                Ok(Some(r)) => r,
                Ok(None) => continue,
                Err(_) => break,
            };
            handle(&sess, req, &page, &sink, &notify);
        }
        // `server` drops here: the port closes.
    });
    Ok(s)
}

fn text(code: u16, body: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(body)
        .with_status_code(StatusCode(code))
        .with_header(Header::from_bytes("Content-Type", "text/plain; charset=utf-8").unwrap())
        .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap())
}

fn handle(sess: &Session, mut req: tiny_http::Request, page: &str, sink: &Sink, notify: &Notify) {
    let local = req.remote_addr().map(|a| is_local(a.ip())).unwrap_or(false);
    if !local {
        let _ = req.respond(text(403, "Only devices on the same home network can connect."));
        return;
    }
    let path = req.url().split('?').next().unwrap_or("").to_string();
    let prefix = format!("/c/{}", sess.token);
    let rest = match path.strip_prefix(&prefix) {
        Some(r) => r.to_string(),
        None => {
            let _ = req.respond(text(404, "Not found"));
            return;
        }
    };
    let method = req.method().clone();
    match (method, rest.as_str()) {
        (Method::Get, "") | (Method::Get, "/") => {
            sess.touch();
            let r = Response::from_string(page)
                .with_header(Header::from_bytes("Content-Type", "text/html; charset=utf-8").unwrap())
                .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap())
                .with_header(Header::from_bytes("Referrer-Policy", "no-referrer").unwrap())
                .with_header(Header::from_bytes("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'").unwrap());
            let _ = req.respond(r);
        }
        (Method::Get, "/t") => {
            let t = sess.target.lock().unwrap().clone();
            let body = serde_json::json!({ "label": t.label, "asset": t.asset_id.clone().unwrap_or_default(), "ver": sess.target_ver.load(Ordering::SeqCst), "keep": sess.keep_original.load(Ordering::SeqCst) }).to_string();
            let sealed = seal(&sess.key, body.as_bytes());
            let _ = req.respond(Response::from_data(sealed).with_header(Header::from_bytes("Cache-Control", "no-store").unwrap()));
        }
        (Method::Get, "/a") => {
            let body = sess.catalog.lock().unwrap().clone();
            let sealed = seal(&sess.key, body.as_bytes());
            let _ = req.respond(Response::from_data(sealed).with_header(Header::from_bytes("Cache-Control", "no-store").unwrap()));
        }
        (Method::Post, "/s") => {
            // The phone picked another asset.
            let mut body = Vec::new();
            let _ = req.as_reader().take(8192).read_to_end(&mut body);
            let pick = open(&sess.key, &body).ok().and_then(|p| serde_json::from_slice::<Pick>(&p).ok());
            match pick {
                Some(p) => {
                    let t = Target { asset_id: if p.asset.is_empty() { None } else { Some(p.asset.chars().take(64).collect()) }, label: p.label.chars().take(200).collect() };
                    sess.touch();
                    sess.set_target(t.clone());
                    notify(Event::Target { asset_id: t.asset_id, label: t.label });
                    let v = serde_json::json!({ "ver": sess.target_ver.load(Ordering::SeqCst) }).to_string();
                    let _ = req.respond(Response::from_data(seal(&sess.key, v.as_bytes())).with_header(Header::from_bytes("Cache-Control", "no-store").unwrap()));
                }
                None => {
                    let _ = req.respond(text(400, "bad request"));
                }
            }
        }
        (Method::Post, "/u") => {
            let mut body = Vec::new();
            let ok = req.as_reader().take(MAX_UPLOAD as u64 + 1).read_to_end(&mut body).is_ok();
            if !ok || body.len() > MAX_UPLOAD {
                let _ = req.respond(text(413, "This file is too large (40 MB at most)."));
                return;
            }
            match receive(sess, &body, sink) {
                Ok((id, rec)) => {
                    sess.touch();
                    *sess.received.lock().unwrap() += 1;
                    notify(Event::Received { id: id.clone(), asset_id: rec.target.asset_id.clone() });
                    if let Some(g) = rec.group.clone() {
                        let mut groups = sess.groups.lock().unwrap();
                        let list = groups.entry(g.clone()).or_default();
                        list.push((rec.seq, id));
                        if rec.count > 0 && list.len() as u32 >= rec.count {
                            let mut l = groups.remove(&g).unwrap();
                            l.sort_by_key(|x| x.0);
                            notify(Event::GroupDone { group: g, ids: l.into_iter().map(|x| x.1).collect(), asset_id: rec.target.asset_id.clone(), kind: rec.kind.clone(), base: rec.base.clone() });
                        }
                    }
                    let _ = req.respond(text(200, "ok"));
                }
                Err(e) if e == "LOCKED" => {
                    let _ = req.respond(text(423, "Ledgerly is locked on the computer."));
                }
                Err(e) => {
                    let _ = req.respond(text(400, &e));
                }
            }
        }
        _ => {
            let _ = req.respond(text(404, "Not found"));
        }
    }
}

/// Decrypt and unpack one upload: [u32 header length][header JSON][file bytes].
fn receive(sess: &Session, body: &[u8], sink: &Sink) -> Result<(String, Received), String> {
    let plain = open(&sess.key, body)?;
    if plain.len() < 4 {
        return Err("empty".into());
    }
    let hl = u32::from_be_bytes([plain[0], plain[1], plain[2], plain[3]]) as usize;
    if 4 + hl > plain.len() || hl > 4096 {
        return Err("bad upload".into());
    }
    let meta: Meta = serde_json::from_slice(&plain[4..4 + hl]).map_err(|_| "bad upload".to_string())?;
    let mime = meta.mime.to_lowercase();
    if !(mime.starts_with("image/") || mime == "application/pdf") {
        return Err("Only photos and PDFs can be added.".into());
    }
    let name: String = meta.name.chars().filter(|c| !c.is_control() && *c != '/' && *c != '\\').take(120).collect();
    let target = match meta.asset {
        Some(a) if a.is_empty() => Target { asset_id: None, label: "Inbox".into() },
        Some(a) => Target { asset_id: Some(a.chars().take(64).collect()), label: meta.label.unwrap_or_default().chars().take(200).collect() },
        None => sess.target.lock().unwrap().clone(),
    };
    let base = meta.base.map(|b| clean_base(&b)).filter(|b| !b.is_empty());
    let kind = meta.kind.map(|k| k.chars().filter(|c| !c.is_control()).take(60).collect::<String>()).filter(|k| !k.trim().is_empty());
    let rec = Received {
        target,
        kind,
        base,
        name: if name.trim().is_empty() { "iPhone photo.jpg".into() } else { name },
        mime,
        bytes: plain[4 + hl..].to_vec(),
        group: meta.group.filter(|g| g.len() <= 32),
        seq: meta.seq,
        count: meta.count.min(200),
    };
    let id = sink(&rec)?;
    Ok((id, rec))
}

/// Keep only what's safe in a file name on Mac and Windows: letters, digits, - and _.
pub fn clean_base(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(80).collect()
}

/// The number in "BASE-<n>.ext", or 0. Same rule as numberIn in src/lib/naming.ts.
pub fn number_in(name: &str, base: &str) -> u32 {
    let n = name.to_lowercase();
    let b = format!("{}-", base.to_lowercase());
    let Some(rest) = n.strip_prefix(&b) else { return 0 };
    let Some((num, ext)) = rest.split_once('.') else { return 0 };
    let ok = !num.is_empty() && num.len() <= 6 && num.bytes().all(|c| c.is_ascii_digit())
        && !ext.is_empty() && ext.len() <= 5 && ext.bytes().all(|c| c.is_ascii_alphanumeric());
    if ok { num.parse().unwrap_or(0) } else { 0 }
}

/// Next free name: BASE-1.ext, or one past the highest number already used.
pub fn next_name<'a>(base: &str, ext: &str, existing: impl IntoIterator<Item = &'a str>) -> String {
    let n = existing.into_iter().map(|x| number_in(x, base)).max().unwrap_or(0);
    format!("{base}-{}.{ext}", n + 1)
}

pub fn ext_for(mime: &str, name: &str) -> String {
    match mime {
        "application/pdf" => "pdf".into(),
        "image/jpeg" | "image/jpg" => "jpg".into(),
        "image/png" => "png".into(),
        "image/heic" | "image/heif" => "heic".into(),
        _ => name.rsplit_once('.').map(|x| x.1.to_lowercase()).filter(|e| !e.is_empty() && e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric())).unwrap_or_else(|| "bin".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[test]
    fn only_local_addresses() {
        assert!(is_local("192.168.1.20".parse().unwrap()));
        assert!(is_local("10.0.0.5".parse().unwrap()));
        assert!(is_local("172.20.1.1".parse().unwrap()));
        assert!(is_local("fe80::1".parse().unwrap()));
        assert!(!is_local("8.8.8.8".parse().unwrap()));
        assert!(!is_local("2001:4860::8888".parse().unwrap()));
    }

    #[test]
    fn names_follow_the_app() {
        let names = ["BANK-07-03-cert-1.jpg", "bank-07-03-cert-3.pdf", "BANK-07-03-cert-p2.jpg", "BANK-07-03-taxdec-9.jpg", "BANK-07-03-cert-x.jpg"];
        assert_eq!(next_name("BANK-07-03-cert", "jpg", names.iter().copied()), "BANK-07-03-cert-4.jpg");
        assert_eq!(next_name("HOUSE-01-title", "pdf", std::iter::empty()), "HOUSE-01-title-1.pdf");
        assert_eq!(clean_base("A/B\\..C d"), "ABCd");
        assert_eq!(ext_for("image/jpeg", "x.png"), "jpg");
        assert_eq!(ext_for("image/webp", "x.WEBP"), "webp");
    }

    #[test]
    fn upload_roundtrip_and_groups() {
        let got: Arc<Mutex<Vec<(String, usize)>>> = Arc::new(Mutex::new(Vec::new()));
        let g2 = got.clone();
        let sink: Sink = Arc::new(move |r: &Received| {
            g2.lock().unwrap().push((r.name.clone(), r.bytes.len()));
            Ok(format!("id{}", r.seq))
        });
        let events: Arc<Mutex<Vec<Event>>> = Arc::new(Mutex::new(Vec::new()));
        let e2 = events.clone();
        let notify: Notify = Arc::new(move |e| e2.lock().unwrap().push(e));
        let s = start(IpAddr::V4(Ipv4Addr::LOCALHOST), Target { asset_id: Some("A1".into()), label: "Condo".into() }, false, sink, notify).unwrap();
        let mk = |seq: u32| {
            let head = format!(r#"{{"name":"p{seq}.jpg","mime":"image/jpeg","group":"g1","seq":{seq},"count":2}}"#);
            let mut p = (head.len() as u32).to_be_bytes().to_vec();
            p.extend_from_slice(head.as_bytes());
            p.extend_from_slice(&[7u8; 1000]);
            seal(&s.key, &p)
        };
        let (_, a) = receive(&s, &mk(0), &(Arc::new(|_: &Received| Ok("x".into())) as Sink)).unwrap();
        assert_eq!(a.bytes.len(), 1000);
        assert!(receive(&s, &[1u8; 100], &(Arc::new(|_: &Received| Ok("x".into())) as Sink)).is_err());
        assert!(s.url.contains("#k="));
        // A photo that names its asset goes there even after the session moved on.
        s.set_target(Target { asset_id: Some("B2".into()), label: "Other".into() });
        let head = r#"{"name":"x.jpg","mime":"image/jpeg","asset":"A1","label":"Condo","kind":"Certificate","base":"BANK-07-03-cert/../"}"#;
        let mut p = (head.len() as u32).to_be_bytes().to_vec();
        p.extend_from_slice(head.as_bytes());
        p.extend_from_slice(&[1u8; 10]);
        let (_, r) = receive(&s, &seal(&s.key, &p), &(Arc::new(|_: &Received| Ok("x".into())) as Sink)).unwrap();
        assert_eq!(r.target.asset_id.as_deref(), Some("A1"));
        assert_eq!(r.base.as_deref(), Some("BANK-07-03-cert"));
        assert_eq!(r.kind.as_deref(), Some("Certificate"));
        // "" = Inbox; no asset field = the current target (older pages).
        let mk2 = |head: &str| { let mut p = (head.len() as u32).to_be_bytes().to_vec(); p.extend_from_slice(head.as_bytes()); p.push(0); seal(&s.key, &p) };
        let (_, r) = receive(&s, &mk2(r#"{"name":"x.jpg","mime":"image/jpeg","asset":""}"#), &(Arc::new(|_: &Received| Ok("x".into())) as Sink)).unwrap();
        assert_eq!(r.target.asset_id, None);
        let (_, r) = receive(&s, &mk2(r#"{"name":"x.jpg","mime":"image/jpeg"}"#), &(Arc::new(|_: &Received| Ok("x".into())) as Sink)).unwrap();
        assert_eq!(r.target.asset_id.as_deref(), Some("B2"));
        s.stop();
        drop(got);
        drop(events);
    }
}
