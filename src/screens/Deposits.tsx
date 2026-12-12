// Time deposit card on an asset's page: the current term with interest, final tax and net yield,
// what to do at maturity (roll over, withdraw, change terms), and every past term.

import { useState } from "react";
import { useApp } from "../lib/store";
import { Icon } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, toTyping } from "../components/ui";
import { money, fmtDate, today } from "../lib/format";
import { saveBatch, valuationUpsert } from "../lib/repo";
import { valueOf } from "../lib/valuation";
import { daysUntil } from "../lib/reminders";
import type { Asset } from "../lib/types";
import {
  type DepositTerm, type TermUnit, type AtMaturity, DEFAULT_TAX,
  termMath, termLabel, termsOf, currentTerm, rolloverDraft, maturityFrom, termUpsert, maturityFieldStmt,
  rolloverStmts, undoRolloverStmts, termFromNotes, blankTerm,
} from "../lib/deposits";

const m2 = (v: number | null | undefined, c: string) => money(v, c, { decimals: 2 });
const pctTxt = (v: number) => `${Math.round(v * 10000) / 10000}%`;

export function DepositCard({ a }: { a: Asset }) {
  const { data, reload, toast, asOf } = useApp();
  const [edit, setEdit] = useState<DepositTerm | null>(null);
  const [roll, setRoll] = useState<DepositTerm | null>(null);
  const [withdraw, setWithdraw] = useState<DepositTerm | null>(null);
  const [math, setMath] = useState(false);
  const cur = currentTerm(data, a.id);
  const past = termsOf(data, a.id).filter((t) => t.outcome).sort((x, y) => y.start_date.localeCompare(x.start_date));
  const t0 = today();
  const c = a.currency;

  const startTerms = () => {
    // Pre-fill from what is already known: the v0.8.0 notes line, the Maturity date box, the latest value.
    const n = termFromNotes(a.notes);
    const mf = data.fields.find((f) => f.category_id === a.category_id && /maturity/i.test(f.label));
    const maturity = n.maturity_date ?? (mf ? data.fieldValues[a.id]?.[mf.id] : undefined) ?? "";
    const v = valueOf(data, a, asOf);
    setEdit(blankTerm(a, {
      ...n, maturity_date: maturity, start_date: n.start_date ?? "",
      term_n: n.term_n ?? (n.start_date && maturity ? daysUntil(n.start_date, maturity) : 0), term_unit: n.term_unit ?? "days",
      principal: v.amount ?? 0,
    }));
  };

  if (a.status === "closed" && !cur && !past.length) return null;
  const m = cur ? termMath(cur) : null;
  const matured = cur && cur.maturity_date <= t0;
  const left = cur ? daysUntil(t0, cur.maturity_date) : 0;
  const canUndo = !!undoRolloverStmts(data, a);

  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h3 style={{ flex: 1 }}>Time deposit</h3>
        {cur && <button className="pill" style={{ padding: "6px 11px" }} onClick={() => setEdit(cur)}><Icon name="edit" size={13} /> Change terms</button>}
      </div>

      {!cur && a.status !== "closed" && (
        <div style={{ marginTop: 10 }}>
          <div className="mut" style={{ fontSize: 13.5 }}>Add the rate and dates from the certificate to see the interest after the 20% tax, the net yield, and to roll it over in one step at maturity.</div>
          <button className="btn" style={{ marginTop: 10 }} onClick={startTerms}><Icon name="plus" size={14} /> Add the terms</button>
        </div>
      )}

      {cur && m && (
        <>
          {matured ? (
            <div className="td-banner">
              <b>Matured on {fmtDate(cur.maturity_date)}.</b> What did you do with it?
              <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                <button className="btn" onClick={() => setRoll(rolloverDraft(cur))}>Roll over</button>
                <button className="pill" onClick={() => setWithdraw(cur)}>Withdraw</button>
              </div>
            </div>
          ) : (
            <div className="mut" style={{ fontSize: 13, marginTop: 4 }}>
              {termLabel(cur)}, {fmtDate(cur.start_date)} to {fmtDate(cur.maturity_date)} · matures in {left} day{left === 1 ? "" : "s"}
              {cur.cert_no ? ` · no. ${cur.cert_no}` : ""}
            </div>
          )}
          <div className="td-grid">
            <Line label="Principal" value={m2(cur.principal, c)} />
            <Line label="Rate" value={`${pctTxt(cur.rate)} a year`} />
            <Line label="Interest before tax" value={m2(m.gross, c)} />
            <Line label={cur.tax_rate ? `Final tax, ${pctTxt(cur.tax_rate)}` : "Final tax (exempt)"} value={cur.tax_rate ? "−" + m2(m.tax, c) : m2(0, c)} />
            <Line label="Interest you receive" value={m2(m.net, c)} strong />
            <Line label="Net yield" value={`${pctTxt(m.netYield)} a year`} strong />
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
            <span className="mut" style={{ fontSize: 12.5 }}>At maturity: {m2(m.atMaturity, c)} ({cur.at_maturity === "add" ? "interest added to the deposit" : "interest paid out"})</span>
            <span style={{ flex: 1 }} />
            <button className="link" style={{ fontSize: 12.5 }} onClick={() => setMath((x) => !x)}>{math ? "Hide" : "Show"} the math</button>
          </div>
          {math && (
            <div className="td-math">
              {m2(cur.principal, c)} × {pctTxt(cur.rate)} × {m.days} days ÷ {cur.basis} = {m2(m.gross, c)}<br />
              {m2(m.gross, c)} × {pctTxt(cur.tax_rate)} = {m2(m.tax, c)} tax<br />
              {m2(m.gross, c)} − {m2(m.tax, c)} = {m2(m.net, c)}<br />
              {pctTxt(cur.rate)} × (1 − {pctTxt(cur.tax_rate)}) = {pctTxt(m.netYield)} net yield
            </div>
          )}
        </>
      )}

      {past.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            <div className="lbl" style={{ flex: 1 }}>Past terms</div>
            {canUndo && <button className="link" style={{ fontSize: 12.5 }} onClick={async () => {
              await saveBatch(undoRolloverStmts(data, a)!); await reload(); toast("Rollover undone. The earlier term is current again.");
            }}>Undo last rollover</button>}
          </div>
          {past.map((t) => {
            const pm = termMath(t);
            return (
              <div key={t.id} className="td-past">
                <span style={{ width: 190 }}>{fmtDate(t.start_date)} to {fmtDate(t.maturity_date)}</span>
                <span style={{ flex: 1 }}>{m2(t.principal, c)} at {pctTxt(t.rate)}</span>
                <span className="mut" style={{ fontSize: 12.5 }}>received {m2(t.interest_received ?? pm.net, c)} · {t.outcome === "rolled" ? "rolled over" : "withdrawn"}{t.cert_no ? ` · no. ${t.cert_no}` : ""}</span>
              </div>
            );
          })}
        </div>
      )}

      {edit && <TermDialog a={a} t={edit} isNew={!termsOf(data, a.id).some((x) => x.id === edit.id)} onClose={() => setEdit(null)} />}
      {roll && cur && <RolloverDialog a={a} old={cur} draft={roll} onClose={() => setRoll(null)} />}
      {withdraw && <WithdrawDialog a={a} t={withdraw} onClose={() => setWithdraw(null)} />}
    </div>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div className="td-line"><span className="mut">{label}</span><b style={{ fontWeight: strong ? 700 : 600 }}>{value}</b></div>;
}

/** The boxes for one term, with the interest worked out live. Used for new terms, changes, and rollovers. */
function TermFields({ a, t, set }: { a: Asset; t: TermText; set: (p: Partial<TermText>) => void }) {
  const preview = toTerm(t);
  const pm = preview ? termMath(preview) : null;
  const c = a.currency;
  return (
    <>
      <div className="form-grid">
        <div className="field"><label>Principal</label><MoneyInput value={t.principal} onChange={(v) => set({ principal: v })} currency={c} /></div>
        <div className="field"><label>Rate (% a year, before tax)</label><input className="input" inputMode="decimal" value={t.rate} onChange={(e) => set({ rate: e.target.value })} placeholder="e.g. 5.5" /></div>
        <div className="field"><label>Start date</label><input className="input" type="date" value={t.start} onChange={(e) => set({ start: e.target.value, ...(t.n && e.target.value ? { maturity: maturityFrom(e.target.value, Number(t.n), t.unit) } : {}) })} /></div>
        <div className="field"><label>Term</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input className="input" inputMode="numeric" style={{ maxWidth: 90 }} value={t.n} onChange={(e) => { const n = e.target.value.replace(/\D/g, ""); set({ n, ...(n && t.start ? { maturity: maturityFrom(t.start, Number(n), t.unit) } : {}) }); }} />
            <select className="input" value={t.unit} onChange={(e) => { const unit = e.target.value as TermUnit; set({ unit, ...(t.n && t.start ? { maturity: maturityFrom(t.start, Number(t.n), unit) } : {}) }); }}>
              <option value="days">days</option><option value="months">months</option><option value="years">years</option>
            </select>
          </div>
        </div>
        <div className="field"><label>Maturity date</label><input className="input" type="date" value={t.maturity} onChange={(e) => set({ maturity: e.target.value })} /></div>
        <div className="field"><label>Certificate no. (optional)</label><input className="input" value={t.cert} onChange={(e) => set({ cert: e.target.value })} /></div>
        <div className="field"><label>Final tax</label>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input className="input" inputMode="decimal" style={{ maxWidth: 90 }} value={t.tax} onChange={(e) => set({ tax: e.target.value })} /> <span className="mut">%</span>
            <button type="button" className={"filter" + (t.tax === "0" ? " on" : "")} onClick={() => set({ tax: t.tax === "0" ? String(DEFAULT_TAX) : "0" })}>Exempt</button>
          </div>
        </div>
        <div className="field"><label>Interest counted on</label>
          <div style={{ display: "flex", gap: 6 }}>
            {([365, 360] as const).map((b) => <button type="button" key={b} className={"filter" + (t.basis === b ? " on" : "")} onClick={() => set({ basis: b })}>{b}-day year</button>)}
          </div>
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>At maturity</label>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" className={"filter" + (t.at === "add" ? " on" : "")} onClick={() => set({ at: "add" })}>Interest added to the deposit</button>
            <button type="button" className={"filter" + (t.at === "paid" ? " on" : "")} onClick={() => set({ at: "paid" })}>Interest paid out</button>
          </div>
        </div>
      </div>
      {pm && preview ? (
        <div className="td-preview">
          {pm.days} days · interest {m2(pm.gross, c)} − tax {m2(pm.tax, c)} = <b>{m2(pm.net, c)}</b> · net yield <b>{pctTxt(pm.netYield)}</b> a year · at maturity {m2(pm.atMaturity, c)}
        </div>
      ) : <div className="mut" style={{ fontSize: 12.5 }}>Fill in the principal, rate and dates to see the interest after tax.</div>}
    </>
  );
}

interface TermText { principal: string; rate: string; start: string; n: string; unit: TermUnit; maturity: string; cert: string; tax: string; basis: 365 | 360; at: AtMaturity }
const toText = (t: DepositTerm): TermText => ({
  principal: t.principal ? toTyping(t.principal) : "", rate: t.rate ? String(t.rate) : "", start: t.start_date, n: t.term_n ? String(t.term_n) : "", unit: t.term_unit,
  maturity: t.maturity_date, cert: t.cert_no ?? "", tax: String(t.tax_rate), basis: t.basis, at: t.at_maturity,
});
function toTerm(x: TermText, base?: DepositTerm): DepositTerm | null {
  const principal = parseMoney(x.principal), rate = Number(x.rate.replace(/[^0-9.]/g, "")), tax = Number(x.tax.replace(/[^0-9.]/g, ""));
  if (!principal || principal <= 0 || !x.rate || !Number.isFinite(rate) || !x.start || !x.maturity || x.maturity <= x.start || !Number.isFinite(tax) || tax > 100) return null;
  const days = daysUntil(x.start, x.maturity);
  return {
    ...(base ?? ({} as DepositTerm)), start_date: x.start, maturity_date: x.maturity, principal, rate, tax_rate: tax, basis: x.basis, at_maturity: x.at,
    term_n: x.n ? Number(x.n) : days, term_unit: x.n ? x.unit : "days", cert_no: x.cert.trim() || null,
  };
}

function TermDialog({ a, t, isNew, onClose }: { a: Asset; t: DepositTerm; isNew: boolean; onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const [x, setX] = useState(() => toText(t));
  const term = toTerm(x, t);
  const save = async () => {
    if (!term) return;
    const stmts = [termUpsert(term), ...maturityFieldStmt(data, a, term.maturity_date)];
    // A new deposit is worth its principal from its start date (it stays there until maturity).
    if (isNew && !(data.valuations[a.id] ?? []).length) stmts.push(valuationUpsert(a.id, term.start_date, term.principal, null, null));
    await saveBatch(stmts);
    await reload();
    toast(isNew ? "Terms saved" : "Terms updated");
    onClose();
  };
  return (
    <Modal title={isNew ? `Time deposit terms: ${a.name}` : `Change terms: ${a.name}`} onClose={onClose} wide>
      <TermFields a={a} t={x} set={(p) => setX((v) => ({ ...v, ...p }))} />
      <div className="modal-foot">
        {!isNew && <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={async () => {
          await saveBatch([{ sql: "DELETE FROM deposit_terms WHERE id=?", params: [t.id] }]); await reload(); toast("Terms removed. Values and files were not changed."); onClose();
        }}>Remove terms</button>}
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!term} onClick={save}>Save terms</button>
      </div>
    </Modal>
  );
}

function RolloverDialog({ a, old, draft, onClose }: { a: Asset; old: DepositTerm; draft: DepositTerm; onClose: () => void }) {
  const { data, reload, toast, asOf, setAsOf } = useApp();
  const om = termMath(old);
  const [x, setX] = useState(() => toText(draft));
  const [received, setReceived] = useState(toTyping(om.net));
  const recv = parseMoney(received);
  const next = toTerm(x, draft);
  // Switching between "added" and "paid out" moves the principal, unless it was typed over.
  const setAt = (at: AtMaturity) => {
    const auto = parseMoney(x.principal);
    const addP = Math.round((old.principal + (recv ?? om.net)) * 100) / 100;
    const was = x.at === "add" ? addP : old.principal;
    setX((v) => ({ ...v, at, principal: auto === was ? toTyping(at === "add" ? addP : old.principal) : v.principal }));
  };
  const save = async () => {
    if (!next) return;
    await saveBatch(rolloverStmts(data, a, old, next, recv, (id, d, amt, note) => valuationUpsert(id, d, amt, note, null)));
    await reload();
    if (next.start_date > asOf) setAsOf(next.start_date);
    toast(`Rolled over to ${fmtDate(next.maturity_date)}. The old term is in Past terms.`);
    onClose();
  };
  return (
    <Modal title={`Roll over: ${a.name}`} onClose={onClose} wide>
      <div className="td-preview" style={{ marginTop: -6 }}>
        Old term {fmtDate(old.start_date)} to {fmtDate(old.maturity_date)}: {m2(old.principal, a.currency)} at {pctTxt(old.rate)}.
        <span style={{ display: "inline-flex", gap: 6, alignItems: "center", marginLeft: 8 }}>Interest received after tax
          <span style={{ width: 170, display: "inline-block" }}><MoneyInput value={received} onChange={setReceived} currency={a.currency} /></span></span>
      </div>
      <div className="lbl" style={{ marginTop: 4 }}>New term (type the new rate from the bank)</div>
      <TermFields a={a} t={x} set={(p) => (p.at ? setAt(p.at) : setX((v) => ({ ...v, ...p })))} />
      <div className="mut" style={{ fontSize: 12.5 }}>Saving records the deposit's value as {next ? m2(next.principal, a.currency) : "the new principal"} on {fmtDate(x.start)} and moves the maturity reminder. You can undo it from Past terms.</div>
      <div className="modal-foot"><button className="pill" onClick={onClose}>Cancel</button><button className="btn" disabled={!next} onClick={save}>Roll over</button></div>
    </Modal>
  );
}

function WithdrawDialog({ a, t, onClose }: { a: Asset; t: DepositTerm; onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const m = termMath(t);
  const early = t.maturity_date > today();
  const [date, setDate] = useState(early ? today() : t.maturity_date);
  const [received, setReceived] = useState(toTyping(early ? 0 : m.net));
  const [note, setNote] = useState("");
  const recv = parseMoney(received) ?? 0;
  const save = async () => {
    const stmts = [
      termUpsert({ ...t, outcome: "withdrawn", interest_received: recv, note: note.trim() || null }),
      // The value on the day it was paid out, then the asset is closed (it counts as 0 from then on).
      valuationUpsert(a.id, date < t.maturity_date ? date : t.maturity_date, Math.round((t.principal + recv) * 100) / 100, "withdrawn", null),
      { sql: "UPDATE assets SET status='closed', closed_on=? WHERE id=?", params: [date, a.id] },
      ...maturityFieldStmt(data, a, null),
    ];
    await saveBatch(stmts);
    await reload();
    toast(`${a.name} marked withdrawn and closed. You can reopen it in Edit details.`);
    onClose();
  };
  return (
    <Modal title={`Withdraw: ${a.name}`} onClose={onClose}>
      <div className="form-grid">
        <div className="field"><label>Withdrawn on</label><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="field"><label>Interest received after tax</label><MoneyInput value={received} onChange={setReceived} currency={a.currency} /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Where the money went (optional)</label><input className="input" value={note} placeholder="e.g. moved to BPI savings" onChange={(e) => setNote(e.target.value)} /></div>
      </div>
      <div className="mut" style={{ fontSize: 12.5 }}>
        {early ? "Before maturity: banks usually pay little or no interest. Type what you got." : `Expected: ${m2(m.net, a.currency)} after tax.`} Total paid out: {m2(t.principal + recv, a.currency)}.
      </div>
      <div className="modal-foot"><button className="pill" onClick={onClose}>Cancel</button><button className="btn" onClick={save}>Withdraw and close</button></div>
    </Modal>
  );
}

