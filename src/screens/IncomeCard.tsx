// "Income & costs" on an asset's page: rent, dividends, dues, property tax, repairs…
import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { Icon } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, toTyping } from "../components/ui";
import { money, fmtDate, today, uid } from "../lib/format";
import { saveBatch, incomeSave, incomeDelete } from "../lib/repo";
import { INCOME_KINDS, kindOf, signed } from "../lib/income";
import type { Asset, IncomeLine } from "../lib/types";

export function IncomeCard({ a }: { a: Asset }) {
  const { data, go } = useApp();
  const [edit, setEdit] = useState<IncomeLine | null>(null);
  const lines = useMemo(() => [...(data.income?.[a.id] ?? [])].reverse(), [data, a.id]);
  const year = today().slice(0, 4);
  const inYear = lines.filter((x) => x.date.startsWith(year));
  const inc = inYear.filter((x) => !kindOf(x.kind).cost).reduce((s, x) => s + x.amount, 0);
  const cost = inYear.filter((x) => kindOf(x.kind).cost).reduce((s, x) => s + x.amount, 0);
  // Loans that secure this property: their interest this year.
  const loans = data.assets.filter((l) => l.secures_id === a.id);
  const interest = loans.reduce((s, l) => s + (data.loanPayments[l.id] ?? []).filter((p) => p.date.startsWith(year)).reduce((t, p) => t + (p.interest ?? 0), 0), 0);
  const sameCur = loans.every((l) => l.currency === a.currency);
  const last = lines[0];
  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h3 style={{ flex: 1 }}>Income &amp; costs</h3>
        <button className="pill" style={{ padding: "6px 11px" }} onClick={() => setEdit({ id: uid(), asset_id: a.id, date: today(), kind: last?.kind ?? (a.category_id === "property" ? "rent" : "dividend"), amount: last?.amount ?? 0, note: null })}><Icon name="plus" size={14} /> Add</button>
      </div>
      {(inYear.length > 0 || interest > 0) && (
        <div style={{ display: "flex", gap: 22, marginTop: 12, flexWrap: "wrap", fontSize: 13.5 }}>
          <div><div className="lbl" style={{ fontSize: 11 }}>{year} income</div><b className="up">{money(inc, a.currency)}</b></div>
          <div><div className="lbl" style={{ fontSize: 11 }}>Costs</div><b>{money(-cost, a.currency)}</b></div>
          {interest > 0 && sameCur && <div><div className="lbl" style={{ fontSize: 11 }}>Loan interest</div><b>{money(-interest, a.currency)}</b></div>}
          <div><div className="lbl" style={{ fontSize: 11 }}>Net{interest > 0 && sameCur ? " after interest" : ""}</div><b>{money(inc - cost - (sameCur ? interest : 0), a.currency)}</b></div>
          <button className="link" style={{ fontSize: 12.5, marginLeft: "auto" }} onClick={() => go({ name: "reports", view: "income" })}>Income report →</button>
        </div>
      )}
      {loans.length > 0 && <div className="mut" style={{ fontSize: 12, marginTop: 6 }}>Loan interest from {loans.map((l) => l.name).join(", ")} (recorded payments).</div>}
      <div style={{ marginTop: 10, maxHeight: 280, overflow: "auto" }}>
        {!lines.length && <div className="mut" style={{ fontSize: 13, padding: "6px 0" }}>Nothing yet. Add rent or dividends received, and costs such as dues, real property tax and repairs.</div>}
        {lines.map((x) => (
          <div key={x.id} style={{ display: "flex", gap: 10, padding: "8px 0", borderTop: "1px solid #F1F2F4", alignItems: "center", fontSize: 13.5 }}>
            <span style={{ width: 100 }}>{fmtDate(x.date, false)}</span>
            <span style={{ flex: 1 }}>{kindOf(x.kind).label}{x.note ? <span className="mut"> · {x.note}</span> : null}</span>
            <b className={signed(x) >= 0 ? "up" : ""}>{money(signed(x), a.currency, { sign: true })}</b>
            <button className="iconbtn" style={{ width: 28, height: 28 }} title="Edit" onClick={() => setEdit(x)}><Icon name="edit" size={13} /></button>
          </div>
        ))}
      </div>
      {edit && <IncomeDialog a={a} x={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function IncomeDialog({ a, x, onClose }: { a: Asset; x: IncomeLine; onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const exists = (data.income?.[a.id] ?? []).some((y) => y.id === x.id);
  const [date, setDate] = useState(x.date);
  const [kind, setKind] = useState(x.kind);
  const [amount, setAmount] = useState(x.amount ? toTyping(x.amount) : "");
  const [note, setNote] = useState(x.note ?? "");
  const amt = parseMoney(amount);
  const ok = !!date && amt != null && amt > 0;
  const save = async () => {
    if (!ok) return;
    await saveBatch([incomeSave({ ...x, date, kind, amount: Math.abs(amt!), note: note.trim() || null })]);
    await reload(); toast("Saved"); onClose();
  };
  return (
    <Modal title={exists ? "Edit income or cost" : `Income or cost: ${a.name}`} onClose={onClose}>
      <div className="form-grid">
        <div className="field"><label>What</label>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
            <optgroup label="Income">{INCOME_KINDS.filter((k) => !k.cost).map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</optgroup>
            <optgroup label="Cost">{INCOME_KINDS.filter((k) => k.cost).map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</optgroup>
          </select>
        </div>
        <div className="field"><label>Date</label><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="field"><label>Amount</label><MoneyInput value={amount} onChange={setAmount} currency={a.currency} autoFocus /></div>
        <div className="field"><label>Note (optional)</label><input className="input" value={note} placeholder={kindOf(kind).cost ? "e.g. OR no., contractor" : "e.g. tenant, month covered"} onChange={(e) => setNote(e.target.value)} /></div>
      </div>
      <div className="mut" style={{ fontSize: 12.5 }}>{kindOf(kind).cost ? "A cost: it is subtracted in the income report." : "Income: it is added in the income report."}</div>
      <div className="modal-foot">
        {exists && <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={async () => { await saveBatch([incomeDelete(x.id)]); await reload(); toast("Deleted"); onClose(); }}>Delete</button>}
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!ok} onClick={save}>Save</button>
      </div>
    </Modal>
  );
}
