// Panels on an asset's page: reminders, insurance, and (for loans) the payment log.
import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { Icon } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, toTyping } from "../components/ui";
import { money, fmtDate, today, uid } from "../lib/format";
import { saveBatch, loanPaymentSave, valuationUpsert, securesStmt } from "../lib/repo";
import { latestOnOrBefore, valueOf, isLiability } from "../lib/valuation";
import { allUpcoming, blankReminder, addMonths, monthName } from "../lib/reminders";
import type { Asset, Data, LoanPayment, Reminder } from "../lib/types";
import { ReminderForm, DoneDialog, Row } from "./Reminders";
import { PolicyForm, blankPolicy, coverageFor } from "./Insurance";

export function RemindersCard({ a }: { a: Asset }) {
  const { data } = useApp();
  const [edit, setEdit] = useState<Reminder | null>(null);
  const [done, setDone] = useState<Reminder | null>(null);
  const t = today();
  const items = useMemo(() => allUpcoming(data, t).filter((u) => u.asset?.id === a.id || u.policy?.asset_ids.includes(a.id)), [data, a.id, t]);
  const newOne = () => {
    const prop = a.category_id === "property";
    setEdit(blankReminder({
      asset_id: a.id, currency: a.currency, kind: prop ? "tax" : "payment", repeat: prop ? "yearly" : "none",
      title: prop ? `Real property tax, ${a.name}` : "", due_date: prop ? `${t.slice(0, 4)}-01-31` < t ? `${Number(t.slice(0, 4)) + 1}-01-31` : `${t.slice(0, 4)}-01-31` : t,
    }));
  };
  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center" }}><h3 style={{ flex: 1 }}>Reminders</h3><button className="btn ghost" onClick={newOne}><Icon name="plus" size={14} /> Add</button></div>
      {!items.length && <div className="mut" style={{ fontSize: 13, padding: "8px 0" }}>{a.category_id === "property" ? "Add the yearly property tax, and insurance renewals show up here too." : "Nothing coming up."}</div>}
      {items.slice(0, 6).map((u) => <Row key={u.key} u={u} onEdit={setEdit} onDone={setDone} compact />)}
      {edit && <ReminderForm r={edit} onClose={() => setEdit(null)} />}
      {done && <DoneDialog r={done} onClose={() => setDone(null)} />}
    </div>
  );
}

export function InsuranceCard({ a }: { a: Asset }) {
  const { data, asOf, go } = useApp();
  const [adding, setAdding] = useState(false);
  const { total, policies } = coverageFor(data, a.id, asOf);
  const v = valueOf(data, a, asOf);
  const active = policies.filter((p) => p.status === "active");
  const pctCovered = v.amount ? total / v.amount : null;
  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center" }}><h3 style={{ flex: 1 }}>Insurance</h3><button className="btn ghost" onClick={() => setAdding(true)}><Icon name="plus" size={14} /> {active.length ? "Add another policy" : "Add policy"}</button></div>
      {active.length > 0 && (() => {
        const companies = new Set(active.map((p) => p.insurer.trim().toLowerCase())).size;
        return <div className="mut" style={{ fontSize: 13, marginTop: 4 }}>Insured by {companies} {companies === 1 ? "company" : "companies"}{active.length > companies ? ` (${active.length} policies)` : ""}{total > 0 ? `, total cover ${money(total, a.currency)}` : ""}</div>;
      })()}
      {!active.length ? (
        <div className="mut" style={{ fontSize: 13, padding: "8px 0" }}>No policies linked. A property can have several (for example fire and earthquake from different insurers).</div>
      ) : (
        <>
          {v.amount != null && total > 0 && (
            <div style={{ margin: "8px 0 4px" }}>
              <div style={{ display: "flex", fontSize: 13, marginBottom: 5 }}><span style={{ flex: 1 }}>Insured {money(total, a.currency)} of {money(v.amount, a.currency)}</span><b>{pctCovered != null ? Math.round(pctCovered * 100) + "%" : ""}</b></div>
              <div style={{ height: 7, background: "#EEF0F3", borderRadius: 9 }}><div style={{ width: `${Math.min(100, (pctCovered ?? 0) * 100)}%`, height: 7, background: (pctCovered ?? 0) < 0.6 ? "#F59E0B" : "#10B981", borderRadius: 9 }} /></div>
              {(pctCovered ?? 1) < 0.6 && <div className="mut" style={{ fontSize: 12, marginTop: 5 }}>Coverage is well below the value. Land is usually not insured, so check what the policies cover.</div>}
            </div>
          )}
          {active.map((p) => (
            <div key={p.id} style={{ display: "flex", gap: 10, padding: "9px 0", borderTop: "1px solid #F1F2F4", alignItems: "center", cursor: "pointer" }} onClick={() => go({ name: "insurance", id: p.id })}>
              <Icon name="umbrella" size={16} color="#4338CA" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>{p.insurer}{p.kind ? " · " + p.kind : ""}</div>
                <div className="mut ellipsis" style={{ fontSize: 12 }}>{p.policy_no ?? ""}{p.asset_ids.length > 1 ? ` · also covers ${p.asset_ids.length - 1} other` : ""}</div>
              </div>
              <div style={{ textAlign: "right", fontSize: 12.5 }}><div style={{ fontWeight: 600 }}>{money(p.coverage, p.currency)}</div><div className="mut">ends {fmtDate(p.end_date, true)}</div></div>
            </div>
          ))}
        </>
      )}
      {adding && <PolicyForm p={blankPolicy(data, [a.id])} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** Loan terms, read from the loan's own fields (labels can be renamed, so match loosely). */
export function loanTerms(data: Data, a: Asset) {
  const fields = data.fields.filter((f) => f.category_id === a.category_id);
  const fv = data.fieldValues[a.id] ?? {};
  const num = (re: RegExp) => {
    const f = fields.find((x) => re.test(x.label));
    const n = f ? Number(String(fv[f.id] ?? "").replace(/[^0-9.\-]/g, "")) : NaN;
    return f && fv[f.id] && Number.isFinite(n) ? n : null;
  };
  return {
    original: num(/original/i) ?? a.acquisition_cost ?? null,
    rate: num(/interest/i),
    monthly: num(/monthly payment/i),
    term: num(/term/i),
    payDay: num(/payment day/i),
  };
}

/** Months left at this payment and rate: n = −ln(1 − rB/P) / ln(1 + r), with r the monthly rate. */
export function monthsLeft(balance: number, monthly: number | null, annualRate: number | null): number | null {
  if (!monthly || monthly <= 0 || balance <= 0) return balance <= 0 ? 0 : null;
  const r = (annualRate ?? 0) / 100 / 12;
  if (r <= 0) return Math.ceil(balance / monthly);
  const x = 1 - (r * balance) / monthly;
  if (x <= 0) return null; // the payment doesn't cover the interest
  return Math.ceil(-Math.log(x) / Math.log(1 + r) - 0.01); // a cent of rounding shouldn't add a month
}

export function LoanCard({ a }: { a: Asset }) {
  const { data, asOf, reload, toast } = useApp();
  const [paying, setPaying] = useState<LoanPayment | null>(null);
  const [remind, setRemind] = useState<Reminder | null>(null);
  const terms = loanTerms(data, a);
  const v = valueOf(data, a, asOf);
  const pays = [...(data.loanPayments[a.id] ?? [])].reverse();
  const balance = v.amount;
  const paidOff = terms.original && balance != null ? Math.max(0, Math.min(1, (terms.original - balance) / terms.original)) : null;
  const left = balance != null ? monthsLeft(balance, terms.monthly, terms.rate) : null;
  const interestPaid = pays.reduce((s, p) => s + (p.interest ?? 0), 0);
  const hasReminder = data.reminders.some((r) => r.asset_id === a.id && r.kind === "loan" && r.status === "open");
  const t = today();
  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h3 style={{ flex: 1 }}>Loan</h3>
        {!hasReminder && terms.monthly != null && (
          <button className="btn ghost" onClick={() => {
            const day = terms.payDay && terms.payDay >= 1 && terms.payDay <= 31 ? Math.round(terms.payDay) : Number(t.slice(8, 10));
            let due = `${t.slice(0, 8)}${String(Math.min(day, 28)).padStart(2, "0")}`;
            if (due < t) due = addMonths(due, 1);
            setRemind(blankReminder({ asset_id: a.id, kind: "loan", repeat: "monthly", title: `${a.name} payment`, amount: terms.monthly, currency: a.currency, due_date: due, lead_days: 7 }));
          }}><Icon name="bell" size={14} /> Monthly reminder</button>
        )}
        <button className="pill" style={{ padding: "6px 11px" }} onClick={() => setPaying({ id: uid(), asset_id: a.id, date: t, amount: terms.monthly ?? 0, interest: null, principal: null, note: null })}><Icon name="plus" size={14} /> Record payment</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 14, marginTop: 14 }}>
        <Stat label="Original amount" value={terms.original != null ? money(terms.original, a.currency) : "—"} />
        <Stat label="Interest rate" value={terms.rate != null ? terms.rate + "% a year" : "—"} />
        <Stat label="Monthly payment" value={terms.monthly != null ? money(terms.monthly, a.currency) : "—"} />
        <Stat label="Paid off by" value={left == null ? "—" : left === 0 ? "Paid off" : monthName(addMonths(t, left))} note={left ? `about ${left} payments left (estimate)` : undefined} />
      </div>
      {paidOff != null && (
        <div style={{ marginTop: 14 }}>
          <div style={{ display: "flex", fontSize: 13, marginBottom: 5 }}><span style={{ flex: 1 }}>Paid off {money((terms.original ?? 0) - (balance ?? 0), a.currency)} of {money(terms.original, a.currency)}</span><b>{Math.round(paidOff * 100)}%</b></div>
          <div style={{ height: 7, background: "#EEF0F3", borderRadius: 9 }}><div style={{ width: `${paidOff * 100}%`, height: 7, background: "#10B981", borderRadius: 9 }} /></div>
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 14, fontSize: 13.5 }}>
        <span className="lbl" style={{ fontSize: 11 }}>Secures</span>
        <select className="input sm" style={{ maxWidth: 320 }} value={a.secures_id ?? ""} onChange={async (e) => { await saveBatch([securesStmt(a.id, e.target.value || null)]); await reload(); toast(e.target.value ? "Linked: its interest now counts against that property's rent" : "Link removed"); }}>
          <option value="">No property (e.g. a car or personal loan)</option>
          {data.assets.filter((x) => !isLiability(data, x) && x.status === "active").sort((x, y) => (x.category_id === "property" ? 0 : 1) - (y.category_id === "property" ? 0 : 1) || x.name.localeCompare(y.name)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <span className="mut" style={{ fontSize: 12 }}>Interest paid then counts against that property's income.</span>
      </div>
      {terms.original == null && terms.monthly == null && <div className="mut" style={{ fontSize: 12.5, marginTop: 10 }}>Add the original amount, interest rate and monthly payment in Edit details to see the payoff estimate.</div>}
      <div style={{ marginTop: 16 }}>
        <div style={{ display: "flex", alignItems: "center" }}><div className="lbl" style={{ flex: 1 }}>Payments</div>{interestPaid > 0 && <span className="mut" style={{ fontSize: 12.5 }}>Interest paid so far {money(interestPaid, a.currency)}</span>}</div>
        {!pays.length && <div className="mut" style={{ fontSize: 13, padding: "8px 0" }}>No payments recorded yet.</div>}
        <div style={{ maxHeight: 280, overflow: "auto" }}>
          {pays.map((p) => (
            <div key={p.id} style={{ display: "flex", gap: 10, padding: "8px 0", borderTop: "1px solid #F1F2F4", alignItems: "center", fontSize: 13.5 }}>
              <span style={{ width: 110 }}>{fmtDate(p.date)}</span>
              <b style={{ flex: 1 }}>{money(p.amount, a.currency)}</b>
              <span className="mut" style={{ fontSize: 12.5 }}>{p.principal != null ? `principal ${money(p.principal, a.currency)}` : ""}{p.interest != null ? ` · interest ${money(p.interest, a.currency)}` : ""}{p.note ? ` · ${p.note}` : ""}</span>
              <button className="iconbtn" style={{ width: 28, height: 28 }} title="Edit" onClick={() => setPaying(p)}><Icon name="edit" size={13} /></button>
            </div>
          ))}
        </div>
      </div>
      {paying && <PaymentDialog a={a} p={paying} rate={terms.rate} onClose={() => setPaying(null)} />}
      {remind && <ReminderForm r={remind} onClose={() => setRemind(null)} />}
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div><div className="lbl" style={{ fontSize: 11 }}>{label}</div><div style={{ fontWeight: 700, fontSize: 15.5, marginTop: 4 }}>{value}</div>{note && <div className="mut" style={{ fontSize: 11.5 }}>{note}</div>}</div>;
}

function PaymentDialog({ a, p, rate, onClose }: { a: Asset; p: LoanPayment; rate: number | null; onClose: () => void }) {
  const { data, reload, toast, asOf, setAsOf } = useApp();
  const exists = (data.loanPayments[a.id] ?? []).some((x) => x.id === p.id);
  const [date, setDate] = useState(p.date);
  const [amount, setAmount] = useState(toTyping(p.amount || null));
  const prevBal = latestOnOrBefore((data.valuations[a.id] ?? []).filter((v) => v.date < date), date)?.amount ?? null;
  // Interest for one month on the balance before this payment: balance × (annual rate ÷ 12).
  const estInterest = prevBal != null && rate ? Math.round(prevBal * (rate / 100 / 12) * 100) / 100 : null;
  const [interest, setInterest] = useState(p.interest != null ? toTyping(p.interest) : "");
  const [note, setNote] = useState(p.note ?? "");
  const [updateBal, setUpdateBal] = useState(!exists);
  const amt = parseMoney(amount);
  const int = interest ? parseMoney(interest) : estInterest;
  const principal = amt != null ? Math.max(0, amt - (int ?? 0)) : null;
  const newBal = prevBal != null && principal != null ? Math.max(0, Math.round((prevBal - principal) * 100) / 100) : null;
  const save = async () => {
    if (amt == null || amt <= 0) return;
    const stmts = [loanPaymentSave({ ...p, date, amount: amt, interest: int ?? null, principal, note: note || null })];
    if (updateBal && newBal != null) stmts.push(valuationUpsert(a.id, date, newBal, "after payment", null));
    await saveBatch(stmts);
    await reload();
    if (updateBal && newBal != null && date > asOf) setAsOf(date);
    toast(updateBal && newBal != null ? `Payment saved. Balance now ${money(newBal, a.currency)}` : "Payment saved");
    onClose();
  };
  return (
    <Modal title={exists ? "Edit payment" : `Record a payment: ${a.name}`} onClose={onClose}>
      <div className="form-grid">
        <div className="field"><label>Paid on</label><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="field"><label>Amount paid</label><MoneyInput value={amount} onChange={setAmount} currency={a.currency} autoFocus /></div>
        <div className="field"><label>Interest part</label><MoneyInput value={interest} onChange={setInterest} currency={a.currency} placeholder={estInterest != null ? toTyping(estInterest) + " (estimate)" : "from your statement"} /></div>
        <div className="field"><label>Note (optional)</label><input className="input" value={note} placeholder="e.g. OR no." onChange={(e) => setNote(e.target.value)} /></div>
      </div>
      <div className="mut" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
        {estInterest != null && !interest ? <>Interest estimate: {money(prevBal, a.currency)} × {rate}% ÷ 12 = {money(estInterest, a.currency)}. Type the figure from your statement if you have it.<br /></> : null}
        {principal != null && <>Principal part: {money(principal, a.currency)}.</>}
      </div>
      {newBal != null && (
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
          <input type="checkbox" checked={updateBal} onChange={(e) => setUpdateBal(e.target.checked)} /> Update the balance owed to {money(newBal, a.currency)} on {fmtDate(date)}
        </label>
      )}
      <div className="modal-foot">
        {exists && <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={async () => { await saveBatch([{ sql: "DELETE FROM loan_payments WHERE id=?", params: [p.id] }]); await reload(); toast("Payment deleted. The balance history was not changed."); onClose(); }}>Delete</button>}
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={amt == null || amt <= 0} onClick={save}>Save payment</button>
      </div>
    </Modal>
  );
}
