import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { valueOf, totalsOn, allDates, isLiability } from "../lib/valuation";
import { money, fmtDate } from "../lib/format";
import { Icon } from "../components/Icon";
import { catOf, typeOf } from "../components/ui";
import { exportWorkbook } from "../lib/excel";
import { saveBytes } from "../lib/files";
import WhatChanged from "./WhatChanged";
import OwnersReport from "./OwnersReport";
import IncomeReport from "./IncomeReport";

export default function Reports({ view: initialView, month }: { view?: "changes" | "owners" | "income"; month?: string } = {}) {
  const { data, asOf, setAsOf, toast, go } = useApp();
  const [view, setView] = useState<"position" | "changes" | "owners" | "income">(initialView ?? "position");
  const base = data.settings.base_currency;
  const dates = allDates(data);
  const [cmp, setCmp] = useState<string>(() => {
    const before = dates.filter((d) => d < asOf);
    return before.length ? before[Math.max(0, before.length - 1)] : "";
  });
  const tA = useMemo(() => totalsOn(data, asOf), [data, asOf]);
  const tB = useMemo(() => (cmp ? totalsOn(data, cmp) : null), [data, cmp]);

  const doExport = async () => {
    const bytes = await exportWorkbook(data, asOf);
    const p = await saveBytes(`Ledgerly-${asOf}.xlsx`, bytes, "xlsx", "Excel workbook", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    if (p) toast("Exported to Excel");
  };

  const delta = (a: number | null | undefined, b: number | null | undefined) =>
    a != null && b != null ? <span className={a - b >= 0 ? "up" : "dn"} style={{ fontWeight: 600 }}>{money(a - b, base, { sign: true })}</span> : <span className="mut">—</span>;

  return (
    <>
      <div className="top">
        <div><h1>Reports</h1><div className="sub">{view === "changes" ? "What changed in a month, and why." : view === "owners" ? "What each corporation and each person is worth." : view === "income" ? "Income, costs, loan interest and gains for a year." : "Your position on any date, compared with another date."}</div></div>
        <div className="sp" />
        <div className="seg">
          <button className={view === "position" ? "on" : ""} onClick={() => setView("position")}>Position</button>
          <button className={view === "changes" ? "on" : ""} onClick={() => setView("changes")}>What changed</button>
          <button className={view === "income" ? "on" : ""} onClick={() => setView("income")}>Income &amp; gains</button>
          <button className={view === "owners" ? "on" : ""} onClick={() => setView("owners")}>Owners</button>
        </div>
        <button className="pill" onClick={() => window.print()}><Icon name="file" size={15} /> Print / PDF</button>
        <button className="btn" onClick={doExport}><Icon name="download" size={16} color="#fff" /> Export to Excel</button>
      </div>
      {view === "income" ? <IncomeReport /> : view === "owners" ? <OwnersReport /> : view === "changes" ? <WhatChanged month={month} /> : <>
      <div className="card" style={{ display: "flex", gap: 28, alignItems: "center", flexWrap: "wrap" }}>
        <div className="field"><label>As of</label><input className="input" type="date" value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)} /></div>
        <div className="field"><label>Compare with</label>
          <select className="input" value={cmp} onChange={(e) => setCmp(e.target.value)} style={{ minWidth: 200 }}>
            <option value="">No comparison</option>
            {[...dates].reverse().filter((d) => d !== asOf).map((d) => <option key={d} value={d}>{fmtDate(d)}</option>)}
          </select>
        </div>
        <div style={{ display: "flex", gap: 28, marginLeft: "auto" }}>
          <div><div className="lbl">Net worth</div><div style={{ fontSize: 24, fontWeight: 700 }}>{money(tA.netWorth, base)}</div>{tB && <div style={{ fontSize: 13 }}>{delta(tA.netWorth, tB.netWorth)} vs {fmtDate(cmp, false)}</div>}</div>
          <div><div className="lbl">Assets</div><div style={{ fontSize: 18, fontWeight: 650, marginTop: 4 }}>{money(tA.assets, base)}</div></div>
          {tA.liabilities > 0 && <div><div className="lbl">Liabilities</div><div style={{ fontSize: 18, fontWeight: 650, marginTop: 4 }}>{money(-tA.liabilities, base)}</div></div>}
        </div>
      </div>

      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <table className="tbl">
          <thead><tr><th>Asset</th><th>Type</th><th>Currency</th><th className="num">Value</th><th className="num">In {base} · {fmtDate(asOf, false)}</th>{tB && <th className="num">In {base} · {fmtDate(cmp, false)}</th>}{tB && <th className="num">Change</th>}<th>Status</th></tr></thead>
          <tbody>
            {data.categories.filter((c) => data.assets.some((a) => a.category_id === c.id)).map((c) => {
              const items = data.assets.filter((a) => a.category_id === c.id);
              const sign = c.is_liability ? -1 : 1;
              return [
                <tr key={c.id} className="group"><td colSpan={4}>{c.name}</td><td className="num">{money(sign * (tA.byCategory[c.id] ?? 0), base)}</td>{tB && <td className="num">{money(sign * (tB.byCategory[c.id] ?? 0), base)}</td>}{tB && <td className="num">{delta(sign * (tA.byCategory[c.id] ?? 0), sign * (tB.byCategory[c.id] ?? 0))}</td>}<td /></tr>,
                ...items.map((a) => {
                  const v = valueOf(data, a, asOf);
                  const w = tB ? valueOf(data, a, cmp) : null;
                  const s = isLiability(data, a) ? -1 : 1;
                  const label = { valued: "Valued on this date", carried: `Carried from ${fmtDate(v.valuedOn, false)}`, no_value: "No valuation yet", not_acquired: "Not yet acquired", closed: "Closed" }[v.status];
                  return (
                    <tr key={a.id} className="rowlink" onClick={() => go({ name: "asset", id: a.id })}>
                      <td>{a.code ? <span className="mut">{a.code} · </span> : null}{a.name}</td>
                      <td className="mut">{typeOf(data, a)?.name ?? catOf(data, a)?.name}</td>
                      <td>{a.currency}</td>
                      <td className="num">{money(v.amount, a.currency)}</td>
                      <td className="num" style={{ fontWeight: 600, color: v.status === "carried" ? "#B91C1C" : undefined }}>{v.base != null ? money(s * v.base, base) : "—"}</td>
                      {tB && <td className="num mut">{w?.base != null ? money(s * w.base, base) : "—"}</td>}
                      {tB && <td className="num">{delta(v.base != null ? s * v.base : null, w?.base != null ? s * w.base : null)}</td>}
                      <td className="mut" style={{ fontSize: 12.5 }}>{label}</td>
                    </tr>
                  );
                }),
              ];
            })}
          </tbody>
        </table>
      </div>
      <div className="mut" style={{ fontSize: 12.5 }}>Values in red were not entered on the selected date: they are the most recent earlier value, as in your workbook. Foreign amounts use the latest rate on or before each date.</div>
      </>}
    </>
  );
}
