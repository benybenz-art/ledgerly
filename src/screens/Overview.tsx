import { missingDocs } from "../lib/docs";
import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { totalsOn, series, ownerValueOn, shareLabel } from "../lib/valuation";
import { fractionsOf, stakesOf, ownerName, isPerson } from "../lib/ownership";
import { money, compact, fmtDate, pct } from "../lib/format";
import { Icon } from "../components/Icon";
import { LineChart, Donut, Sparkline, PALETTE } from "../components/Charts";
import { AssetIcon, Empty } from "../components/ui";
import ImportDialog from "./ImportDialog";
import AssetForm from "./AssetForm";
import { Row, DoneDialog, ReminderForm } from "./Reminders";
import { dueSoon } from "../lib/reminders";
import { today } from "../lib/format";
import { Files } from "../components/Files";
import { EntryProgressCard } from "../components/EntryProgress";
import { depositSummary, termMath } from "../lib/deposits";
import { staleList, staleText, snoozeStmt, ownLimitStmt } from "../lib/stale";
import { MoreMenu } from "../components/Menu";
import { monthChange, monthTitle } from "../lib/changes";
import { previousMonth } from "./WhatChanged";
import { saveBatch } from "../lib/repo";
import type { Asset } from "../lib/types";
import { addMonths } from "../lib/reminders";
import { openCapture } from "../components/Capture";
import type { Reminder } from "../lib/types";

function shift(date: string, months: number) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export default function Overview() {
  const { data, asOf, setAsOf, hidden, setHidden, go, isDesktop } = useApp();
  // Remind when the last backup outside this computer's Ledgerly folder is over 30 days old.
  const offsite = data.settings.last_offsite_backup;
  const offsiteDays = offsite ? Math.floor((Date.parse(today()) - Date.parse(offsite)) / 86400000) : null;
  const docsMissing = useMemo(() => { const now = today(); return data.assets.map((a) => ({ a, m: missingDocs(data, a, now) })).filter((x) => x.m.length); }, [data]);
  const needOffsite = isDesktop && data.assets.length > 0 && (offsiteDays == null || offsiteDays > 30);
  const [range, setRange] = useState<"3M" | "YTD" | "1Y" | "All">("YTD");
  const [split, setSplit] = useState<"type" | "category" | "currency" | "owner">("type");
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const base = data.settings.base_currency;

  const t = useMemo(() => totalsOn(data, asOf), [data, asOf]);
  const tAll = useMemo(() => totalsOn(data, asOf, undefined, { allOwners: true }), [data, asOf]);
  // Your stakes in corporations, and owners you hold no share of (shown, not counted).
  const owners = useMemo(() => {
    const frac = fractionsOf(data, "me");
    const val = (id: string) => ownerValueOn(data, id, asOf).value;
    const stakes = stakesOf(data, "me").map((h) => ({ name: ownerName(data, h.company_id), share: h.share, amount: (val(h.company_id) * h.share) / 100 }));
    const notYours = data.owners.filter((o) => o.id !== "me" && !frac[o.id] && !isPerson(o) && tAll.byOwner[o.id]).map((o) => ({ name: o.name, value: val(o.id) }));
    return { stakes, notYours };
  }, [data, asOf, tAll]);
  const typedSum = t.typed.reduce((s, x) => s + x.amount, 0);
  const coming = useMemo(() => dueSoon(data, today()), [data]);
  const [doneR, setDoneR] = useState<Reminder | null>(null);
  const [editR, setEditR] = useState<Reminder | null>(null);
  const from = range === "All" ? null : range === "YTD" ? asOf.slice(0, 4) + "-01-01" : shift(asOf, range === "3M" ? -3 : -12);
  const pts = useMemo(() => series(data, from, asOf, (x) => x.netWorth), [data, from, asOf]);
  const prevDate = pts.length > 1 ? pts[pts.length - 2].date : null;
  const prev = prevDate ? totalsOn(data, prevDate) : null;
  const first = pts.length > 1 ? pts[0] : null;

  const parts = useMemo(() => {
    const src = split === "owner" ? Object.fromEntries(Object.entries(t.byOwner).filter(([, v]) => v > 0)) : split === "type" ? t.byType : split === "currency" ? t.byCurrency : Object.fromEntries(Object.entries(t.byCategory).filter(([id]) => !data.categories.find((c) => c.id === id)?.is_liability));
    const name = (k: string) => (split === "owner" ? (k === "me" ? "You directly" : `Through ${data.owners.find((o) => o.id === k)?.name ?? "owner"}`) : split === "type" ? data.types.find((x) => x.id === k)?.name ?? "Other" : split === "category" ? data.categories.find((x) => x.id === k)?.name ?? k : k);
    return Object.entries(src).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k, v], i) => ({ label: name(k), value: v, color: PALETTE[i % PALETTE.length] }));
  }, [t, tAll, split, data]);

  const stale = useMemo(() => staleList(data, asOf), [data, asOf]);
  const { reload, toast } = useApp();
  const snooze = async (a: Asset, until: string | null, own?: number) => {
    await saveBatch([own ? ownLimitStmt(a, own) : snoozeStmt(a, until)]);
    await reload();
    toast(own ? `${a.name}: asked for a new value once a year` : `${a.name}: reminder moved to ${fmtDate(until!)}`);
  };

  const deposits = useMemo(() => depositSummary(data, today()), [data]);

  const dialogs = (
    <>
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {adding && <AssetForm onClose={() => setAdding(false)} />}
      {doneR && <DoneDialog r={doneR} onClose={() => setDoneR(null)} />}
      {editR && <ReminderForm r={editR} onClose={() => setEditR(null)} />}
    </>
  );
  if (!data.assets.length)
    return (
      <>
        {dialogs}
        <div className="top"><div><h1>Welcome to Ledgerly</h1><div className="sub">Let's bring in your assets.</div></div></div>
        <div className="card">
          <Empty icon="upload" title="Start from your Excel tracker">
            <div style={{ maxWidth: 460, lineHeight: 1.6 }}>Import your existing workbook (Assets, Value History and Real Properties tabs). You'll see a preview and a total check before anything is saved.</div>
            <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
              <button className="btn" onClick={() => setImporting(true)}><Icon name="upload" size={16} color="#fff" /> Import Excel file</button>
              <button className="pill" onClick={() => setAdding(true)}><Icon name="plus" size={16} /> Add an asset by hand</button>
            </div>
          </Empty>
        </div>
      </>
    );

  const catCards = data.categories.filter((c) => t.byCategory[c.id] != null || data.assets.some((a) => a.category_id === c.id));
  const hour = new Date().getHours();
  return (
    <>
      {dialogs}
      <div className="top">
        <div><h1>Good {hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}</h1><div className="sub">Here's where your wealth stands as of {fmtDate(asOf)}</div></div>
        <div className="sp" />
        <label className="pill" title="Show values as of this date"><Icon name="cal" size={16} /> As of <input type="date" value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)} style={{ border: "none", outline: "none", fontWeight: 600, background: "transparent" }} /></label>
        <button className="iconbtn" title={hidden ? "Show amounts" : "Hide amounts"} onClick={() => setHidden(!hidden)}><Icon name={hidden ? "eyeoff" : "eye"} /></button>
        <button className="btn" onClick={() => go({ name: "update" })}><Icon name="edit" size={16} color="#fff" /> Update values</button>
      </div>
      {isDesktop && <InboxCard />}
      <EntryProgressCard />
      <MonthCard />
      {needOffsite && (
        <div className="card" style={{ background: "#FFF7ED", borderColor: "#FED7AA", display: "flex", gap: 12, alignItems: "center", padding: "12px 16px" }}>
          <Icon name="alert" size={17} color="#C2410C" />
          <div style={{ flex: 1, fontSize: 13.5 }}>{offsite ? `Your last backup to a drive or another folder was ${offsiteDays} days ago.` : "Your data is only on this computer. Save a backup to an external drive."}</div>
          <button className="pill" onClick={() => go({ name: "settings", tab: "backups" })}>Back up</button>
        </div>
      )}

      <div className="row" style={{ alignItems: "stretch", flexWrap: "wrap" }}>
        <div className="card" style={{ flex: "1.65 1 520px", padding: "22px 24px" }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="lbl">Total net worth</div>
              <div className="big">{money(t.netWorth, base)}</div>
              <div style={{ display: "flex", gap: 10, marginTop: 10, alignItems: "center", flexWrap: "wrap" }}>
                {prev && <><span className={"chip " + (t.netWorth >= prev.netWorth ? "up" : "dn")}>{t.netWorth >= prev.netWorth ? "▲" : "▼"} {money(Math.abs(t.netWorth - prev.netWorth), base)} ({Math.abs(((t.netWorth - prev.netWorth) / (prev.netWorth || 1)) * 100).toFixed(2)}%)</span><span className="mut" style={{ fontSize: 13 }}>since {fmtDate(prevDate, false)}</span></>}
                {first && first.date !== prevDate && <><span className={"chip " + (t.netWorth >= first.value ? "up" : "dn")} style={{ marginLeft: 6 }}>{t.netWorth >= first.value ? "▲" : "▼"} {money(Math.abs(t.netWorth - first.value), base)} ({Math.abs(((t.netWorth - first.value) / (first.value || 1)) * 100).toFixed(1)}%)</span><span className="mut" style={{ fontSize: 13 }}>since {fmtDate(first.date)}</span></>}
              </div>
              {t.liabilities > 0 && <div className="mut" style={{ fontSize: 12.5, marginTop: 8 }}>Assets {money(t.assets, base)} − liabilities {money(t.liabilities, base)}</div>}
              {typedSum !== 0 && <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>Includes {money(typedSum, base)} for corporations at a value you typed in.</div>}
              {owners.stakes.length > 0 && <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>Through corporations: {owners.stakes.map((x) => `${shareLabel(x.share)} of ${x.name} ${money(x.amount, base)}`).join(" · ")} <button className="link" style={{ fontSize: 12.5 }} onClick={() => go({ name: "reports", view: "owners" })}>See owners</button></div>}
              {owners.notYours.length > 0 && <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>Shown separately (you hold no share): {owners.notYours.map((x) => `${x.name} ${money(x.value, base)}`).join(" · ")}</div>}
              {t.missingRates.length > 0 && <div className="chip warn" style={{ marginTop: 8, whiteSpace: "normal" }}><Icon name="alert" size={13} /> No exchange rate for {t.missingRates.join(", ")}: those assets are left out. Add a rate in Update values or Settings.</div>}
            </div>
            <div className="seg">{(["3M", "YTD", "1Y", "All"] as const).map((r) => <button key={r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>{r}</button>)}</div>
          </div>
          <div style={{ marginTop: 8 }}><LineChart points={pts} currency={base} /></div>
        </div>

        <div className="card" style={{ flex: "1 1 380px" }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            <h3 style={{ flex: 1 }}>Where it sits</h3>
            <div className="seg">{(data.owners.length > 1 ? (["type", "category", "currency", "owner"] as const) : (["type", "category", "currency"] as const)).map((s) => <button key={s} className={split === s ? "on" : ""} onClick={() => setSplit(s)}>{s[0].toUpperCase() + s.slice(1)}</button>)}</div>
          </div>
          <div style={{ display: "flex", gap: 18, alignItems: "center", marginTop: 16 }}>
            <Donut parts={parts}><div><div className="mut" style={{ fontSize: 11.5 }}>{split === "owner" ? "yours, by holder" : t.counted + " assets"}</div><div style={{ fontWeight: 700, fontSize: 17 }}>{compact(split === "owner" ? parts.reduce((x, p) => x + p.value, 0) : t.assets, base)}</div></div></Donut>
            <div style={{ flex: 1, minWidth: 0 }}>
              {parts.slice(0, 11).map((p) => (
                <div key={p.label} style={{ display: "flex", alignItems: "center", gap: 9, fontSize: 13, padding: "4px 0" }}>
                  <span style={{ width: 9, height: 9, borderRadius: 3, background: p.color, flex: "none" }} />
                  <span className="ellipsis" style={{ flex: 1, color: "#374151" }}>{p.label}</span>
                  <b style={{ fontWeight: 600 }}>{((p.value / ((split === "owner" ? parts.reduce((x, q) => x + q.value, 0) : t.assets) || 1)) * 100).toFixed(1)}%</b>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="row" style={{ flexWrap: "wrap" }}>
        {catCards.map((c) => {
          const v = t.byCategory[c.id] ?? 0;
          const pv = prev?.byCategory[c.id];
          const sp = series(data, from, asOf, (x) => x.byCategory[c.id] ?? 0);
          const n = data.assets.filter((a) => a.category_id === c.id && a.status === "active").length;
          return (
            <div key={c.id} className="card click" style={{ flex: "1 1 220px", padding: "18px 20px" }} onClick={() => go({ name: "assets" })}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div className="ico" style={{ width: 34, height: 34, borderRadius: 10, background: c.color + "14", color: c.color }}><Icon name={c.icon} size={18} /></div>
                <div className="lbl" style={{ flex: 1 }}>{c.name}</div>
                {pv != null && pv !== 0 && <span className={"chip " + ((v - pv >= 0) !== !!c.is_liability ? "up" : "dn")}>{pct(((v - pv) / pv) * 100, Math.abs((v - pv) / pv) < 0.01 ? 2 : 1)}</span>}
              </div>
              <div style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-.02em", marginTop: 12 }}>{c.is_liability ? "−" : ""}{money(v, base)}</div>
              <div className="mut" style={{ fontSize: 12.5, marginTop: 3 }}>{n} {n === 1 ? "item" : "items"}</div>
              <div style={{ marginTop: 14 }}><Sparkline values={sp.map((p) => p.value)} width={220} height={56} /></div>
            </div>
          );
        })}
      </div>

      <div className="row" style={{ flexWrap: "wrap" }}>
        <div className="card" style={{ flex: "1.4 1 320px", padding: "16px 20px" }}>
          <div style={{ display: "flex", alignItems: "center" }}><h3 style={{ flex: 1 }}>Coming up</h3><button className="btn ghost" style={{ fontSize: 12.5 }} onClick={() => go({ name: "reminders" })}>All reminders</button></div>
          {coming.length === 0 && <div className="mut" style={{ fontSize: 13, padding: "18px 0" }}>Nothing due soon. Add property tax, renewals and loan payments in Reminders.</div>}
          {coming.slice(0, 5).map((u) => <Row key={u.key} u={u} onEdit={setEditR} onDone={setDoneR} compact />)}
          {coming.length > 5 && <div className="mut" style={{ fontSize: 12.5, paddingTop: 8 }}>and {coming.length - 5} more</div>}
        </div>
        <div className="card" style={{ flex: "1.4 1 320px", padding: "16px 20px" }}>
          <div style={{ display: "flex", alignItems: "center" }}><h3 style={{ flex: 1 }}>Needs a fresh value</h3><span className="mut" style={{ fontSize: 12.5 }}>{stale.length} items</span></div>
          {stale.length === 0 && <div className="mut" style={{ fontSize: 13, padding: "18px 0" }}>Everything is up to date. Limits per category are in Settings, Categories.</div>}
          {stale.slice(0, 4).map((x) => (
            <div key={x.a.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4" }}>
              <AssetIcon data={data} asset={x.a} size={34} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="ellipsis" style={{ fontSize: 13.5, fontWeight: 600 }}>{x.a.name}</div>
                <div className="mut" style={{ fontSize: 12.5 }}>{staleText(x)}</div>
              </div>
              <button className="btn ghost" style={{ fontSize: 12.5 }} onClick={() => go({ name: "asset", id: x.a.id })}>Update</button>
              <MoreMenu items={[
                { label: "Remind me in 3 months", onClick: () => snooze(x.a, addMonths(asOf, 3)) },
                { label: "This rarely changes: check yearly", onClick: () => snooze(x.a, null, 12), disabled: "months" in x.limit && x.limit.months >= 12 },
              ]} />
            </div>
          ))}
          {stale.length > 4 && <button className="link" style={{ fontSize: 12.5, paddingTop: 8 }} onClick={() => { sessionStorage.setItem("assetsStale", "1"); go({ name: "assets" }); }}>and {stale.length - 4} more: show on Assets</button>}
        </div>
        {deposits.count > 0 && (
          <div className="card" style={{ flex: "1.4 1 320px", padding: "16px 20px" }}>
            <h3>Time deposits</h3>
            <div style={{ marginTop: 8 }}>
              <div className="lbl" style={{ fontSize: 11 }}>Interest after tax, next 12 months</div>
              <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{money(deposits.netNext12, base)}</div>
              <div className="mut" style={{ fontSize: 12.5 }}>from deposits maturing by {fmtDate(addMonths(today(), 12))}{deposits.missingRate ? `; ${deposits.missingRate} left out (no exchange rate)` : ""}</div>
            </div>
            {deposits.matured.slice(0, 3).map(({ a, t }) => (
              <div key={a.id} className="click" style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4", cursor: "pointer", marginTop: 8 }} onClick={() => go({ name: "asset", id: a.id })}>
                <AssetIcon data={data} asset={a} size={34} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="ellipsis" style={{ fontSize: 13.5, fontWeight: 600 }}>{a.name}</div>
                  <div style={{ fontSize: 12.5, color: "#B45309" }}>Matured {fmtDate(t.maturity_date)}: roll over or withdraw</div>
                </div>
                <Icon name="chev" size={16} color="#9CA3AF" />
              </div>
            ))}
            {deposits.next && (
              <div className="click" style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4", cursor: "pointer", marginTop: deposits.matured.length ? 0 : 8 }} onClick={() => go({ name: "asset", id: deposits.next!.a.id })}>
                <AssetIcon data={data} asset={deposits.next.a} size={34} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="ellipsis" style={{ fontSize: 13.5, fontWeight: 600 }}>{deposits.next.a.name}</div>
                  <div className="mut" style={{ fontSize: 12.5 }}>Next to mature, {fmtDate(deposits.next.t.maturity_date)} · {money(termMath(deposits.next.t).net, deposits.next.a.currency, { decimals: 2 })} after tax</div>
                </div>
                <Icon name="chev" size={16} color="#9CA3AF" />
              </div>
            )}
          </div>
        )}
        {docsMissing.length > 0 && (
          <div className="card" style={{ flex: "1.4 1 320px", padding: "16px 20px" }}>
            <div style={{ display: "flex", alignItems: "center" }}><h3 style={{ flex: 1 }}>Documents to collect</h3>
              <button className="btn ghost" style={{ fontSize: 12.5 }} onClick={() => { sessionStorage.setItem("assetsMissing", "1"); go({ name: "assets" }); }}>Show on Assets</button></div>
            <div className="mut" style={{ fontSize: 12.5 }}>{docsMissing.length} asset{docsMissing.length === 1 ? " is" : "s are"} missing {docsMissing.reduce((s, x) => s + x.m.length, 0)} document{docsMissing.reduce((s, x) => s + x.m.length, 0) === 1 ? "" : "s"}</div>
            {docsMissing.slice(0, 4).map(({ a, m }) => (
              <div key={a.id} className="click" style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4", cursor: "pointer" }} onClick={() => go({ name: "asset", id: a.id })}>
                <AssetIcon data={data} asset={a} size={34} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="ellipsis" style={{ fontSize: 13.5, fontWeight: 600 }}>{a.name}</div>
                  <div className="mut ellipsis" style={{ fontSize: 12.5 }}>{m.map((x) => x.label).join(" · ")}</div>
                </div>
                <Icon name="chev" size={16} color="#9CA3AF" />
              </div>
            ))}
            {docsMissing.length > 4 && <div className="mut" style={{ fontSize: 12.5, paddingTop: 8 }}>and {docsMissing.length - 4} more</div>}
          </div>
        )}
      </div>
    </>
  );
}

/** Photos sent from the iPhone to the Inbox, waiting to be filed under an asset. */
function InboxCard() {
  const { data } = useApp();
  const n = data.attachments.filter((a) => !a.asset_id && !a.policy_id).length;
  if (!n) {
    return (
      <div className="card" style={{ display: "flex", gap: 12, alignItems: "center", padding: "12px 16px" }}>
        <Icon name="inbox" size={17} color="#6B7280" />
        <div style={{ flex: 1, fontSize: 13.5 }}>Snap papers with your iPhone now and file them later.</div>
        <button className="pill" onClick={() => openCapture({ assetId: null, label: "Inbox (file them later)" })}><Icon name="camera" size={14} /> Add from iPhone</button>
      </div>
    );
  }
  return <Files inbox kinds={["Photo", "PDF", "Other"]} title={`Inbox · ${n} to file`} />;
}

/** Once a month: last month's change in net worth, with a link to Reports → What changed. */
function MonthCard() {
  const { data, go } = useApp();
  const t = today();
  const month = previousMonth(t);
  const [seen, setSeen] = useState(() => localStorage.getItem("monthSeen") === t.slice(0, 7));
  const c = useMemo(() => (seen ? null : monthChange(data, month)), [data, month, seen]);
  if (seen || !c || (!c.nwStart && !c.nwEnd)) return null;
  const base = data.settings.base_currency;
  const close = () => { localStorage.setItem("monthSeen", t.slice(0, 7)); setSeen(true); };
  return (
    <div className="card" style={{ display: "flex", gap: 12, alignItems: "center", padding: "12px 16px", flexWrap: "wrap" }}>
      <Icon name="chart" size={18} color="#2563EB" />
      <div style={{ flex: 1, minWidth: 220, fontSize: 14 }}>
        <b>{monthTitle(month).split(" ")[0]}:</b> net worth {c.change >= 0 ? "up" : "down"} <b className={c.change >= 0 ? "up" : "dn"}>{money(Math.abs(c.change), base)}</b>
        {c.pct != null && <> ({c.pct >= 0 ? "+" : "−"}{Math.abs(c.pct).toFixed(1)}%)</>}
        {c.parts.fx ? <span className="mut"> · {money(c.parts.fx, base, { sign: true })} of it from exchange rates</span> : null}
      </div>
      <button className="btn ghost" onClick={() => { close(); go({ name: "reports", view: "changes", month }); }}>See what changed</button>
      <button className="iconbtn sm" aria-label="Dismiss" onClick={close}><Icon name="x" size={14} /></button>
    </div>
  );
}
