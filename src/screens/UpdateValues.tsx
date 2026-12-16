import { staleList } from "../lib/stale";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../lib/store";
import { valueOf, totalsOn, latestOnOrBefore, isLiability } from "../lib/valuation";
import { money, fmtDate, today, uid } from "../lib/format";
import { matches } from "../lib/search";
import { Icon } from "../components/Icon";
import { AssetIcon, Modal, MoneyInput, parseMoney, toTyping, formatTyping, catOf, typeOf } from "../components/ui";
import { saveBatch, valuationUpsert, rateUpsert, updateValuation, deleteValuation } from "../lib/repo";
import { fetchRate } from "../lib/rates";
import { fetchPrices, tickerAndQty, type PriceFill, type PriceSkip } from "../lib/prices";
import { friendlyError } from "../lib/db";
import type { Asset, Data } from "../lib/types";
import { symbolOf } from "../lib/currencies";
import PasteDialog from "./PasteDialog";

interface Entry { amount: string; date: string | null; note: string }


export default function UpdateValues() {
  const { data, reload, toast, go, setAsOf } = useApp();
  const base = data.settings.base_currency;
  const [stmtDate, setStmtDate] = useState(today());
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [rates, setRates] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [sel, setSel] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState<{ text: string; startId: string | null } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const active = useMemo(() => data.assets.filter((a) => a.status === "active" && (!a.acquired_on || a.acquired_on <= stmtDate)), [data, stmtDate]);
  const foreign = [...new Set(active.map((a) => a.currency).filter((c) => c !== base))];

  // Pre-fill rates already stored for this date.
  useEffect(() => {
    const r: Record<string, string> = {};
    for (const c of foreign) {
      const hit = (data.rates[c] ?? []).find((x) => x.date === stmtDate);
      if (hit) r[c] = formatTyping(String(hit.rate));
    }
    setRates((old) => ({ ...r, ...Object.fromEntries(Object.entries(old).filter(([, v]) => v)) }));
  }, [stmtDate, data]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select(); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  // Esc: close the side panel first; with unsaved values, ask for a second Esc before leaving.
  const escState = useRef({ sel, unsaved: false, armed: 0 });
  escState.current.sel = sel;
  escState.current.unsaved = Object.values(entries).some((e) => e.amount || e.note || e.date) || Object.values(rates).some((r) => r);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".overlay")) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
      const st = escState.current;
      if (st.sel) { e.preventDefault(); setSel(null); return; }
      if (st.unsaved && Date.now() - st.armed > 4000) {
        e.preventDefault();
        st.armed = Date.now();
        toast("You have values that aren't saved. Press Esc again to leave without saving.", "error");
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [toast]);

  // Pasting several cells copied from Excel (anywhere on this screen) opens the paste preview.
  const pasteState = useRef({ sel: sel as string | null });
  pasteState.current.sel = sel;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (document.querySelector(".overlay")) return;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!/[\t\n]/.test(text.trim())) return; // a single value: let the box take it
      e.preventDefault();
      const rowId = Object.entries(rowRefs.current).find(([, el]) => el && el === e.target)?.[0] ?? null;
      setPaste({ text, startId: rowId ?? pasteState.current.sel });
    };
    document.addEventListener("paste", onPaste, true);
    return () => document.removeEventListener("paste", onPaste, true);
  }, []);

  const dateOf = (id: string) => entries[id]?.date ?? stmtDate;
  const isDone = (id: string) => parseMoney(entries[id]?.amount ?? "") != null;
  const institutions = useMemo(() => {
    const m = new Map<string, number>();
    active.forEach((a) => a.institution && m.set(a.institution, (m.get(a.institution) ?? 0) + 1));
    return [...m.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 4);
  }, [active]);

  // "Needs a fresh value": same rule as the Overview, oldest value first.
  const staleMap = useMemo(() => new Map(staleList(data, today()).map((x) => [x.a.id, x.days])), [data]);
  const list = active.filter((a) => {
    if (filter === "todo" && isDone(a.id)) return false;
    if (filter === "stale" && !staleMap.has(a.id)) return false;
    if (filter.startsWith("inst:") && a.institution !== filter.slice(5)) return false;
    if (filter.startsWith("cur:") && a.currency !== filter.slice(4)) return false;
    if (filter.startsWith("cat:") && a.category_id !== filter.slice(4)) return false;
    return matches(q, [a.name, a.code, a.institution, a.account_no, typeOf(data, a)?.name]);
  });
  if (filter === "stale") list.sort((x, y) => (staleMap.get(y.id) ?? 0) - (staleMap.get(x.id) ?? 0));
  const done = active.filter((a) => isDone(a.id)).length;

  // Preview totals with the typed values applied.
  const preview = useMemo(() => {
    const d: Data = { ...data, valuations: { ...data.valuations }, rates: { ...data.rates } };
    for (const [id, e] of Object.entries(entries)) {
      const n = parseMoney(e.amount);
      if (n == null) continue;
      const date = e.date ?? stmtDate;
      d.valuations[id] = [...(d.valuations[id] ?? []).filter((v) => v.date !== date), { id: "x", asset_id: id, date, amount: n, note: null, batch_id: null }].sort((x, y) => x.date.localeCompare(y.date));
    }
    for (const [c, s] of Object.entries(rates)) {
      const n = parseMoney(s);
      if (n) d.rates[c] = [...(d.rates[c] ?? []).filter((r) => r.date !== stmtDate), { date: stmtDate, currency: c, rate: n }].sort((x, y) => x.date.localeCompare(y.date));
    }
    return { after: totalsOn(d, stmtDate), before: totalsOn(data, stmtDate) };
  }, [data, entries, rates, stmtDate]);

  const setEntry = (id: string, patch: Partial<Entry>) => setEntries((e) => ({ ...e, [id]: { ...{ amount: "", date: null, note: "" }, ...e[id], ...patch } as Entry }));
  const focusNext = (id: string, dir = 1) => {
    const i = list.findIndex((a) => a.id === id);
    const n = list[i + dir];
    if (n) { setSel(n.id); setTimeout(() => rowRefs.current[n.id]?.focus(), 0); }
  };

  const doFetch = async (c: string) => {
    if (!data.settings.fetch_rates) {
      toast("Online rate lookup is off. Turn it on in Settings → Currencies.", "error");
      return;
    }
    try {
      const r = await fetchRate(stmtDate, c, base);
      setRates((x) => ({ ...x, [c]: formatTyping(String(r)) }));
      toast(`1 ${c} = ${symbolOf(base)}${r} on ${fmtDate(stmtDate)}`);
    } catch (e) {
      toast("Couldn't fetch the rate: " + friendlyError(e), "error");
    }
  };

  // Get prices: stocks, ETFs and coins that have a ticker in their details.
  const priced = useMemo(() => active.filter((a) => tickerAndQty(data, a).ticker), [active, data]);
  const [prices, setPrices] = useState<{ busy: string | null; fills: PriceFill[]; skips: PriceSkip[] } | null>(null);
  const getPrices = async () => {
    if (!data.settings.fetch_prices) {
      toast("Online prices are off. Turn them on in Settings → Currencies & rates.", "error");
      return;
    }
    setPrices({ busy: "Looking up prices…", fills: [], skips: [] });
    const r = await fetchPrices(data, priced, stmtDate, (d, t) => setPrices((p) => p && { ...p, busy: `Looking up prices… ${d} of ${t}` }));
    setPrices({ busy: null, ...r });
  };
  const usePrices = () => {
    if (!prices) return;
    setEntries((e) => {
      const n = { ...e };
      for (const f of prices.fills) n[f.asset.id] = { amount: formatTyping(String(f.amount)), date: e[f.asset.id]?.date ?? null, note: f.note };
      return n;
    });
    toast(`Filled ${prices.fills.length} value${prices.fills.length === 1 ? "" : "s"} from prices. Check them, then Review & save.`);
    setPrices(null);
  };

  const changes = active.filter((a) => isDone(a.id));
  const save = async () => {
    setBusy(true);
    try {
      const batch = "upd-" + uid().slice(0, 8);
      const stmts = changes.map((a) => valuationUpsert(a.id, dateOf(a.id), parseMoney(entries[a.id].amount)!, entries[a.id].note || null, batch));
      for (const [c, s] of Object.entries(rates)) {
        const n = parseMoney(s);
        if (n) stmts.push(rateUpsert(stmtDate, c, n));
      }
      await saveBatch(stmts);
      await reload();
      setAsOf(stmtDate);
      toast(`Saved ${changes.length} values for ${fmtDate(stmtDate)}`);
      setEntries({});
      setReview(false);
      go({ name: "overview" });
    } catch (e) {
      toast(friendlyError(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const selected = sel ? active.find((a) => a.id === sel) ?? null : null;
  const warnPct = data.settings.change_warning_pct || 30;
  const missingRate = foreign.filter((c) => !parseMoney(rates[c] ?? "") && !latestOnOrBefore(data.rates[c], stmtDate) && !data.settings.fallback_rates[c]);

  return (
    <>
      <div className="top">
        <div><h1>Update values</h1><div className="sub">Type only what changed. Anything left blank keeps its last value.</div></div>
        <div className="sp" />
        <button className="pill" onClick={() => go({ name: "overview" })}>Cancel</button>
        <button className="btn" disabled={!changes.length && !Object.values(rates).some((r) => parseMoney(r))} onClick={() => setReview(true)}>Review &amp; save <Icon name="chev" size={15} color="#fff" stroke={2.2} /></button>
      </div>

      <div className="card" style={{ display: "flex", gap: 24, alignItems: "center", padding: "14px 20px", flexWrap: "wrap" }}>
        <div>
          <div className="lbl">Statement date</div>
          <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 16, fontWeight: 650, marginTop: 4 }}><Icon name="cal" size={16} color="#2563EB" />
            <input type="date" value={stmtDate} onChange={(e) => e.target.value && setStmtDate(e.target.value)} style={{ border: "none", outline: "none", fontWeight: 650, fontSize: 15, background: "transparent" }} /></label>
        </div>
        {foreign.map((c) => {
          const last = latestOnOrBefore(data.rates[c], stmtDate);
          return (
            <div key={c} style={{ borderLeft: "1px solid #ECEEF2", paddingLeft: 24 }}>
              <div className="lbl">{c} rate</div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
                <span style={{ fontWeight: 650, whiteSpace: "nowrap" }}>1 {c} =</span>
                <div style={{ width: 130 }}><MoneyInput className="input sm" currency={base} value={rates[c] ?? ""} placeholder={last ? String(last.rate) : "rate"} onChange={(v) => setRates((x) => ({ ...x, [c]: v }))} /></div>
                <button className="btn ghost" style={{ fontSize: 12, padding: "4px 6px" }} onClick={() => doFetch(c)} title="Look up this rate online">Fetch</button>
              </div>
              {last && last.date !== stmtDate && <div className="mut" style={{ fontSize: 11.5, marginTop: 2 }}>last {last.rate} on {fmtDate(last.date, false)}</div>}
            </div>
          );
        })}
        <div style={{ flex: 1, minWidth: 180, borderLeft: "1px solid #ECEEF2", paddingLeft: 24 }}>
          <div className="lbl">Progress</div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8 }}>
            <div style={{ flex: 1, height: 7, background: "#EEF0F3", borderRadius: 9 }}><div style={{ width: `${active.length ? (done / active.length) * 100 : 0}%`, height: 7, background: "#10B981", borderRadius: 9, transition: "width .2s" }} /></div>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{done} of {active.length}</span>
          </div>
        </div>
        <div style={{ borderLeft: "1px solid #ECEEF2", paddingLeft: 24 }}>
          <div className="lbl">Net worth after</div>
          <div style={{ fontSize: 16, fontWeight: 700, marginTop: 4 }}>{money(preview.after.netWorth, base)}{" "}
            {preview.before.netWorth !== 0 && preview.after.netWorth !== preview.before.netWorth && <span className={preview.after.netWorth >= preview.before.netWorth ? "up" : "dn"} style={{ fontSize: 12.5 }}>{preview.after.netWorth >= preview.before.netWorth ? "▲" : "▼"} {money(Math.abs(preview.after.netWorth - preview.before.netWorth), base)}</span>}
          </div>
        </div>
      </div>
      {missingRate.length > 0 && <div className="chip warn" style={{ alignSelf: "flex-start" }}><Icon name="alert" size={13} /> Type a rate for {missingRate.join(", ")} so those assets count in your totals.</div>}

      <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
        <div className="card" style={{ flex: "1 1 560px", padding: 0, overflow: "hidden" }}>
          <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 10, height: 40, border: "1px solid #E5E7EB", borderRadius: 10, padding: "0 12px" }}>
              <Icon name="search" size={16} color="#9CA3AF" />
              <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Jump to an asset: type a name, bank or account number (dashes not needed)"
                onKeyDown={(e) => { if ((e.key === "Enter" || e.key === "ArrowDown") && list[0]) { e.preventDefault(); setSel(list[0].id); rowRefs.current[list[0].id]?.focus(); } }}
                style={{ border: "none", outline: "none", flex: 1, fontSize: 13.5 }} />
              {q ? <button onClick={() => setQ("")}><Icon name="x" size={14} /></button> : <span className="kbd">Ctrl K</span>}
            </label>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button className={"filter" + (filter === "all" ? " on" : "")} onClick={() => setFilter("all")}>All · {active.length}</button>
              <button className={"filter" + (filter === "todo" ? " on" : "")} onClick={() => setFilter("todo")}>Not updated · {active.length - done}</button>
              {staleMap.size > 0 && <button className={"filter" + (filter === "stale" ? " on" : "")} title="Oldest value first" onClick={() => setFilter(filter === "stale" ? "all" : "stale")}>Needs a fresh value · {staleMap.size}</button>}
              {data.categories.filter((c) => active.some((a) => a.category_id === c.id)).length > 1 && data.categories.filter((c) => active.some((a) => a.category_id === c.id)).map((c) => (
                <button key={c.id} className={"filter" + (filter === "cat:" + c.id ? " on" : "")} onClick={() => setFilter(filter === "cat:" + c.id ? "all" : "cat:" + c.id)}>{c.name}</button>
              ))}
              {institutions.map(([i, n]) => <button key={i} className={"filter" + (filter === "inst:" + i ? " on" : "")} onClick={() => setFilter(filter === "inst:" + i ? "all" : "inst:" + i)}>{i} · {n}</button>)}
              {foreign.map((c) => <button key={c} className={"filter" + (filter === "cur:" + c ? " on" : "")} onClick={() => setFilter(filter === "cur:" + c ? "all" : "cur:" + c)}>{c}</button>)}
              {priced.length > 0 && <button className="pill" style={{ marginLeft: "auto", padding: "5px 11px", fontSize: 12.5 }} title={`Look up the closing price of ${priced.length} stock${priced.length === 1 ? "" : "s"} and coins on ${fmtDate(stmtDate)}`} onClick={getPrices}><Icon name="trend" size={13} /> Get prices · {priced.length}</button>}
              <button className="pill" style={{ marginLeft: priced.length ? 0 : "auto", padding: "5px 11px", fontSize: 12.5 }} title="Paste Asset IDs and values copied from Excel" onClick={() => setPaste({ text: "", startId: sel })}><Icon name="copy" size={13} /> Paste from Excel</button>
            </div>
          </div>
          <div style={{ display: "flex", gap: 12, padding: "6px 16px", fontSize: 11, fontWeight: 600, color: "#9CA3AF", textTransform: "uppercase", letterSpacing: ".05em", borderTop: "1px solid #F1F2F4" }}>
            <span style={{ width: 18 }} /><span style={{ flex: 1 }}>Asset</span><span style={{ width: 150 }}>New value</span><span style={{ width: 66, textAlign: "center" }}>Change</span><span style={{ width: 60, textAlign: "right" }}>As of</span>
          </div>
          {!list.length && <div className="mut" style={{ padding: 24, textAlign: "center" }}>No assets match.</div>}
          {list.map((a) => renderRow(a))}
        </div>
        {selected && <Panel key={selected.id} a={selected} data={data} entry={entries[selected.id]} stmtDate={stmtDate} setEntry={setEntry}
          onNext={(d) => focusNext(selected.id, d)} onClose={() => setSel(null)} reload={reload} toast={toast} />}
      </div>

      {paste && (
        <PasteDialog data={data} text={paste.text} order={list} available={new Set(active.map((a) => a.id))} startId={paste.startId}
          dateOf={dateOf} warnPct={warnPct} onClose={() => setPaste(null)}
          onFill={(items) => {
            setEntries((old) => {
              const n = { ...old };
              for (const it of items) n[it.id] = { amount: it.amount, date: old[it.id]?.date ?? null, note: it.note ?? old[it.id]?.note ?? "" };
              return n;
            });
            setPaste(null);
            toast(`Filled in ${items.length} value${items.length === 1 ? "" : "s"}. Check them, then Review & save.`);
          }} />
      )}
      {prices && (
        <Modal title={`Prices for ${fmtDate(stmtDate)}`} onClose={() => !prices.busy && setPrices(null)} wide>
          {prices.busy ? <div className="mut" style={{ padding: "20px 0" }}>{prices.busy}</div> : <>
            {prices.fills.length > 0 && (
              <table className="tbl"><thead><tr><th>Asset</th><th>Quantity × price</th><th className="num">New value</th><th className="num">Last value</th></tr></thead><tbody>
                {prices.fills.map((f) => {
                  const last = latestOnOrBefore(data.valuations[f.asset.id], stmtDate);
                  return <tr key={f.asset.id}><td style={{ fontWeight: 600 }}>{f.asset.name}</td><td className="mut">{f.note}</td><td className="num" style={{ fontWeight: 600 }}>{money(f.amount, f.asset.currency)}</td><td className="num mut">{last ? money(last.amount, f.asset.currency) : "—"}</td></tr>;
                })}
              </tbody></table>
            )}
            {prices.skips.length > 0 && <div style={{ marginTop: 12 }}><div className="lbl" style={{ marginBottom: 4 }}>Not filled</div>{prices.skips.map((x) => <div key={x.asset.id} style={{ fontSize: 13, marginBottom: 3 }}><b style={{ fontWeight: 600 }}>{x.asset.name}</b>: <span className="mut">{x.reason}</span></div>)}</div>}
            {!prices.fills.length && !prices.skips.length && <div className="mut">Nothing to look up.</div>}
            <div className="mut" style={{ fontSize: 12, marginTop: 10 }}>Prices are the last close on or before the statement date. Only the tickers and the date were sent.</div>
            <div className="modal-foot">
              <button className="pill" onClick={() => setPrices(null)}>Cancel</button>
              <button className="btn" disabled={!prices.fills.length} onClick={usePrices}>Use {prices.fills.length} value{prices.fills.length === 1 ? "" : "s"}</button>
            </div>
          </>}
        </Modal>
      )}
      {review && (
        <Modal title={`Save values for ${fmtDate(stmtDate)}?`} onClose={() => setReview(false)} wide>
          <table className="tbl">
            <thead><tr><th>Asset</th><th className="num">Before</th><th className="num">New</th><th className="num">Change</th><th className="num">As of</th></tr></thead>
            <tbody>
              {changes.map((a) => {
                const prev = latestOnOrBefore(data.valuations[a.id], dateOf(a.id));
                const n = parseMoney(entries[a.id].amount)!;
                const p = prev?.amount ? ((n - prev.amount) / Math.abs(prev.amount)) * 100 : null;
                return (
                  <tr key={a.id}><td>{a.name}</td><td className="num mut">{prev ? money(prev.amount, a.currency) : "—"}</td><td className="num" style={{ fontWeight: 600 }}>{money(n, a.currency)}</td>
                    <td className="num">{p != null ? <span className={p >= 0 ? "up" : "dn"}>{p >= 0 ? "▲" : "▼"} {Math.abs(p).toFixed(1)}%</span> : "—"}{p != null && Math.abs(p) > warnPct && <> <Icon name="alert" size={13} color="#C2410C" /></>}</td>
                    <td className="num">{fmtDate(dateOf(a.id), false)}</td></tr>
                );
              })}
              {Object.entries(rates).filter(([, s]) => parseMoney(s)).map(([c, s]) => <tr key={c}><td>Rate: 1 {c}</td><td /><td className="num" style={{ fontWeight: 600 }}>{symbolOf(base)}{s}</td><td /><td className="num">{fmtDate(stmtDate, false)}</td></tr>)}
            </tbody>
          </table>
          <div className="mut" style={{ fontSize: 13 }}>{active.length - changes.length} assets keep their last value.</div>
          <div className="modal-foot"><button className="pill" onClick={() => setReview(false)}>Keep editing</button><button className="btn" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button></div>
        </Modal>
      )}
    </>
  );

  function renderRow(a: Asset) {
    const e = entries[a.id];
    const prev = latestOnOrBefore(data.valuations[a.id], dateOf(a.id) < stmtDate ? dateOf(a.id) : stmtDate);
    const lastBefore = prev && prev.date === dateOf(a.id) && !e?.amount ? prev : prev;
    const n = parseMoney(e?.amount ?? "");
    const p = n != null && lastBefore?.amount ? ((n - lastBefore.amount) / Math.abs(lastBefore.amount)) * 100 : null;
    const on = sel === a.id;
    const liab = isLiability(data, a);
    return (
      <div key={a.id} className={on ? "hl" : ""} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 16px", borderTop: "1px solid #F1F2F4", cursor: "pointer" }} onClick={() => setSel(a.id)}>
        <div style={{ width: 18, height: 18, flex: "none", borderRadius: "50%", display: "grid", placeItems: "center", ...(n != null ? { background: "#10B981" } : { border: "1.5px solid #D1D5DB" }) }}>{n != null && <Icon name="check" size={11} color="#fff" stroke={3} />}</div>
        <AssetIcon data={data} asset={a} size={28} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>{a.name}</div>
          <div className="mut ellipsis" style={{ fontSize: 11.5 }}>{[a.institution, a.currency !== base ? a.currency : null].filter(Boolean).join(" · ")}{lastBefore ? ` · last ${money(lastBefore.amount, a.currency)} on ${fmtDate(lastBefore.date, false)}` : " · no value yet"}</div>
        </div>
        <div style={{ width: 150 }} onClick={(ev) => ev.stopPropagation()}>
          <MoneyInput className="input sm" currency={a.currency} value={e?.amount ?? ""} placeholder="No change" inputRef={(el) => { rowRefs.current[a.id] = el; }}
            onFocus={() => setSel(a.id)}
            onChange={(v) => setEntry(a.id, { amount: v })}
            onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === "ArrowDown") { ev.preventDefault(); focusNext(a.id); } if (ev.key === "ArrowUp") { ev.preventDefault(); if (list[0]?.id === a.id) searchRef.current?.focus(); else focusNext(a.id, -1); } }} />
        </div>
        <span style={{ width: 66, textAlign: "center" }}>{p != null && <span className={"chip " + ((p >= 0) !== liab ? "up" : "dn")} style={{ fontSize: 11.5, padding: "3px 6px", ...(Math.abs(p) > warnPct ? { outline: "1.5px solid #F59E0B" } : {}) }} title={Math.abs(p) > warnPct ? `Big change (over ${warnPct}%). Typo?` : ""}>{p >= 0 ? "▲" : "▼"} {Math.abs(p).toFixed(1)}%</span>}</span>
        <span style={{ width: 60, textAlign: "right", fontSize: 12, color: e?.date ? "#2563EB" : "#6B7280", fontWeight: e?.date ? 600 : 400 }}>{n != null ? fmtDate(dateOf(a.id), false) : "—"}</span>
      </div>
    );
  }
}

function Panel({ a, data, entry: e, stmtDate, setEntry, onNext, onClose, reload, toast }: {
  a: Asset; data: Data; entry: Entry | undefined; stmtDate: string; setEntry: (id: string, p: Partial<Entry>) => void;
  onNext: (dir: number) => void; onClose: () => void; reload: () => Promise<void>; toast: (m: string, k?: "ok" | "error") => void;
}) {
    const dateOf = () => e?.date ?? stmtDate;
    const vals = [...(data.valuations[a.id] ?? [])].reverse();
    const last = latestOnOrBefore(data.valuations[a.id], stmtDate);
    const n = parseMoney(e?.amount ?? "");
    const [editing, setEditing] = useState<string | null>(null);
    // Account number: hidden by default; the eye shows it (remembered until Ledgerly is closed).
    const [showAcct, setShowAcct] = useState(() => sessionStorage.getItem("showAcct") === "1");
    const [ed, setEd] = useState({ amount: "", date: "", note: "" });
    const v = valueOf(data, a, stmtDate);
    return (
      <div className="card" style={{ width: 380, flex: "0 0 380px", display: "flex", flexDirection: "column", gap: 16, position: "sticky", top: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <AssetIcon data={data} asset={a} size={40} />
          <div style={{ flex: 1, minWidth: 0 }}><div className="ellipsis" style={{ fontWeight: 700, fontSize: 15.5 }}>{a.name}</div><div className="mut ellipsis" style={{ fontSize: 12.5 }}>{[catOf(data, a)?.name, a.institution, a.currency].filter(Boolean).join(" · ")}</div></div>
          <button onClick={onClose} className="mut"><Icon name="x" /></button>
        </div>
        {a.account_no && (
          <div className="acctline">
            <span className="mut" style={{ fontSize: 12.5 }}>{catOf(data, a)?.account_label || "Account number"}</span>
            <span className="acctno">{showAcct ? a.account_no : "•••• " + a.account_no.replace(/[^A-Za-z0-9]/g, "").slice(-4)}</span>
            <button className="iconbtn sm" title={showAcct ? "Hide account number" : "Show account number"} aria-label={showAcct ? "Hide account number" : "Show account number"}
              onClick={() => { const v = !showAcct; setShowAcct(v); sessionStorage.setItem("showAcct", v ? "1" : "0"); }}><Icon name={showAcct ? "eyeoff" : "eye"} size={15} /></button>
          </div>
        )}
        <div className="field">
          <label>New value</label>
          <MoneyInput className="input big" currency={a.currency} value={e?.amount ?? ""} placeholder={last ? toTyping(last.amount) : "0"} onChange={(x) => setEntry(a.id, { amount: x })} onKeyDown={(ev) => ev.key === "Enter" && onNext(1)} />
          {n != null && last && <div className={n >= last.amount ? "up" : "dn"} style={{ fontSize: 12.5 }}>{n >= last.amount ? "▲" : "▼"} {money(Math.abs(n - last.amount), a.currency)} ({last.amount ? Math.abs(((n - last.amount) / last.amount) * 100).toFixed(1) : "—"}%) since {fmtDate(last.date, false)}</div>}
          {n == null && <div className="mut" style={{ fontSize: 12.5 }}>Leave empty to keep {v.amount != null ? money(v.amount, a.currency) : "no value"}.</div>}
        </div>
        <div className="field">
          <label>Value as of</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input className="input" type="date" value={dateOf()} onChange={(x) => setEntry(a.id, { date: x.target.value === stmtDate ? null : x.target.value })} />
            {e?.date && <button className="pill" style={{ fontSize: 12.5, whiteSpace: "nowrap" }} onClick={() => setEntry(a.id, { date: null })}>Use statement date</button>}
          </div>
          <div className="mut" style={{ fontSize: 12 }}>Defaults to the statement date. Pick another day if this statement is dated differently.</div>
        </div>
        <div className="field"><label>Note (optional)</label><input className="input" value={e?.note ?? ""} placeholder="e.g. Q3 statement" onChange={(x) => setEntry(a.id, { note: x.target.value })} /></div>
        <div>
          <div style={{ display: "flex", alignItems: "center" }}><div className="lbl" style={{ flex: 1 }}>Past values</div><span className="mut" style={{ fontSize: 12 }}>click ✎ to fix or delete</span></div>
          <div style={{ maxHeight: 240, overflow: "auto" }}>
            {!vals.length && <div className="mut" style={{ padding: "10px 0", fontSize: 13 }}>None yet.</div>}
            {vals.map((x) => editing === x.id ? (
              <div key={x.id} style={{ padding: "10px 0", borderTop: "1px solid #F1F2F4", display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", gap: 8 }}>
                  <MoneyInput className="input sm" currency={a.currency} value={ed.amount} onChange={(s) => setEd({ ...ed, amount: s })} autoFocus />
                  <input className="input sm" type="date" value={ed.date} onChange={(s) => setEd({ ...ed, date: s.target.value })} style={{ width: 150 }} />
                </div>
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto", fontSize: 12.5 }} onClick={async () => { await deleteValuation(x.id); await reload(); toast("Value deleted"); }}>Delete</button>
                  <button className="pill" style={{ padding: "5px 10px" }} onClick={() => setEditing(null)}>Cancel</button>
                  <button className="btn" style={{ padding: "6px 12px" }} onClick={async () => { const amt = parseMoney(ed.amount); if (amt == null) return; await updateValuation(x.id, a.id, ed.date, amt, ed.note || null); await reload(); setEditing(null); toast("Value fixed"); }}>Save</button>
                </div>
              </div>
            ) : (
              <div key={x.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderTop: "1px solid #F1F2F4" }}>
                <div style={{ flex: 1 }}><div style={{ fontWeight: 600, fontSize: 13.5 }}>{money(x.amount, a.currency)}</div><div className="mut" style={{ fontSize: 12 }}>{fmtDate(x.date)}{x.note ? " · " + x.note : ""}</div></div>
                <button className="mut" title="Fix or delete" onClick={() => { setEditing(x.id); setEd({ amount: toTyping(x.amount), date: x.date, note: x.note ?? "" }); }}><Icon name="edit" size={15} /></button>
              </div>
            ))}
          </div>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <button className="pill" style={{ flex: 1, justifyContent: "center" }} onClick={() => onNext(-1)}>↑ Previous</button>
          <button className="btn" style={{ flex: 1.4 }} onClick={() => onNext(1)}>Next ↓</button>
        </div>
      </div>
    );
  }
