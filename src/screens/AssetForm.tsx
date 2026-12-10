import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { Modal, MoneyInput, parseMoney, toTyping } from "../components/ui";
import { Icon } from "../components/Icon";
import type { Asset } from "../lib/types";
import { CURRENCIES } from "../lib/currencies";
import { saveAsset, saveValuation, nextCode, saveBatch } from "../lib/repo";
import { uid, today } from "../lib/format";
import { friendlyError } from "../lib/db";
import { slug } from "../lib/schema";
import { parseShare, shareLabel } from "../lib/valuation";

const PREFIX: Record<string, string> = { financial: "A", property: "P", securities: "S", liabilities: "L" };

export default function AssetForm({ asset, onClose, onSaved }: { asset?: Asset; onClose: () => void; onSaved?: (id: string) => void }) {
  const { data, reload, toast, asOf } = useApp();
  const [a, setA] = useState<Asset>(
    asset ?? {
      id: uid(), code: null, name: "", category_id: data.categories[0]?.id ?? "financial", type_id: null, institution: "", account_no: "",
      currency: data.settings.base_currency, acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: "",
    },
  );
  const [fv, setFv] = useState<Record<string, string>>({ ...(asset ? data.fieldValues[asset.id] ?? {} : {}) });
  const [firstValue, setFirstValue] = useState("");
  const [firstDate, setFirstDate] = useState(asOf || today());
  const [cost, setCost] = useState(toTyping(asset?.acquisition_cost));
  const initialShare = asset?.owner_share != null && asset.owner_share < 100 ? String(Math.round(asset.owner_share * 10000) / 10000) : "";
  const [shareText, setShareText] = useState(initialShare);
  const [newType, setNewType] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const cat = data.categories.find((c) => c.id === a.category_id);
  const types = data.types.filter((t) => t.category_id === a.category_id);
  const fields = data.fields.filter((f) => f.category_id === a.category_id);
  const set = (k: keyof Asset, v: any) => setA((x) => ({ ...x, [k]: v === "" ? null : v }));
  const currencies = useMemo(() => {
    const used = new Set([...CURRENCIES.map((c) => c.code), ...data.assets.map((x) => x.currency)]);
    return [...used];
  }, [data]);

  const save = async () => {
    setError("");
    if (!a.name.trim()) return setError("Give it a name.");
    // Keep the stored share exact (1/3 stays 33.333…%) unless the box was changed.
    const share = shareText === initialShare ? a.owner_share ?? null : parseShare(shareText);
    if (share != null && Number.isNaN(share)) return setError("Ownership share: type a percent like 33.33 or a fraction like 1/3.");
    setBusy(true);
    try {
      let typeId = a.type_id;
      if (newType && newType.trim()) {
        typeId = "t-" + slug(newType) + "-" + uid().slice(0, 4);
        await saveBatch([{ sql: "INSERT INTO asset_types (id, category_id, name, icon, sort) VALUES (?,?,?,?,?)", params: [typeId, a.category_id, newType.trim(), cat?.icon ?? "grid", 60] }]);
      }
      const code = a.code || (await nextCode(PREFIX[a.category_id] ?? (cat?.name[0] ?? "X").toUpperCase()));
      const final: Asset = { ...a, code, type_id: typeId, name: a.name.trim(), acquisition_cost: parseMoney(cost), owner_share: share == null || share >= 100 ? null : share };
      const fvs: Record<string, string> = {};
      for (const f of fields) fvs[f.id] = fv[f.id] ?? "";
      await saveAsset(final, fvs);
      const v = parseMoney(firstValue);
      if (!asset && v != null) await saveValuation(final.id, firstDate, v, null);
      await reload();
      toast(asset ? "Saved" : `Added ${final.name}`);
      onSaved?.(final.id);
      onClose();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={asset ? "Edit details" : "Add an asset"} onClose={onClose} wide>
      {!asset && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {data.categories.map((c) => (
            <button key={c.id} className={"filter" + (a.category_id === c.id ? " on" : "")} onClick={() => { set("category_id", c.id); set("type_id", null); setNewType(null); }}>
              <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Icon name={c.icon} size={14} />{c.name}</span>
            </button>
          ))}
        </div>
      )}
      <div className="form-grid">
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Name</label><input className="input" autoFocus value={a.name} onChange={(e) => set("name", e.target.value)} placeholder={cat?.id === "property" ? "e.g. Family home in Tagaytay" : "e.g. BPI Savings"} /></div>
        <div className="field">
          <label>Type</label>
          {newType == null ? (
            <select className="input" value={a.type_id ?? ""} onChange={(e) => (e.target.value === "__new" ? setNewType("") : set("type_id", e.target.value))}>
              <option value="">Choose…</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              <option value="__new">+ New type…</option>
            </select>
          ) : (
            <input className="input" autoFocus placeholder="New type name" value={newType} onChange={(e) => setNewType(e.target.value)} />
          )}
        </div>
        <div className="field">
          <label>Currency</label>
          <select className="input" value={a.currency} onChange={(e) => set("currency", e.target.value)}>
            {currencies.map((c) => <option key={c} value={c}>{c} {CURRENCIES.find((x) => x.code === c)?.name ? "· " + CURRENCIES.find((x) => x.code === c)!.name : ""}</option>)}
          </select>
        </div>
        <div className="field"><label>{cat?.institution_label ?? "Institution"}</label><input className="input" value={a.institution ?? ""} onChange={(e) => set("institution", e.target.value)} /></div>
        <div className="field"><label>{cat?.account_label ?? "Account number"}</label><input className="input" value={a.account_no ?? ""} onChange={(e) => set("account_no", e.target.value)} /></div>
        {fields.map((f) => (
          <div className="field" key={f.id}><label>{f.label}</label><input className="input" type={f.kind === "date" ? "date" : "text"} inputMode={f.kind === "number" ? "decimal" : undefined} value={fv[f.id] ?? ""} onChange={(e) => setFv((x) => ({ ...x, [f.id]: e.target.value }))} /></div>
        ))}
        <div className="field"><label>Owner</label>
          <select className="input" value={a.owner_id ?? "me"} onChange={(e) => setA((x) => ({ ...x, owner_id: e.target.value === "me" ? null : e.target.value }))}>
            {data.owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          {data.owners.length < 2 && <span className="mut" style={{ fontSize: 12 }}>Add Joint or a corporation in Settings → Owners.</span>}
        </div>
        <div className="field"><label>Ownership share</label>
          <input className="input" inputMode="decimal" placeholder="100%" value={shareText} onChange={(e) => setShareText(e.target.value)} />
          {shareText.trim() && !Number.isNaN(parseShare(shareText)) && parseShare(shareText) != null
            ? <span className="mut" style={{ fontSize: 12 }}>Your share: {shareLabel(parseShare(shareText)!)}. Totals count only this part.</span>
            : shareText.trim() ? <span className="err" style={{ fontSize: 12 }}>Type a percent like 33.33 or a fraction like 1/3.</span>
            : <span className="mut" style={{ fontSize: 12 }}>A percent (50) or a fraction (1/3). Totals count only your share.</span>}
        </div>
        <div className="field"><label>Acquired on (optional)</label><input className="input" type="date" value={a.acquired_on ?? ""} onChange={(e) => set("acquired_on", e.target.value)} /></div>
        <div className="field"><label>{cat?.is_liability ? "Original amount (optional)" : "Purchase price (optional)"}</label><MoneyInput value={cost} onChange={setCost} currency={a.currency} /></div>
        {!asset && (
          <>
            <div className="field"><label>{cat?.is_liability ? "Balance owed now" : "Current value"}</label><MoneyInput value={firstValue} onChange={setFirstValue} currency={a.currency} /></div>
            <div className="field"><label>Value as of</label><input className="input" type="date" value={firstDate} onChange={(e) => setFirstDate(e.target.value)} /></div>
          </>
        )}
        {asset && (
          <>
            <div className="field"><label>Status</label>
              <select className="input" value={a.status} onChange={(e) => setA((x) => ({ ...x, status: e.target.value as any, closed_on: e.target.value === "closed" ? x.closed_on ?? today() : null }))}>
                <option value="active">Active</option><option value="closed">Sold / closed</option>
              </select>
            </div>
            {a.status === "closed" ? <div className="field"><label>Closed on</label><input className="input" type="date" value={a.closed_on ?? ""} onChange={(e) => set("closed_on", e.target.value)} /></div> : <div />}
          </>
        )}
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Notes</label><textarea className="input" rows={2} value={a.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></div>
      </div>
      {error && <div className="err">{error}</div>}
      <div className="modal-foot">
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy} onClick={save}>{asset ? "Save changes" : "Add asset"}</button>
      </div>
    </Modal>
  );
}
