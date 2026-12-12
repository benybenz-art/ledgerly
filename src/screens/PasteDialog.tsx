import { useMemo, useState } from "react";
import { Modal, toTyping } from "../components/ui";
import { Icon } from "../components/Icon";
import { parsePaste, PROBLEM_LABEL } from "../lib/paste";
import { latestOnOrBefore } from "../lib/valuation";
import { money, fmtDate } from "../lib/format";
import type { Asset, Data } from "../lib/types";

/**
 * Preview of values pasted from Excel. "Fill in" only puts them in the Update values boxes;
 * nothing is saved until Review & save.
 */
export default function PasteDialog({ data, text: initial, order, available, startId, dateOf, warnPct, onFill, onClose }: {
  data: Data;
  text: string;
  order: Asset[]; // the rows as shown on screen
  available: Set<string>; // assets that can take a value on this date
  startId: string | null;
  dateOf: (id: string) => string;
  warnPct: number;
  onFill: (items: { id: string; amount: string; note: string | null }[]) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const [off, setOff] = useState<Set<number>>(new Set());
  const res = useMemo(() => parsePaste(text, data.assets, order.map((a) => a.id), startId, available), [text, data, order, startId, available]);
  const byId = useMemo(() => new Map(data.assets.map((a) => [a.id, a])), [data]);

  const rows = res.rows.map((r) => {
    const a = r.assetId ? byId.get(r.assetId) ?? null : null;
    const prev = a ? latestOnOrBefore(data.valuations[a.id], dateOf(a.id)) : null;
    const pct = r.amount != null && prev?.amount ? ((r.amount - prev.amount) / Math.abs(prev.amount)) * 100 : null;
    const big = pct != null && Math.abs(pct) > warnPct;
    const usable = !!a && r.amount != null && !r.problem;
    return { r, a, prev, pct, big, usable };
  });
  // Rows with a problem, or a big change, start unticked.
  const ticked = (i: number) => rows[i].usable && (off.has(i) ? false : !rows[i].big || off.has(-1 - i));
  const toggle = (i: number) => setOff((s) => {
    const n = new Set(s);
    if (rows[i].big) { if (n.has(-1 - i)) n.delete(-1 - i); else n.add(-1 - i); }
    else if (n.has(i)) n.delete(i); else n.add(i);
    return n;
  });
  const chosen = rows.filter((_, i) => ticked(i));
  const blanks = rows.filter((x) => x.a && x.r.amount == null && !x.r.problem).length;

  return (
    <Modal title="Paste from Excel" onClose={onClose} wide>
      <div className="mut" style={{ fontSize: 13, lineHeight: 1.5 }}>
        Copy two columns in Excel, <b>Asset ID</b> and <b>new value</b>, and paste them here. The order doesn't matter.
        A single column of values also works: it fills in from {startId ? <b>{byId.get(startId)?.name}</b> : "the first asset"} downward, in the order on screen.
      </div>
      <textarea className="input" rows={4} value={text} onChange={(e) => { setText(e.target.value); setOff(new Set()); }}
        placeholder={"BANK-05-01\t1,250,000.00\nBANK-05-02\t503,112.40"} style={{ fontFamily: "var(--mono, monospace)", fontSize: 12.5 }} autoFocus={!initial} />
      {res.rows.length > 0 && (
        <>
          <div className="mut" style={{ fontSize: 12.5 }}>
            {res.mode === "by_id" ? "Matched by Asset ID." : "No Asset IDs found, so the values fill in screen order."}
            {res.skippedHeader ? " The first line looked like headings and was skipped." : ""}
            {blanks ? ` ${blanks} blank ${blanks === 1 ? "cell keeps its" : "cells keep their"} last value.` : ""}
          </div>
          <div style={{ maxHeight: 340, overflow: "auto", border: "1px solid #f1f2f4", borderRadius: 10 }}>
            <table className="tbl">
              <thead><tr><th /><th>{res.mode === "by_id" ? "ID" : "Line"}</th><th>Asset</th><th className="num">Last</th><th className="num">New</th><th className="num">Change</th><th /></tr></thead>
              <tbody>
                {rows.map(({ r, a, prev, pct, big, usable }, i) => (
                  <tr key={i} style={{ opacity: usable || (a && r.amount == null && !r.problem) ? 1 : 0.75 }}>
                    <td>{usable && <input type="checkbox" checked={ticked(i)} onChange={() => toggle(i)} aria-label={`Use line ${r.line}`} />}</td>
                    <td style={{ fontFamily: "var(--mono, monospace)", fontSize: 12 }}>{r.idText ?? r.line}</td>
                    <td className="ellipsis" style={{ maxWidth: 220 }}>{a?.name ?? <span className="mut">—</span>}</td>
                    <td className="num mut">{a && prev ? <>{money(prev.amount, a.currency)}<div style={{ fontSize: 11 }}>{fmtDate(prev.date, false)}</div></> : "—"}</td>
                    <td className="num" style={{ fontWeight: 600 }}>{a && r.amount != null ? money(r.amount, a.currency) : r.raw ? <span className="mut">{r.raw}</span> : <span className="mut">blank</span>}</td>
                    <td className="num">{pct != null ? <span className={pct >= 0 ? "up" : "dn"}>{pct >= 0 ? "▲" : "▼"} {Math.abs(pct).toFixed(1)}%</span> : "—"}</td>
                    <td>
                      {r.problem && <span className="chip warn" style={{ fontSize: 11.5 }}><Icon name="alert" size={12} /> {PROBLEM_LABEL[r.problem]}</span>}
                      {!r.problem && big && <span className="chip warn" style={{ fontSize: 11.5 }} title="Tick it if the change is right"><Icon name="alert" size={12} /> Over {warnPct}%</span>}
                      {!r.problem && a && r.amount == null && <span className="chip g" style={{ fontSize: 11.5 }}>No change</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="modal-foot">
        <span className="mut" style={{ fontSize: 12.5, marginRight: "auto" }}>Nothing is saved yet. You'll still review before saving.</span>
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!chosen.length} onClick={() => onFill(chosen.map(({ r }) => ({ id: r.assetId!, amount: toTyping(r.amount), note: r.note })))}>
          Fill in {chosen.length} value{chosen.length === 1 ? "" : "s"}
        </button>
      </div>
    </Modal>
  );
}
