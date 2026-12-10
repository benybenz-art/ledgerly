import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { Icon } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, toTyping, Empty, AssetIcon } from "../components/ui";
import { money, fmtDate, today, uid } from "../lib/format";
import { saveBatch, policySaveStmts } from "../lib/repo";
import { CURRENCIES } from "../lib/currencies";
import { valueOf, rateOn } from "../lib/valuation";
import { daysUntil, addMonths } from "../lib/reminders";
import type { Data, Policy } from "../lib/types";
import { Files } from "../components/Files";
import { AssetPicker, AssetTag } from "../components/AssetPicker";
import { startCategory } from "../lib/picker";

export const POLICY_KINDS = ["Fire", "Earthquake", "Flood / typhoon", "Comprehensive", "Life", "Health", "Vehicle", "Personal accident", "Other"];
const FREQ: Record<Policy["premium_freq"], string> = { monthly: "per month", quarterly: "per quarter", semiannual: "every 6 months", yearly: "per year", single: "one-time" };

export function blankPolicy(data: Data, assetIds: string[] = []): Policy {
  const a = assetIds[0] ? data.assets.find((x) => x.id === assetIds[0]) : null;
  return {
    id: uid(), insurer: "", policy_no: null, kind: a && a.category_id === "property" ? "Fire" : null, coverage: null, currency: a?.currency ?? data.settings.base_currency,
    premium: null, premium_freq: "yearly", start_date: null, end_date: null, beneficiary: null, notes: null, status: "active", remind_days: 30, asset_ids: assetIds,
  };
}

/** Total active coverage on an asset, in the asset's currency (policies in other currencies are converted at today's rate). */
export function coverageFor(data: Data, assetId: string, date: string) {
  const a = data.assets.find((x) => x.id === assetId);
  if (!a) return { total: 0, policies: [] as Policy[] };
  const policies = data.policies.filter((p) => p.asset_ids.includes(assetId));
  let total = 0;
  for (const p of policies) {
    if (p.status !== "active" || p.coverage == null || (p.end_date && p.end_date < date)) continue;
    if (p.currency === a.currency) total += p.coverage;
    else {
      const rp = rateOn(data, p.currency, date), ra = rateOn(data, a.currency, date);
      if (rp && ra) total += (p.coverage * rp) / ra;
    }
  }
  return { total, policies };
}

export default function Insurance({ id }: { id?: string }) {
  const { data, go } = useApp();
  const [edit, setEdit] = useState<Policy | null>(id ? data.policies.find((p) => p.id === id) ?? null : null);
  const [showExpired, setShowExpired] = useState(false);
  const [view, setView] = useState<"policy" | "asset">(() => (localStorage.getItem("insuranceView") as any) || "policy");
  const changeView = (v: "policy" | "asset") => { setView(v); localStorage.setItem("insuranceView", v); };
  const t = today();
  const active = data.policies.filter((p) => p.status === "active");
  const expired = data.policies.filter((p) => p.status !== "active");
  const yearlyPremium = useMemo(() => {
    const mult: Record<string, number> = { monthly: 12, quarterly: 4, semiannual: 2, yearly: 1, single: 0 };
    let sum = 0;
    for (const p of active) if (p.premium) sum += p.premium * mult[p.premium_freq] * (rateOn(data, p.currency, t) ?? 0);
    return sum;
  }, [data, active, t]);
  const list = showExpired ? [...active, ...expired] : active;
  const base = data.settings.base_currency;

  return (
    <>
      <div className="top">
        <div><h1>Insurance</h1><div className="sub">Every policy, what it covers and when it renews. One policy can cover several assets, and an asset can have several policies.</div></div>
        <div className="sp" />
        {data.policies.length > 0 && (
          <div className="seg">
            <button className={view === "policy" ? "on" : ""} onClick={() => changeView("policy")}><Icon name="umbrella" size={14} /> By policy</button>
            <button className={view === "asset" ? "on" : ""} onClick={() => changeView("asset")}><Icon name="grid" size={14} /> By asset</button>
          </div>
        )}
        <button className="btn" onClick={() => setEdit(blankPolicy(data))}><Icon name="plus" size={16} color="#fff" /> Add policy</button>
      </div>
      {data.policies.length > 0 && (
        <div className="row">
          <div className="card" style={{ flex: 1 }}><div className="lbl">Active policies</div><div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>{active.length}</div></div>
          <div className="card" style={{ flex: 1 }}><div className="lbl">Premiums per year</div><div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>{money(yearlyPremium, base)}</div><div className="mut" style={{ fontSize: 12.5 }}>approximate, in {base}</div></div>
          <div className="card" style={{ flex: 1 }}><div className="lbl">Renewing in 60 days</div><div style={{ fontSize: 24, fontWeight: 700, marginTop: 6 }}>{active.filter((p) => p.end_date && daysUntil(t, p.end_date) <= 60).length}</div></div>
        </div>
      )}
      {!data.policies.length ? (
        <div className="card"><Empty icon="umbrella" title="No policies yet">
          <div style={{ maxWidth: 460, lineHeight: 1.6 }}>Add each insurance policy once, link it to the property, vehicle or person it covers, and attach the policy PDF and receipts. Ledgerly reminds you before it ends.</div>
          <button className="btn" onClick={() => setEdit(blankPolicy(data))}><Icon name="plus" size={16} color="#fff" /> Add policy</button>
        </Empty></div>
      ) : view === "asset" ? (
        <ByAsset onOpen={setEdit} onAdd={(assetId) => setEdit(blankPolicy(data, [assetId]))} />
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table className="tbl">
            <thead><tr><th>Insurer</th><th>Kind</th><th>Covers</th><th className="num">Coverage</th><th className="num">Premium</th><th className="num">Ends</th></tr></thead>
            <tbody>
              {list.map((p) => {
                const days = p.end_date ? daysUntil(t, p.end_date) : null;
                return (
                  <tr key={p.id} className="rowlink" data-nav tabIndex={0} onClick={() => setEdit(p)}>
                    <td><b style={{ fontWeight: 600 }}>{p.insurer}</b><div className="mut" style={{ fontSize: 12 }}>{p.policy_no ?? ""}</div></td>
                    <td>{p.kind ?? "—"}{p.status !== "active" && <span className="chip g" style={{ fontSize: 11, marginLeft: 6 }}>Expired</span>}</td>
                    <td style={{ maxWidth: 260 }} className="ellipsis">{p.asset_ids.map((id) => data.assets.find((a) => a.id === id)?.name).filter(Boolean).join(", ") || <span className="mut">Not linked</span>}</td>
                    <td className="num">{money(p.coverage, p.currency)}</td>
                    <td className="num">{p.premium != null ? <>{money(p.premium, p.currency)} <span className="mut" style={{ fontSize: 12 }}>{FREQ[p.premium_freq]}</span></> : "—"}</td>
                    <td className="num">{p.end_date ? <>{fmtDate(p.end_date)}{p.status === "active" && days != null && days <= p.remind_days && <div><span className={"chip " + (days < 0 ? "dn" : "warn")} style={{ fontSize: 11, padding: "2px 7px" }}>{days < 0 ? `ended ${-days}d ago` : `in ${days} days`}</span></div>}</> : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {expired.length > 0 && <label className="mut" style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={showExpired} onChange={(e) => setShowExpired(e.target.checked)} /> Show expired and replaced policies ({expired.length})</label>}
      <button className="btn ghost" style={{ alignSelf: "flex-start", fontSize: 13 }} onClick={() => go({ name: "reminders" })}>Renewal reminders are in Reminders →</button>
      {edit && <PolicyForm p={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

/** One row per insured asset: its policies, total cover against its value. Uninsured properties and vehicles are listed too. */
function ByAsset({ onOpen, onAdd }: { onOpen: (p: Policy) => void; onAdd: (assetId: string) => void }) {
  const { data, asOf, go } = useApp();
  const rows = data.assets
    .filter((a) => a.status !== "closed" && !data.categories.find((c) => c.id === a.category_id)?.is_liability)
    .map((a) => {
      const { total, policies } = coverageFor(data, a.id, asOf);
      const act = policies.filter((p) => p.status === "active" && (!p.end_date || p.end_date >= asOf));
      return { a, total, act, v: valueOf(data, a, asOf) };
    });
  const insured = rows.filter((r) => r.act.length);
  const uninsured = rows.filter((r) => !r.act.length && (r.a.category_id === "property" || /vehic|car|auto/i.test(data.types.find((t) => t.id === r.a.type_id)?.name ?? "")));
  const Row = ({ r }: { r: (typeof rows)[number] }) => {
    const pct = r.v.amount && r.total ? Math.round((r.total / r.v.amount) * 100) : null;
    return (
      <tr className="rowlink" data-nav tabIndex={0} onClick={() => go({ name: "asset", id: r.a.id })}>
        <td><span style={{ display: "flex", gap: 10, alignItems: "center" }}><AssetIcon data={data} asset={r.a} size={26} /><span><b style={{ fontWeight: 600 }}>{r.a.name}</b><div className="mut" style={{ fontSize: 12 }}>{r.a.code ?? ""}</div></span></span></td>
        <td>
          {r.act.length ? r.act.map((p) => (
            <button key={p.id} className="chip blue" style={{ marginRight: 6, marginBottom: 2 }} onClick={(e) => { e.stopPropagation(); onOpen(p); }}>{p.insurer}{p.kind ? ` (${p.kind})` : ""}</button>
          )) : <span className="chip warn" style={{ fontSize: 11.5 }}>No active policy</span>}
        </td>
        <td className="num">{r.act.length ? money(r.total, r.a.currency) : "—"}</td>
        <td className="num">{r.v.amount != null ? money(r.v.amount, r.a.currency) : "—"}{pct != null && <div className="mut" style={{ fontSize: 12 }}>covered {pct}%</div>}</td>
        <td className="num"><button className="pill" style={{ fontSize: 12.5, padding: "5px 10px" }} onClick={(e) => { e.stopPropagation(); onAdd(r.a.id); }}><Icon name="plus" size={12} /> Policy</button></td>
      </tr>
    );
  };
  return (
    <div className="card" style={{ padding: 0 }}>
      <table className="tbl">
        <thead><tr><th>Asset</th><th>Insured by</th><th className="num">Total cover</th><th className="num">Value</th><th /></tr></thead>
        <tbody>
          {insured.map((r) => <Row key={r.a.id} r={r} />)}
          {uninsured.length > 0 && <tr className="group"><td colSpan={5}>Properties and vehicles without an active policy <span className="mut" style={{ fontWeight: 400 }}>{uninsured.length}</span></td></tr>}
          {uninsured.map((r) => <Row key={r.a.id} r={r} />)}
          {!insured.length && !uninsured.length && <tr><td colSpan={5} className="mut">No active policies are linked to an asset yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function PolicyForm({ p: init, onClose }: { p: Policy; onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const [p, setP] = useState<Policy>(init);
  const [coverage, setCoverage] = useState(toTyping(init.coverage));
  const [premium, setPremium] = useState(toTyping(init.premium));
  const [err, setErr] = useState("");
  const [picking, setPicking] = useState(!init.asset_ids.length);
  const [confirmDel, setConfirmDel] = useState(false);
  const exists = data.policies.some((x) => x.id === p.id);
  const set = <K extends keyof Policy>(k: K, v: Policy[K]) => setP((x) => ({ ...x, [k]: v }));
  const coversSummary = (() => {
    const names = p.asset_ids.map((id) => data.assets.find((a) => a.id === id)?.name).filter(Boolean) as string[];
    if (!names.length) return "Not linked to any asset yet.";
    const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
    return `Covers ${names.length} asset${names.length > 1 ? "s" : ""}: ${shown}`;
  })();

  const save = async () => {
    if (!p.insurer.trim()) return setErr("Type the insurance company.");
    await saveBatch(policySaveStmts({ ...p, insurer: p.insurer.trim(), coverage: parseMoney(coverage), premium: parseMoney(premium) }));
    await reload();
    toast(exists ? "Policy saved" : "Policy added");
    onClose();
  };
  const renew = async () => {
    // Keep this policy as history and start the next period with the same details.
    if (!p.end_date) return setErr("Set the end date first.");
    const len = p.start_date ? Math.max(1, Math.round(daysUntil(p.start_date, p.end_date) / 30.4)) : 12;
    const next: Policy = { ...p, id: uid(), start_date: p.end_date, end_date: addMonths(p.end_date, len), status: "active", coverage: parseMoney(coverage), premium: parseMoney(premium) };
    await saveBatch([...policySaveStmts({ ...p, coverage: parseMoney(coverage), premium: parseMoney(premium), status: "expired" }), ...policySaveStmts(next)]);
    await reload();
    toast(`Renewed until ${fmtDate(next.end_date)}. The old period is kept as history.`);
    onClose();
  };

  return (
    <Modal title={exists ? `${p.insurer}${p.kind ? " · " + p.kind : ""}` : "Add an insurance policy"} icon={<Icon name="umbrella" size={20} />} onClose={onClose} wide>
      <div className="form-grid">
        <div className="field"><label>Insurer</label><input className="input" autoFocus={!exists} value={p.insurer} placeholder="e.g. Sample Insurance Co." onChange={(e) => set("insurer", e.target.value)} /></div>
        <div className="field"><label>Policy number</label><input className="input" value={p.policy_no ?? ""} onChange={(e) => set("policy_no", e.target.value || null)} /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Kind</label>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{POLICY_KINDS.map((k) => <button key={k} className={"filter" + (p.kind === k ? " on" : "")} onClick={() => set("kind", p.kind === k ? null : k)}>{k}</button>)}</div>
        </div>
        <div className="field"><label>Coverage amount</label><MoneyInput value={coverage} onChange={setCoverage} currency={p.currency} /></div>
        <div className="field"><label>Currency</label>
          <select className="input" value={p.currency} onChange={(e) => set("currency", e.target.value)}>{CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}</select>
        </div>
        <div className="field"><label>Premium</label><MoneyInput value={premium} onChange={setPremium} currency={p.currency} /></div>
        <div className="field"><label>Paid</label>
          <select className="input" value={p.premium_freq} onChange={(e) => set("premium_freq", e.target.value as Policy["premium_freq"])}>{Object.entries(FREQ).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </div>
        <div className="field"><label>Policy starts</label><input className="input" type="date" value={p.start_date ?? ""} onChange={(e) => set("start_date", e.target.value || null)} /></div>
        <div className="field"><label>Policy ends</label><input className="input" type="date" value={p.end_date ?? ""} onChange={(e) => set("end_date", e.target.value || null)} /></div>
        <div className="field"><label>Remind me</label>
          <select className="input" value={p.remind_days} onChange={(e) => set("remind_days", Number(e.target.value))}>{[7, 14, 30, 45, 60, 90].map((d) => <option key={d} value={d}>{d} days before it ends</option>)}</select>
        </div>
        <div className="field"><label>Beneficiary / mortgagee (optional)</label><input className="input" value={p.beneficiary ?? ""} onChange={(e) => set("beneficiary", e.target.value || null)} /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Notes (optional)</label><input className="input" value={p.notes ?? ""} placeholder="e.g. Agent: name and number" onChange={(e) => set("notes", e.target.value || null)} /></div>
      </div>

      <div className="field">
        <label>Covers</label>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {p.asset_ids.map((id) => <AssetTag key={id} id={id} onRemove={() => set("asset_ids", p.asset_ids.filter((x) => x !== id))} />)}
          {!picking && <button type="button" className="pill" onClick={() => setPicking(true)}><Icon name="plus" size={14} /> {p.asset_ids.length ? "Add or remove assets" : "Choose assets"}</button>}
          {picking && p.asset_ids.length > 0 && <button type="button" className="pill" onClick={() => setPicking(false)}>Done choosing</button>}
        </div>
        <div className="mut" style={{ fontSize: 12.5 }}>{coversSummary}</div>
        {picking && (
          <AssetPicker multiple excludeLiabilities showCover excludePolicyId={p.id} autoFocus={exists || !!p.asset_ids.length}
            value={p.asset_ids} onChange={(ids) => set("asset_ids", ids)} startCategory={startCategory(data, { policyKind: p.kind })} onDone={() => setPicking(false)} />
        )}
      </div>

      {exists ? <Files policyId={p.id} kinds={["Policy", "Official receipt", "Renewal notice", "Other"]} title="Policy documents" /> : <div className="mut" style={{ fontSize: 12.5 }}>Save the policy, then open it again to attach the policy PDF and receipts.</div>}

      {err && <div className="err">{err}</div>}
      <div className="modal-foot">
        {exists && <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={() => setConfirmDel(true)}>Delete</button>}
        {exists && p.status === "active" && <button className="pill" title="Keep this period as history and start the next one" onClick={renew}><Icon name="refresh" size={14} /> Renewed</button>}
        {exists && <button className="pill" onClick={() => set("status", p.status === "active" ? "expired" : "active")}>{p.status === "active" ? "Mark expired" : "Mark active"}</button>}
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" onClick={save}>{exists ? "Save" : "Add policy"}</button>
      </div>
      {confirmDel && (
        <Modal title="Delete this policy?" onClose={() => setConfirmDel(false)}>
          <div>This removes the policy and its documents. To keep it as history, use “Mark expired” instead.</div>
          <div className="modal-foot"><button className="pill" onClick={() => setConfirmDel(false)}>Keep it</button>
            <button className="btn danger" onClick={async () => { await saveBatch([{ sql: "DELETE FROM policies WHERE id=?", params: [p.id] }]); await reload(); toast("Policy deleted"); onClose(); }}>Delete</button></div>
        </Modal>
      )}
    </Modal>
  );
}
