import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useApp } from "../lib/store";
import { valueOf, isLiability, ownerOf, shareOf, shareLabel, type AssetValue } from "../lib/valuation";
import { money, fmtDate, maskAccount, today } from "../lib/format";
import { staleInfo, staleText, ageLabel } from "../lib/stale";
import { missingDocs } from "../lib/docs";
import { entryProgress, CHECKS } from "../lib/progress";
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
  // "Missing documents" filter; Overview's card turns it on.
  const [missingOnly, setMissingOnly] = useState(() => { const v = sessionStorage.getItem("assetsMissing") === "1"; sessionStorage.removeItem("assetsMissing"); return v; });
  // "Incomplete" filter (data entry); Overview's Data entry card turns it on, for all checks or one.
  const [incomplete, setIncomplete] = useState<string | null>(() => { const v = sessionStorage.getItem("assetsIncomplete"); sessionStorage.removeItem("assetsIncomplete"); return v; });
  const [sort, setSort] = useState<"value" | "name" | "updated" | "stale">("value");
  // "Needs a fresh value" filter; the Overview card's "show on Assets" turns it on.
  const [staleOnly, setStaleOnly] = useState(() => { const v = sessionStorage.getItem("assetsStale") === "1"; sessionStorage.removeItem("assetsStale"); return v; });
  const staleMap = useMemo(() => { const on = today(); return new Map(data.assets.map((a) => [a.id, staleInfo(data, a, on)])); }, [data]);
  const isStale = (id: string) => !!staleMap.get(id)?.stale;
  const staleKey = (id: string) => (isStale(id) ? staleMap.get(id)!.days : -1);
  const nStale = data.assets.filter((a) => isStale(a.id)).length;
  const staleTag = (id: string) => { const x = staleMap.get(id); return x?.stale ? <span className="tag-stale" title={staleText(x)}>{x.reason === "matured" ? "matured" : x.reason === "no_value" ? "no value" : ageLabel(x.days)}</span> : null; };
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const changeView = (v: View) => { setView(v); localStorage.setItem("assetsView", v); };

  const values = useMemo(() => data.assets.map((a) => valueOf(data, a, asOf)), [data, asOf]);
  const missing = useMemo(() => { const now = today(); return new Map(data.assets.map((a) => [a.id, missingDocs(data, a, now)])); }, [data]);
  const nMissing = (id: string) => missing.get(id)?.length ?? 0;
  const missingTag = (id: string) => nMissing(id) ? <span className="tag-missing" title={"Missing: " + missing.get(id)!.map((m) => m.label).join(", ")}>{nMissing(id)} missing</span> : null;
  const nAssetsMissing = data.assets.filter((a) => nMissing(a.id)).length;
  const progress = useMemo(() => entryProgress(data, today()), [data]);
  const gapsFor = (id: string) => (progress.byAsset.get(id) ?? []).filter((g) => !incomplete || incomplete === "1" || g.check === incomplete);
  const nIncomplete = progress.total - progress.complete;
  const incompleteLabel = incomplete && incomplete !== "1" ? CHECKS.find((c) => c.id === incomplete)?.group ?? "Incomplete" : "Incomplete";
  const gapTag = (id: string) => (incomplete && gapsFor(id).length ? <span className="tag-missing" title="Still to enter">{gapsFor(id).map((g) => g.label).join(", ")}</span> : null);
  const filtered = values.filter(({ asset: a }) =>
    (showClosed || a.status !== "closed") && (!missingOnly || nMissing(a.id) > 0) && (!staleOnly || isStale(a.id)) && (!incomplete || gapsFor(a.id).length > 0) && (!cat || a.category_id === cat) && (!cur || a.currency === cur) && (!owner || (a.owner_id || "me") === owner) &&
    matches(q, [a.name, a.code, a.institution, a.account_no, typeOf(data, a)?.name, catOf(data, a)?.name, a.notes, ownerOf(data, a)?.name]),
  );
  const sorter = (x: AssetValue, y: AssetValue) =>
    sort === "name" ? x.asset.name.localeCompare(y.asset.name) : sort === "stale" ? staleKey(y.asset.id) - staleKey(x.asset.id) : sort === "updated" ? (y.valuedOn ?? "").localeCompare(x.valuedOn ?? "") : (y.base ?? -1) - (x.base ?? -1);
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
  // Tabs: every visible category, plus any hidden one that still holds assets.
  const tabCats = data.categories.filter((c) => !c.hidden || data.assets.some((a) => a.category_id === c.id));
  const catNow = cat ? data.categories.find((c) => c.id === cat) ?? null : null;
  const countIn = (id: string | null, all = false) => data.assets.filter((a) => (!id || a.category_id === id) && (all || showClosed || a.status !== "closed")).length;
  const nActive = (owner ? 1 : 0) + (cur ? 1 : 0) + (showClosed ? 1 : 0) + (missingOnly ? 1 : 0) + (incomplete ? 1 : 0) + (staleOnly ? 1 : 0);
  const hasFilterMenu = multiOwner || currencies.length > 1 || nClosed > 0 || nAssetsMissing > 0 || missingOnly || nIncomplete > 0 || !!incomplete || nStale > 0 || staleOnly;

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
        <button className="pill" onClick={doExport}><Icon name="download" size={15} /> Export</button>
        <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={16} color="#fff" /> {catNow ? "Add to " + catNow.name : "Add asset"}</button>
      </div>

      {/* Every category gets a tab, even before it has any assets. Scrolls sideways when there are many. */}
      <div className="cattabs" role="tablist" aria-label="Categories">
        <button role="tab" aria-selected={!cat} className={"cattab" + (!cat ? " on" : "")} onClick={() => setCat(null)}>All <span className="n">{countIn(null)}</span></button>
        {tabCats.map((c) => {
          const n = countIn(c.id);
          return (
            <button key={c.id} role="tab" aria-selected={cat === c.id} className={"cattab" + (cat === c.id ? " on" : "") + (n ? "" : " zero")} onClick={() => setCat(c.id)}>
              <Icon name={c.icon} size={14} color={cat === c.id ? undefined : c.color} />{c.name} <span className="n">{n}</span>
            </button>
          );
        })}
        <button className="cattab add" title="Add or change categories" onClick={() => go({ name: "settings", tab: "categories" })}><Icon name="plus" size={14} /> Category</button>
      </div>

      <div className="toolbar">
        <label className="pill search">
          <Icon name="search" size={16} color="#9CA3AF" />
          <input value={q} data-nav-start onChange={(e) => setQ(e.target.value)} placeholder={catNow ? "Search " + catNow.name + "…" : "Search name, bank, account no…"} />
          {q && <button onClick={() => setQ("")} aria-label="Clear search"><Icon name="x" size={14} /></button>}
        </label>
        {hasFilterMenu && <FilterMenu active={nActive}>
          {multiOwner && <label className="fm-row"><span>Owner</span>
            <select value={owner ?? ""} onChange={(e) => setOwner(e.target.value || null)}>
              <option value="">Everyone</option>
              {data.owners.filter((o) => data.assets.some((a) => (a.owner_id || "me") === o.id)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select></label>}
          {currencies.length > 1 && <label className="fm-row"><span>Currency</span>
            <select value={cur ?? ""} onChange={(e) => setCur(e.target.value || null)}>
              <option value="">All currencies</option>
              {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
            </select></label>}
          {(nAssetsMissing > 0 || missingOnly) && <label className="fm-check"><input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} /> Missing documents only ({nAssetsMissing})</label>}
          {(nIncomplete > 0 || incomplete) && <label className="fm-check"><input type="checkbox" checked={!!incomplete} onChange={(e) => setIncomplete(e.target.checked ? "1" : null)} /> Incomplete only ({nIncomplete})</label>}
          {(nStale > 0 || staleOnly) && <label className="fm-check"><input type="checkbox" checked={staleOnly} onChange={(e) => setStaleOnly(e.target.checked)} /> Needs a fresh value ({nStale})</label>}
          {nClosed > 0 && <label className="fm-check"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show sold/closed ({nClosed})</label>}
          {nActive > 0 && <button className="btn ghost" style={{ alignSelf: "flex-start" }} onClick={() => { setOwner(null); setCur(null); setShowClosed(false); setMissingOnly(false); setIncomplete(null); setStaleOnly(false); }}>Clear filters</button>}
        </FilterMenu>}
        {owner && <button className="filter sm on" onClick={() => setOwner(null)} title="Remove filter">{data.owners.find((o) => o.id === owner)?.name} <Icon name="x" size={12} color="#fff" /></button>}
        {cur && <button className="filter sm on" onClick={() => setCur(null)} title="Remove filter">{cur} <Icon name="x" size={12} color="#fff" /></button>}
        {missingOnly && <button className="filter sm on" onClick={() => setMissingOnly(false)} title="Remove filter">Missing documents <Icon name="x" size={12} color="#fff" /></button>}
        {incomplete && <button className="filter sm on" onClick={() => setIncomplete(null)} title="Remove filter">{incompleteLabel} <Icon name="x" size={12} color="#fff" /></button>}
        {staleOnly && <button className="filter sm on" onClick={() => setStaleOnly(false)} title="Remove filter">Needs a fresh value <Icon name="x" size={12} color="#fff" /></button>}
        {showClosed && <button className="filter sm on" onClick={() => setShowClosed(false)} title="Remove filter">Incl. sold/closed <Icon name="x" size={12} color="#fff" /></button>}
        <div className="sp" />
        <select className="pill" value={sort} onChange={(e) => setSort(e.target.value as any)} style={{ padding: "7px 10px" }} aria-label="Sort">
          <option value="value">Sort: Value</option><option value="name">Sort: Name</option><option value="updated">Sort: Last updated</option><option value="stale">Sort: Oldest value first</option>
        </select>
        <div className="seg">
          <button className={view === "cards" ? "on" : ""} onClick={() => changeView("cards")}><Icon name="grid" size={14} /> Cards</button>
          <button className={view === "list" ? "on" : ""} onClick={() => changeView("list")}><Icon name="list" size={14} /> List</button>
        </div>
      </div>

      {!data.assets.length && (
        <div className="card"><Empty icon="grid" title="No assets yet">
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn" onClick={() => setImporting(true)}><Icon name="upload" size={16} color="#fff" /> Import Excel file</button>
            <button className="pill" onClick={() => setAdding(true)}>Add by hand</button>
          </div>
        </Empty></div>
      )}
      {data.assets.length > 0 && catNow && countIn(catNow.id, true) === 0 && (
        <div className="card"><Empty icon={catNow.icon} title={"No " + catNow.name.toLowerCase() + " yet"}>
          <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={16} color="#fff" /> Add to {catNow.name}</button>
        </Empty></div>
      )}
      {data.assets.length > 0 && !filtered.length && !(catNow && countIn(catNow.id, true) === 0) && <div className="card"><Empty icon="search" title="Nothing matches">Try fewer words, or clear the filters.</Empty></div>}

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
                  <div style={{ marginTop: 8, display: "flex", gap: 6, alignItems: "center", justifyContent: "space-between" }}>
                    {v.status === "carried" ? <span className="chip g" style={{ fontWeight: 500, fontSize: 11.5 }}><Icon name="clock" size={12} /> carried from {fmtDate(v.valuedOn, false)}</span>
                      : v.valuedOn ? <span className="mut" style={{ fontSize: 12 }}>Updated {fmtDate(v.valuedOn, false)}</span> : <span className="mut" style={{ fontSize: 12 }}>&nbsp;</span>}
                    {missingTag(a.id)}{gapTag(a.id)}{staleTag(a.id)}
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
                      <td><span style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}><AssetIcon data={data} asset={a} size={26} /><b style={{ fontWeight: 600 }}>{a.name}</b>{missingTag(a.id)}{gapTag(a.id)}{staleTag(a.id)}{a.currency !== base && <span className="chip blue" style={{ fontSize: 10.5, padding: "2px 6px" }}>{a.currency}</span>}{a.status === "closed" && <span className="chip g" style={{ fontSize: 10.5 }}>Closed</span>}{multiOwner && (a.owner_id || "me") !== "me" && <span className="chip g" style={{ fontSize: 10.5, padding: "2px 6px" }}>{ownerOf(data, a)?.name}</span>}{shareOf(a) < 1 && <span className="chip g" style={{ fontSize: 10.5, padding: "2px 6px" }}>{shareLabel(shareOf(a) * 100)}</span>}</span></td>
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
      {adding && <AssetForm categoryId={catNow?.id} onClose={() => setAdding(false)} onSaved={(id) => go({ name: "asset", id })} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}

/** "Filters" button with a small panel for the less-used filters (owner, currency, sold/closed). */
function FilterMenu({ active, children }: { active: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", down);
    window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("keydown", key, true); };
  }, [open]);
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button className={"pill" + (active ? " active" : "")} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="filter" size={15} /> Filters{active ? <span className="badge">{active}</span> : null}
      </button>
      {open && <div className="fm" role="dialog" aria-label="Filters">{children}</div>}
    </div>
  );
}
