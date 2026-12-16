import { useState } from "react";
import { gapsOf, entrySkips, checkInfo } from "../lib/progress";
import { setEntrySkip } from "../components/EntryProgress";
import { useApp } from "../lib/store";
import { valueOf, totalsOn, isLiability } from "../lib/valuation";
import { money, fmtDate, maskAccount, today } from "../lib/format";
import { Icon } from "../components/Icon";
import { LineChart } from "../components/Charts";
import { AssetIcon, Modal, MoneyInput, parseMoney, toTyping, catOf, typeOf, Empty } from "../components/ui";
import AssetForm from "./AssetForm";
import { saveValuation, updateValuation, deleteValuation, deleteAsset, saveBatch } from "../lib/repo";
import { friendlyError } from "../lib/db";
import type { Asset, Valuation } from "../lib/types";

import { Files } from "../components/Files";
import { RemindersCard, InsuranceCard, LoanCard } from "./AssetExtras";
import { DepositCard } from "./Deposits";
import { IncomeCard } from "./IncomeCard";
import { staleInfo, ageLabel, limitLabel, snoozeStmt, ownLimitStmt } from "../lib/stale";
import { addMonths } from "../lib/reminders";
import { isTimeDeposit } from "../lib/progress";
import { ownerOf, shareOf, shareLabel } from "../lib/valuation";
import { weightOf } from "../lib/ownership";

export default function AssetDetail({ id, open }: { id: string; open?: "edit" | "value" }) {
  const { data, asOf, go, reload, toast } = useApp();
  const a = data.assets.find((x) => x.id === id);
  const [editing, setEditing] = useState(open === "edit");
  const [val, setVal] = useState<Valuation | "new" | null>(open === "value" ? "new" : null);
  const [reveal, setReveal] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  if (!a) return <Empty icon="grid" title="This asset no longer exists"><button className="btn" onClick={() => go({ name: "assets" })}>Back to assets</button></Empty>;
  const base = data.settings.base_currency;
  const cat = catOf(data, a);
  const liab = isLiability(data, a);
  const v = valueOf(data, a, asOf);
  const vals = data.valuations[a.id] ?? [];
  const nw = totalsOn(data, asOf).assets;
  const gain = v.amount != null && a.acquisition_cost ? v.amount - a.acquisition_cost : null;
  const years = a.acquired_on ? (Date.parse(asOf) - Date.parse(a.acquired_on)) / (365.25 * 86400000) : null;
  const points = [...(a.acquired_on && a.acquisition_cost != null && (!vals.length || a.acquired_on < vals[0].date) ? [{ date: a.acquired_on, value: a.acquisition_cost }] : []), ...vals.map((x) => ({ date: x.date, value: x.amount }))];
  const fields = data.fields.filter((f) => f.category_id === a.category_id && !f.hidden);
  const fv = data.fieldValues[a.id] ?? {};

  return (
    <>
      <div className="mut" style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
        <button onClick={() => go({ name: "assets" })}>Assets</button><Icon name="chev" size={13} /><span>{cat?.name}</span><Icon name="chev" size={13} /><span style={{ color: "#111827" }}>{a.name}</span>
      </div>
      <div className="top" style={{ marginTop: -8 }}>
        <AssetIcon data={data} asset={a} size={52} />
        <div><h1>{a.name}</h1><div className="sub">{[typeOf(data, a)?.name, a.institution].filter(Boolean).join(" · ")}{a.status === "closed" ? ` · Closed ${fmtDate(a.closed_on)}` : ""}</div></div>
        <div className="sp" />
        <button className="pill" onClick={() => setEditing(true)}><Icon name="edit" size={15} /> Edit details</button>
        <button className="btn" onClick={() => setVal("new")}><Icon name="plus" size={16} color="#fff" /> {liab ? "Add balance" : "Add valuation"}</button>
      </div>

      <StillToEnter a={a} onEdit={() => setEditing(true)} onValue={() => setVal("new")} />

      <div className="row" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
        <div style={{ flex: "1.7 1 560px", display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
          <div className="row">
            <div className="card" style={{ flex: 1 }}>
              <div className="lbl">{liab ? "Balance owed" : "Current value"}</div>
              <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6, whiteSpace: "nowrap" }}>{v.amount != null ? money(v.amount, a.currency) : "—"}</div>
              <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>{v.valuedOn ? `${v.status === "carried" ? "Last value" : "Valued"} ${fmtDate(v.valuedOn)}` : v.status === "not_acquired" ? "Not yet acquired on this date" : "No value yet"}{a.currency !== base && v.base != null ? ` · ≈ ${money(v.base, base)}` : ""}</div>
            </div>
            {gain != null && !liab ? (
              <div className="card" style={{ flex: 1 }}>
                <div className="lbl">Gain since purchase</div>
                <div className={gain >= 0 ? "up" : "dn"} style={{ fontSize: 26, fontWeight: 700, marginTop: 6, whiteSpace: "nowrap" }}>{money(gain, a.currency, { sign: true })}</div>
                <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>{((gain / a.acquisition_cost!) * 100).toFixed(1)}%{years && years >= 1 ? ` over ${Math.floor(years)} years` : ""}</div>
              </div>
            ) : (
              <div className="card" style={{ flex: 1 }}>
                <div className="lbl">Change vs previous</div>
                {v.previous && v.amount != null ? (
                  <>
                    <div className={(v.amount >= v.previous.amount) !== liab ? "up" : "dn"} style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>{money(v.amount - v.previous.amount, a.currency, { sign: true })}</div>
                    <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>since {fmtDate(v.previous.date)}</div>
                  </>
                ) : <div className="mut" style={{ marginTop: 10 }}>Needs two values</div>}
              </div>
            )}
            <div className="card" style={{ flex: 1 }}>
              <div className="lbl">{liab ? "Share of assets" : "Share of total"}</div>
              <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>{v.base != null && nw ? ((v.base / nw) * 100).toFixed(1) + "%" : "—"}</div>
              <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>of {money(nw, base)}</div>
            </div>
          </div>
          <div className="card">
            <h3>Value over time</h3>
            <div style={{ marginTop: 10 }}><LineChart points={points} currency={a.currency} dots={points.length < 25} color={cat?.color ?? "#2563EB"} height={230} /></div>
          </div>
          {liab && <LoanCard a={a} />}
          {!liab && <IncomeCard a={a} />}
          {(isTimeDeposit(data, a) || (data.depositTerms[a.id] ?? []).length > 0) && <DepositCard a={a} />}
          <Files assetId={a.id} kinds={cat?.doc_kinds ?? []} />
        </div>

        <div style={{ flex: "1 1 340px", display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
          <div className="card">
            <h3 style={{ marginBottom: 6 }}>Value history</h3>
            <FreshLine a={a} />
            {!vals.length && <div className="mut" style={{ padding: "12px 0" }}>No values yet.</div>}
            <div style={{ maxHeight: 360, overflow: "auto" }}>
              {[...vals].reverse().map((x, i, arr) => {
                const prev = arr[i + 1];
                const d = prev ? x.amount - prev.amount : null;
                return (
                  <div key={x.id} style={{ display: "flex", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4", alignItems: "center" }}>
                    <div style={{ width: 9, height: 9, borderRadius: "50%", background: i === 0 ? cat?.color ?? "#4338CA" : "#CBD5E1", flex: "none" }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{money(x.amount, a.currency)}</div>
                      <div className="mut ellipsis" style={{ fontSize: 12.5 }}>{fmtDate(x.date)}{x.note ? " · " + x.note : ""}</div>
                    </div>
                    {d != null && d !== 0 && <span className={"chip " + ((d > 0) !== liab ? "up" : "dn")} style={{ fontSize: 11.5 }}>{d > 0 ? "▲" : "▼"} {money(Math.abs(d), a.currency)}</span>}
                    <button className="iconbtn" style={{ width: 30, height: 30 }} title="Fix or delete" onClick={() => setVal(x)}><Icon name="edit" size={14} /></button>
                  </div>
                );
              })}
              {a.acquired_on && a.acquisition_cost != null && (
                <div style={{ display: "flex", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4", alignItems: "center" }}>
                  <div style={{ width: 9, height: 9, borderRadius: "50%", background: "#CBD5E1" }} />
                  <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>{money(a.acquisition_cost, a.currency)}</div><div className="mut" style={{ fontSize: 12.5 }}>Purchase price · {fmtDate(a.acquired_on)}</div></div>
                  <span className="chip g" style={{ fontSize: 11.5 }}>Acquired</span>
                </div>
              )}
            </div>
          </div>
          <RemindersCard a={a} />
          {!liab && <InsuranceCard a={a} />}
          <div className="card">
            <h3 style={{ marginBottom: 6 }}>Details</h3>
            {[
              ["ID", a.code],
              ["Owner", data.owners.length > 1 || shareOf(a) < 1 ? `${ownerOf(data, a)?.name ?? "Personal"}${shareOf(a) < 1 ? ` · ${shareLabel(shareOf(a) * 100)} share` : ""}` : null],
              ["Co-owners", (data.coOwners[a.id] ?? []).length ? (data.coOwners[a.id] ?? []).map((c) => `${c.name} ${shareLabel(c.share)}`).join(" · ") : null],
              [(a.owner_id || "me") === "me" ? "Your share of value" : "Owner's share of value", shareOf(a) < 1 && v.amount != null ? `${money(v.amount * shareOf(a), a.currency)} (${shareLabel(shareOf(a) * 100)} of ${money(v.amount, a.currency)})` : null],
              ["Yours through owners", (a.owner_id || "me") !== "me" && v.amount != null ? (() => { const w = weightOf(data, "me", a.id, asOf); return w > 0 ? `${money(v.amount * w, a.currency)} (${shareLabel(w * 100)})` : "None: you don't own a share of this owner"; })() : null],
              ["Category", cat?.name],
              ["Type", typeOf(data, a)?.name],
              [cat?.institution_label ?? "Institution", a.institution],
              [cat?.account_label ?? "Account number", a.account_no ? <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>{reveal ? a.account_no : maskAccount(a.account_no)}<button title={reveal ? "Hide" : "Show"} onClick={() => setReveal(!reveal)}><Icon name={reveal ? "eyeoff" : "eye"} size={14} /></button></span> : null],
              ...fields.map((f) => [f.label, f.kind === "number" && fv[f.id] && Number.isFinite(Number(fv[f.id])) ? Number(fv[f.id]).toLocaleString("en-US", { maximumFractionDigits: 4 }) : f.kind === "date" && fv[f.id] ? fmtDate(fv[f.id]) : fv[f.id]] as const),
              ...(fields.some((f) => f.label.toLowerCase().startsWith("area")) && v.amount && Number(fv[fields.find((f) => f.label.toLowerCase().startsWith("area"))!.id]) > 0
                ? [["Value per sqm", money(v.amount / Number(fv[fields.find((f) => f.label.toLowerCase().startsWith("area"))!.id]), a.currency)] as const] : []),
              ["Acquired", a.acquired_on ? fmtDate(a.acquired_on) : null],
              ["Currency", a.currency],
              ["Notes", a.notes],
            ].filter(([, x]) => x != null && x !== "").map(([k, x]) => (
              <div key={String(k)} style={{ display: "flex", padding: "9px 0", borderTop: "1px solid #F1F2F4", fontSize: 13.5, gap: 10 }}>
                <span className="mut" style={{ width: 130, flex: "none" }}>{k}</span><span style={{ fontWeight: 500, minWidth: 0, overflowWrap: "anywhere" }}>{x}</span>
              </div>
            ))}
            <div style={{ marginTop: 12, display: "flex", justifyContent: "flex-end" }}>
              <button className="btn ghost" style={{ color: "#DC2626", fontSize: 13 }} onClick={() => setConfirmDel(true)}><Icon name="trash" size={14} /> Delete asset</button>
            </div>
          </div>
        </div>
      </div>

      {editing && <AssetForm asset={a} onClose={() => setEditing(false)} />}
      {val && <ValuationEditor assetId={a.id} currency={a.currency} entry={val === "new" ? null : val} onClose={() => setVal(null)} />}
      {confirmDel && (
        <Modal title={`Delete ${a.name}?`} onClose={() => setConfirmDel(false)}>
          <div style={{ lineHeight: 1.6 }}>This removes the asset, its {vals.length} values and its files. If you sold or closed it, consider <b>Edit details → Status: Sold / closed</b> instead, which keeps its history.</div>
          <div className="modal-foot">
            <button className="pill" onClick={() => setConfirmDel(false)}>Keep it</button>
            <button className="btn danger" onClick={async () => { await deleteAsset(a.id); await reload(); toast("Deleted"); go({ name: "assets" }); }}>Delete permanently</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function ValuationEditor({ assetId, currency, entry, onClose }: { assetId: string; currency: string; entry: Valuation | null; onClose: () => void }) {
    const { data, reload, toast } = useApp();
    const [amt, setAmt] = useState(toTyping(entry?.amount));
    const [date, setDate] = useState(entry?.date ?? today());
    const [note, setNote] = useState(entry?.note ?? "");
    const [err, setErr] = useState("");
    const exists = (data.valuations[assetId] ?? []).find((x) => x.date === date && x.id !== entry?.id);
    const save = async () => {
      const n = parseMoney(amt);
      if (n == null) return setErr("Type an amount.");
      try {
        if (entry) await updateValuation(entry.id, assetId, date, n, note || null);
        else await saveValuation(assetId, date, n, note || null);
        await reload();
        toast("Saved");
        onClose();
      } catch (e) { setErr(friendlyError(e)); }
    };
    return (
      <Modal title={entry ? "Fix this value" : "Add a value"} onClose={onClose}>
        <div className="form-grid">
          <div className="field"><label>Value</label><MoneyInput className="input big" value={amt} onChange={setAmt} currency={currency} autoFocus onKeyDown={(e) => e.key === "Enter" && save()} /></div>
          <div className="field"><label>Value as of</label><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ height: 50 }} /></div>
          <div className="field" style={{ gridColumn: "1 / -1" }}><label>Note (optional)</label><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Q3 statement, appraisal by…" /></div>
        </div>
        {exists && <div className="chip warn" style={{ whiteSpace: "normal" }}>There is already a value on {fmtDate(date)} ({money(exists.amount, currency)}). Saving replaces it.</div>}
        {err && <div className="err">{err}</div>}
        <div className="modal-foot">
          {entry && <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={async () => { await deleteValuation(entry.id); await reload(); toast("Value deleted"); onClose(); }}><Icon name="trash" size={14} /> Delete this value</button>}
          <button className="pill" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save}>Save</button>
        </div>
      </Modal>
    );
  }

/** "Still to enter" line for data entry, with undo for checks marked not needed. */
function StillToEnter({ a, onEdit, onValue }: { a: Asset; onEdit: () => void; onValue: () => void }) {
  const { data, reload } = useApp();
  if (a.status === "closed") return null;
  const gaps = gapsOf(data, a, today()).filter((g) => g.check !== "docs"); // documents have their own checklist in Files
  const skipped = entrySkips(a);
  if (!gaps.length && !skipped.length) return null;
  return (
    <div className="card" style={{ padding: "10px 16px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
      {gaps.length > 0 && <>
        <Icon name="alert" size={15} color="#C2410C" />
        <span><b style={{ fontWeight: 650 }}>Still to enter:</b> {gaps.map((g) => g.label).join(" · ")}</span>
        {gaps.some((g) => g.check === "value") && <button className="pill" style={{ fontSize: 12, padding: "4px 10px" }} onClick={onValue}>Add value</button>}
        {gaps.some((g) => g.check !== "value") && <button className="pill" style={{ fontSize: 12, padding: "4px 10px" }} onClick={onEdit}>Fill in</button>}
      </>}
      {skipped.length > 0 && (
        <span className="mut" style={{ fontSize: 12, marginLeft: gaps.length ? "auto" : 0 }}>Not needed: {skipped.map((c) => (
          <button key={c} className="link" style={{ fontSize: 12, fontWeight: 500 }} title="Undo" onClick={async () => { await setEntrySkip(a, c, false); await reload(); }}>{checkInfo(c).group.replace(/^No /, "")} ✕</button>
        ))}</span>
      )}
    </div>
  );
}

/** "Needs a fresh value" for this asset, with snooze and "check yearly" (lib/stale.ts). */
function FreshLine({ a }: { a: Asset }) {
  const { data, reload, toast, asOf } = useApp();
  const x = staleInfo(data, a, asOf);
  if (!x) return null;
  const set = async (stmt: Parameters<typeof saveBatch>[0][number], msg: string) => { await saveBatch([stmt]); await reload(); toast(msg); };
  const own = a.stale_months ?? null;
  const parts: React.ReactNode[] = [];
  if (x.stale && x.reason !== "matured") {
    parts.push(<span key="s" style={{ color: "#92400E", fontWeight: 600 }}>Needs a fresh value: {x.reason === "no_value" ? "no value yet" : ageLabel(x.days)}</span>);
    parts.push(<button key="z" className="link" onClick={() => set(snoozeStmt(a, addMonths(asOf, 3)), `Reminder moved to ${fmtDate(addMonths(asOf, 3))}`)}>Remind me in 3 months</button>);
    if (own !== 12) parts.push(<button key="y" className="link" onClick={() => set(ownLimitStmt(a, 12), "Will ask for a new value once a year")}>Check yearly</button>);
  }
  if (x.snoozedUntil) parts.push(<span key="u" className="mut">Snoozed until {fmtDate(x.snoozedUntil)} <button className="link" onClick={() => set(snoozeStmt(a, null), "Snooze removed")}>Undo</button></span>);
  if (own) parts.push(<span key="o" className="mut">Asks for a new value every {limitLabel({ months: own })} <button className="link" onClick={() => set(ownLimitStmt(a, null), "Back to the category's limit")}>Use category limit</button></span>);
  if (!parts.length) return null;
  return <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", fontSize: 12.5, marginBottom: 6 }}>{parts}</div>;
}
