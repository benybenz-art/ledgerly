// "Read details": reads a photo or PDF on this computer, then shows what it found beside the
// picture so the person can check, fix and choose what to keep. Nothing is saved until they say so.

import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../lib/store";
import { Modal } from "../components/ui";
import { Icon } from "../components/Icon";
import { readDocument, stopReader, type OcrResult } from "../lib/ocr";
import { extractDetails, KIND_LABEL, type Extracted } from "../lib/extract";
import { planFromDocument, chosen, appendNote, depositFrom, type Proposal, type ReadPlan } from "../lib/readdetails";
import { termStmtsFromRead } from "../lib/deposits";
import { saveAsset, saveValuation, saveBatch } from "../lib/repo";
import { friendlyError } from "../lib/db";
import { today } from "../lib/format";
import type { Asset } from "../lib/types";

export interface ReadOutcome {
  categoryId: string;
  typeId: string | null;
  docKind: string | null;
  values: ReturnType<typeof chosen>;
  /** Time deposits: the stated term (so a rollover repeats it). */
  term?: ReadPlan["term"];
}

export default function ReadDetails({ load, mime, fileName, asset, categoryId, attachmentId, onClose, onUse, onSaved }: {
  load: () => Promise<Blob>;
  mime: string | null;
  fileName: string;
  /** Existing asset: changes are saved to it here. Otherwise onUse gets them for a new asset. */
  asset?: Asset | null;
  categoryId?: string;
  /** The file being read, if it is already in Ledgerly (it is labelled on save). */
  attachmentId?: string;
  onClose: () => void;
  onUse?: (r: ReadOutcome) => void;
  onSaved?: () => void;
}) {
  const { data, reload, toast } = useApp();
  const [stage, setStage] = useState<{ text: string; pct: number }>({ text: "Opening the file", pct: 0 });
  const [res, setRes] = useState<OcrResult | null>(null);
  const [found, setFound] = useState<Extracted | null>(null);
  const [plan, setPlan] = useState<ReadPlan | null>(null);
  const [props, setProps] = useState<Proposal[]>([]);
  const [error, setError] = useState("");
  const [hover, setHover] = useState<number | null>(null);
  const [showText, setShowText] = useState(false);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const resRef = useRef<OcrResult | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const blob = await load();
        const r = await readDocument(blob, mime, (s, p) => live && setStage({ text: stageText(s), pct: Math.round(p * 100) }));
        if (!live) { r.release(); return; }
        resRef.current = r;
        setRes(r);
        const insts = [...new Set(data.assets.map((a) => a.institution).filter((s): s is string => !!s))];
        const x = extractDetails(r.lines, insts);
        setFound(x);
        const pl = planFromDocument(x, {
          asset, fieldValues: asset ? data.fieldValues[asset.id] : undefined, fields: data.fields, types: data.types,
          categoryId: categoryId ?? "financial", today: today(),
        });
        setPlan(pl);
        setProps(pl.proposals);
      } catch (e) {
        if (live) setError(friendlyError(e));
      }
    })();
    return () => { live = false; resRef.current?.release(); stopReader(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (i: number, patch: Partial<Proposal>) => setProps((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const box = hover != null && res ? res.lines[hover] : null;
  const marks = useMemo(() => (res ? props.filter((p) => p.line != null).map((p) => ({ p, l: res.lines[p.line!] })).filter((m) => m.l) : []), [props, res]);
  useEffect(() => { if (box) setPage(box.page); }, [box]);
  const nOn = props.filter((p) => p.on && p.value.trim()).length;
  const unsure = props.filter((p) => p.on && !p.sure).length;

  const saveToAsset = async () => {
    if (!asset || !plan) return;
    setBusy(true);
    try {
      const c = chosen(props);
      const fv = { ...(data.fieldValues[asset.id] ?? {}), ...c.fields };
      const next: Asset = {
        ...asset,
        institution: c.institution ?? asset.institution,
        account_no: c.account_no ?? asset.account_no,
        notes: appendNote(asset.notes, c.notes),
      };
      await saveAsset(next, fv);
      if (c.value) await saveValuation(asset.id, c.value.date || today(), c.value.amount, null);
      const dep = depositFrom(plan, c);
      if (dep) await saveBatch(termStmtsFromRead(data, next, dep));
      if (attachmentId) {
        const att = data.attachments.find((f) => f.id === attachmentId);
        await saveBatch([{ sql: "UPDATE attachments SET kind=?, doc_date=? WHERE id=?", params: [plan.docKind ?? att?.kind ?? "Other", c.docDate || att?.doc_date || null, attachmentId] }]);
      }
      await reload();
      toast(`Saved ${nOn} detail${nOn === 1 ? "" : "s"} to ${asset.name}`);
      onSaved?.();
      onClose();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const use = () => {
    if (!plan) return;
    onUse?.({ categoryId: plan.categoryId, typeId: plan.typeId, docKind: plan.docKind, values: chosen(props), term: plan.term });
  };

  const cur = asset?.currency ?? props.find((p) => p.key === "currency")?.value ?? data.settings.base_currency;
  const pages = res?.pages ?? [];
  const isPdf = mime === "application/pdf";

  return (
    <Modal title={`Read details from ${fileName}`} onClose={onClose} wide>
      {!res && !error && (
        <div style={{ padding: "40px 10px", textAlign: "center" }}>
          <div style={{ fontWeight: 600 }}>{stage.text}…</div>
          <div style={{ height: 8, background: "#EEF0F3", borderRadius: 99, margin: "14px auto", maxWidth: 360, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${Math.max(4, stage.pct)}%`, background: "#2563EB", transition: "width .2s" }} />
          </div>
          <div className="mut" style={{ fontSize: 12.5, display: "flex", gap: 6, alignItems: "center", justifyContent: "center" }}><Icon name="lock" size={13} /> Read on this computer. Nothing is sent anywhere.</div>
        </div>
      )}
      {error && <div className="err">Couldn't read this file: {error}</div>}
      {res && found && (
        <div className="read-grid">
          <div className="read-pic">
            {pages.length > 1 && (
              <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                {pages.map((_, i) => <button key={i} className={"filter" + (page === i ? " on" : "")} onClick={() => setPage(i)}>Page {i + 1}</button>)}
              </div>
            )}
            <div className="read-page">
              {pages[page] && <img src={pages[page]} alt="" />}
              {marks.filter((m) => m.l.page === page).map((m, i) => (
                <span key={i} className={"read-box" + (m.p.sure ? "" : " unsure") + (hover === m.p.line ? " hot" : "")}
                  style={{ left: pct(m.l.box.x), top: pct(m.l.box.y), width: pct(m.l.box.w), height: pct(m.l.box.h) }} />
              ))}
              {box && box.page === page && !marks.some((m) => m.p.line === hover) && (
                <span className="read-box hot" style={{ left: pct(box.box.x), top: pct(box.box.y), width: pct(box.box.w), height: pct(box.box.h) }} />
              )}
            </div>
            <div className="mut" style={{ fontSize: 12, marginTop: 6 }}>
              {res.source === "pdf-text" ? "Text taken straight from the PDF." : `Read with OCR${isPdf ? " (scanned PDF)" : ""}. Boxes show where each detail was found.`}
            </div>
          </div>
          <div className="read-form">
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span className="chip g">{KIND_LABEL[found.kind]}</span>
              {asset ? <span className="mut" style={{ fontSize: 13 }}>for <b>{asset.name}</b></span>
                : <span className="mut" style={{ fontSize: 13 }}>for a new asset in <b>{data.categories.find((c) => c.id === plan?.categoryId)?.name}</b></span>}
            </div>
            {!props.length && <div className="mut" style={{ fontSize: 13.5 }}>No details found that Ledgerly knows how to use. The text it read is below; you can copy from it.</div>}
            {props.map((p, i) => (
              <div key={p.key} className={"read-row" + (p.on ? "" : " off")} onMouseEnter={() => setHover(p.line)} onMouseLeave={() => setHover(null)}>
                <label className="read-label">
                  <input type="checkbox" checked={p.on} onChange={(e) => set(i, { on: e.target.checked })} />
                  {p.label}
                  {!p.sure && <span className="read-check">Please check</span>}
                </label>
                <div style={{ display: "flex", gap: 6 }}>
                  {p.input === "notes"
                    ? <textarea className="input" rows={2} value={p.value} onChange={(e) => set(i, { value: e.target.value, on: true })} />
                    : <input className="input" type={p.input === "date" ? "date" : "text"} inputMode={p.input === "money" || p.input === "number" ? "decimal" : undefined}
                        value={p.value} onChange={(e) => set(i, { value: e.target.value, on: true })} />}
                  {p.input === "money" && <input className="input" type="date" style={{ maxWidth: 160 }} title="Value as of" value={p.date ?? ""} onChange={(e) => set(i, { date: e.target.value })} />}
                </div>
                {p.input === "money" && <span className="mut" style={{ fontSize: 12 }}>{cur}{p.date ? `, as of ${p.date}` : ""}</span>}
                {p.current && p.current.trim() && p.key !== "notes" && p.current.trim() !== p.value.trim() && <span className="mut" style={{ fontSize: 12 }}>Now: {p.current}{!p.on ? " (kept)" : " (will be replaced)"}</span>}
              </div>
            ))}
            {found.kind === "td_certificate" && props.some((p) => p.key === "rate") && <div className="mut" style={{ fontSize: 12 }}>The principal, rate and dates become the deposit's terms, with the 20% tax and net yield worked out.</div>}
            <button className="link" style={{ alignSelf: "flex-start", fontSize: 13 }} onClick={() => setShowText((v) => !v)}>{showText ? "Hide" : "Show"} all the text it read ({res.lines.length} lines)</button>
            {showText && (
              <div className="read-text">
                {res.lines.map((l, i) => <div key={i} onMouseEnter={() => { setHover(i); }} onMouseLeave={() => setHover(null)} style={{ color: l.conf < 0.6 ? "#B45309" : undefined }}>{l.text}</div>)}
              </div>
            )}
          </div>
        </div>
      )}
      <div className="modal-foot">
        {res && unsure > 0 && <span className="mut" style={{ marginRight: "auto", fontSize: 13 }}>{unsure} marked “Please check”: compare with the picture.</span>}
        <button className="pill" onClick={onClose}>Cancel</button>
        {asset
          ? <button className="btn" disabled={!res || busy || (!nOn && !attachmentId)} onClick={saveToAsset}>{busy ? "Saving…" : nOn ? `Save ${nOn} detail${nOn === 1 ? "" : "s"}` : "Just label the file"}</button>
          : <button className="btn" disabled={!res || !plan} onClick={use}>Use these details</button>}
      </div>
    </Modal>
  );
}

const pct = (n: number) => `${(n * 100).toFixed(2)}%`;

function stageText(s: string) {
  if (/load|initializ/i.test(s)) return "Starting the reader";
  if (/recogniz/i.test(s)) return "Reading the text";
  if (/pdf/i.test(s)) return "Opening the PDF";
  return "Reading";
}
