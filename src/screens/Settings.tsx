import { useEffect, useState } from "react";
import { useApp } from "../lib/store";
import { Icon } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, formatTyping } from "../components/ui";
import { backend, friendlyError, type BackupResult, type FilesStatus, type SyncStatus, type SyncFolderInfo } from "../lib/db";
import { syncLine, whenText, newerApp } from "../lib/sync";
import { saveSetting, saveBatch, rateUpsert, ensureSchema } from "../lib/repo";
import { CURRENCIES } from "../lib/currencies";
import { fmtDate, fileSize, today } from "../lib/format";
import { exportWorkbook } from "../lib/excel";
import { saveBytes } from "../lib/files";
import ImportDialog from "./ImportDialog";
import RenameFiles from "./RenameFiles";
import { Categories } from "./SettingsCategories";
import { Owners } from "./SettingsOwners";
import { Confirm } from "../components/Menu";
import type { AttachmentMeta } from "../lib/types";

const TABS = [
  ["categories", "Categories & types", "grid"],
  ["owners", "Owners", "user"],
  ["currencies", "Currencies & rates", "coin"],
  ["security", "Password & lock", "lock"],
  ["backups", "Backups & files", "folder"],
  ["sync", "Sync between computers", "refresh"],
  ["data", "Import & export", "upload"],
  ["prefs", "Preferences", "cog"],
] as const;

export default function Settings({ initialTab }: { initialTab?: string }) {
  const [tab, setTab] = useState<string>(initialTab ?? "categories");
  return (
    <>
      <div className="top"><div><h1>Settings</h1><div className="sub">Everything here is stored inside your encrypted vault.</div></div></div>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="card" style={{ width: 230, flex: "none", padding: 8 }}>
          {TABS.map(([id, label, icon]) => (
            <button key={id} className="nav" style={{ color: tab === id ? "#111827" : "#4B5563", background: tab === id ? "#F3F4F6" : undefined }} onClick={() => setTab(id)}>
              <Icon name={icon} size={17} />{label}
            </button>
          ))}
        </div>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 20 }}>
          {tab === "categories" && <Categories />}
          {tab === "owners" && <Owners />}
          {tab === "currencies" && <Currencies />}
          {tab === "security" && <Security />}
          {tab === "backups" && <Backups />}
          {tab === "sync" && <SyncTab />}
          {tab === "data" && <DataTab />}
          {tab === "prefs" && <Prefs />}
        </div>
      </div>
    </>
  );
}

function Currencies() {
  const { data, reload, toast } = useApp();
  const base = data.settings.base_currency;
  const used = [...new Set(data.assets.map((a) => a.currency).filter((c) => c !== base))];
  const [fallback, setFallback] = useState<Record<string, string>>(Object.fromEntries(Object.entries(data.settings.fallback_rates).map(([k, v]) => [k, formatTyping(String(v))])));
  const [add, setAdd] = useState({ date: today(), currency: used[0] ?? "USD", rate: "" });
  const [delRate, setDelRate] = useState<{ date: string; currency: string; rate: number } | null>(null);
  const allRates = Object.values(data.rates).flat().sort((a, b) => b.date.localeCompare(a.date) || a.currency.localeCompare(b.currency));
  return (
    <>
      <div className="card">
        <h3>Home currency</h3>
        <div className="mut" style={{ marginTop: 6, fontSize: 13.5 }}>Totals are shown in <b>{base}</b> ({CURRENCIES.find((c) => c.code === base)?.name}). Each asset keeps its own currency, and any currency can be picked when you add an asset.</div>
        <div style={{ marginTop: 12, fontSize: 13 }}>Currencies you hold: {[base, ...used].join(", ")}</div>
      </div>
      <div className="card">
        <h3>Online rate lookup</h3>
        <div style={{ display: "flex", gap: 14, alignItems: "flex-start", marginTop: 10 }}>
          <input type="checkbox" style={{ marginTop: 4 }} checked={data.settings.fetch_rates} onChange={async (e) => { await saveSetting("fetch_rates", e.target.checked); await reload(); }} />
          <div style={{ fontSize: 13.5, lineHeight: 1.6 }}>
            Allow the <b>Fetch</b> button on Update values to look up an exchange rate from <b>frankfurter.dev</b> (central bank reference rates).
            <div className="mut" style={{ fontSize: 12.5 }}>Only the date and the currency codes are sent, for example "USD to PHP on 2026-09-30". None of your assets or amounts leave this computer. Off by default. With this and online prices both off, Ledgerly makes no internet connections at all.</div>
          </div>
        </div>
      </div>
      <div className="card">
        <h3>Online stock and crypto prices</h3>
        <div style={{ display: "flex", gap: 14, alignItems: "flex-start", marginTop: 10 }}>
          <input type="checkbox" style={{ marginTop: 4 }} checked={!!data.settings.fetch_prices} onChange={async (e) => { await saveSetting("fetch_prices", e.target.checked); await reload(); }} />
          <div style={{ fontSize: 13.5, lineHeight: 1.6 }}>
            Allow the <b>Get prices</b> button on Update values to look up the closing price of each stock, ETF and coin that has a ticker and a quantity in its details. Stocks and ETFs come from <b>Yahoo Finance</b> (PSE tickers like JFC become JFC.PS; US tickers stay as they are). BTC, ETH and other coins come from <b>Coinbase</b>.
            <div className="mut" style={{ fontSize: 12.5 }}>Only the ticker and the date are sent, for example "JFC.PS on 2026-12-16". Your quantities, amounts and account details stay on this computer. Off by default. Yahoo's price data isn't an official, documented service, so it may change or stop working.</div>
          </div>
        </div>
      </div>
      <div className="card">
        <h3>Fallback rates</h3>
        <div className="mut" style={{ fontSize: 13, marginTop: 4 }}>Used only when no rate has been entered on or before a date.</div>
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 12 }}>
          {[...new Set([...used, ...Object.keys(fallback)])].map((c) => (
            <div key={c} className="field" style={{ width: 170 }}><label>1 {c} =</label><MoneyInput className="input sm" currency={base} value={fallback[c] ?? ""} onChange={(v) => setFallback({ ...fallback, [c]: v })} /></div>
          ))}
        </div>
        <button className="pill" style={{ marginTop: 12 }} onClick={async () => {
          const out: Record<string, number> = {};
          for (const [k, v] of Object.entries(fallback)) { const n = parseMoney(v); if (n) out[k] = n; }
          await saveSetting("fallback_rates", out); await reload(); toast("Fallback rates saved");
        }}>Save fallback rates</button>
      </div>
      <div className="card" style={{ padding: 0 }}>
        <div style={{ padding: "16px 20px", display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
          <h3 style={{ flex: 1 }}>Rate history</h3>
          <input className="input sm" type="date" style={{ width: 150 }} value={add.date} onChange={(e) => setAdd({ ...add, date: e.target.value })} />
          <select className="input sm" style={{ width: 110 }} value={add.currency} onChange={(e) => setAdd({ ...add, currency: e.target.value })}>
            {CURRENCIES.filter((c) => c.code !== base).map((c) => <option key={c.code}>{c.code}</option>)}
          </select>
          <div style={{ width: 140 }}><MoneyInput className="input sm" currency={base} value={add.rate} onChange={(v) => setAdd({ ...add, rate: v })} placeholder="rate" /></div>
          <button className="pill" disabled={!parseMoney(add.rate)} onClick={async () => { await saveBatch([rateUpsert(add.date, add.currency, parseMoney(add.rate)!)]); await reload(); setAdd({ ...add, rate: "" }); toast("Rate saved"); }}>Add rate</button>
        </div>
        <div style={{ maxHeight: 360, overflow: "auto" }}>
          <table className="tbl">
            <thead><tr><th>Date</th><th>Currency</th><th className="num">1 unit in {base}</th><th /></tr></thead>
            <tbody>{allRates.map((r) => (
              <tr key={r.date + r.currency}><td>{fmtDate(r.date)}</td><td>{r.currency}</td><td className="num">{r.rate}</td>
                <td className="num"><button className="mut" title="Delete" onClick={() => setDelRate(r)}><Icon name="trash" size={14} /></button></td></tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      {delRate && (
        <Confirm title={`Delete the ${delRate.currency} rate for ${fmtDate(delRate.date)}?`} onKeep={() => setDelRate(null)}
          onDelete={async () => { await saveBatch([{ sql: "DELETE FROM rates WHERE date=? AND currency=?", params: [delRate.date, delRate.currency] }]); await reload(); setDelRate(null); toast("Rate deleted"); }}>
          1 {delRate.currency} = {delRate.rate} {base} on {fmtDate(delRate.date)}. Values in {delRate.currency} on that date will use the rate before it, or the fallback rate.
        </Confirm>
      )}
    </>
  );
}

function Security() {
  const { data, reload, toast, isDesktop } = useApp();
  const [o, setO] = useState(""), [n1, setN1] = useState(""), [n2, setN2] = useState("");
  const [err, setErr] = useState("");
  const [rkPw, setRkPw] = useState("");
  const [rk, setRk] = useState("");
  return (
    <>
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h3>Change password</h3>
        <div className="form-grid">
          <div className="field" style={{ gridColumn: "1 / -1" }}><label>Current password</label><input className="input" type="password" value={o} onChange={(e) => setO(e.target.value)} /></div>
          <div className="field"><label>New password</label><input className="input" type="password" value={n1} onChange={(e) => setN1(e.target.value)} /></div>
          <div className="field"><label>Repeat new password</label><input className="input" type="password" value={n2} onChange={(e) => setN2(e.target.value)} /></div>
        </div>
        {err && <div className="err">{err}</div>}
        <button className="btn" style={{ alignSelf: "flex-start" }} disabled={!o || n1.length < 8 || n1 !== n2} onClick={async () => {
          setErr("");
          try {
            await (await backend()).changePassword(o, n1); setO(""); setN1(""); setN2("");
            const made = await afterSecretChange(data.settings.backup_folder);
            await reload();
            toast(made ? "Password changed and a fresh backup made. Your recovery key still works." : "Password changed. Your recovery key still works.");
          } catch (e) { setErr(friendlyError(e)); }
        }}>Change password</button>
        <div className="mut" style={{ fontSize: 12.5 }}>A fresh backup is made right after the change. Older backups still open with the password that was in use when they were made, and are marked in Backups.</div>
      </div>
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h3>Recovery key</h3>
        <div className="mut" style={{ fontSize: 13 }}>Lost your recovery key? Make a new one. The old key stops working.</div>
        {!rk ? (
          <div style={{ display: "flex", gap: 8 }}>
            <input className="input" type="password" placeholder="Your password" value={rkPw} onChange={(e) => setRkPw(e.target.value)} style={{ maxWidth: 280 }} />
            <button className="pill" disabled={!rkPw} onClick={async () => { try { setRk(await (await backend()).newRecoveryKey(rkPw)); setRkPw(""); await afterSecretChange(data.settings.backup_folder); await reload(); } catch (e) { toast(friendlyError(e), "error"); } }}>Make a new recovery key</button>
          </div>
        ) : (<><div className="reckey">{rk}</div><div style={{ fontSize: 13 }}>Write this down now. It won't be shown again.</div></>)}
      </div>
      <QuickUnlock />
      <div className="card">
        <h3>Auto-lock</h3>
        <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 10 }}>
          Lock after
          <select className="input" style={{ width: 160 }} value={data.settings.auto_lock_minutes} onChange={async (e) => { await saveSetting("auto_lock_minutes", Number(e.target.value)); await reload(); }}>
            {[1, 2, 5, 10, 15, 30, 60].map((m) => <option key={m} value={m}>{m} minute{m > 1 ? "s" : ""}</option>)}
            <option value={0}>Never</option>
          </select>
          without activity
        </div>
        {!isDesktop && <div className="mut" style={{ fontSize: 12, marginTop: 8 }}>Browser preview: locking ends the session.</div>}
      </div>
    </>
  );
}

/** Stamp in the same form as backup file names (local time), so older backups can be marked. */
function stampNow() {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
/** After a password or recovery-key change: remember when, then make a fresh backup that opens with the new one. */
async function afterSecretChange(folder: string | null): Promise<boolean> {
  await saveSetting("password_changed_at", stampNow());
  const b = await backend();
  if (!b.isDesktop) return false;
  try {
    await b.backupNow(null);
    if (folder) { await b.backupNow(folder); await saveSetting("last_offsite_backup", today()); }
    return true;
  } catch {
    return false;
  }
}

/** "512 of 512 files safe" */
export function checkLine(r: BackupResult): string {
  if (!r.total) return "No photos or files to include.";
  return r.safe === r.total ? `${r.safe} of ${r.total} files safe` : `${r.safe} of ${r.total} files safe. ${r.total - r.safe} could not be copied`;
}

function Backups() {
  const { data, reload, toast, isDesktop } = useApp();
  const [list, setList] = useState<{ path: string; size: number }[]>([]);
  const [restore, setRestore] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [status, setStatus] = useState<FilesStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [everything, setEverything] = useState(true);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const refresh = async () => {
    const b = await backend();
    setList(await b.backupList());
    setStatus(await b.filesStatus(false).catch(() => null));
  };
  useEffect(() => { refresh(); }, [data]);
  const name = (p: string) => p.split(/[\\/]/).pop()!;
  const changed = data.settings.password_changed_at;
  const isOld = (n: string) => { const m = n.match(/(\d{4}-\d{2}-\d{2}-\d{6})/); return !!changed && !!m && m[1] < changed; };
  const offsite = data.settings.last_offsite_backup;
  const offsiteDays = offsite ? Math.floor((Date.parse(today()) - Date.parse(offsite)) / 86400000) : null;
  const nFiles = data.attachments.length;

  const backUpNow = async () => {
    setBusy(true);
    try {
      const b = await backend();
      const r = await b.backupNow(null);
      let msg = "Backup saved on this computer";
      if (data.settings.backup_folder) {
        const f = await b.backupNow(data.settings.backup_folder);
        await saveSetting("last_offsite_backup", today());
        msg = `Backup saved to your backup folder${f.copied ? ` (${f.copied} new file${f.copied === 1 ? "" : "s"} copied)` : ""}. ${checkLine(f)}`;
        setLast(msg);
      } else setLast(`${msg}. ${checkLine({ ...r, safe: r.safe })} on this computer.`);
      await reload(); toast(msg); refresh();
    } catch (e) { toast(friendlyError(e), "error"); } finally { setBusy(false); }
  };
  const saveFile = async () => {
    const b = await backend();
    const p = await b.pickSavePath(`Ledgerly-backup-${today()}${everything ? "" : "-data-only"}.ledgerly`, "ledgerly", "Ledgerly backup");
    if (!p) return;
    setBusy(true);
    try {
      const r = await b.backupSave(p, everything);
      await saveSetting("last_offsite_backup", today());
      const msg = everything ? `Backup saved: ${name(r.path)}. ${checkLine(r)}` : `Backup saved (data only, without photos and files): ${name(r.path)}`;
      setLast(msg); setSaving(false); await reload(); toast(msg);
    } catch (e) { toast(friendlyError(e), "error"); } finally { setBusy(false); }
  };

  if (!isDesktop) return <div className="card"><h3>Backups</h3><div className="mut" style={{ marginTop: 8 }}>Backups are made by the desktop app.</div><div style={{ marginTop: 10 }}><button className="pill" onClick={() => setRenaming(true)}>Rename files to asset IDs…</button></div>{renaming && <RenameFiles onClose={() => setRenaming(false)} />}<Trash /></div>;
  return (
    <>
      {(offsiteDays == null || offsiteDays > 30) && (data.assets.length > 0) && (
        <div className="card" style={{ background: "#FFF7ED", borderColor: "#FED7AA", display: "flex", gap: 12, alignItems: "center" }}>
          <Icon name="alert" size={18} color="#C2410C" />
          <div style={{ flex: 1, fontSize: 13.5 }}>{offsite ? `Your last backup outside this computer's Ledgerly folder was ${offsiteDays} days ago.` : "You haven't saved a backup outside this computer yet."} If this computer is lost or broken, only such a backup brings your data back.</div>
        </div>
      )}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h3>Backups</h3>
        <div className="mut" style={{ fontSize: 13.5, lineHeight: 1.6 }}>
          Every day Ledgerly keeps a copy of your data (the last 10) on this computer. Your photos and files stay in the vault's files folder and are not copied each day.
          To protect against losing this computer, choose a backup folder on an external drive, or save a backup file there. Backups are encrypted with your password.
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn" disabled={busy} onClick={backUpNow}><Icon name="download" size={16} color="#fff" /> Back up now</button>
          <button className="pill" disabled={busy} onClick={() => setSaving(true)}><Icon name="file" size={15} /> Save a backup file…</button>
          <button className="pill" onClick={async () => { const f = await (await backend()).pickFolder(); if (f) { await saveSetting("backup_folder", f); await reload(); toast("Backup folder set"); } }}><Icon name="folder" size={15} /> {data.settings.backup_folder ? "Change backup folder" : "Choose a backup folder"}</button>
        </div>
        {data.settings.backup_folder && <div className="mut" style={{ fontSize: 12.5 }}>Backup folder: {data.settings.backup_folder}. "Back up now" and the daily backup write a copy of your data there and copy only the photos and files it doesn't have yet (into Ledgerly-files).</div>}
        {last && <div className="chip up" style={{ alignSelf: "flex-start", fontWeight: 500 }}><Icon name="check" size={13} /> {last}</div>}
        <div className="mut" style={{ fontSize: 12.5 }}>Last backup outside this computer's Ledgerly folder: {offsite ? fmtDate(offsite) : "never"}</div>
      </div>
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h3>Photos and files</h3>
        {status && (
          <div style={{ fontSize: 13.5 }}>
            {status.referenced ? <>{status.present} of {status.referenced} files safe in the vault{data.trash.length ? ` (${data.trash.length} in the trash)` : ""}{status.missing.length ? <span className="err"> · {status.missing.length} missing</span> : ""} · {fileSize(status.bytes)}</> : "No photos or files yet."}
            <span className="mut"> · data {fileSize(status.db_bytes)}</span>
          </div>
        )}
        <div className="mut" style={{ fontSize: 12.5 }}>{nFiles} file{nFiles === 1 ? "" : "s"} attached. Each is encrypted on its own, and the same photo added twice is stored once.</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="pill" onClick={async () => { setStatus(await (await backend()).filesStatus(true)); toast("Every file was opened and checked"); }}>Check every file</button>
          <button className="pill" onClick={() => setRenaming(true)}>Rename files to asset IDs…</button>
        </div>
        {renaming && <RenameFiles onClose={() => setRenaming(false)} />}
      </div>
      <Trash />
      <div className="card" style={{ padding: 0 }}>
        <div style={{ padding: "16px 20px", display: "flex", alignItems: "center" }}>
          <h3 style={{ flex: 1 }}>Backups on this computer</h3>
          <button className="pill" onClick={async () => { const p = await (await backend()).pickOpenPath(["ledgerly"], "Ledgerly backup"); if (p) setRestore(p); }}>Restore from a file…</button>
        </div>
        <table className="tbl"><tbody>
          {list.map((b) => <tr key={b.path}><td>{name(b.path)}{isOld(name(b.path)) && <span className="chip warn" style={{ fontSize: 11, marginLeft: 8 }} title="Made before your last password or recovery-key change">Opens with your old password / recovery key</span>}</td><td className="mut">{fileSize(b.size)}</td><td className="num"><button className="btn ghost" onClick={() => setRestore(b.path)}>Restore</button></td></tr>)}
          {!list.length && <tr><td className="mut">No backups yet.</td></tr>}
        </tbody></table>
      </div>
      {saving && (
        <Modal title="Save a backup file" onClose={() => setSaving(false)}>
          <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}><input type="radio" style={{ marginTop: 4 }} checked={everything} onChange={() => setEverything(true)} />
            <span><b>Everything</b> (recommended)<br /><span className="mut" style={{ fontSize: 13 }}>Your data plus {nFiles === 1 ? "your 1 photo or file" : `all ${nFiles} photos and files`}{status ? `, about ${fileSize(status.bytes + status.db_bytes)}` : ""}. One file brings everything back.</span></span></label>
          <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}><input type="radio" style={{ marginTop: 4 }} checked={!everything} onChange={() => setEverything(false)} />
            <span><b>Data only</b><br /><span className="mut" style={{ fontSize: 13 }}>Assets, values and settings without photos and files. Small, but restoring it on another computer brings no photos.</span></span></label>
          <div className="modal-foot"><button className="pill" onClick={() => setSaving(false)}>Cancel</button><button className="btn" disabled={busy} onClick={saveFile}>{busy ? "Saving…" : "Choose where to save…"}</button></div>
        </Modal>
      )}
      {restore && (
        <Modal title="Restore this backup?" onClose={() => { setRestore(null); setErr(""); }}>
          <div style={{ lineHeight: 1.6 }}>Your current data will be replaced by <b>{name(restore)}</b>. A safety copy of the current data is saved first. Photos and files already on this computer are kept; ones in the backup that are missing here are added. Type the password that was in use when this backup was made.</div>
          <input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" />
          {err && <div className="err">{err}</div>}
          <div className="modal-foot"><button className="pill" onClick={() => setRestore(null)}>Cancel</button>
            <button className="btn" disabled={!pw} onClick={async () => { try { const b = await backend(); await b.backupRestore(restore, pw); if (localStorage.getItem("quickUnlock") === "1") await b.quickSet(true).catch(() => {}); await ensureSchema(); await b.filesMigrate().catch(() => null); await reload(); setRestore(null); setPw(""); toast("Backup restored"); refresh(); } catch (e) { setErr(friendlyError(e)); } }}>Restore</button></div>
        </Modal>
      )}
    </>
  );
}

/** Deleted files stay 30 days, then go for good. */
function Trash() {
  const { data, reload, toast } = useApp();
  const [purge, setPurge] = useState<AttachmentMeta | null>(null);
  if (!data.trash.length) return null;
  const where = (f: AttachmentMeta) => (f.asset_id ? data.assets.find((a) => a.id === f.asset_id)?.name : data.policies.find((p) => p.id === f.policy_id)?.insurer) ?? "—";
  const daysLeft = (f: AttachmentMeta) => Math.max(0, 30 - Math.floor((Date.now() - Date.parse((f.deleted_at ?? "").replace(" ", "T") + "Z")) / 86400000));
  return (
    <div className="card" style={{ padding: 0 }}>
      <div style={{ padding: "16px 20px" }}><h3>Trash</h3><div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>Deleted photos and files are kept for 30 days.</div></div>
      <table className="tbl"><tbody>
        {data.trash.map((f) => (
          <tr key={f.id}>
            <td><b style={{ fontWeight: 600 }}>{f.name}</b><div className="mut" style={{ fontSize: 12 }}>{f.kind} · {where(f)}</div></td>
            <td className="mut">{fileSize(f.size)}</td>
            <td className="mut">{daysLeft(f)} days left</td>
            <td className="num" style={{ whiteSpace: "nowrap" }}>
              <button className="pill" onClick={async () => { await saveBatch([{ sql: "UPDATE attachments SET deleted_at=NULL WHERE id=?", params: [f.id] }]); await reload(); toast(`${f.name} restored`); }}><Icon name="restore" size={13} /> Restore</button>{" "}
              <button className="btn ghost" style={{ color: "#DC2626" }} onClick={() => setPurge(f)}>Delete now</button>
            </td>
          </tr>
        ))}
      </tbody></table>
      {purge && (
        <Confirm title={`Delete “${purge.name}” for good?`} onKeep={() => setPurge(null)} onDelete={async () => {
          const b = await backend();
          await saveBatch([{ sql: "DELETE FROM attachments WHERE id=?", params: [purge.id] }]);
          await b.filesGc().catch(() => 0);
          await reload(); setPurge(null); toast("Deleted");
        }}>It can't be restored after this, except from a backup that has it.</Confirm>
      )}
    </div>
  );
}

function DataTab() {
  const { data, asOf, toast } = useApp();
  const [importing, setImporting] = useState(false);
  return (
    <>
      <div className="card" style={{ display: "flex", gap: 16, alignItems: "center" }}>
        <div className="ico" style={{ background: "#ECFDF5", color: "#047857" }}><Icon name="upload" /></div>
        <div style={{ flex: 1 }}><h3>Import from Excel</h3><div className="mut" style={{ fontSize: 13 }}>Your asset tracker workbook, or a Ledgerly export. Assets with the same ID are updated, not duplicated.</div></div>
        <button className="btn" onClick={() => setImporting(true)}>Import…</button>
      </div>
      <div className="card" style={{ display: "flex", gap: 16, alignItems: "center" }}>
        <div className="ico" style={{ background: "#EFF6FF", color: "#2563EB" }}><Icon name="download" /></div>
        <div style={{ flex: 1 }}><h3>Export to Excel</h3><div className="mut" style={{ fontSize: 13 }}>Summary as of {fmtDate(asOf)}, the asset list, every value (one row each and a date grid like Value History), exchange rates, categories and a list of files. The exported file is <b>not</b> encrypted: keep it somewhere safe.</div></div>
        <button className="btn" onClick={async () => { const b = await exportWorkbook(data, asOf); const p = await saveBytes(`Ledgerly-${asOf}.xlsx`, b, "xlsx", "Excel workbook", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"); if (p) toast("Exported"); }}>Export…</button>
      </div>
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}

function Prefs() {
  const { data, reload } = useApp();
  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        Flag assets as "needs a fresh value" after
        <select className="input" style={{ width: 130 }} value={data.settings.stale_days} onChange={async (e) => { await saveSetting("stale_days", Number(e.target.value)); await reload(); }}>
          {[31, 45, 60, 90, 120, 180, 365].map((d) => <option key={d} value={d}>{d} days</option>)}
        </select>
        <span className="mut" style={{ fontSize: 12.5 }}>for categories without their own limit (Settings, Categories).</span>
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        Warn me when a new value changes by more than
        <select className="input" style={{ width: 110 }} value={data.settings.change_warning_pct} onChange={async (e) => { await saveSetting("change_warning_pct", Number(e.target.value)); await reload(); }}>
          {[10, 20, 30, 50, 100].map((d) => <option key={d} value={d}>{d}%</option>)}
        </select>
      </div>
    </div>
  );
}

function QuickUnlock() {
  const { toast, isDesktop } = useApp();
  const [st, setSt] = useState<{ available: boolean; kind: string; armed: boolean } | null>(null);
  useEffect(() => { backend().then((b) => b.quickStatus()).then(setSt).catch(() => {}); }, []);
  if (!isDesktop || !st) return null;
  const kind = st.kind || "Touch ID / Windows Hello";
  const on = localStorage.getItem("quickUnlock") === "1";
  const set = async (v: boolean) => {
    localStorage.setItem("quickUnlock", v ? "1" : "0");
    try { const armed = await (await backend()).quickSet(v); setSt({ ...st, armed }); toast(v ? `${kind} will unlock Ledgerly after it locks itself` : `${kind} unlock turned off`); }
    catch (e) { toast(friendlyError(e), "error"); }
  };
  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h3>Unlock with {kind}</h3>
      {!st.available ? (
        <div className="mut" style={{ fontSize: 13.5 }}>{kind} isn't set up on this computer, or this computer doesn't have it. Set it up in your system settings, then come back here.</div>
      ) : (
        <>
          <label style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 14 }}>
            <input type="checkbox" style={{ marginTop: 4 }} checked={on} onChange={(e) => set(e.target.checked)} />
            <span>After Ledgerly locks itself, unlock with {kind} instead of typing the password.
              <br /><span className="mut" style={{ fontSize: 12.5 }}>Your password is still needed each time Ledgerly starts or the computer restarts. While this is on, the key stays in Ledgerly's memory when it's locked (never on disk).</span></span>
          </label>
        </>
      )}
    </div>
  );
}


/** Settings → Sync between computers: one cloud folder (OneDrive etc.) shared by two computers. */
function SyncTab() {
  const { reload, toast, isDesktop, lock } = useApp();
  const [s, setS] = useState<SyncStatus | null>(null);
  const [pick, setPick] = useState<SyncFolderInfo | null>(null);
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const refresh = async () => setS(await (await backend()).syncStatus().catch(() => null));
  useEffect(() => { refresh(); }, []);
  if (!isDesktop) return <div className="card"><h3>Sync between computers</h3><div className="mut" style={{ marginTop: 8 }}>Sync works in the desktop app.</div></div>;

  const choose = async () => {
    setErr("");
    const b = await backend();
    const p = await b.pickFolder();
    if (!p) return;
    try {
      const info = await b.syncInspect(p);
      if (info.inside_app) { toast("Choose a folder outside Ledgerly's own folder, for example in OneDrive.", "error"); return; }
      setPick(info);
    } catch (e) { toast(friendlyError(e), "error"); }
  };
  const setup = async (mode: "send" | "use") => {
    if (!pick) return;
    setBusy(true); setErr("");
    try {
      const b = await backend();
      const r = await b.syncSetup(pick.folder, mode, mode === "use" ? pw : undefined);
      if (mode === "use") { if (localStorage.getItem("quickUnlock") === "1") await b.quickSet(true).catch(() => {}); await ensureSchema(); }
      await reload();
      setS(r); setPick(null); setPw("");
      toast(mode === "use" ? "Sync is on. This computer now has the data from the sync folder." : "Sync is on. Your data is in the sync folder.");
    } catch (e) { setErr(friendlyError(e)); } finally { setBusy(false); }
  };
  const syncNow = async () => {
    setBusy(true);
    try {
      const r = await (await backend()).syncNow();
      if (r.reloaded) { await ensureSchema(); await reload(); }
      setS(r);
      toast(r.error ? friendlyError(r.error) : r.reloaded ? `Brought in the latest changes from ${r.saved_by ?? "your other computer"}` : "Up to date", r.error ? "error" : "ok");
    } finally { setBusy(false); }
  };
  const line = syncLine(s);
  const newer = newerApp(s, __APP_VERSION__);

  return (
    <>
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h3>Sync between computers</h3>
        <div className="mut" style={{ fontSize: 13.5, lineHeight: 1.6 }}>
          Use Ledgerly on two computers without backing up and restoring by hand. Pick a folder that OneDrive (or Google Drive, Dropbox) keeps in sync on both.
          Ledgerly keeps working on its own copy on each computer. When you lock or close it, it puts an encrypted copy of your data and photos in that folder; when you unlock on the other computer, it brings that copy in.
          Your password is never put there, and the files can't be read without it.
        </div>
        {!s?.enabled && <div><button className="btn" onClick={choose}><Icon name="folder" size={16} color="#fff" /> Choose a sync folder…</button></div>}
        {s?.enabled && (
          <>
            <table className="tbl"><tbody>
              <tr><td className="mut" style={{ width: 170 }}>Sync folder</td><td style={{ wordBreak: "break-all" }}>{s.folder}</td></tr>
              <tr><td className="mut">This computer</td><td>{s.this_computer}</td></tr>
              <tr><td className="mut">Folder last saved by</td><td>{s.saved_by ? `${s.saved_by_me ? `${s.saved_by} (this computer)` : s.saved_by}, ${whenText(s.saved_at)}` : "nothing yet"}</td></tr>
              <tr><td className="mut">Last sync here</td><td>{whenText(s.last_sync_at)}</td></tr>
            </tbody></table>
            {line && <div className={"sync-line " + line.tone}><Icon name="refresh" size={14} /> {line.text}</div>}
            {newer && <div className="sync-line warn"><Icon name="alert" size={14} /> {s.saved_by} uses Ledgerly {newer} and this computer has {__APP_VERSION__}. Update this computer too, so both read the data the same way.</div>}
            {s.conflict_copies.length > 0 && (
              <div className="sync-line warn"><Icon name="alert" size={14} /> <span>Your cloud drive made extra copies in the sync folder: {s.conflict_copies.join(", ")}. Ledgerly doesn't use them. This happens when both computers saved at once; once both computers show the right data, you can delete them.</span></div>
            )}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button className="btn" disabled={busy} onClick={syncNow}><Icon name="refresh" size={16} color="#fff" /> {busy ? "Syncing…" : "Sync now"}</button>
              <button className="pill" disabled={busy} onClick={() => lock()}><Icon name="lock" size={15} /> Lock and send</button>
              <button className="pill" disabled={busy} onClick={() => setStopping(true)}>Stop syncing on this computer</button>
            </div>
          </>
        )}
      </div>
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h3>How to use it</h3>
        <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13.5, lineHeight: 1.7 }}>
          <li>On the computer with your latest data, choose a folder inside OneDrive. Ledgerly makes a "Ledgerly" folder there.</li>
          <li>Wait until OneDrive shows the folder is up to date. On the other computer, choose the same folder and type your password. That computer then uses the same data (its old data is kept as a backup).</li>
          <li>From then on, lock or close Ledgerly when you're done, and give OneDrive a moment before opening it on the other computer. While it's open, Ledgerly also sends your changes every 2 minutes.</li>
          <li>If Ledgerly is still open on the other computer, or the newest copy hasn't finished downloading, you'll be told before it opens.</li>
        </ol>
        <div className="mut" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
          Tip: in File Explorer, right-click the Ledgerly folder in OneDrive and choose "Always keep on this device", so it's ready even when you're offline.
          A Cryptomator vault works too while it's unlocked on both computers, but isn't needed: Ledgerly's files are already encrypted.
        </div>
      </div>
      {pick && (
        <Modal title={pick.has_data ? "This folder already has Ledgerly data" : "Start syncing"} onClose={() => { setPick(null); setErr(""); setPw(""); }}>
          {pick.has_data ? (
            <>
              <div style={{ lineHeight: 1.6 }}>
                <b style={{ wordBreak: "break-all" }}>{pick.folder}</b> holds data{pick.saved_by ? <> from <b>{pick.saved_by}</b>, saved {whenText(pick.saved_at)}</> : null}.
                Usually you want to use it here: this computer's current data is saved as a backup first. Type the password you use on that computer.
              </div>
              <input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" />
              {err && <div className="err">{err}</div>}
              <div className="modal-foot" style={{ flexWrap: "wrap" }}>
                <button className="pill" disabled={busy} title="The folder's data is kept as a backup on this computer" onClick={() => setup("send")}>Replace it with this computer's data</button>
                <button className="btn" disabled={busy || !pw} onClick={() => setup("use")}>{busy ? "Working…" : "Use the folder's data here"}</button>
              </div>
            </>
          ) : (
            <>
              <div style={{ lineHeight: 1.6 }}>Ledgerly will put an encrypted copy of your data and photos in <b style={{ wordBreak: "break-all" }}>{pick.folder}</b>. Then choose the same folder on your other computer.</div>
              {err && <div className="err">{err}</div>}
              <div className="modal-foot"><button className="pill" onClick={() => setPick(null)}>Cancel</button><button className="btn" disabled={busy} onClick={() => setup("send")}>{busy ? "Copying…" : "Start syncing"}</button></div>
            </>
          )}
        </Modal>
      )}
      {stopping && (
        <Confirm title="Stop syncing on this computer?" deleteLabel="Stop syncing" onKeep={() => setStopping(false)} onDelete={async () => { setS(await (await backend()).syncOff()); setStopping(false); toast("Sync is off on this computer"); }}>
          Your data stays on this computer and in the sync folder. Changes made here from now on won't reach your other computer.
        </Confirm>
      )}
    </>
  );
}
