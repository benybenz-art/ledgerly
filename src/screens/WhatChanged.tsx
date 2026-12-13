// Reports → What changed: one month's change in net worth, split into its parts.
import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { money, fmtDate, today } from "../lib/format";
import { AssetIcon } from "../components/ui";
import { isLiability } from "../lib/valuation";
import { monthChange, monthsWithData, monthTitle, PART_LABEL, type PartKey } from "../lib/changes";

const ORDER: PartKey[] = ["value", "fx", "added", "closed", "loans"];

export default function WhatChanged({ month: initial }: { month?: string }) {
  const { data, go } = useApp();
  const base = data.settings.base_currency;
  const t = today();
  const months = useMemo(() => monthsWithData(data, t), [data, t]);
  const [month, setMonth] = useState(initial ?? previousMonth(t));
  const c = useMemo(() => monthChange(data, month, t), [data, month, t]);
  const max = Math.max(1, ...ORDER.map((k) => Math.abs(c.parts[k])));
  const up = c.movers.filter((m) => m.amount > 0).slice(0, 5);
  const down = c.movers.filter((m) => m.amount < 0).slice(0, 5);
  const options = [...new Set([month, ...months])].sort().reverse();

  return (
    <>
      <div className="card" style={{ display: "flex", gap: 28, alignItems: "center", flexWrap: "wrap" }}>
        <div className="field"><label>Month</label>
          <select className="input" value={month} onChange={(e) => setMonth(e.target.value)} style={{ minWidth: 200 }}>
            {options.map((m) => <option key={m} value={m}>{monthTitle(m)}{m === t.slice(0, 7) ? " (so far)" : ""}</option>)}
          </select>
        </div>
        <div style={{ display: "flex", gap: 28, marginLeft: "auto", flexWrap: "wrap" }}>
          <div><div className="lbl">Start · {fmtDate(c.start, false)}</div><div style={{ fontSize: 18, fontWeight: 650, marginTop: 4 }}>{money(c.nwStart, base)}</div></div>
          <div><div className="lbl">End · {fmtDate(c.end, false)}</div><div style={{ fontSize: 18, fontWeight: 650, marginTop: 4 }}>{money(c.nwEnd, base)}</div></div>
          <div><div className="lbl">Change</div>
            <div style={{ fontSize: 24, fontWeight: 700 }} className={c.change >= 0 ? "up" : "dn"}>{money(c.change, base, { sign: true })}</div>
            {c.pct != null && <div className="mut" style={{ fontSize: 12.5 }}>{c.pct >= 0 ? "+" : ""}{c.pct.toFixed(1)}%</div>}
          </div>
        </div>
      </div>

      <div className="card">
        <h3>Where the change came from</h3>
        <div className="bridge">
          {ORDER.map((k) => {
            const v = c.parts[k];
            const w = (Math.abs(v) / max) * 50;
            return (
              <div key={k} className="bridge-row">
                <span className="bridge-label">{PART_LABEL[k]}</span>
                <div className="bridge-track">
                  <span className="bridge-mid" />
                  {v !== 0 && <span className={"bridge-bar " + (v > 0 ? "pos" : "neg")} style={v > 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }} />}
                </div>
                <b className={v > 0 ? "up" : v < 0 ? "dn" : "mut"} style={{ width: 130, textAlign: "right" }}>{v ? money(v, base, { sign: true }) : "—"}</b>
              </div>
            );
          })}
          <div className="bridge-row total">
            <span className="bridge-label">Total change</span><div className="bridge-track" />
            <b className={c.change >= 0 ? "up" : "dn"} style={{ width: 130, textAlign: "right" }}>{money(c.change, base, { sign: true })}</b>
          </div>
        </div>
        <div className="mut" style={{ fontSize: 12.5, marginTop: 10, lineHeight: 1.6 }}>
          Exchange rates: what dollar and other foreign assets gained or lost from the rate alone, so a rising dollar isn't mistaken for growth.
          Loans paid down: lower balances owed. Values count only your share.
        </div>
      </div>

      <div className="row" style={{ flexWrap: "wrap" }}>
        <MoverCard title="Moved net worth up" list={up} base={base} onOpen={(id) => go({ name: "asset", id })} />
        <MoverCard title="Moved net worth down" list={down} base={base} onOpen={(id) => go({ name: "asset", id })} />
      </div>

      <div className="mut" style={{ fontSize: 12.5 }}>
        {c.carried.length
          ? <>{c.carried.length} asset{c.carried.length === 1 ? " had" : "s had"} no new value in {monthTitle(month)} and carr{c.carried.length === 1 ? "ies its" : "y their"} earlier value, so the picture may be incomplete: {c.carried.slice(0, 6).map((a) => a.name).join(", ")}{c.carried.length > 6 ? ", …" : ""}.</>
          : <>Every asset has a value from this month.</>}
        {c.missingRates.length > 0 && <> No exchange rate for {c.missingRates.join(", ")}: those assets are left out.</>}
      </div>
    </>
  );
}

function MoverCard({ title, list, base, onOpen }: { title: string; list: ReturnType<typeof monthChange>["movers"]; base: string; onOpen: (id: string) => void }) {
  const { data } = useApp();
  return (
    <div className="card" style={{ flex: "1 1 340px", padding: "16px 20px" }}>
      <h3>{title}</h3>
      {!list.length && <div className="mut" style={{ fontSize: 13, padding: "12px 0" }}>None this month.</div>}
      {list.map((m) => (
        <div key={m.a.id} className="click" style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4", cursor: "pointer" }} onClick={() => onOpen(m.a.id)}>
          <AssetIcon data={data} asset={m.a} size={32} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="ellipsis" style={{ fontSize: 13.5, fontWeight: 600 }}>{m.a.name}</div>
            <div className="mut" style={{ fontSize: 12 }}>{m.kind === "added" ? "New" : m.kind === "closed" ? "Closed or sold" : m.fx ? `incl. ${money(m.fx, base, { sign: true })} from the exchange rate` : isLiability(data, m.a) ? (m.amount > 0 ? "Balance paid down" : "Balance owed went up") : "Value change"}</div>
          </div>
          <b className={m.amount > 0 ? "up" : "dn"}>{money(m.amount, base, { sign: true })}</b>
        </div>
      ))}
    </div>
  );
}

export function previousMonth(iso: string) {
  const [y, m] = iso.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
