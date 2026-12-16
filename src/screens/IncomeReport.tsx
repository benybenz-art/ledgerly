import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { incomeReport, gainsReport } from "../lib/income";
import { ME, ownerName } from "../lib/ownership";
import { money, fmtDate, today } from "../lib/format";
import { Icon } from "../components/Icon";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Reports → Income & gains: a year of income, costs and loan interest per asset, and gains. */
export default function IncomeReport() {
  const { data, go } = useApp();
  const base = data.settings.base_currency;
  const now = today();
  const years = useMemo(() => {
    const s = new Set<string>([now.slice(0, 4)]);
    for (const l of Object.values(data.income ?? {})) for (const x of l) s.add(x.date.slice(0, 4));
    for (const l of Object.values(data.loanPayments)) for (const x of l) s.add(x.date.slice(0, 4));
    for (const l of Object.values(data.valuations)) for (const x of l) s.add(x.date.slice(0, 4));
    return [...s].sort().reverse();
  }, [data, now]);
  const [year, setYear] = useState(now.slice(0, 4));
  const [owner, setOwner] = useState(ME);
  const [open, setOpen] = useState<string | null>(null);
  const end = year === now.slice(0, 4) ? now : `${year}-12-31`;
  const r = useMemo(() => incomeReport(data, year, owner), [data, year, owner]);
  const g = useMemo(() => gainsReport(data, end, owner), [data, end, owner]);
  const anyTd = r.rows.some((x) => x.tdInterest);
  const m = (v: number) => money(v, base, { sign: true });
  const cls = (v: number) => (v > 0 ? "up" : v < 0 ? "dn" : "");

  const Tile = ({ label, v, note }: { label: string; v: number; note?: string }) => (
    <div style={{ minWidth: 130 }}><div className="lbl">{label}</div><div className={cls(v)} style={{ fontSize: 19, fontWeight: 700, marginTop: 4 }}>{m(v)}</div>{note && <div className="mut" style={{ fontSize: 11.5 }}>{note}</div>}</div>
  );

  return (
    <>
      <div className="card" style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
        <div className="field"><label>Year</label>
          <select className="input" value={year} onChange={(e) => setYear(e.target.value)} style={{ minWidth: 110 }}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
        </div>
        <div className="field"><label>Whose share</label>
          <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)} style={{ minWidth: 220 }}>
            {data.owners.map((o) => <option key={o.id} value={o.id}>{o.id === ME ? `You (${o.name})` : o.name}</option>)}
          </select>
        </div>
        <div className="mut" style={{ fontSize: 12.5, flex: 1, minWidth: 240 }}>Amounts in {base} at each date's rate, counted at {owner === ME ? "your" : `${ownerName(data, owner)}'s`} share, including through corporations. Rent and costs come from each asset's Income &amp; costs list; loan interest from recorded loan payments.</div>
      </div>

      {r.missingRates.length > 0 && <div className="chip warn" style={{ whiteSpace: "normal" }}><Icon name="alert" size={13} /> No exchange rate for {r.missingRates.join(", ")} on some dates: those amounts are left out.</div>}

      <div className="card" style={{ display: "flex", gap: 30, flexWrap: "wrap" }}>
        <Tile label={`Income ${year}`} v={r.income + r.tdInterest} note={r.tdInterest ? `incl. ${money(r.tdInterest, base)} deposit interest after tax` : undefined} />
        <Tile label="Costs" v={r.costs} />
        <Tile label="Loan interest" v={r.loanInterest} />
        <Tile label="Net income" v={r.net} />
        <div style={{ width: 1, background: "#EEF0F3" }} />
        <Tile label="Unrealized gain" v={g.unrealized} note={`on ${fmtDate(end, false)}`} />
        <Tile label={`Realized in ${year}`} v={g.realizedInYear} />
        <Tile label={`Value change in ${year}`} v={g.changeInYear} />
      </div>

      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "14px 16px", display: "flex", alignItems: "center" }}><h3 style={{ flex: 1 }}>Income, costs and loan interest</h3><span className="mut" style={{ fontSize: 12.5 }}>Click a row for months</span></div>
        {r.rows.length ? (
          <table className="tbl"><thead><tr><th>Asset</th><th className="num">Income</th>{anyTd && <th className="num">Deposit interest</th>}<th className="num">Costs</th><th className="num">Loan interest</th><th className="num">Net</th><th /></tr></thead><tbody>
            {r.rows.map((x) => [
              <tr key={x.asset.id} className="rowlink" onClick={() => setOpen(open === x.asset.id ? null : x.asset.id)}>
                <td><b style={{ fontWeight: 600 }}>{x.asset.name}</b>{x.loans.length > 0 && x.loans[0].id !== x.asset.id && <span className="mut" style={{ fontSize: 12 }}> · loan: {x.loans.map((l) => l.name).join(", ")}</span>}{x.loans.length > 0 && x.loans[0].id === x.asset.id && <span className="chip g" style={{ fontSize: 10.5, marginLeft: 6 }}>Not linked to a property</span>}</td>
                <td className="num">{x.income ? money(x.income, base) : <span className="mut">—</span>}</td>
                {anyTd && <td className="num">{x.tdInterest ? money(x.tdInterest, base) : <span className="mut">—</span>}</td>}
                <td className="num">{x.costs ? money(x.costs, base) : <span className="mut">—</span>}</td>
                <td className="num">{x.loanInterest ? money(x.loanInterest, base) : <span className="mut">—</span>}{x.paymentsWithoutInterest > 0 && <div className="mut" style={{ fontSize: 11 }}>{x.paymentsWithoutInterest} payment{x.paymentsWithoutInterest === 1 ? "" : "s"} without interest</div>}</td>
                <td className={"num " + cls(x.net)} style={{ fontWeight: 650 }}>{m(x.net)}</td>
                <td className="num mut">{open === x.asset.id ? "▴" : "▾"}</td>
              </tr>,
              open === x.asset.id && (
                <tr key={x.asset.id + "m"}><td colSpan={anyTd ? 7 : 6} style={{ background: "#FAFBFF", padding: "10px 16px 14px" }}>
                  <table className="tbl" style={{ fontSize: 12 }}><thead><tr><th />{MONTHS.map((mm) => <th key={mm} className="num">{mm}</th>)}</tr></thead><tbody>
                    {([["Income", (i: number) => x.months[i].income], ["Costs", (i: number) => x.months[i].costs], ["Loan interest", (i: number) => x.months[i].interest], ["Net", (i: number) => x.months[i].income + x.months[i].costs + x.months[i].interest]] as const).map(([l, f]) => (
                      <tr key={l}><td style={{ fontWeight: l === "Net" ? 650 : 500 }}>{l}</td>{MONTHS.map((_, i) => <td key={i} className="num" style={{ fontWeight: l === "Net" ? 650 : 400 }}>{f(i) ? money(f(i), base) : <span className="mut">·</span>}</td>)}</tr>
                    ))}
                  </tbody></table>
                  <button className="link" style={{ fontSize: 12.5, marginTop: 8 }} onClick={() => go({ name: "asset", id: x.asset.id })}>Open {x.asset.name} →</button>
                </td></tr>
              ),
            ])}
            <tr style={{ fontWeight: 700 }}><td>Total</td><td className="num">{money(r.income, base)}</td>{anyTd && <td className="num">{money(r.tdInterest, base)}</td>}<td className="num">{money(r.costs, base)}</td><td className="num">{money(r.loanInterest, base)}</td><td className={"num " + cls(r.net)}>{m(r.net)}</td><td /></tr>
          </tbody></table>
        ) : <div className="mut" style={{ padding: "0 16px 16px", fontSize: 13 }}>Nothing for {year} yet. Open a property and use Income &amp; costs to add rent and costs; record loan payments on the loan.</div>}
        {r.unlinkedInterest !== 0 && <div className="mut" style={{ padding: "10px 16px", fontSize: 12.5, borderTop: "1px solid #F1F2F4" }}>{money(-r.unlinkedInterest, base)} of loan interest is from loans not linked to a property. Open a property loan and choose what it secures.</div>}
      </div>

      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "14px 16px" }}><h3>Gains</h3><div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>Value minus purchase price. Sold or closed assets use their last value before closing.{g.noCost > 0 ? ` ${g.noCost} asset${g.noCost === 1 ? " has" : "s have"} no purchase price, so no gain is shown for ${g.noCost === 1 ? "it" : "them"}.` : ""}</div></div>
        {g.rows.length ? (
          <table className="tbl"><thead><tr><th>Asset</th><th className="num">Purchase price</th><th className="num">Value</th><th className="num">Gain</th><th className="num">%</th><th className="num">Change in {year}</th></tr></thead><tbody>
            {g.rows.map((x) => (
              <tr key={x.asset.id} className="rowlink" onClick={() => go({ name: "asset", id: x.asset.id })}>
                <td><b style={{ fontWeight: 600 }}>{x.asset.name}</b>{x.sold && <span className="chip g" style={{ fontSize: 10.5, marginLeft: 6 }}>Sold {fmtDate(x.soldOn, false)}</span>}</td>
                <td className="num">{x.cost != null ? money(x.cost, base) : <span className="mut">—</span>}</td>
                <td className="num">{x.value != null ? money(x.value, base) : <span className="mut">—</span>}</td>
                <td className={"num " + cls(x.gain ?? 0)} style={{ fontWeight: 650 }}>{x.gain != null ? m(x.gain) : <span className="mut">—</span>}</td>
                <td className={"num " + cls(x.gain ?? 0)}>{x.pct != null ? `${x.pct >= 0 ? "+" : ""}${x.pct.toFixed(1)}%` : ""}</td>
                <td className={"num " + cls(x.change ?? 0)}>{x.change != null && x.change !== 0 ? m(x.change) : <span className="mut">—</span>}</td>
              </tr>
            ))}
          </tbody></table>
        ) : <div className="mut" style={{ padding: "0 16px 16px", fontSize: 13 }}>Add a purchase price to your assets (Edit details) to see gains.</div>}
      </div>
    </>
  );
}
