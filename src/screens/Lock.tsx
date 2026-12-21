import { useEffect, useState, type ReactNode } from "react";
import { backend, friendlyError, type SyncStatus, type UnlockSync, type SyncFolderInfo } from "../lib/db";
import { syncCode, syncLine, whenText, minutesText, type SyncCode } from "../lib/sync";
import { Icon } from "../components/Icon";

export default function LockScreen({ exists, isDesktop, onUnlocked }: { exists: boolean; isDesktop: boolean; onUnlocked: () => void }) {
  const [mode, setMode] = useState<"unlock" | "create" | "recover" | "showkey" | "join">(exists ? "unlock" : "create");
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
  // Sync between computers: what the sync folder holds, and the choices after a warning.
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [ask, setAsk] = useState<{ code: SyncCode; how: "pw" | "quick"; choice: UnlockSync } | null>(null);
  const refreshSync = () => backend().then((b) => b.syncStatus()).then(setSync).catch(() => {});
  useEffect(() => { if (isDesktop) refreshSync(); }, [isDesktop]);
  const open = (how: "pw" | "quick", choice: UnlockSync = {}) => run(async () => {
    const b = await backend();
    try {
      if (how === "quick") await b.quickUnlock(choice); else await b.unlock(pw, choice);
    } catch (e) {
      const code = syncCode(e);
      if (!code) throw e;
      setAsk({ code, how, choice });
      await refreshSync();
      return;
    }
    setAsk(null);
    onUnlocked();
  });
  const tryQuick = () => open("quick");
  const line = syncLine(sync);
  // Use the data from another computer's sync folder (a computer with no Ledgerly data yet).
  const [join, setJoin] = useState<SyncFolderInfo | null>(null);
  const pickJoin = () => run(async () => {
    const b = await backend();
    const p = await b.pickFolder();
    if (!p) return;
    const info = await b.syncInspect(p);
    if (!info.has_data) throw new Error(`There's no Ledgerly data in ${info.folder} yet. On your other computer, turn on sync first (Settings → Sync between computers).`);
    setJoin(info);
    setMode("join");
  });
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
            {line && !ask && <div className={"sync-line " + line.tone}><Icon name="refresh" size={14} /> {line.text}</div>}
            {ask && <SyncAsk code={ask.code} sync={sync} busy={busy} onChoose={(c) => open(ask.how, { ...ask.choice, ...c })} onRetry={() => open(ask.how, ask.choice)} onCancel={() => { setAsk(null); refreshSync(); }} />}
            {error && <div className="err">{error}</div>}
            <button className="btn" disabled={busy || !pw} onClick={() => open("pw")}>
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
            {isDesktop && <button type="button" className="btn ghost" disabled={busy} onClick={pickJoin}>Already use Ledgerly on another computer? Open its sync folder</button>}
          </>
        )}

        {mode === "join" && join && (
          <>
            <div style={{ fontSize: 14, lineHeight: 1.55, color: "#374151" }}>
              <b>{join.folder}</b> has Ledgerly data{join.saved_by ? <> from {join.saved_by}, saved {whenText(join.saved_at)}</> : null}. Type the password you use on that computer.
            </div>
            <div className="field"><label>Password</label><input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            {error && <div className="err">{error}</div>}
            <button className="btn" disabled={busy || !pw} onClick={() => run(async () => { await (await backend()).syncSetup(join.folder, "use", pw); onUnlocked(); })}>
              {busy ? "Bringing in your data…" : "Use this data on this computer"}
            </button>
            <button type="button" className="btn ghost" onClick={() => { setMode("create"); setError(""); }}>Back</button>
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

/** After a sync warning: explain it and offer the ways forward. */
function SyncAsk({ code, sync, busy, onChoose, onRetry, onCancel }: { code: SyncCode; sync: SyncStatus | null; busy: boolean; onChoose: (c: UnlockSync) => void; onRetry: () => void; onCancel: () => void }) {
  const other = sync?.other_open?.computer ?? (sync?.saved_by && !sync.saved_by_me ? sync.saved_by : "your other computer");
  const box = (title: string, body: ReactNode, buttons: ReactNode) => (
    <div className="sync-ask">
      <div style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 600 }}><Icon name="alert" size={16} color="#C2410C" /> {title}</div>
      <div style={{ fontSize: 13.5, lineHeight: 1.55 }}>{body}</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{buttons}</div>
    </div>
  );
  if (code === "SYNC_OPEN_ELSEWHERE")
    return box(`Ledgerly is open on ${other}`, <>It was active {minutesText(sync?.other_open?.minutes_ago ?? 0)}. Lock or close it there, wait until OneDrive shows it's up to date, then check again. If you open it here now, changes made there may be left out.</>, <>
      <button type="button" className="btn" disabled={busy} onClick={onRetry}>Check again</button>
      <button type="button" className="pill" disabled={busy} onClick={() => onChoose({ ignore_open: true })}>Open anyway</button>
      <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button></>);
  if (code === "SYNC_WAITING")
    return box("Your latest data is still on its way", <>OneDrive hasn't finished downloading what {other} saved{sync?.saved_at ? ` ${whenText(sync.saved_at)}` : ""}. Wait a moment and check again. Opening now shows this computer's older copy.</>, <>
      <button type="button" className="btn" disabled={busy} onClick={onRetry}>Check again</button>
      <button type="button" className="pill" disabled={busy} onClick={() => onChoose({ ignore_waiting: true })}>Open this computer's copy</button>
      <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button></>);
  if (code === "SYNC_CONFLICT")
    return box("Both computers changed your data", <>{other} saved changes {whenText(sync?.saved_at)}, and this computer has changes that weren't sent. Choose which to keep. The other copy is saved as a backup you can restore from Settings → Backups &amp; files.</>, <>
      <button type="button" className="btn" disabled={busy} onClick={() => onChoose({ keep: "theirs" })}>Use {other}'s data</button>
      <button type="button" className="pill" disabled={busy} onClick={() => onChoose({ keep: "mine" })}>Keep this computer's</button>
      <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button></>);
  return box("The sync folder can't be found", <>{sync?.folder ?? "The folder"} isn't there. Check that OneDrive is running and signed in, or that the drive is connected.</>, <>
    <button type="button" className="btn" disabled={busy} onClick={onRetry}>Check again</button>
    <button type="button" className="pill" disabled={busy} onClick={() => onChoose({ ignore_missing: true })}>Open without syncing</button>
    <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button></>);
}
