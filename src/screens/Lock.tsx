import { useEffect, useState } from "react";
import { backend, friendlyError } from "../lib/db";
import { Icon } from "../components/Icon";

export default function LockScreen({ exists, isDesktop, onUnlocked }: { exists: boolean; isDesktop: boolean; onUnlocked: () => void }) {
  const [mode, setMode] = useState<"unlock" | "create" | "recover" | "showkey">(exists ? "unlock" : "create");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [rk, setRk] = useState("");
  const [key, setKey] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (fn: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  const strong = pw.length >= 8;
  // Touch ID / Windows Hello, when it was turned on before Ledgerly locked itself.
  const [quick, setQuick] = useState<{ kind: string } | null>(null);
  const tryQuick = () => run(async () => { await (await backend()).quickUnlock(); onUnlocked(); });
  useEffect(() => {
    if (!exists || !isDesktop) return;
    backend().then((b) => b.quickStatus()).then((s) => {
      // No automatic prompt: the lock screen often appears while you're away.
      if (s.armed && s.available) setQuick({ kind: s.kind || "Touch ID" });
    }).catch(() => {});
  }, [exists, isDesktop]);

  return (
    <div className="lock">
      <form className="panel" onSubmit={(e) => e.preventDefault()}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div className="logo" style={{ width: 44, height: 44, borderRadius: 12 }}><Icon name="trend" size={24} color="#fff" stroke={2.2} /></div>
          <div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>Ledgerly</div>
            <div className="mut" style={{ fontSize: 13 }}>Your assets, private and offline</div>
          </div>
        </div>

        {mode === "unlock" && (
          <>
            <div className="field">
              <label>Password</label>
              <input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Enter your password" />
            </div>
            {error && <div className="err">{error}</div>}
            <button className="btn" disabled={busy || !pw} onClick={() => run(async () => { await (await backend()).unlock(pw); onUnlocked(); })}>
              <Icon name="lock" size={16} color="#fff" /> {busy ? "Unlocking…" : "Unlock"}
            </button>
            {quick && <button type="button" className="btn" style={{ background: "#111827" }} disabled={busy} onClick={tryQuick}><Icon name="key" size={15} /> Unlock with {quick.kind}</button>}
            <button type="button" className="btn ghost" onClick={() => { setMode("recover"); setError(""); }}>Forgot password? Use your recovery key</button>
          </>
        )}

        {mode === "create" && (
          <>
            <div style={{ fontSize: 14, lineHeight: 1.55, color: "#374151" }}>
              Choose a password. It encrypts everything Ledgerly stores on this computer, so nobody can read your data without it.
            </div>
            <div className="field"><label>Password</label><input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="At least 8 characters" /></div>
            <div className="field"><label>Repeat password</label><input className="input" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
            {pw && !strong && <div className="mut" style={{ fontSize: 12.5 }}>Use at least 8 characters. A short sentence is easy to remember and hard to guess.</div>}
            {error && <div className="err">{error}</div>}
            <button className="btn" disabled={busy || !strong || pw !== pw2} onClick={() => run(async () => { setKey(await (await backend()).create(pw)); setMode("showkey"); })}>
              {busy ? "Creating your vault…" : "Create my vault"}
            </button>
            {!isDesktop && <div className="mut" style={{ fontSize: 12 }}>Browser preview: data stays in memory and is lost when you close this tab.</div>}
          </>
        )}

        {mode === "showkey" && (
          <>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}><Icon name="key" size={22} color="#C2410C" /><h3 style={{ fontSize: 17 }}>Save your recovery key</h3></div>
            <div style={{ fontSize: 13.5, lineHeight: 1.55, color: "#374151" }}>
              If you forget your password, this key is the only way back in. Nobody else, including Ledgerly, can reset it. Write it down or print it and keep it somewhere safe, away from this computer.
            </div>
            <div className="reckey">{key}</div>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
              <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have written down my recovery key
            </label>
            <button className="btn" disabled={!saved} onClick={onUnlocked}>Continue</button>
          </>
        )}

        {mode === "recover" && (
          <>
            <div style={{ fontSize: 13.5, lineHeight: 1.55, color: "#374151" }}>Type the recovery key you saved when you set up Ledgerly, then choose a new password.</div>
            <div className="field"><label>Recovery key</label><input className="input" autoFocus value={rk} onChange={(e) => setRk(e.target.value)} placeholder="XXXX-XXXX-XXXX-…" /></div>
            <div className="field"><label>New password</label><input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            <div className="field"><label>Repeat new password</label><input className="input" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
            {error && <div className="err">{error}</div>}
            <button className="btn" disabled={busy || !rk || !strong || pw !== pw2} onClick={() => run(async () => { await (await backend()).recover(rk, pw); onUnlocked(); })}>
              {busy ? "Checking…" : "Reset password and unlock"}
            </button>
            <button type="button" className="btn ghost" onClick={() => setMode("unlock")}>Back</button>
          </>
        )}
        <div className="mut" style={{ fontSize: 11.5, display: "flex", gap: 6, alignItems: "center", justifyContent: "center" }}>
          <Icon name="shield" size={13} /> Encrypted on this device. Nothing is sent to the internet.
        </div>
      </form>
    </div>
  );
}
