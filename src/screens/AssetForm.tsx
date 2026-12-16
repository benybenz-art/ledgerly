import { useEffect, useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { Modal, MoneyInput, parseMoney, toTyping } from "../components/ui";
import { Icon } from "../components/Icon";
import type { Asset } from "../lib/types";
import { CURRENCIES } from "../lib/currencies";
import { saveAsset, saveValuation, saveBatch, coOwnersStmts } from "../lib/repo";
import { completePrefix, findDuplicate, nextInGroup } from "../lib/codes";
import { institutionList, suggestForInstitution } from "../lib/institutions";
import { InstitutionInput } from "../components/InstitutionInput";
import { uid, today } from "../lib/format";
import { friendlyError } from "../lib/db";
import { slug } from "../lib/schema";
import { parseShare, shareLabel } from "../lib/valuation";
import ReadDetails, { type ReadOutcome } from "./ReadDetails";
import { appendNote, depositFrom } from "../lib/readdetails";
import { termStmtsFromRead } from "../lib/deposits";
import { pickFile } from "../lib/files";
import { prepareFile } from "../lib/images";
import { backend, b64encode } from "../lib/db";

const PREFIX: Record<string, string> = { financial: "A", property: "P", securities: "S", liabilities: "L" };

/** A file read with "Read details", to attach to the new asset when it is saved. */
type Attach = { file?: File; attachmentId?: string; name: string; kind: string | null; docDate?: string; rate?: number; term?: ReadOutcome["term"] };

export default function AssetForm({ asset, categoryId, onClose, onSaved, startFrom }: {
  asset?: Asset; categoryId?: string; onClose: () => void; onSaved?: (id: string) => void;
  /** Opened from "Read details" on a file that is already in Ledgerly (the Inbox). */
  startFrom?: { outcome: ReadOutcome; attachmentId: string; name: string };
}) {
  const { data, reload, toast, asOf } = useApp();
  const [a, setA] = useState<Asset>(
    asset ?? {
      id: uid(), code: null, name: "", category_id: (categoryId && data.categories.some((c) => c.id === categoryId && !c.hidden) ? categoryId : null) ?? data.categories.find((c) => !c.hidden)?.id ?? "financial", type_id: null, institution: "", account_no: "",
      currency: data.settings.base_currency, acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: "",
    },
  );
  const [fv, setFv] = useState<Record<string, string>>({ ...(asset ? data.fieldValues[asset.id] ?? {} : {}) });
  const [firstValue, setFirstValue] = useState("");
  const [firstDate, setFirstDate] = useState(asOf || today());
  const [cost, setCost] = useState(toTyping(asset?.acquisition_cost));
  const initialShare = asset?.owner_share != null && asset.owner_share < 100 ? String(Math.round(asset.owner_share * 10000) / 10000) : "";
  const [shareText, setShareText] = useState(initialShare);
  // Co-owners: other people's shares. Your share is whatever is left, so the total is always 100%.
  type CoRow = { name: string; text: string; orig?: number; origText?: string };
  const [coRows, setCoRows] = useState<CoRow[]>(() =>
    (asset ? data.coOwners[asset.id] ?? [] : []).map((c) => {
      const t = String(Math.round(c.share * 10000) / 10000);
      return { name: c.name, text: t, orig: c.share, origText: t };
    }),
  );
  const coParsed = coRows.map((r) => (r.origText != null && r.text === r.origText ? r.orig! : parseShare(r.text)));
  const coActive = coRows.filter((r) => r.name.trim() || r.text.trim());
  const coSum = coParsed.reduce<number>((s, v, i) => s + (coRows[i].name.trim() || coRows[i].text.trim() ? (v != null && !Number.isNaN(v) ? v : 0) : 0), 0);
  const coYours = 100 - coSum;
  const coError = (() => {
    for (let i = 0; i < coRows.length; i++) {
      const r = coRows[i];
      if (!r.name.trim() && !r.text.trim()) continue;
      if (!r.name.trim()) return "Each co-owner needs a name.";
      if (coParsed[i] == null || Number.isNaN(coParsed[i])) return `${r.name.trim()}: type a percent like 33.33 or a fraction like 1/3.`;
    }
    if (coActive.length && coYours <= 0.00001) return "The co-owners' shares add up to 100% or more. Your share must be more than 0.";
    return "";
  })();
  // A co-owner whose name matches an owner in Settings → Owners is linked, so their total includes this share.
  const linkOf = (name: string, assetOwner: string) => {
    const o = data.owners.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    return o && o.id !== assetOwner ? o.id : null;
  };
  const ownerLabel = (a.owner_id || "me") === "me" ? "Your" : `${data.owners.find((o) => o.id === a.owner_id)?.name ?? "Owner"}'s`;
  const [newType, setNewType] = useState<string | null>(null);
  const [codeText, setCodeText] = useState(asset?.code ?? "");
  const [codeTouched, setCodeTouched] = useState(!!asset);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState<File | null>(null);
  const [attach, setAttach] = useState<Attach | null>(null);
  const applyOutcome = (o: ReadOutcome, att: Omit<Attach, "kind" | "docDate">) => {
    const v = o.values;
    setA((x) => ({
      ...x, category_id: o.categoryId, type_id: o.typeId ?? (x.category_id === o.categoryId ? x.type_id : null),
      name: v.name || x.name, institution: v.institution || x.institution, account_no: v.account_no || x.account_no,
      currency: v.currency || x.currency, notes: appendNote(x.notes, v.notes) || null,
    }));
    setNewType(null);
    setFv((f) => ({ ...f, ...v.fields }));
    if (v.value) { setFirstValue(toTyping(v.value.amount)); if (v.value.date) setFirstDate(v.value.date); }
    setCodeTouched(false); setCodeText("");
    setAttach({ ...att, kind: o.docKind, docDate: v.docDate, rate: v.rate, term: o.term });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (startFrom) applyOutcome(startFrom.outcome, { attachmentId: startFrom.attachmentId, name: startFrom.name }); }, []);
  const cat = data.categories.find((c) => c.id === a.category_id);
  const types = data.types.filter((t) => t.category_id === a.category_id && (!t.hidden || t.id === a.type_id));
  const fields = data.fields.filter((f) => f.category_id === a.category_id && !f.hidden);
  const set = (k: keyof Asset, v: any) => setA((x) => ({ ...x, [k]: v === "" ? null : v }));
  const currencies = useMemo(() => {
    const used = new Set([...CURRENCIES.map((c) => c.code), ...data.assets.map((x) => x.currency)]);
    return [...used];
  }, [data]);

  // ---- ID: continue the owner's own pattern ----
  const allCodes = useMemo(() => data.assets.map((x) => x.code).filter((c): c is string => !!c), [data]);
  const catCodes = useMemo(() => data.assets.filter((x) => x.category_id === a.category_id && x.id !== a.id && x.code).map((x) => x.code!), [data, a.category_id, a.id]);
  const instList = useMemo(() => institutionList(data.assets, a.id), [data, a.id]);
  const codeSuggestions = useMemo(() => {
    // Known institution: next number in its group. New institution: a new group. None: continue the latest.
    const s = suggestForInstitution(data.assets, a.category_id, a.institution, a.id);
    if (!s.length) s.push({ code: nextInGroup(allCodes, PREFIX[a.category_id] ?? (cat?.name[0] ?? "X").toUpperCase(), "", 3), label: "Suggested" });
    return s;
  }, [allCodes, a.institution, a.category_id, a.id, data, cat]);
  const shownCode = codeTouched ? codeText : codeSuggestions[0]?.code ?? "";
  const dup = findDuplicate(shownCode, data.assets, a.id);
  const prefixDone = codeTouched ? completePrefix(codeText, catCodes, allCodes) : null;

  const save = async () => {
    setError("");
    if (!a.name.trim()) return setError("Give it a name.");
    if (dup) return setError(`The ID ${shownCode.trim()} is already used by ${dup.name}. Pick another ID.`);
    // Keep the stored share exact (1/3 stays 33.333…%) unless the box was changed.
    if (coError) return setError(coError);
    const share = coActive.length ? coYours : shareText === initialShare ? a.owner_share ?? null : parseShare(shareText);
    if (share != null && Number.isNaN(share)) return setError("Ownership share: type a percent like 33.33 or a fraction like 1/3.");
    setBusy(true);
    try {
      let typeId = a.type_id;
      if (newType && newType.trim()) {
        typeId = "t-" + slug(newType) + "-" + uid().slice(0, 4);
        await saveBatch([{ sql: "INSERT INTO asset_types (id, category_id, name, icon, sort) VALUES (?,?,?,?,?)", params: [typeId, a.category_id, newType.trim(), cat?.icon ?? "grid", 60] }]);
      }
      const code = shownCode.trim() || null;
      const final: Asset = { ...a, code, type_id: typeId, name: a.name.trim(), acquisition_cost: parseMoney(cost), owner_share: share == null || share >= 99.99999 ? null : share };
      const fvs: Record<string, string> = {};
      for (const f of fields) fvs[f.id] = fv[f.id] ?? "";
      await saveAsset(final, fvs);
      await saveBatch(coOwnersStmts(final.id, coRows.flatMap((r, i) => (r.name.trim() ? [{ name: r.name, share: coParsed[i] as number, owner_id: linkOf(r.name, final.owner_id || "me") }] : []))));
      const v = parseMoney(firstValue);
      if (!asset && v != null) await saveValuation(final.id, firstDate, v, null);
      if (!asset && attach?.rate && v != null) {
        // A time deposit read from its certificate: save its terms too (the boxes as they are now).
        const mf = fields.find((f) => f.kind === "date" && /maturity/i.test(f.label));
        const dep = depositFrom({ term: attach.term, maturityField: mf?.id }, { fields: fvs, rate: attach.rate, value: { amount: v, date: firstDate }, account_no: final.account_no ?? undefined } as any);
        if (dep) await saveBatch(termStmtsFromRead({ fields: data.fields, depositTerms: {} }, final, dep));
      }
      if (!asset && attach) {
        const kind = attach.kind ?? "Other";
        if (attach.file) {
          const f = attach.file;
          const mime = f.type || (f.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
          const p = await prepareFile(f, mime, localStorage.getItem("keepOriginal") === "1");
          await (await backend()).attachmentPut({ id: uid(), asset_id: final.id, name: p.name, kind, mime: p.mime, doc_date: attach.docDate || null, data_b64: b64encode(p.bytes), thumb_b64: p.thumb ? b64encode(p.thumb) : null });
        } else if (attach.attachmentId) {
          await saveBatch([{ sql: "UPDATE attachments SET asset_id=?, kind=?, doc_date=COALESCE(?, doc_date) WHERE id=?", params: [final.id, kind, attach.docDate || null, attach.attachmentId] }]);
        }
      }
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
          {data.categories.filter((c) => !c.hidden).map((c) => (
            <button key={c.id} className={"filter" + (a.category_id === c.id ? " on" : "")} onClick={() => { set("category_id", c.id); set("type_id", null); setNewType(null); }}>
              <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Icon name={c.icon} size={14} />{c.name}</span>
            </button>
          ))}
        </div>
      )}
      {!asset && (
        <div className="read-start">
          {attach ? (
            <><Icon name="file" size={15} /> <span><b>{attach.name}</b> will be added to this asset{attach.kind ? <> as “{attach.kind}”</> : null}. Check the boxes below before saving.</span>
              <button type="button" className="link" onClick={() => setAttach(null)}>Don't attach</button></>
          ) : (
            <><button type="button" className="pill" onClick={async () => { const fs = await pickFile("image/*,application/pdf,.pdf,.jpg,.jpeg,.png", false); if (fs[0]) setReading(fs[0]); }}>
              <Icon name="camera" size={14} /> Start from a photo or PDF</button>
              <span className="mut" style={{ fontSize: 12.5 }}>Reads a TD certificate, statement or tax declaration on this computer and fills in what it finds.</span></>
          )}
        </div>
      )}
      {reading && <ReadDetails load={async () => reading} mime={reading.type || (reading.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg")} fileName={reading.name}
        categoryId={a.category_id} onClose={() => setReading(null)}
        onUse={(o) => { applyOutcome(o, { file: reading, name: reading.name }); setReading(null); }} />}
      <div className="form-grid">
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Name</label><input className="input" autoFocus value={a.name} onChange={(e) => set("name", e.target.value)} placeholder={cat?.id === "property" ? "e.g. Family home in Tagaytay" : "e.g. BPI Savings"} /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <label>ID</label>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <input className="input" style={{ maxWidth: 200, fontFamily: "var(--mono, monospace)" }} value={shownCode} aria-invalid={!!dup}
              onChange={(e) => { setCodeTouched(true); setCodeText(e.target.value); }} placeholder="e.g. BANK-08-01" />
            {(!asset || !shownCode.trim()) && codeSuggestions.filter((s) => s.code !== shownCode).map((s) => (
              <button key={s.code} type="button" className="pill" title={s.label} onClick={() => { setCodeTouched(true); setCodeText(s.code); }}>
                {s.label}: <b>{s.code}</b>
              </button>
            ))}
            {prefixDone && prefixDone !== shownCode && (
              <button type="button" className="pill" onClick={() => setCodeText(prefixDone)}>Use <b>{prefixDone}</b></button>
            )}
          </div>
          {dup ? <span className="err" style={{ fontSize: 12 }}>Already used by {dup.name}. Each asset needs its own ID.</span>
            : <span className="mut" style={{ fontSize: 12 }}>{asset ? "You can change the ID. Values and files stay with the asset." : "Continues your numbering. Type your own if you like, or just the letters (like CEB) to get the next number."}</span>}
        </div>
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
        <div className="field"><label>{cat?.institution_label ?? "Institution"}</label>
          <InstitutionInput value={a.institution ?? ""} onChange={(v) => set("institution", v)} list={instList} categoryId={a.category_id}
            categoryName={(id) => data.categories.find((c) => c.id === id)?.name ?? id}
            onPick={(name) => { set("institution", name); if (!asset) { setCodeTouched(false); setCodeText(""); } }} />
          {!asset && !codeTouched && (a.institution ?? "").trim() && shownCode && <span className="mut" style={{ fontSize: 12 }}>ID: <b>{shownCode}</b> ({codeSuggestions[0]?.label})</span>}
        </div>
        <div className="field"><label>{cat?.account_label ?? "Account number"}</label><input className="input" value={a.account_no ?? ""} onChange={(e) => set("account_no", e.target.value)} /></div>
        {fields.map((f) => (
          <div className="field" key={f.id}><label>{f.label}</label><input className="input" type={f.kind === "date" ? "date" : "text"} inputMode={f.kind === "number" ? "decimal" : undefined} value={fv[f.id] ?? ""} onChange={(e) => setFv((x) => ({ ...x, [f.id]: e.target.value }))} /></div>
        ))}
        <div className="field"><label>Owner</label>
          <select className="input" value={a.owner_id ?? "me"} onChange={(e) => setA((x) => ({ ...x, owner_id: e.target.value === "me" ? null : e.target.value }))}>
            {data.owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <span className="mut" style={{ fontSize: 12 }}>{data.owners.length < 2 ? "Add people and corporations in Settings → Owners." : "A corporation's assets count for the people who own it (Settings → Owners)."}</span>
        </div>
        <div className="field"><label>{ownerLabel} share</label>
          {coActive.length ? (
            <div className="input" style={{ background: "#F4F4F5", display: "flex", alignItems: "center" }}>{coError ? "—" : shareLabel(coYours)}</div>
          ) : (
            <input className="input" inputMode="decimal" placeholder="100%" value={shareText} onChange={(e) => setShareText(e.target.value)} />
          )}
          {coActive.length ? <span className="mut" style={{ fontSize: 12 }}>100% minus the co-owners below.</span>
            : shareText.trim() && !Number.isNaN(parseShare(shareText)) && parseShare(shareText) != null
            ? <span className="mut" style={{ fontSize: 12 }}>{ownerLabel} share: {shareLabel(parseShare(shareText)!)}. Totals count only this part.</span>
            : shareText.trim() ? <span className="err" style={{ fontSize: 12 }}>Type a percent like 33.33 or a fraction like 1/3.</span>
            : <span className="mut" style={{ fontSize: 12 }}>A percent (50) or a fraction (1/3). Totals count only this share.</span>}
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <label>Co-owners (optional)</label>
          <datalist id="owner-names">{data.owners.filter((o) => o.id !== (a.owner_id || "me")).map((o) => <option key={o.id} value={o.name} />)}</datalist>
          {coRows.map((r, i) => (
            <div key={i} style={{ display: "flex", gap: 8, marginBottom: 6 }}>
              <input className="input" list="owner-names" placeholder="Name, e.g. Ana Santos" value={r.name} onChange={(e) => setCoRows((rs) => rs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <input className="input" style={{ maxWidth: 130 }} inputMode="decimal" placeholder="Share, e.g. 1/3" value={r.text} onChange={(e) => setCoRows((rs) => rs.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
              <button type="button" className="pill" title="Remove co-owner" onClick={() => setCoRows((rs) => rs.filter((_, j) => j !== i))}><Icon name="x" size={12} /></button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="pill" onClick={() => {
              if (!coRows.length && shareText.trim() && parseShare(shareText) != null && !Number.isNaN(parseShare(shareText))) {
                // Turning a plain share into a list: offer the rest to the first co-owner.
                const rest = 100 - (parseShare(shareText) as number);
                setCoRows([{ name: "", text: String(Math.round(rest * 10000) / 10000) }]);
              } else setCoRows((rs) => [...rs, { name: "", text: "" }]);
            }}>+ Add co-owner</button>
            {coActive.length > 0 && (coError
              ? <span className="err" style={{ fontSize: 12 }}>{coError}</span>
              : <span className="mut" style={{ fontSize: 12 }}>{ownerLabel === "Your" ? "You" : ownerLabel.slice(0, -2)} {shareLabel(coYours)} {coRows.map((r, i) => r.name.trim() ? ` + ${r.name.trim()}${linkOf(r.name, a.owner_id || "me") ? " (linked)" : ""} ${shareLabel(coParsed[i] as number)}` : "").join("")} = 100%.</span>)}
            {!coActive.length && <span className="mut" style={{ fontSize: 12 }}>Pick a name from Settings → Owners to count their share in their total. Other names are kept for your records.</span>}
          </div>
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
