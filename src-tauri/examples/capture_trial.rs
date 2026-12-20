//! Development trial: serve the phone page on this machine's network address and write
//! what arrives to /tmp/capture-trial/. Usage: cargo run --example capture_trial <ip>
use ledgerly_lib::capture::{self, Target};
use std::sync::Arc;
fn main() {
    let ip = std::env::args().nth(1).unwrap().parse().unwrap();
    std::fs::create_dir_all("/tmp/capture-trial").unwrap();
    let sink: capture::Sink = Arc::new(|r| {
        println!("FILE asset={:?} kind={:?} base={:?} group={:?} seq={} name={}", r.target.asset_id, r.kind, r.base, r.group, r.seq, r.name);
        let p = format!("/tmp/capture-trial/{}-{}-{}", r.group.clone().unwrap_or_default(), r.seq, r.name);
        std::fs::write(&p, &r.bytes).map_err(|e| e.to_string())?;
        Ok(p)
    });
    let notify: capture::Notify = Arc::new(|e| println!("EVENT {}", serde_json::to_string(&e).unwrap()));
    let s = capture::start(ip, Target { asset_id: Some("A1".into()), label: "Sample Family Home".into() }, false, sink, notify).unwrap();
    *s.catalog.lock().unwrap() = std::env::var("CATALOG").unwrap_or_else(|_| r#"{"assets":[]}"#.into());
    println!("URL {}", s.url);
    loop { std::thread::sleep(std::time::Duration::from_secs(1)); if s.stopped() { break; } }
}
