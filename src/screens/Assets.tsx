import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { valueOf, isLiability, ownerOf, shareOf, shareLabel, type AssetValue } from "../lib/valuation";
import { money, fmtDate, maskAccount } from "../lib/format";
import { matches } from "../lib/search";
import { Icon } from "../components/Icon";
import { Sparkline } from "../components/Charts";
import { AssetIcon, catOf, typeOf, Empty } from "../components/ui";
import AssetForm from "./AssetForm";
import ImportDialog from "./ImportDialog";
import { exportWorkbook } from "../lib/excel";
import { saveBytes } from "../lib/files";

type View = "cards" | "list";

export default function Assets() {
  const { data, asOf, go, toast } = useApp();
  const base = data.settings.base_currency;
  const [view, setView] = useState<View>(() => (localStorage.getItem("assetsView") as View) || "list");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [cur, setCur] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [sort, setSort] = useState<"value" | "name" | "updated">("value");
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const changeView = (v: View) => { setView(v); localStorage.setItem("assetsView", v); };

  const values = useMemo(() => data.assets.map((a) => valueOf(data, a, asOf)), [data, asOf]);
  const filtered = values.filter(({ asset: a }) =>
    (showClosed || a.status !== "closed") && (!cat || a.category_id === cat) && (!cur || a.currency === cur) && (!owner || (a.owner_id || "me") === owner) &&
    matches(q, [a.name, a.code, a.institution, a.account_no, typeOf(data, a)?.name, catOf(data, a)?.name, a.notes, ownerOf(data, a)?.name]),
  );
  const sorter = (x: AssetValue, y: AssetValue) =>
    sort === "name" ? x.asset.name.localeCompare(y.asset.name) : sort === "updated" ? (y.valuedOn ?? "").localeCompare(x.valuedOn ?? "") : (y.base ?? -1) - (x.base ?? -1);
  const groups = data.categories.map((c) => ({ c, items: filtered.filter((v) => v.asset.category_id === c.id).sort(sorter) })).filter((g) => g.items.length);
  const currencies = [...new Set(data.assets.map((a) => a.currency))];
  const total = filtered.reduce((s, v) => s + (v.base ?? 0) * (isLiability(data, v.asset) ? -1 : 1), 0);
  const multiOwner = data.owners.length > 1;
  // With a foreign-currency filter on (e.g. USD), totals are shown in that currency, with the peso equivalent beside them.
  const inCur = cur && cur !== base ? cur : null;
  const native = (list: AssetValue[]) => list.reduce((s, v) => s + (v.amount ?? 0) * (isLiability(data, v.asset) ? -1 : 1), 0);
  const nativeTotal = native(filtered);
  // "Your share" column: shown when any listed asset is part-owned. Reports and Overview count only this part.
  const anyShared = filtered.some((v) => shareOf(v.asset) < 1);
  const yours = (list: AssetValue[]) => list.reduce((s, v) => s + (v.base ?? 0) * shareOf(v.asset) * (isLiability(data, v.asset) ? -1 : 1), 0);
  const nClosed = data.assets.filter((a) => a.status === "closed").length;

  const doExport = async () => {
    const bytes = await exportWorkbook(data, asOf);
    const p = await saveBytes(`Ledgerly-${asOf}.xlsx`, bytes, "xlsx", "Excel workbook", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    if (p) toast("Exported to Excel");
  };

  const hist = (id: string) => (data.valuations[id] ?? []).filter((v) => v.date <= asOf).slice(-12).map((v) => v.amount);
  const change = (v: AssetValue) => (v.previous && v.amount != null && v.previous.amount ? ((v.amount - v.previous.amount) / Math.abs(v.previous.amount)) * 100 : null);
  const statusText = (v: AssetValue) => (v.status === "no_value" ? "No value yet" : v.status === "not_acquired" ? "Not yet acquired" : v.status === "closed" ? "Closed" : null);

  return (
    <>
      <div className="top">
        <div><h1>Assets</h1><div className="sub">{filtered.length} shown · {inCur ? <>{money(nativeTotal, inCur)} (≈ {money(total, base)})</> : money(total, base)} as of {fmtDate(asOf)}</div></div>
        <div className="sp" />
        <label className="pill" style={{ width: 280 }}>
          <Icon name="search" size={16} color="#9CA3AF" />
          <input value={q} data-nav-start onChange={(e) => setQ(e.target.value)} placeholder="Search name, bank, account no…" style={{ border: "none", outline: "none", flex: 1, background: "transparent" }} />
          {q && <button onClick={() => setQ("")}><Icon name="x" size={14} /></button>}
        </label>
        <div className="seg">
          <button className={view === "cards" ? "on" : ""} onClick={() => changeView("cards")}><Icon name="grid" size={14} /> Cards</button>
          <button className={view === "list" ? "on" : ""} onClick={() => changeView("list")}><Icon name="list" size={14} /> List</button>
        </div>
        <button className="pill" onClick={doExport}><Icon name="download" size={15} /> Export</button>
        <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={16} color="#fff" /> Add asset</button>
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button className={"filter" + (!cat ? " on" : "")} onClick={() => setCat(null)}>All · {data.assets.filter((a) => showClosed || a.status !== "closed").length}</button>
        {data.categories.filter((c) => data.assets.some((a) => a.category_id === c.id)).map((c) => (
          <button key={c.id} className={"filter" + (cat === c.id ? " on" : "")} onClick={() => setCat(cat === c.id ? null : c.id)}>{c.name} · {data.assets.filter((a) => a.category_id === c.id && (showClosed || a.status !== "closed")).length}</button>
        ))}
        {multiOwner && data.owners.filter((o) => data.assets.some((a) => (a.owner_id || "me") === o.id)).map((o) => (
          <button key={o.id} className={"filter" + (owner === o.id ? " on" : "")} onClick={() => setOwner(owner === o.id ? null : o.id)}><span style={{ display: "inline-flex", gap: 5, alignItems: "center" }}><Icon name="user" size={13} />{o.name}</span></button>
        ))}
        {currencies.length > 1 && currencies.map((c) => <button key={c} className={"filter" + (cur === c ? " on" : "")} onClick={() => setCur(cur === c ? null : c)}>{c}</button>)}
        <button className="filter dashed" onClick={() => go({ name: "settings", tab: "categories" })}><Icon name="plus" size={13} /> New category</button>
        <div className="sp" />
        {nClosed > 0 && <label className="mut" style={{ fontSize: 12.5, display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show sold/closed ({nClosed})</label>}
        <select className="pill" value={sort} onChange={(e) => setSort(e.target.value as any)} style={{ padding: "7px 10px" }}>
          <option value="value">Sort: Value</option><option value="name">Sort: Name</option><option value="updated">Sort: Last updated</option>
        </select>
      </div>

      {!data.assets.length && (
        <div className="card"><Empty icon="grid" title="No assets yet">
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn" onClick={() => setImporting(true)}><Icon name="upload" size={16} color="#fff" /> Import Excel file</button>
            <button className="pill" onClick={() => setAdding(true)}>Add by hand</button>
          </div>
        </Empty></div>
      )}
      {data.assets.length > 0 && !filtered.length && <div className="card"><Empty icon="search" title="Nothing matches">Try fewer words, or clear the filters.</Empty></div>}

      {view === "cards" && groups.map(({ c, items }) => (
        <div key={c.id}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "2px 0 12px" }}>
            <h3 style={{ fontSize: 16 }}>{c.name}</h3>
            <span className="mut" style={{ fontSize: 13 }}>{items.length} · {inCur ? <>{money(Math.abs(native(items)), inCur)} (≈ {money(items.reduce((s, v) => s + (v.base ?? 0), 0), base)})</> : money(items.reduce((s, v) => s + (v.base ?? 0), 0), base)}</span>
          </div>
          <div className="grid5">
            {items.map((v) => {
              const a = v.asset;
              const ch = change(v);
              return (
                <div key={a.id} className="card click" data-nav tabIndex={0} style={{ padding: "13px 14px" }} onClick={() => go({ name: "asset", id: a.id })}>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <AssetIcon data={data} asset={a} size={32} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="ellipsis" style={{ fontSize: 13, fontWeight: 600 }}>{a.name}</div>
                      <div className="mut ellipsis" style={{ fontSize: 11.5 }}>{a.institution}{a.account_no ? " · " + maskAccount(a.account_no) : ""}</div>
                    </div>
                    {a.currency !== base && <span className="chip blue" style={{ fontSize: 11 }}>{a.currency}</span>}
                  </div>
                  <div style={{ display: "flex", alignItems: "flex-end", marginTop: 10 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: "-.02em" }}>{statusText(v) ?? money(v.amount, a.currency)}</div>
                      <div className="mut" style={{ fontSize: 12 }}>{a.currency !== base && v.base != null ? "≈ " + money(v.base, base) : ch != null ? <span className={ch >= 0 ? "up" : "dn"}>{ch >= 0 ? "▲" : "▼"} {Math.abs(ch).toFixed(1)}%</span> : " "}</div>
                    </div>
                    <Sparkline values={hist(a.id)} width={70} height={28} />
                  </div>
                  <div style={{ marginTop: 8 }}>
                    {v.status === "carried" ? <span className="chip g" style={{ fontWeight: 500, fontSize: 11.5 }}><Icon name="clock" size={12} /> carried from {fmtDate(v.valuedOn, false)}</span>
                      : v.valuedOn ? <span className="mut" style={{ fontSize: 12 }}>Updated {fmtDate(v.valuedOn, false)}</span> : <span className="mut" style={{ fontSize: 12 }}>&nbsp;</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {view === "list" && groups.length > 0 && (
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <table className="tbl">
            <thead><tr><th>Asset</th><th>Type</th><th>Institution / location</th><th>Acct no.</th><th className="num">Value</th><th className="num">In {base}</th>{anyShared && <th className="num" title="Only your part of each asset">Your share</th>}<th className="num">vs last</th><th className="num">As of</th></tr></thead>
            <tbody>
              {groups.map(({ c, items }) => [
                <tr key={c.id} className="group"><td colSpan={inCur ? 4 : 5}><span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}><Icon name={c.icon} size={15} color={c.color} />{c.name} <span className="mut" style={{ fontWeight: 400 }}>{items.length}</span></span></td>{inCur && <td className="num">{c.is_liability ? "−" : ""}{money(Math.abs(native(items)), inCur)}</td>}<td className="num">{c.is_liability ? "−" : ""}{money(items.reduce((s, v) => s + (v.base ?? 0), 0), base)}</td>{anyShared && <td className="num">{c.is_liability ? "−" : ""}{money(Math.abs(yours(items)), base)}</td>}<td colSpan={2} /></tr>,
                ...items.map((v) => {
                  const a = v.asset, ch = change(v);
                  return (
                    <tr key={a.id} className="rowlink" data-nav tabIndex={0} onClick={() => go({ name: "asset", id: a.id })}>
                      <td><span style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}><AssetIcon data={data} asset={a} size={26} /><b style={{ fontWeight: 600 }}>{a.name}</b>{a.currency !== base && <span className="chip blue" style={{ fontSize: 10.5, padding: "2px 6px" }}>{a.currency}</span>}{a.status === "closed" && <span className="chip g" style={{ fontSize: 10.5 }}>Closed</span>}{multiOwner && (a.owner_id || "me") !== "me" && <span className="chip g" style={{ fontSize: 10.5, padding: "2px 6px" }}>{ownerOf(data, a)?.name}</span>}{shareOf(a) < 1 && <span className="chip g" style={{ fontSize: 10.5, padding: "2px 6px" }}>{shareLabel(shareOf(a) * 100)}</span>}</span></td>
                      <td style={{ color: "#4B5563" }}>{typeOf(data, a)?.name}</td>
                      <td style={{ color: "#4B5563", maxWidth: 220 }} className="ellipsis">{a.institution}</td>
                      <td className="mut">{maskAccount(a.account_no)}</td>
                      <td className="num" style={{ fontWeight: 600 }}>{statusText(v) ?? money(v.amount, a.currency)}</td>
                      <td className="num" style={{ color: "#4B5563" }}>{v.base != null ? money(v.base, base) : "—"}</td>
                      {anyShared && <td className="num" style={{ color: shareOf(a) < 1 ? "#111827" : "#9CA3AF" }} title={shareOf(a) < 1 ? `${shareLabel(shareOf(a) * 100)} of ${v.base != null ? money(v.base, base) : "—"}` : "100% yours"}>{v.base != null ? money(v.base * shareOf(a), base) : "—"}</td>}
                      <td className="num">{ch != null ? <span className={ch >= 0 ? "up" : "dn"} style={{ fontWeight: 600 }}>{ch >= 0 ? "▲" : "▼"} {Math.abs(ch).toFixed(1)}%</span> : <span className="mut">—</span>}</td>
                      <td className="num" style={{ fontSize: 12.5, color: v.status === "carried" ? "#9CA3AF" : undefined }}>{v.valuedOn ? fmtDate(v.valuedOn, false) : "—"}{v.status === "carried" && <> <Icon name="clock" size={11} /></>}</td>
                    </tr>
                  );
                }),
              ])}
              <tr><td colSpan={inCur ? 4 : 5} style={{ fontWeight: 700, borderTop: "2px solid #E5E7EB" }}>Total · {filtered.length} shown</td>{inCur && <td className="num" style={{ fontWeight: 700, borderTop: "2px solid #E5E7EB" }}>{money(nativeTotal, inCur)}</td>}<td className="num" style={{ fontWeight: 700, borderTop: "2px solid #E5E7EB" }}>{money(total, base)}</td>{anyShared && <td className="num" style={{ fontWeight: 700, borderTop: "2px solid #E5E7EB" }}>{money(yours(filtered), base)}</td>}<td colSpan={2} style={{ borderTop: "2px solid #E5E7EB" }} /></tr>
            </tbody>
          </table>
        </div>
      )}
      {adding && <AssetForm onClose={() => setAdding(false)} onSaved={(id) => go({ name: "asset", id })} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}
