import { useEffect, useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { fmtDate, uid, fileSize, today } from "../lib/format";
import { docNeeds, skipsOf, type DocNeed } from "../lib/docs";
import { Icon } from "./Icon";
import { Modal } from "./ui";
import { backend, b64encode, b64decode, friendlyError } from "../lib/db";
import { saveBytes, pickFile } from "../lib/files";
import { saveBatch } from "../lib/repo";
import type { AttachmentMeta } from "../lib/types";
import { prepareFile, makeThumb } from "../lib/images";
import { AssetPicker } from "./AssetPicker";
import { openCapture, sendCaptureHere, useCaptureStatus, combineAttachments } from "./Capture";
import { autoRename, fileBase, nextFileName } from "../lib/naming";
import { targetLabel } from "../lib/capturecatalog";
import ReadDetails, { type ReadOutcome } from "../screens/ReadDetails";
import AssetForm from "../screens/AssetForm";

const MAX_FILE = 25 * 1024 * 1024;

export function Files({ assetId, policyId, kinds: baseKinds, title = "Files", inbox }: { assetId?: string; policyId?: string; kinds: string[]; title?: string; inbox?: boolean }) {
  const { data, reload, toast, go } = useApp();
  const [reading, setReading] = useState<AttachmentMeta | null>(null);
  const [startFrom, setStartFrom] = useState<{ outcome: ReadOutcome; attachmentId: string; name: string } | null>(null);
  const files = data.attachments.filter((f) => (inbox ? !f.asset_id && !f.policy_id : assetId ? f.asset_id === assetId : f.policy_id === policyId));
  const [filing, setFiling] = useState<AttachmentMeta | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<File[] | null>(null);
  const [kind, setKind] = useState(baseKinds[0] ?? "Other");
  const [docDate, setDocDate] = useState("");
  const [open, setOpen] = useState<AttachmentMeta | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [combining, setCombining] = useState(false);
  const cap = useCaptureStatus();
  const asset = assetId ? data.assets.find((a) => a.id === assetId) : null;
  // Needed documents for this asset (Settings → Categories → Documents).
  const needs = asset ? docNeeds(data, asset, today()) : [];
  const kinds = [...new Set([...baseKinds, ...needs.map((n) => n.rule.kind)])];
  const [want, setWant] = useState<DocNeed | null>(null);
  const setSkip = async (kind: string, on: boolean) => {
    if (!asset) return;
    const list = skipsOf(asset).filter((k) => k.toLowerCase() !== kind.toLowerCase());
    await saveBatch([{ sql: "UPDATE assets SET doc_skip=? WHERE id=?", params: [JSON.stringify(on ? [...list, kind] : list), asset.id] }]);
    await reload();
    toast(on ? `${kind}: not needed for ${asset.name}` : `${kind} is needed again`);
  };
  const capHere = !!cap?.active && cap.target?.asset_id === assetId;
  const isImage = (f: AttachmentMeta) => (f.mime ?? "").startsWith("image/");
  const [keepOriginal, setKeepOriginal] = useState(() => localStorage.getItem("keepOriginal") === "1");
  const shown = files.filter((f) => !filter || f.kind === filter);
  const kindsUsed = [...new Set(files.map((f) => f.kind))];

  const upload = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const b = await backend();
      let saved = 0, before = 0, after = 0;
      for (const f of pending) {
        if (f.size > MAX_FILE) { toast(`${f.name} is over 25 MB. Try a smaller scan.`, "error"); continue; }
        const p = await prepareFile(f, f.type || guessMime(f.name), keepOriginal);
        await b.attachmentPut({ id: uid(), asset_id: assetId ?? null, policy_id: policyId ?? null, name: p.name, kind, mime: p.mime, doc_date: docDate || null, data_b64: b64encode(p.bytes), thumb_b64: p.thumb ? b64encode(p.thumb) : null });
        if (p.shrunk) { saved++; before += f.size; after += p.bytes.length; }
      }
      await reload();
      const n = pending.length;
      toast((n === 1 ? "File added" : `${n} files added`) + (saved ? `. Photo${saved > 1 ? "s" : ""} made smaller: ${fileSize(before)} → ${fileSize(after)}` : ""));
      setPending(null);
      setDocDate("");
    } catch (e) {
      toast(friendlyError(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h3>{title}</h3>
        {files.length > 0 && (
          <div style={{ display: "flex", gap: 6, marginLeft: 8, flexWrap: "wrap" }}>
            <button className={"chip " + (!filter ? "" : "g")} style={!filter ? { background: "#111827", color: "#fff" } : {}} onClick={() => setFilter(null)}>All · {files.length}</button>
            {kindsUsed.map((k) => <button key={k} className="chip g" style={filter === k ? { background: "#111827", color: "#fff" } : {}} onClick={() => setFilter(filter === k ? null : k)}>{k} · {files.filter((f) => f.kind === k).length}</button>)}
          </div>
        )}
        <span style={{ flex: 1 }} />
        {files.filter(isImage).length >= 2 && !selecting && <button className="btn ghost" onClick={() => { setSelecting(true); setSel([]); }}>Combine into PDF…</button>}
        {selecting && <>
          <span className="mut" style={{ fontSize: 13 }}>{sel.length ? `${sel.length} selected, in this order` : "Click photos in page order"}</span>
          <button className="pill" onClick={() => { setSelecting(false); setSel([]); }}>Cancel</button>
          <button className="btn" disabled={sel.length < 2} onClick={() => setCombining(true)}>Combine {sel.length || ""}</button>
        </>}
        {inbox && !selecting && (cap?.active && cap.target?.asset_id != null
          ? <button className="btn ghost" onClick={async () => { try { await sendCaptureHere({ assetId: null, label: "Inbox (file them later)" }); toast("iPhone photos now go to the Inbox"); } catch (e) { toast(friendlyError(e), "error"); } }}><Icon name="camera" size={14} /> Send iPhone photos here</button>
          : <button className="btn ghost" onClick={() => openCapture({ assetId: null, label: "Inbox (file them later)" })}><Icon name="camera" size={14} /> {cap?.active ? "iPhone connected" : "Add from iPhone"}</button>)}
        {asset && !selecting && (cap?.active && !capHere
          ? <button className="btn ghost" onClick={async () => { try { await sendCaptureHere({ assetId: asset.id, label: targetLabel(asset) }); toast(`iPhone photos now go to ${targetLabel(asset)}`); } catch (e) { toast(friendlyError(e), "error"); } }}><Icon name="camera" size={14} /> Send iPhone photos here</button>
          : <button className="btn ghost" onClick={() => openCapture({ assetId: asset.id, label: targetLabel(asset) })}><Icon name="camera" size={14} /> {capHere ? "iPhone connected" : "Add from iPhone"}</button>)}
        {!selecting && <button className="btn ghost" onClick={async () => { const fs = await pickFile("image/*,application/pdf,.pdf,.jpg,.jpeg,.png,.heic", true); if (fs.length) setPending(fs); }}><Icon name="plus" size={14} /> Add file</button>}
      </div>
      {needs.length > 0 && !selecting && (
        <div className="needs">
          {needs.map((n) => n.have.length
            ? <button key={n.label} className="need ok" title={`${n.have.length} file${n.have.length > 1 ? "s" : ""}`} onClick={() => setFilter(n.rule.kind)}><Icon name="check" size={13} /> {n.label}</button>
            : n.skipped
              ? <span key={n.label} className="need skip">{n.label} · not needed <button className="link" onClick={() => setSkip(n.rule.kind, false)}>Undo</button></span>
              : <button key={n.label} className="need miss" onClick={() => setWant(n)}><Icon name="plus" size={13} /> {n.label} <span>missing</span></button>)}
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(118px, 1fr))", gap: 12, marginTop: 14 }}>
        {shown.filter((f) => !selecting || isImage(f)).map((f) => (
          <Tile key={f.id} f={f} order={selecting ? sel.indexOf(f.id) + 1 : 0} selecting={selecting}
            onClick={() => selecting ? setSel((x) => (x.includes(f.id) ? x.filter((y) => y !== f.id) : [...x, f.id])) : setOpen(f)} />
        ))}
        <div className={"drop" + (over ? " over" : "")}
          onClick={async () => { const fs = await pickFile("image/*,application/pdf,.pdf,.jpg,.jpeg,.png,.heic", true); if (fs.length) setPending(fs); }}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); const fs = [...e.dataTransfer.files]; if (fs.length) setPending(fs); }}>
          <Icon name="plus" size={20} color="#9CA3AF" />
          <span><b style={{ color: "#374151" }}>Add file</b><br />drop a photo or PDF</span>
        </div>
      </div>
      {kinds.length > 0 && !files.length && !needs.length && <div className="mut" style={{ fontSize: 12.5, marginTop: 10 }}>Suggested: {kinds.filter((k) => k !== "Other").join(", ")}.</div>}
      <div className="mut" style={{ fontSize: 12, marginTop: 10, display: "flex", gap: 6, alignItems: "center" }}><Icon name="lock" size={13} /> Files are encrypted in your Ledgerly vault on this computer and never uploaded.</div>

      {pending && (
        <Modal title={pending.length === 1 ? `Add “${pending[0].name}”` : `Add ${pending.length} files`} onClose={() => setPending(null)}>
          <div className="field"><label>What is it?</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{[...new Set([...kinds, "Other"])].map((k) => <button key={k} className={"filter" + (kind === k ? " on" : "")} onClick={() => setKind(k)}>{k}</button>)}</div>
          </div>
          <div className="field"><label>Document date (optional)</label><input className="input" type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} style={{ maxWidth: 220 }} /></div>
          {pending.some((f) => (f.type || guessMime(f.name)).startsWith("image/")) && (
            <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13.5 }}>
              <input type="checkbox" style={{ marginTop: 3 }} checked={keepOriginal} onChange={(e) => { setKeepOriginal(e.target.checked); localStorage.setItem("keepOriginal", e.target.checked ? "1" : "0"); }} />
              <span>Keep original photo size<br /><span className="mut" style={{ fontSize: 12.5 }}>Off: large photos are saved at about 2,500 pixels, sharp enough to read a title or receipt, and much smaller. PDFs are never changed.</span></span>
            </label>
          )}
          <div className="modal-foot"><button className="pill" onClick={() => setPending(null)}>Cancel</button><button className="btn" disabled={busy} onClick={upload}>{busy ? "Encrypting…" : "Add"}</button></div>
        </Modal>
      )}
      {combining && <CombineDialog ids={sel} kinds={kinds} asset={asset ?? null} siblings={files} onClose={() => setCombining(false)} onDone={async (ids, name, trash, k, rots) => {
        try {
          await combineAttachments(ids, name, assetId ?? null, policyId ?? null, trash ? "trash" : "keep", k, rots);
          await reload(); toast(`Combined ${ids.length} pages into ${name}.pdf${trash ? ". The separate photos are in the trash for 30 days." : ""}`);
          setCombining(false); setSelecting(false); setSel([]);
        } catch (e) { toast(friendlyError(e), "error"); }
      }} />}
      {want && asset && <NeedDialog need={want} files={files} assetName={asset.name}
        onClose={() => setWant(null)}
        onPick={async () => { const fs = await pickFile("image/*,application/pdf,.pdf,.jpg,.jpeg,.png,.heic", true); if (fs.length) { setKind(want.rule.kind); setDocDate(want.year && want.year !== new Date().getFullYear() ? `${want.year}-12-31` : ""); setPending(fs); setWant(null); } }}
        onPhone={async () => { setWant(null); if (cap?.active && !capHere) { try { await sendCaptureHere({ assetId: asset.id, label: targetLabel(asset) }); toast(`iPhone photos now go to ${targetLabel(asset)}. On the phone, choose “${want.rule.kind}” under What is it?`); } catch (e) { toast(friendlyError(e), "error"); } } else openCapture({ assetId: asset.id, label: targetLabel(asset) }); }}
        onMark={async (f) => {
          const y = want.year, fy = Number((f.doc_date || f.added_at || "").slice(0, 4));
          const date = y && fy !== y ? `${y}-${String(want.rule.month ?? 1).padStart(2, "0")}-01` : f.doc_date;
          const to = autoRename(f, asset, want.rule.kind, files);
          await saveBatch([{ sql: "UPDATE attachments SET kind=?, doc_date=?, name=? WHERE id=?", params: [want.rule.kind, date, to ?? f.name, f.id] }]);
          await reload(); toast(`${to ?? f.name} is now labelled “${want.rule.kind}”`); setWant(null);
        }}
        onSkip={async () => { await setSkip(want.rule.kind, true); setWant(null); }} />}
      {filing && <FileItDialog f={filing} onClose={() => setFiling(null)} />}
      {open && <Viewer f={open} kinds={kinds} onRelabel={async (k) => {
          // Automatic names follow the label: BANK-07-03-photo-1.jpg → BANK-07-03-cert-2.jpg.
          const to = asset ? autoRename(open, asset, k, files) : null;
          await saveBatch([{ sql: "UPDATE attachments SET kind=?, name=? WHERE id=?", params: [k, to ?? open.name, open.id] }]);
          await reload(); setOpen({ ...open, kind: k, name: to ?? open.name }); toast(`Labelled “${k}”` + (to ? `, renamed ${to}` : ""));
        }} onFile={inbox ? () => { setFiling(open); setOpen(null); } : undefined}
        onRead={(asset || inbox) && /^(image\/|application\/pdf)/.test(open.mime ?? "") ? () => { setReading(open); setOpen(null); } : undefined} onClose={() => setOpen(null)} onDeleted={async () => { await (await backend()).execute("UPDATE attachments SET deleted_at=datetime('now') WHERE id=?", [open.id]); await reload(); setOpen(null); toast("Moved to the trash. You can restore it for 30 days in Settings → Backups & files."); }} />}
      {reading && <ReadDetails key={reading.id} fileName={reading.name} mime={reading.mime} attachmentId={reading.id} asset={asset ?? null}
        load={async () => new Blob([b64decode(await (await backend()).attachmentGet(reading.id)) as BlobPart], { type: reading.mime || "application/octet-stream" })}
        onClose={() => setReading(null)}
        onUse={(o) => { setStartFrom({ outcome: o, attachmentId: reading.id, name: reading.name }); setReading(null); }} />}
      {startFrom && <AssetForm startFrom={startFrom} onClose={() => setStartFrom(null)} onSaved={(id) => go({ name: "asset", id })} />}
    </div>
  );
}

function guessMime(name: string) {
  const n = name.toLowerCase();
  if (n.endsWith(".pdf")) return "application/pdf";
  if (n.endsWith(".png")) return "image/png";
  if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
  if (n.endsWith(".heic")) return "image/heic";
  return "application/octet-stream";
}

function useBlobUrl(f: AttachmentMeta | null, enabled: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!f || !enabled) return;
    let u: string | null = null;
    let live = true;
    (async () => {
      const b64 = await (await backend()).attachmentGet(f.id);
      if (!live || !b64) return;
      u = URL.createObjectURL(new Blob([b64decode(b64) as BlobPart], { type: f.mime || "application/octet-stream" }));
      setUrl(u);
    })();
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [f?.id, enabled]);
  return url;
}

/** The small preview kept in the database; made once for files from before the photo vault. */
function useThumbUrl(f: AttachmentMeta, enabled: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let u: string | null = null;
    let live = true;
    (async () => {
      const b = await backend();
      let bytes: Uint8Array | null = null;
      if (f.has_thumb) {
        const v = (await b.query("SELECT thumb FROM attachments WHERE id=?", [f.id]))[0]?.thumb;
        bytes = v instanceof Uint8Array ? v : typeof v === "string" && v ? b64decode(v) : null;
      }
      if (!bytes && f.size < 25e6) {
        const full = await b.attachmentGet(f.id);
        if (full) {
          bytes = await makeThumb(b64decode(full), f.mime || "");
          if (bytes) await b.execute("UPDATE attachments SET thumb=? WHERE id=?", [b64encode(bytes), f.id]).catch(() => {});
        }
      }
      if (!live || !bytes) return;
      u = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/jpeg" }));
      setUrl(u);
    })().catch(() => {});
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [f.id, f.has_thumb, enabled]);
  return url;
}

function Tile({ f, onClick, selecting, order = 0 }: { f: AttachmentMeta; onClick: () => void; selecting?: boolean; order?: number }) {
  const isImg = (f.mime ?? "").startsWith("image/");
  const url = useThumbUrl(f, isImg);
  return (
    <div className={"tile" + (order ? " sel" : "")} onClick={onClick} title={f.name} style={{ position: "relative" }}>
      {selecting && <span className="selbox"><span className="chip" style={{ background: order ? "#2563EB" : "#fff", color: order ? "#fff" : "#6B7280", border: "1px solid #E5E7EB" }}>{order || "+"}</span></span>}
      <div className="thumb">{url ? <img src={url} alt="" /> : <Icon name="file" size={30} color="#94A3B8" />}</div>
      <div style={{ padding: "8px 10px" }}>
        <div className="ellipsis" style={{ fontSize: 12.5, fontWeight: 600 }}>{f.name}</div>
        <div className="mut ellipsis" style={{ fontSize: 11.5 }}>{f.kind}{f.doc_date ? " · " + f.doc_date.slice(0, 4) : ""} · {fileSize(f.size)}</div>
      </div>
    </div>
  );
}

function Viewer({ f, onClose, onDeleted, onFile, onRead, kinds, onRelabel }: { f: AttachmentMeta; onClose: () => void; onDeleted: () => void; onFile?: () => void; onRead?: () => void; kinds?: string[]; onRelabel?: (k: string) => void }) {
  const url = useBlobUrl(f, true);
  const [sure, setSure] = useState(false);
  const isImg = (f.mime ?? "").startsWith("image/");
  const isPdf = f.mime === "application/pdf";
  const save = async () => {
    const b64 = await (await backend()).attachmentGet(f.id);
    const ext = f.name.includes(".") ? f.name.split(".").pop()! : "bin";
    await saveBytes(f.name, b64decode(b64), ext, "File", f.mime || "application/octet-stream");
  };
  const meta = useMemo(() => [f.kind, f.doc_date ? fmtDate(f.doc_date) : null, fileSize(f.size)].filter(Boolean).join(" · "), [f]);
  return (
    <Modal title={f.name} onClose={onClose} wide>
      <div style={{ marginTop: -8, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span className="mut">{meta}</span>
        {onRelabel && kinds && kinds.length > 0 && <label className="mut" style={{ marginLeft: "auto", fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>What is it?
          <select className="pill" style={{ padding: "5px 8px" }} value={f.kind} onChange={(e) => onRelabel(e.target.value)}>
            {[...new Set([...kinds, "Photo", "PDF", "Other", f.kind])].map((k) => <option key={k} value={k}>{k}</option>)}
          </select></label>}
      </div>
      <div style={{ background: "#F3F4F6", borderRadius: 12, minHeight: 300, display: "grid", placeItems: "center", overflow: "hidden" }}>
        {!url && <span className="mut">Decrypting…</span>}
        {url && isImg && <img src={url} alt={f.name} style={{ maxWidth: "100%", maxHeight: "65vh" }} />}
        {url && isPdf && <iframe src={url} title={f.name} style={{ width: "100%", height: "65vh", border: "none" }} />}
        {url && !isImg && !isPdf && <span className="mut">No preview for this file type. Use “Save a copy” to open it.</span>}
      </div>
      <div className="modal-foot">
        {!sure ? <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={() => setSure(true)}><Icon name="trash" size={14} /> Delete</button>
          : <button className="btn danger" style={{ marginRight: "auto" }} onClick={onDeleted}>Move to trash</button>}
        {onRead && <button className="pill" onClick={onRead} title="Reads the text on this computer and suggests details to fill in"><Icon name="search" size={15} /> Read details</button>}
        <button className="pill" onClick={save}><Icon name="download" size={15} /> Save a copy</button>
        {onFile && <button className="pill" onClick={onFile}><Icon name="folder" size={15} /> Move to an asset…</button>}
        <button className="btn" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}


function CombineDialog({ ids, kinds, asset, siblings, onClose, onDone }: {
  ids: string[]; kinds: string[]; asset: { code: string | null; name: string } | null; siblings: AttachmentMeta[]; onClose: () => void;
  onDone: (ids: string[], name: string, trash: boolean, kind: string, rots: number[]) => Promise<void>;
}) {
  const { data } = useApp();
  const [order, setOrder] = useState(ids);
  const [rot, setRot] = useState<Record<string, number>>({});
  const first = data.attachments.find((x) => x.id === ids[0]);
  const [kind, setKind] = useState(first && first.kind !== "Photo" ? first.kind : kinds.find((k) => k !== "Photo" && k !== "Other") ?? "PDF");
  // Name follows the label until you type your own: BANK-07-03-cert-2.
  // Photos going to the trash don't hold on to their numbers.
  const auto = (k: string, t: boolean) => asset ? nextFileName(fileBase(asset, k), "pdf", siblings.filter((s) => !(t && ids.includes(s.id))).map((s) => s.name)).replace(/\.pdf$/, "") : "Scanned document";
  const [trash, setTrash] = useState(true);
  const [name, setName] = useState(() => auto(kind, true));
  const [typed, setTyped] = useState(false);
  const [busy, setBusy] = useState(false);
  const move = (i: number, d: number) => setOrder((o) => { const n = [...o]; const j = i + d; if (j < 0 || j >= n.length) return o; [n[i], n[j]] = [n[j], n[i]]; return n; });
  return (
    <Modal title="Combine into one PDF" onClose={onClose}>
      <div className="field"><label>What is it?</label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{[...new Set([...kinds.filter((k) => k !== "Photo"), "PDF", "Other"])].map((k) => <button key={k} className={"filter" + (kind === k ? " on" : "")} onClick={() => { setKind(k); if (!typed) setName(auto(k, trash)); }}>{k}</button>)}</div>
      </div>
      <div className="field"><label>File name</label><input className="input" value={name} onChange={(e) => { setName(e.target.value); setTyped(true); }} /></div>
      <div className="field"><label>Page order</label>
        <div style={{ border: "1px solid #EEF0F3", borderRadius: 10 }}>
          {order.map((id, i) => {
            const f = data.attachments.find((x) => x.id === id);
            const r = rot[id] ?? 0;
            return (
              <div key={id} className="setrow">
                <b style={{ width: 22 }}>{i + 1}</b>
                {f && <PageThumb f={f} rot={r} />}
                <span className="ellipsis" style={{ flex: 1 }}>{f?.name}</span>
                <button className="iconbtn sm" title="Turn a quarter turn" onClick={() => setRot((x) => ({ ...x, [id]: (r + 1) % 4 }))}><Icon name="rotate" size={15} /></button>
                <button className="iconbtn sm" disabled={i === 0} title="Move up" onClick={() => move(i, -1)}><Icon name="up" size={15} /></button>
                <button className="iconbtn sm" disabled={i === order.length - 1} title="Move down" onClick={() => move(i, 1)}><Icon name="down" size={15} /></button>
              </div>
            );
          })}
        </div>
        <div className="mut" style={{ fontSize: 12.5, marginTop: 6 }}>Photos are turned upright automatically. Use the turn button for a page that's still sideways.</div>
      </div>
      <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}><input type="checkbox" checked={trash} onChange={(e) => { setTrash(e.target.checked); if (!typed) setName(auto(kind, e.target.checked)); }} /> Move the separate photos to the trash afterwards</label>
      <div className="modal-foot"><button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy || !name.trim()} onClick={async () => { setBusy(true); await onDone(order, name.trim(), trash, kind, order.map((id) => rot[id] ?? 0)); setBusy(false); }}>{busy ? "Combining…" : `Make a ${order.length}-page PDF`}</button></div>
    </Modal>
  );
}

function PageThumb({ f, rot }: { f: AttachmentMeta; rot: number }) {
  const url = useThumbUrl(f, true);
  return (
    <span style={{ width: 40, height: 40, display: "grid", placeItems: "center", background: "#F3F4F6", borderRadius: 6, overflow: "hidden", flex: "none" }}>
      {url && <img src={url} alt="" style={{ maxWidth: 40, maxHeight: 40, transform: `rotate(${rot * 90}deg)`, transition: "transform .15s" }} />}
    </span>
  );
}

/** Inbox: file a photo under an asset. */
function FileItDialog({ f, onClose }: { f: AttachmentMeta; onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const [kind, setKind] = useState(f.kind);
  const [assetId, setAssetId] = useState<string | null>(null);
  const a = assetId ? data.assets.find((x) => x.id === assetId) : null;
  const kinds = a ? [...new Set([...(data.categories.find((c) => c.id === a.category_id)?.doc_kinds ?? []), "Photo", "Other"])] : [];
  return (
    <Modal title={`Move “${f.name}” to an asset`} onClose={onClose} wide>
      {!a ? <AssetPicker value={[]} onChange={(ids) => setAssetId(ids[0] ?? null)} /> : (
        <>
          <div style={{ fontSize: 15 }}>To <b>{a.name}</b> <button className="btn ghost" onClick={() => setAssetId(null)}>Change</button></div>
          <div className="field"><label>What is it?</label><div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{kinds.map((k) => <button key={k} className={"filter" + (kind === k ? " on" : "")} onClick={() => setKind(k)}>{k}</button>)}</div></div>
        </>
      )}
      <div className="modal-foot"><button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={!a} onClick={async () => {
          // Photos from the phone's Inbox get the asset's name pattern: HOUSE-01-title-1.jpg.
          const to = autoRename(f, a!, kind, data.attachments.filter((x) => x.asset_id === a!.id));
          await saveBatch([{ sql: "UPDATE attachments SET asset_id=?, kind=?, name=? WHERE id=?", params: [a!.id, kind, to ?? f.name, f.id] }]);
          await reload(); toast(`Moved to ${a!.name}` + (to ? ` as ${to}` : "")); onClose();
        }}>Move here</button></div>
    </Modal>
  );
}

/** A missing document: add a file, send one from the iPhone, label a file that's already here, or mark it not needed. */
function NeedDialog({ need, files, assetName, onClose, onPick, onPhone, onMark, onSkip }: {
  need: DocNeed; files: AttachmentMeta[]; assetName: string; onClose: () => void; onPick: () => void; onPhone: () => void; onMark: (f: AttachmentMeta) => Promise<void>; onSkip: () => Promise<void>;
}) {
  const others = files.filter((f) => f.kind.toLowerCase() !== need.rule.kind.toLowerCase());
  return (
    <Modal title={`Add ${need.label}`} onClose={onClose}>
      <div className="mut" style={{ marginTop: -8, fontSize: 13.5 }}>{assetName}{need.year ? ` · the receipt or document for ${need.year}` : ""}</div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button className="btn" onClick={onPick}><Icon name="plus" size={15} color="#fff" /> Choose a file…</button>
        <button className="pill" onClick={onPhone}><Icon name="camera" size={15} /> From iPhone</button>
      </div>
      {others.length > 0 && (
        <div className="field"><label>Or label a file that's already here</label>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(104px, 1fr))", gap: 10 }}>
            {others.map((f) => <Tile key={f.id} f={f} onClick={() => onMark(f)} />)}
          </div>
        </div>
      )}
      <div className="modal-foot">
        <button className="btn ghost" style={{ marginRight: "auto", color: "#6B7280" }} onClick={onSkip}>Not needed for this asset</button>
        <button className="pill" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}
