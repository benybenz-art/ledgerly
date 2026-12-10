import { useEffect, useState } from "react";
import { useApp } from "../lib/store";
import { Icon } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, formatTyping } from "../components/ui";
import { backend, friendlyError } from "../lib/db";
import { saveSetting, saveBatch, rateUpsert, ownerUpsert } from "../lib/repo";
import { CURRENCIES } from "../lib/currencies";
import { fmtDate, fileSize, today, uid } from "../lib/format";
import { exportWorkbook } from "../lib/excel";
import { saveBytes } from "../lib/files";
import ImportDialog from "./ImportDialog";
import { Categories } from "./SettingsCategories";
import { Confirm } from "../components/Menu";
import type { Owner } from "../lib/types";

const TABS = [
  ["categories", "Categories & types", "grid"],
  ["owners", "Owners", "user"],
  ["currencies", "Currencies & rates", "coin"],
  ["security", "Password & lock", "lock"],
  ["backups", "Backups", "folder"],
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
            <div className="mut" style={{ fontSize: 12.5 }}>Only the date and the currency codes are sent, for example "USD to PHP on 2026-09-30". None of your assets or amounts leave this computer. Off by default; when off, Ledgerly makes no internet connections at all.</div>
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
    if (folder) await b.backupNow(folder).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

function Backups() {
  const { data, reload, toast, isDesktop } = useApp();
  const [list, setList] = useState<{ path: string; size: number }[]>([]);
  const [restore, setRestore] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const refresh = async () => setList(await (await backend()).backupList());
  useEffect(() => { refresh(); }, []);
  if (!isDesktop) return <div className="card"><h3>Backups</h3><div className="mut" style={{ marginTop: 8 }}>Backups are made by the desktop app.</div></div>;
  const name = (p: string) => p.split(/[\\/]/).pop()!;
  const changed = data.settings.password_changed_at;
  const isOld = (n: string) => { const m = n.match(/(\d{4}-\d{2}-\d{2}-\d{6})/); return !!changed && !!m && m[1] < changed; };
  return (
    <>
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <h3>Backups</h3>
        <div className="mut" style={{ fontSize: 13.5, lineHeight: 1.6 }}>
          Ledgerly keeps a daily copy of your vault (the last 10) on this computer. A backup is encrypted with your password, so it is safe on a USB drive or an external disk. To protect against losing this computer, choose a backup folder on an external drive.
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn" onClick={async () => { try { const p = await (await backend()).backupNow(data.settings.backup_folder); toast("Backup saved: " + name(p)); refresh(); } catch (e) { toast(friendlyError(e), "error"); } }}><Icon name="download" size={16} color="#fff" /> Back up now</button>
          <button className="pill" onClick={async () => { const f = await (await backend()).pickFolder(); if (f) { await saveSetting("backup_folder", f); await reload(); toast("Backup folder set"); } }}><Icon name="folder" size={15} /> {data.settings.backup_folder ? "Change backup folder" : "Choose a backup folder"}</button>
          {data.settings.backup_folder && <span className="mut" style={{ fontSize: 12.5 }}>{data.settings.backup_folder}</span>}
        </div>
        <div className="mut" style={{ fontSize: 12.5 }}>With a backup folder set, "Back up now" and the daily backup also write a copy there.</div>
      </div>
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
      {restore && (
        <Modal title="Restore this backup?" onClose={() => { setRestore(null); setErr(""); }}>
          <div style={{ lineHeight: 1.6 }}>Your current data will be replaced by <b>{name(restore)}</b>. A safety copy of the current data is saved first. Type the password that was in use when this backup was made.</div>
          <input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" />
          {err && <div className="err">{err}</div>}
          <div className="modal-foot"><button className="pill" onClick={() => setRestore(null)}>Cancel</button>
            <button className="btn" disabled={!pw} onClick={async () => { try { await (await backend()).backupRestore(restore, pw); await reload(); setRestore(null); setPw(""); toast("Backup restored"); refresh(); } catch (e) { setErr(friendlyError(e)); } }}>Restore</button></div>
        </Modal>
      )}
    </>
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

function Owners() {
  const { data, reload, toast } = useApp();
  const [edit, setEdit] = useState<Owner | null>(null);
  const [delOwner, setDelOwner] = useState<Owner | null>(null);
  const count = (id: string) => data.assets.filter((a) => (a.owner_id || "me") === id).length;
  const KIND: Record<string, string> = { personal: "Personal", joint: "Joint", company: "Corporation", other: "Other" };
  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center" }}>
        <div style={{ flex: 1 }}><h3>Owners</h3><div className="mut" style={{ fontSize: 13, marginTop: 4 }}>Who holds each asset: you, jointly with your spouse, or a corporation. Choose whether each owner counts in your personal net worth.</div></div>
        <button className="btn" onClick={() => setEdit({ id: uid(), name: "", kind: "company", in_net_worth: 0, sort: data.owners.length + 1 })}><Icon name="plus" size={15} color="#fff" /> Add owner</button>
      </div>
      <table className="tbl"><thead><tr><th>Owner</th><th>Kind</th><th>In my net worth</th><th className="num">Assets</th><th /></tr></thead><tbody>
        {data.owners.map((o) => (
          <tr key={o.id}>
            <td style={{ fontWeight: 600 }}>{o.name}</td><td>{KIND[o.kind] ?? o.kind}</td>
            <td>{o.in_net_worth ? <span className="chip up">Counted</span> : <span className="chip g">Shown separately</span>}</td>
            <td className="num">{count(o.id)}</td>
            <td className="num"><button className="btn ghost" onClick={() => setEdit(o)}>Edit</button></td>
          </tr>
        ))}
      </tbody></table>
      <div className="mut" style={{ fontSize: 12.5 }}>Assets with no owner set belong to Personal. Set an ownership % on an asset (for example 50% for a joint property) and totals count only your share.</div>
      {edit && (
        <Modal title={data.owners.some((o) => o.id === edit.id) ? "Edit owner" : "Add an owner"} onClose={() => setEdit(null)}>
          <div className="field"><label>Name</label><input className="input" autoFocus value={edit.name} placeholder="e.g. Sample Holdings Inc." onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
          <div className="field"><label>Kind</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{Object.entries(KIND).map(([k, l]) => <button key={k} className={"filter" + (edit.kind === k ? " on" : "")} onClick={() => setEdit({ ...edit, kind: k as Owner["kind"] })}>{l}</button>)}</div>
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={!!edit.in_net_worth} onChange={(e) => setEdit({ ...edit, in_net_worth: e.target.checked ? 1 : 0 })} /> Count this owner's assets in my net worth</label>
          <div className="modal-foot">
            {edit.id !== "me" && data.owners.some((o) => o.id === edit.id) && (
              <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={() => setDelOwner(edit)}>Delete owner</button>
            )}
            <button className="pill" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn" disabled={!edit.name.trim()} onClick={async () => { await saveBatch([ownerUpsert({ ...edit, name: edit.name.trim() })]); await reload(); setEdit(null); toast("Saved"); }}>Save</button>
          </div>
        </Modal>
      )}
      {delOwner && (
        <Confirm title={`Delete the owner “${delOwner.name}”?`} onKeep={() => setDelOwner(null)} onDelete={async () => {
          const n = count(delOwner.id);
          await saveBatch([{ sql: "UPDATE assets SET owner_id=NULL WHERE owner_id=?", params: [delOwner.id] }, { sql: "DELETE FROM owners WHERE id=?", params: [delOwner.id] }]);
          await reload(); setDelOwner(null); setEdit(null); toast(n ? `Owner deleted. ${n} asset${n === 1 ? "" : "s"} moved to Personal.` : "Owner deleted.");
        }}>
          {count(delOwner.id)
            ? <><b>{count(delOwner.id)} asset{count(delOwner.id) === 1 ? "" : "s"}</b> will move to Personal{data.owners.find((o) => o.id === "me")?.in_net_worth ? " and count in your net worth" : ""}. Their ownership % stays the same.</>
            : <>No assets belong to “{delOwner.name}”.</>}
        </Confirm>
      )}
    </div>
  );
}
