import { useEffect, useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { fmtDate, uid, fileSize } from "../lib/format";
import { Icon } from "./Icon";
import { Modal } from "./ui";
import { backend, b64encode, b64decode, friendlyError } from "../lib/db";
import { saveBytes, pickFile } from "../lib/files";
import type { AttachmentMeta } from "../lib/types";

const MAX_FILE = 25 * 1024 * 1024;

export function Files({ assetId, policyId, kinds, title = "Files" }: { assetId?: string; policyId?: string; kinds: string[]; title?: string }) {
  const { data, reload, toast } = useApp();
  const files = data.attachments.filter((f) => (assetId ? f.asset_id === assetId : f.policy_id === policyId));
  const [filter, setFilter] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<File[] | null>(null);
  const [kind, setKind] = useState(kinds[0] ?? "Other");
  const [docDate, setDocDate] = useState("");
  const [open, setOpen] = useState<AttachmentMeta | null>(null);
  const shown = files.filter((f) => !filter || f.kind === filter);
  const kindsUsed = [...new Set(files.map((f) => f.kind))];

  const upload = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const b = await backend();
      for (const f of pending) {
        if (f.size > MAX_FILE) { toast(`${f.name} is over 25 MB. Try a smaller scan.`, "error"); continue; }
        const bytes = new Uint8Array(await f.arrayBuffer());
        await b.attachmentPut({ id: uid(), asset_id: assetId ?? null, policy_id: policyId ?? null, name: f.name, kind, mime: f.type || guessMime(f.name), doc_date: docDate || null, data_b64: b64encode(bytes) });
      }
      await reload();
      toast(pending.length === 1 ? "File added" : `${pending.length} files added`);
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
        <button className="btn ghost" onClick={async () => { const fs = await pickFile("image/*,application/pdf,.pdf,.jpg,.jpeg,.png,.heic", true); if (fs.length) setPending(fs); }}><Icon name="plus" size={14} /> Add file</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(118px, 1fr))", gap: 12, marginTop: 14 }}>
        {shown.map((f) => <Tile key={f.id} f={f} onClick={() => setOpen(f)} />)}
        <div className={"drop" + (over ? " over" : "")}
          onClick={async () => { const fs = await pickFile("image/*,application/pdf,.pdf,.jpg,.jpeg,.png,.heic", true); if (fs.length) setPending(fs); }}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); const fs = [...e.dataTransfer.files]; if (fs.length) setPending(fs); }}>
          <Icon name="plus" size={20} color="#9CA3AF" />
          <span><b style={{ color: "#374151" }}>Add file</b><br />drop a photo or PDF</span>
        </div>
      </div>
      {kinds.length > 0 && !files.length && <div className="mut" style={{ fontSize: 12.5, marginTop: 10 }}>Suggested: {kinds.filter((k) => k !== "Other").join(", ")}.</div>}
      <div className="mut" style={{ fontSize: 12, marginTop: 10, display: "flex", gap: 6, alignItems: "center" }}><Icon name="lock" size={13} /> Files are encrypted inside your Ledgerly data and never uploaded.</div>

      {pending && (
        <Modal title={pending.length === 1 ? `Add “${pending[0].name}”` : `Add ${pending.length} files`} onClose={() => setPending(null)}>
          <div className="field"><label>What is it?</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{[...new Set([...kinds, "Other"])].map((k) => <button key={k} className={"filter" + (kind === k ? " on" : "")} onClick={() => setKind(k)}>{k}</button>)}</div>
          </div>
          <div className="field"><label>Document date (optional)</label><input className="input" type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} style={{ maxWidth: 220 }} /></div>
          <div className="modal-foot"><button className="pill" onClick={() => setPending(null)}>Cancel</button><button className="btn" disabled={busy} onClick={upload}>{busy ? "Encrypting…" : "Add"}</button></div>
        </Modal>
      )}
      {open && <Viewer f={open} onClose={() => setOpen(null)} onDeleted={async () => { await (await backend()).execute("DELETE FROM attachments WHERE id=?", [open.id]); await reload(); setOpen(null); toast("File deleted"); }} />}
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

function Tile({ f, onClick }: { f: AttachmentMeta; onClick: () => void }) {
  const isImg = (f.mime ?? "").startsWith("image/") && f.mime !== "image/heic";
  const url = useBlobUrl(f, isImg && f.size < 8e6);
  return (
    <div className="tile" onClick={onClick} title={f.name}>
      <div className="thumb">{url ? <img src={url} alt="" /> : <Icon name="file" size={30} color="#94A3B8" />}</div>
      <div style={{ padding: "8px 10px" }}>
        <div className="ellipsis" style={{ fontSize: 12.5, fontWeight: 600 }}>{f.name}</div>
        <div className="mut ellipsis" style={{ fontSize: 11.5 }}>{f.kind}{f.doc_date ? " · " + f.doc_date.slice(0, 4) : ""} · {fileSize(f.size)}</div>
      </div>
    </div>
  );
}

function Viewer({ f, onClose, onDeleted }: { f: AttachmentMeta; onClose: () => void; onDeleted: () => void }) {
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
      <div className="mut" style={{ marginTop: -8 }}>{meta}</div>
      <div style={{ background: "#F3F4F6", borderRadius: 12, minHeight: 300, display: "grid", placeItems: "center", overflow: "hidden" }}>
        {!url && <span className="mut">Decrypting…</span>}
        {url && isImg && <img src={url} alt={f.name} style={{ maxWidth: "100%", maxHeight: "65vh" }} />}
        {url && isPdf && <iframe src={url} title={f.name} style={{ width: "100%", height: "65vh", border: "none" }} />}
        {url && !isImg && !isPdf && <span className="mut">No preview for this file type. Use “Save a copy” to open it.</span>}
      </div>
      <div className="modal-foot">
        {!sure ? <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={() => setSure(true)}><Icon name="trash" size={14} /> Delete</button>
          : <button className="btn danger" style={{ marginRight: "auto" }} onClick={onDeleted}>Yes, delete this file</button>}
        <button className="pill" onClick={save}><Icon name="download" size={15} /> Save a copy</button>
        <button className="btn" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

