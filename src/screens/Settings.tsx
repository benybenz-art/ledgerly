import { useEffect, useState } from "react";
import { useApp } from "../lib/store";
import { Icon, ICON_NAMES } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, formatTyping } from "../components/ui";
import { backend, friendlyError } from "../lib/db";
import { saveSetting, saveBatch, rateUpsert, ownerUpsert } from "../lib/repo";
import { CURRENCIES } from "../lib/currencies";
import { fmtDate, fileSize, today, uid } from "../lib/format";
import { slug } from "../lib/schema";
import { exportWorkbook } from "../lib/excel";
import { saveBytes } from "../lib/files";
import ImportDialog from "./ImportDialog";
import type { Category, Owner } from "../lib/types";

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

function Categories() {
  const { data, reload, toast } = useApp();
  const [editCat, setEditCat] = useState<Category | "new" | null>(null);
  const [newType, setNewType] = useState<Record<string, string>>({});
  const [newField, setNewField] = useState<Record<string, { label: string; kind: string }>>({});
  const run = async (stmts: { sql: string; params?: any[] }[], msg: string) => {
    try { await saveBatch(stmts); await reload(); toast(msg); } catch (e) { toast(friendlyError(e), "error"); }
  };
  return (
    <>
      <div style={{ display: "flex", alignItems: "center" }}>
        <div className="mut" style={{ flex: 1 }}>Add a category for any new kind of asset (vehicles, jewelry, receivables…). Each category can have its own types, extra fields and suggested documents.</div>
        <button className="btn" onClick={() => setEditCat("new")}><Icon name="plus" size={16} color="#fff" /> New category</button>
      </div>
      {data.categories.map((c) => {
        const used = data.assets.filter((a) => a.category_id === c.id).length;
        return (
          <div className="card" key={c.id}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div className="ico" style={{ background: c.color + "14", color: c.color }}><Icon name={c.icon} /></div>
              <div style={{ flex: 1 }}><h3>{c.name} {c.is_liability ? <span className="chip dn" style={{ fontSize: 11 }}>Liability</span> : null}</h3><div className="mut" style={{ fontSize: 12.5 }}>{used} assets · fields: {c.institution_label}, {c.account_label}{data.fields.filter((f) => f.category_id === c.id).map((f) => ", " + f.label).join("")}</div></div>
              <button className="pill" onClick={() => setEditCat(c)}><Icon name="edit" size={14} /> Edit</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginTop: 14 }}>
              <div>
                <div className="lbl" style={{ marginBottom: 8 }}>Types</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {data.types.filter((t) => t.category_id === c.id).map((t) => {
                    const n = data.assets.filter((a) => a.type_id === t.id).length;
                    return (
                      <span key={t.id} className="chip g" style={{ fontWeight: 500 }}>
                        <Icon name={t.icon} size={13} />{t.name}{n ? <span className="mut"> · {n}</span> : (
                          <button title="Remove type" onClick={() => run([{ sql: "DELETE FROM asset_types WHERE id=?", params: [t.id] }], "Type removed")}><Icon name="x" size={12} /></button>
                        )}
                      </span>
                    );
                  })}
                </div>
                <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                  <input className="input sm" placeholder="Add a type" value={newType[c.id] ?? ""} onChange={(e) => setNewType({ ...newType, [c.id]: e.target.value })} />
                  <button className="pill" disabled={!newType[c.id]?.trim()} onClick={() => { const n = newType[c.id].trim(); setNewType({ ...newType, [c.id]: "" }); run([{ sql: "INSERT INTO asset_types (id, category_id, name, icon, sort) VALUES (?,?,?,?,?)", params: ["t-" + slug(n) + "-" + uid().slice(0, 4), c.id, n, c.icon, 60] }], "Type added"); }}>Add</button>
                </div>
              </div>
              <div>
                <div className="lbl" style={{ marginBottom: 8 }}>Extra fields</div>
                {data.fields.filter((f) => f.category_id === c.id).map((f) => (
                  <div key={f.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "4px 0" }}>
                    <span style={{ flex: 1 }}>{f.label} <span className="mut">· {f.kind}</span></span>
                    <button className="mut" title="Remove field (its values are deleted)" onClick={() => run([{ sql: "DELETE FROM field_defs WHERE id=?", params: [f.id] }], "Field removed")}><Icon name="x" size={13} /></button>
                  </div>
                ))}
                <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                  <input className="input sm" placeholder="e.g. Plate number, Maturity date" value={newField[c.id]?.label ?? ""} onChange={(e) => setNewField({ ...newField, [c.id]: { kind: newField[c.id]?.kind ?? "text", label: e.target.value } })} />
                  <select className="input sm" style={{ width: 100 }} value={newField[c.id]?.kind ?? "text"} onChange={(e) => setNewField({ ...newField, [c.id]: { label: newField[c.id]?.label ?? "", kind: e.target.value } })}>
                    <option value="text">Text</option><option value="number">Number</option><option value="date">Date</option>
                  </select>
                  <button className="pill" disabled={!newField[c.id]?.label?.trim()} onClick={() => { const f = newField[c.id]; setNewField({ ...newField, [c.id]: { label: "", kind: "text" } }); run([{ sql: "INSERT INTO field_defs (id, category_id, label, kind, sort) VALUES (?,?,?,?,?)", params: ["f-" + slug(f.label) + "-" + uid().slice(0, 4), c.id, f.label.trim(), f.kind, 60] }], "Field added"); }}>Add</button>
                </div>
              </div>
            </div>
          </div>
        );
      })}
      {editCat && <CategoryEditor cat={editCat === "new" ? null : editCat} onClose={() => setEditCat(null)} />}
    </>
  );
}

function CategoryEditor({ cat, onClose }: { cat: Category | null; onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const [c, setC] = useState<Category>(cat ?? { id: "", name: "", icon: "gem", color: "#7C3AED", sort: 5, is_liability: 0, institution_label: "Institution", account_label: "Reference number", doc_kinds: ["Receipt", "Photo", "Other"] });
  const [docs, setDocs] = useState(c.doc_kinds.join(", "));
  const [sure, setSure] = useState(false);
  const used = cat ? data.assets.filter((a) => a.category_id === cat.id).length : 0;
  const save = async () => {
    if (!c.name.trim()) return;
    const kinds = docs.split(",").map((s) => s.trim()).filter(Boolean);
    const id = cat?.id ?? "c-" + slug(c.name) + "-" + uid().slice(0, 4);
    await saveBatch([{
      sql: `INSERT INTO categories (id,name,icon,color,sort,is_liability,institution_label,account_label,doc_kinds) VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name, icon=excluded.icon, color=excluded.color, is_liability=excluded.is_liability,
            institution_label=excluded.institution_label, account_label=excluded.account_label, doc_kinds=excluded.doc_kinds`,
      params: [id, c.name.trim(), c.icon, c.color, c.sort, c.is_liability, c.institution_label, c.account_label, JSON.stringify(kinds)],
    }]);
    await reload();
    toast(cat ? "Category saved" : "Category added");
    onClose();
  };
  const COLORS = ["#2563EB", "#4338CA", "#059669", "#7C3AED", "#DB2777", "#EA580C", "#CA8A04", "#0891B2", "#DC2626", "#475569"];
  return (
    <Modal title={cat ? "Edit category" : "New category"} onClose={onClose}>
      <div className="form-grid">
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Name</label><input className="input" autoFocus value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} placeholder="e.g. Vehicles" /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Icon</label><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{ICON_NAMES.map((i) => <button key={i} className="iconbtn" style={c.icon === i ? { borderColor: c.color, color: c.color, background: c.color + "14" } : {}} onClick={() => setC({ ...c, icon: i })}><Icon name={i} /></button>)}</div></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Colour</label><div style={{ display: "flex", gap: 8 }}>{COLORS.map((k) => <button key={k} onClick={() => setC({ ...c, color: k })} style={{ width: 28, height: 28, borderRadius: 8, background: k, outline: c.color === k ? "3px solid #111827" : "none", outlineOffset: 2 }} />)}</div></div>
        <div className="field"><label>Label for "institution"</label><input className="input" value={c.institution_label} onChange={(e) => setC({ ...c, institution_label: e.target.value })} /></div>
        <div className="field"><label>Label for "account number"</label><input className="input" value={c.account_label} onChange={(e) => setC({ ...c, account_label: e.target.value })} /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Suggested documents (comma separated)</label><input className="input" value={docs} onChange={(e) => setDocs(e.target.value)} /></div>
        <label style={{ gridColumn: "1 / -1", display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}><input type="checkbox" checked={!!c.is_liability} onChange={(e) => setC({ ...c, is_liability: e.target.checked ? 1 : 0 })} /> This is money I owe (subtract from net worth)</label>
      </div>
      <div className="modal-foot">
        {cat && !used && (!sure ? <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={() => setSure(true)}>Delete category</button>
          : <button className="btn danger" style={{ marginRight: "auto" }} onClick={async () => { await saveBatch([{ sql: "DELETE FROM categories WHERE id=?", params: [cat.id] }]); await reload(); onClose(); }}>Yes, delete</button>)}
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" onClick={save} disabled={!c.name.trim()}>Save</button>
      </div>
    </Modal>
  );
}

function Currencies() {
  const { data, reload, toast } = useApp();
  const base = data.settings.base_currency;
  const used = [...new Set(data.assets.map((a) => a.currency).filter((c) => c !== base))];
  const [fallback, setFallback] = useState<Record<string, string>>(Object.fromEntries(Object.entries(data.settings.fallback_rates).map(([k, v]) => [k, formatTyping(String(v))])));
  const [add, setAdd] = useState({ date: today(), currency: used[0] ?? "USD", rate: "" });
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
                <td className="num"><button className="mut" title="Delete" onClick={async () => { await saveBatch([{ sql: "DELETE FROM rates WHERE date=? AND currency=?", params: [r.date, r.currency] }]); await reload(); }}><Icon name="trash" size={14} /></button></td></tr>
            ))}</tbody>
          </table>
        </div>
      </div>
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
              <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={async () => {
                await saveBatch([{ sql: "UPDATE assets SET owner_id=NULL WHERE owner_id=?", params: [edit.id] }, { sql: "DELETE FROM owners WHERE id=?", params: [edit.id] }]);
                await reload(); setEdit(null); toast("Owner removed. Its assets are now Personal.");
              }}>Remove</button>
            )}
            <button className="pill" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn" disabled={!edit.name.trim()} onClick={async () => { await saveBatch([ownerUpsert({ ...edit, name: edit.name.trim() })]); await reload(); setEdit(null); toast("Saved"); }}>Save</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
