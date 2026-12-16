import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { Icon } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, toTyping } from "../components/ui";
import { Confirm } from "../components/Menu";
import { saveBatch, ownerUpsert, holdersStmts, ownerValuesStmts, ownerDeleteStmts } from "../lib/repo";
import { money, fmtDate, today, uid } from "../lib/format";
import { parseShare, shareLabel, ownerValueOn } from "../lib/valuation";
import { ME, isPerson, holdersOf, stakesOf, untracked, wouldLoop, ownerName, fractionsOf } from "../lib/ownership";
import type { Holding, Owner } from "../lib/types";

export const KIND: Record<Owner["kind"], string> = { personal: "Person", company: "Corporation", joint: "Joint / family", other: "Other holder" };

/** "You 70% · Ana 30%" (plus the part nobody is listed for). */
export function holdersText(data: ReturnType<typeof useApp>["data"], companyId: string) {
  const hs = holdersOf(data, companyId);
  if (!hs.length) return "Nobody listed yet";
  const rest = untracked(data, companyId);
  return [...hs.map((h) => `${h.holder_id === ME ? "You" : ownerName(data, h.holder_id)} ${shareLabel(h.share)}`), ...(rest > 0.00001 ? [`others ${shareLabel(rest)}`] : [])].join(" · ");
}

export function Owners() {
  const { data, reload, toast, asOf } = useApp();
  const base = data.settings.base_currency;
  const [edit, setEdit] = useState<Owner | null>(null);
  const [delOwner, setDelOwner] = useState<Owner | null>(null);
  const count = (id: string) => data.assets.filter((a) => (a.owner_id || ME) === id).length;
  const people = data.owners.filter((o) => isPerson(o));
  const holders = data.owners.filter((o) => !isPerson(o));
  const worth = useMemo(() => Object.fromEntries(data.owners.map((o) => [o.id, ownerValueOn(data, o.id, asOf)])), [data, asOf]);
  const mine = useMemo(() => fractionsOf(data, ME), [data]);

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <div style={{ flex: 1 }}><h3>Owners</h3><div className="mut" style={{ fontSize: 13, marginTop: 4 }}>Who owns your assets: you, other people, and corporations or joint holders that people own a share of.</div></div>
        <button className="pill" onClick={() => setEdit({ id: uid(), name: "", kind: "personal", in_net_worth: 0, sort: data.owners.length + 1 })}><Icon name="plus" size={15} /> Add person</button>
        <button className="btn" onClick={() => setEdit({ id: uid(), name: "", kind: "company", in_net_worth: 0, sort: data.owners.length + 1 })}><Icon name="plus" size={15} color="#fff" /> Add corporation</button>
      </div>

      <div style={{ background: "#F5F8FF", border: "1px solid #DBE5FF", borderRadius: 12, padding: "12px 16px", fontSize: 13, lineHeight: 1.65 }}>
        <b>How owners work</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 18 }}>
          <li>Every asset and loan has one owner, chosen on the asset. An asset with no owner is yours ({ownerName(data, ME)}).</li>
          <li>A corporation (or a joint account, family trust…) can be owned by people and by other corporations. Open it here and list who owns it and their %.</li>
          <li>Ledgerly follows the chain, as many levels deep as you need. <b>A corporation is worth</b> its assets minus its loans, plus its % of the corporations it owns. <b>A person is worth</b> what they own directly plus their % of each corporation.</li>
          <li>Your net worth on Overview is you directly plus your part through corporations. Reports → Owners shows every corporation and every person.</li>
        </ol>
        <div className="mut" style={{ marginTop: 6 }}>Example: Holding Inc. owns 100% of Alpha Corp, and you own 70% of Holding Inc. If Alpha's assets minus loans are {money(10_000_000, base)}, {money(7_000_000, base)} of it counts in your net worth.</div>
      </div>

      <div>
        <div className="lbl" style={{ marginBottom: 6 }}>People</div>
        <table className="tbl"><thead><tr><th>Name</th><th>Owns a share of</th><th className="num">Own assets</th><th className="num">Worth on {fmtDate(asOf, false)}</th><th /></tr></thead><tbody>
          {people.map((o) => (
            <tr key={o.id}>
              <td style={{ fontWeight: 600 }}>{o.name}{o.id === ME && <span className="chip blue" style={{ marginLeft: 8, fontSize: 11 }}>You</span>}</td>
              <td className="mut">{stakesOf(data, o.id).map((h) => `${ownerName(data, h.company_id)} ${shareLabel(h.share)}`).join(" · ") || "—"}</td>
              <td className="num">{count(o.id)}</td>
              <td className="num" style={{ fontWeight: 600 }}>{money(worth[o.id]?.value ?? 0, base)}</td>
              <td className="num"><button className="btn ghost" onClick={() => setEdit(o)}>Edit</button></td>
            </tr>
          ))}
        </tbody></table>
      </div>

      <div>
        <div className="lbl" style={{ marginBottom: 6 }}>Corporations and joint holders</div>
        {holders.length ? (
          <table className="tbl"><thead><tr><th>Name</th><th>Kind</th><th>Owned by</th><th className="num">Own assets</th><th className="num">Value</th><th className="num">Your part</th><th /></tr></thead><tbody>
            {holders.map((o) => {
              const w = worth[o.id];
              return (
                <tr key={o.id}>
                  <td style={{ fontWeight: 600 }}>{o.name}</td>
                  <td>{KIND[o.kind] ?? o.kind}</td>
                  <td className={holdersOf(data, o.id).length ? "" : "mut"}>{holdersText(data, o.id)}</td>
                  <td className="num">{count(o.id)}</td>
                  <td className="num" style={{ fontWeight: 600 }}>{money(w?.value ?? 0, base)}{w?.typed && <div className="mut" style={{ fontSize: 11, fontWeight: 400 }}>typed {fmtDate(w.typed.date, false)}</div>}</td>
                  <td className="num">{mine[o.id] ? <>{money((w?.value ?? 0) * mine[o.id], base)}<div className="mut" style={{ fontSize: 11 }}>{shareLabel(mine[o.id] * 100)}</div></> : <span className="mut">—</span>}</td>
                  <td className="num"><button className="btn ghost" onClick={() => setEdit(o)}>Edit</button></td>
                </tr>
              );
            })}
          </tbody></table>
        ) : <div className="mut" style={{ fontSize: 13 }}>None yet. Add a corporation to track what it owns and who owns it.</div>}
      </div>

      {edit && <OwnerForm o={edit} onClose={() => setEdit(null)} onDelete={() => setDelOwner(edit)} />}
      {delOwner && (
        <Confirm title={`Delete the owner “${delOwner.name}”?`} onKeep={() => setDelOwner(null)} onDelete={async () => {
          const n = count(delOwner.id);
          await saveBatch(ownerDeleteStmts(delOwner.id));
          await reload(); setDelOwner(null); setEdit(null); toast(n ? `Owner deleted. ${n} asset${n === 1 ? "" : "s"} moved to ${ownerName(data, ME)}.` : "Owner deleted.");
        }}>
          {count(delOwner.id)
            ? <><b>{count(delOwner.id)} asset{count(delOwner.id) === 1 ? "" : "s"}</b> will move to {ownerName(data, ME)} (you). Their ownership % stays the same. </>
            : <>No assets belong to “{delOwner.name}”. </>}
          {(holdersOf(data, delOwner.id).length + stakesOf(data, delOwner.id).length) > 0 && <>Its shareholdings (who owns it, and what it owns a share of) are removed too.</>}
        </Confirm>
      )}
    </div>
  );
}

type Row = { holder: string; text: string; orig?: number; origText?: string };
type ValRow = { date: string; amount: string; note: string };

function OwnerForm({ o, onClose, onDelete }: { o: Owner; onClose: () => void; onDelete: () => void }) {
  const { data, reload, toast } = useApp();
  const base = data.settings.base_currency;
  const exists = data.owners.some((x) => x.id === o.id);
  const [ed, setEd] = useState<Owner>(o);
  const [rows, setRows] = useState<Row[]>(() => holdersOf(data, o.id).map((h) => {
    const t = String(Math.round(h.share * 10000) / 10000);
    return { holder: h.holder_id, text: t, orig: h.share, origText: t };
  }));
  const [vals, setVals] = useState<ValRow[]>(() => (data.ownerValues?.[o.id] ?? []).map((v) => ({ date: v.date, amount: toTyping(v.amount), note: v.note ?? "" })));
  const person = ed.kind === "personal";
  const parsed = rows.map((r) => (r.origText != null && r.text === r.origText ? r.orig! : parseShare(r.text)));
  const active = rows.filter((r) => r.holder || r.text.trim());
  const sum = parsed.reduce<number>((s, v, i) => s + (rows[i].holder && v != null && !Number.isNaN(v) ? v : 0), 0);
  const holdings: Holding[] = (data.holdings ?? []).filter((h) => h.company_id !== o.id);
  const loopWith = (holder: string) => wouldLoop(data, o.id, holder, holdings);
  const choices = data.owners.filter((x) => x.id !== o.id);

  const error = (() => {
    if (!ed.name.trim()) return "Give it a name.";
    if (person && rows.some((r) => r.holder) && o.id !== ME) return "A person can't be owned by others. Choose Corporation, Joint / family or Other holder.";
    const seen = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.holder && !r.text.trim()) continue;
      if (!r.holder) return "Choose who owns each share.";
      const n = ownerName(data, r.holder);
      if (seen.has(r.holder)) return `${n} is listed twice.`;
      seen.add(r.holder);
      if (parsed[i] == null || Number.isNaN(parsed[i])) return `${n}: type a percent like 60 or a fraction like 1/3.`;
      if (loopWith(r.holder)) return `${n} can't own part of ${ed.name.trim() || "this"}: ${ed.name.trim() || "it"} already owns part of ${n}, directly or through another corporation. That would count the same money twice.`;
    }
    if (sum > 100.00001) return `The shares add up to ${shareLabel(sum)}. They can't be more than 100%.`;
    for (const v of vals) {
      if (!v.date && !v.amount) continue;
      if (!v.date) return "Each typed value needs a date.";
      if (parseMoney(v.amount) == null) return `Type the value for ${fmtDate(v.date)}.`;
    }
    if (new Set(vals.filter((v) => v.date).map((v) => v.date)).size !== vals.filter((v) => v.date).length) return "Two typed values have the same date.";
    return "";
  })();

  const save = async () => {
    if (error) return;
    await saveBatch([
      ownerUpsert({ ...ed, name: ed.name.trim() }),
      ...(person ? [] : holdersStmts(o.id, rows.flatMap((r, i) => (r.holder ? [{ holder_id: r.holder, share: parsed[i] as number }] : [])))),
      ...(person ? [] : ownerValuesStmts(o.id, vals.filter((v) => v.date && parseMoney(v.amount) != null).map((v) => ({ date: v.date, amount: parseMoney(v.amount)!, note: v.note.trim() || null })))),
    ]);
    await reload(); onClose(); toast("Saved");
  };

  const computed = useMemo(() => ownerValueOn(data, o.id, today()), [data, o.id]);

  return (
    <Modal title={exists ? `Edit ${o.name}` : person ? "Add a person" : "Add a corporation"} onClose={onClose} wide={!person}>
      <div className="field"><label>Name</label><input className="input" autoFocus value={ed.name} placeholder={person ? "e.g. Ana Santos" : "e.g. Sample Holdings Inc."} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></div>
      {o.id !== ME && (
        <div className="field"><label>Kind</label>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{(Object.keys(KIND) as Owner["kind"][]).map((k) => <button key={k} className={"filter" + (ed.kind === k ? " on" : "")} onClick={() => setEd({ ...ed, kind: k })}>{KIND[k]}</button>)}</div>
          <span className="mut" style={{ fontSize: 12 }}>{person ? "A person can own assets directly and own shares of corporations." : "Can own assets, and can be owned by people or other corporations."}</span>
        </div>
      )}
      {person && exists && (
        <div className="mut" style={{ fontSize: 13 }}>
          {stakesOf(data, o.id).length ? <>Owns {stakesOf(data, o.id).map((h) => `${shareLabel(h.share)} of ${ownerName(data, h.company_id)}`).join(", ")}. </> : <>Doesn't own a share of any corporation yet. </>}
          To change that, open the corporation and add {o.id === ME ? "yourself" : o.name} under “Who owns it”.
        </div>
      )}
      {!person && (
        <>
          <div className="field">
            <label>Who owns it</label>
            {rows.map((r, i) => (
              <div key={i} style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                <select className="input" value={r.holder} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, holder: e.target.value } : x)))}>
                  <option value="">Choose a person or corporation…</option>
                  {choices.map((c) => <option key={c.id} value={c.id} disabled={loopWith(c.id)}>{c.id === ME ? `${c.name} (you)` : c.name}{loopWith(c.id) ? " (owned by this one)" : ""}</option>)}
                </select>
                <input className="input" style={{ maxWidth: 130 }} inputMode="decimal" placeholder="%, e.g. 60" value={r.text} onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
                <button type="button" className="pill" title="Remove" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><Icon name="x" size={12} /></button>
              </div>
            ))}
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <button type="button" className="pill" onClick={() => setRows((rs) => [...rs, { holder: rs.length || !exists ? "" : ME, text: rs.length ? "" : String(Math.round((100 - sum) * 10000) / 10000) }])}>+ Add a shareholder</button>
              {active.length > 0 && !error && <span className="mut" style={{ fontSize: 12 }}>Listed {shareLabel(sum)}{sum < 99.99999 ? ` · others not tracked ${shareLabel(100 - sum)}` : ""}.</span>}
            </div>
            <span className="mut" style={{ fontSize: 12 }}>People and other corporations, with their %. Shares you don't list belong to others you don't track. If nobody is listed, it counts in nobody's net worth.</span>
          </div>
          <div className="field">
            <label>Value you type in (optional)</label>
            {vals.map((v, i) => (
              <div key={i} style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                <input className="input" type="date" style={{ maxWidth: 170 }} value={v.date} onChange={(e) => setVals((vs) => vs.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))} />
                <div style={{ maxWidth: 220 }}><MoneyInput value={v.amount} onChange={(s) => setVals((vs) => vs.map((x, j) => (j === i ? { ...x, amount: s } : x)))} currency={base} placeholder="Equity / value" /></div>
                <input className="input" placeholder="Note, e.g. audited FS 2025" value={v.note} onChange={(e) => setVals((vs) => vs.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
                <button type="button" className="pill" title="Remove" onClick={() => setVals((vs) => vs.filter((_, j) => j !== i))}><Icon name="x" size={12} /></button>
              </div>
            ))}
            <div><button type="button" className="pill" onClick={() => setVals((vs) => [...vs, { date: today(), amount: "", note: "" }])}>+ Add a typed value</button></div>
            <span className="mut" style={{ fontSize: 12 }}>
              Leave empty to use its assets minus its loans{exists ? ` (${money(computed.computed, base)} today)` : ""}. A typed value, for example equity from the audited financial statements, replaces that from its date until the next one.
            </span>
          </div>
        </>
      )}
      {error && (ed.name.trim() || rows.length > 0) && <div className="err">{error}</div>}
      <div className="modal-foot">
        {o.id !== ME && exists && <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={onDelete}>Delete owner</button>}
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!!error} onClick={save}>Save</button>
      </div>
    </Modal>
  );
}
