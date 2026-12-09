import { useEffect, useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { valueOf, totalsOn, isLiability } from "../lib/valuation";
import { money, fmtDate, maskAccount, uid, fileSize, today } from "../lib/format";
import { Icon } from "../components/Icon";
import { LineChart } from "../components/Charts";
import { AssetIcon, Modal, MoneyInput, parseMoney, toTyping, catOf, typeOf, Empty } from "../components/ui";
import AssetForm from "./AssetForm";
import { saveValuation, updateValuation, deleteValuation, deleteAsset } from "../lib/repo";
import { backend, b64encode, b64decode, friendlyError } from "../lib/db";
import { saveBytes, pickFile } from "../lib/files";
import type { AttachmentMeta, Valuation } from "../lib/types";

const MAX_FILE = 25 * 1024 * 1024;

export default function AssetDetail({ id }: { id: string }) {
  const { data, asOf, go, reload, toast } = useApp();
  const a = data.assets.find((x) => x.id === id);
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState<Valuation | "new" | null>(null);
  const [reveal, setReveal] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  if (!a) return <Empty icon="grid" title="This asset no longer exists"><button className="btn" onClick={() => go({ name: "assets" })}>Back to assets</button></Empty>;
  const base = data.settings.base_currency;
  const cat = catOf(data, a);
  const liab = isLiability(data, a);
  const v = valueOf(data, a, asOf);
  const vals = data.valuations[a.id] ?? [];
  const nw = totalsOn(data, asOf).assets;
  const gain = v.amount != null && a.acquisition_cost ? v.amount - a.acquisition_cost : null;
  const years = a.acquired_on ? (Date.parse(asOf) - Date.parse(a.acquired_on)) / (365.25 * 86400000) : null;
  const points = [...(a.acquired_on && a.acquisition_cost != null && (!vals.length || a.acquired_on < vals[0].date) ? [{ date: a.acquired_on, value: a.acquisition_cost }] : []), ...vals.map((x) => ({ date: x.date, value: x.amount }))];
  const fields = data.fields.filter((f) => f.category_id === a.category_id);
  const fv = data.fieldValues[a.id] ?? {};

  return (
    <>
      <div className="mut" style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
        <button onClick={() => go({ name: "assets" })}>Assets</button><Icon name="chev" size={13} /><span>{cat?.name}</span><Icon name="chev" size={13} /><span style={{ color: "#111827" }}>{a.name}</span>
      </div>
      <div className="top" style={{ marginTop: -8 }}>
        <AssetIcon data={data} asset={a} size={52} />
        <div><h1>{a.name}</h1><div className="sub">{[typeOf(data, a)?.name, a.institution].filter(Boolean).join(" · ")}{a.status === "closed" ? ` · Closed ${fmtDate(a.closed_on)}` : ""}</div></div>
        <div className="sp" />
        <button className="pill" onClick={() => setEditing(true)}><Icon name="edit" size={15} /> Edit details</button>
        <button className="btn" onClick={() => setVal("new")}><Icon name="plus" size={16} color="#fff" /> {liab ? "Add balance" : "Add valuation"}</button>
      </div>

      <div className="row" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
        <div style={{ flex: "1.7 1 560px", display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
          <div className="row">
            <div className="card" style={{ flex: 1 }}>
              <div className="lbl">{liab ? "Balance owed" : "Current value"}</div>
              <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6, whiteSpace: "nowrap" }}>{v.amount != null ? money(v.amount, a.currency) : "—"}</div>
              <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>{v.valuedOn ? `${v.status === "carried" ? "Last value" : "Valued"} ${fmtDate(v.valuedOn)}` : v.status === "not_acquired" ? "Not yet acquired on this date" : "No value yet"}{a.currency !== base && v.base != null ? ` · ≈ ${money(v.base, base)}` : ""}</div>
            </div>
            {gain != null && !liab ? (
              <div className="card" style={{ flex: 1 }}>
                <div className="lbl">Gain since purchase</div>
                <div className={gain >= 0 ? "up" : "dn"} style={{ fontSize: 26, fontWeight: 700, marginTop: 6, whiteSpace: "nowrap" }}>{money(gain, a.currency, { sign: true })}</div>
                <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>{((gain / a.acquisition_cost!) * 100).toFixed(1)}%{years && years >= 1 ? ` over ${Math.floor(years)} years` : ""}</div>
              </div>
            ) : (
              <div className="card" style={{ flex: 1 }}>
                <div className="lbl">Change vs previous</div>
                {v.previous && v.amount != null ? (
                  <>
                    <div className={(v.amount >= v.previous.amount) !== liab ? "up" : "dn"} style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>{money(v.amount - v.previous.amount, a.currency, { sign: true })}</div>
                    <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>since {fmtDate(v.previous.date)}</div>
                  </>
                ) : <div className="mut" style={{ marginTop: 10 }}>Needs two values</div>}
              </div>
            )}
            <div className="card" style={{ flex: 1 }}>
              <div className="lbl">{liab ? "Share of assets" : "Share of total"}</div>
              <div style={{ fontSize: 26, fontWeight: 700, marginTop: 6 }}>{v.base != null && nw ? ((v.base / nw) * 100).toFixed(1) + "%" : "—"}</div>
              <div className="mut" style={{ fontSize: 12.5, marginTop: 4 }}>of {money(nw, base)}</div>
            </div>
          </div>
          <div className="card">
            <h3>Value over time</h3>
            <div style={{ marginTop: 10 }}><LineChart points={points} currency={a.currency} dots={points.length < 25} color={cat?.color ?? "#2563EB"} height={230} /></div>
          </div>
          <Files assetId={a.id} kinds={cat?.doc_kinds ?? []} />
        </div>

        <div style={{ flex: "1 1 340px", display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
          <div className="card">
            <h3 style={{ marginBottom: 6 }}>Value history</h3>
            {!vals.length && <div className="mut" style={{ padding: "12px 0" }}>No values yet.</div>}
            <div style={{ maxHeight: 360, overflow: "auto" }}>
              {[...vals].reverse().map((x, i, arr) => {
                const prev = arr[i + 1];
                const d = prev ? x.amount - prev.amount : null;
                return (
                  <div key={x.id} style={{ display: "flex", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4", alignItems: "center" }}>
                    <div style={{ width: 9, height: 9, borderRadius: "50%", background: i === 0 ? cat?.color ?? "#4338CA" : "#CBD5E1", flex: "none" }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{money(x.amount, a.currency)}</div>
                      <div className="mut ellipsis" style={{ fontSize: 12.5 }}>{fmtDate(x.date)}{x.note ? " · " + x.note : ""}</div>
                    </div>
                    {d != null && d !== 0 && <span className={"chip " + ((d > 0) !== liab ? "up" : "dn")} style={{ fontSize: 11.5 }}>{d > 0 ? "▲" : "▼"} {money(Math.abs(d), a.currency)}</span>}
                    <button className="iconbtn" style={{ width: 30, height: 30 }} title="Fix or delete" onClick={() => setVal(x)}><Icon name="edit" size={14} /></button>
                  </div>
                );
              })}
              {a.acquired_on && a.acquisition_cost != null && (
                <div style={{ display: "flex", gap: 12, padding: "10px 0", borderTop: "1px solid #F1F2F4", alignItems: "center" }}>
                  <div style={{ width: 9, height: 9, borderRadius: "50%", background: "#CBD5E1" }} />
                  <div style={{ flex: 1 }}><div style={{ fontWeight: 600 }}>{money(a.acquisition_cost, a.currency)}</div><div className="mut" style={{ fontSize: 12.5 }}>Purchase price · {fmtDate(a.acquired_on)}</div></div>
                  <span className="chip g" style={{ fontSize: 11.5 }}>Acquired</span>
                </div>
              )}
            </div>
          </div>
          <div className="card">
            <h3 style={{ marginBottom: 6 }}>Details</h3>
            {[
              ["ID", a.code],
              ["Category", cat?.name],
              ["Type", typeOf(data, a)?.name],
              [cat?.institution_label ?? "Institution", a.institution],
              [cat?.account_label ?? "Account number", a.account_no ? <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>{reveal ? a.account_no : maskAccount(a.account_no)}<button title={reveal ? "Hide" : "Show"} onClick={() => setReveal(!reveal)}><Icon name={reveal ? "eyeoff" : "eye"} size={14} /></button></span> : null],
              ...fields.map((f) => [f.label, fv[f.id]] as const),
              ...(fields.some((f) => f.label.toLowerCase().startsWith("area")) && v.amount && Number(fv[fields.find((f) => f.label.toLowerCase().startsWith("area"))!.id]) > 0
                ? [["Value per sqm", money(v.amount / Number(fv[fields.find((f) => f.label.toLowerCase().startsWith("area"))!.id]), a.currency)] as const] : []),
              ["Acquired", a.acquired_on ? fmtDate(a.acquired_on) : null],
              ["Currency", a.currency],
              ["Notes", a.notes],
            ].filter(([, x]) => x != null && x !== "").map(([k, x]) => (
              <div key={String(k)} style={{ display: "flex", padding: "9px 0", borderTop: "1px solid #F1F2F4", fontSize: 13.5, gap: 10 }}>
                <span className="mut" style={{ width: 130, flex: "none" }}>{k}</span><span style={{ fontWeight: 500, minWidth: 0, overflowWrap: "anywhere" }}>{x}</span>
              </div>
            ))}
            <div style={{ marginTop: 12, display: "flex", justifyContent: "flex-end" }}>
              <button className="btn ghost" style={{ color: "#DC2626", fontSize: 13 }} onClick={() => setConfirmDel(true)}><Icon name="trash" size={14} /> Delete asset</button>
            </div>
          </div>
        </div>
      </div>

      {editing && <AssetForm asset={a} onClose={() => setEditing(false)} />}
      {val && <ValuationEditor assetId={a.id} currency={a.currency} entry={val === "new" ? null : val} onClose={() => setVal(null)} />}
      {confirmDel && (
        <Modal title={`Delete ${a.name}?`} onClose={() => setConfirmDel(false)}>
          <div style={{ lineHeight: 1.6 }}>This removes the asset, its {vals.length} values and its files. If you sold or closed it, consider <b>Edit details → Status: Sold / closed</b> instead, which keeps its history.</div>
          <div className="modal-foot">
            <button className="pill" onClick={() => setConfirmDel(false)}>Keep it</button>
            <button className="btn danger" onClick={async () => { await deleteAsset(a.id); await reload(); toast("Deleted"); go({ name: "assets" }); }}>Delete permanently</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function Files({ assetId, kinds }: { assetId: string; kinds: string[] }) {
  const { data, reload, toast } = useApp();
  const files = data.attachments.filter((f) => f.asset_id === assetId);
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
        await b.attachmentPut({ id: uid(), asset_id: assetId, name: f.name, kind, mime: f.type || guessMime(f.name), doc_date: docDate || null, data_b64: b64encode(bytes) });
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
        <h3>Files</h3>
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

function ValuationEditor({ assetId, currency, entry, onClose }: { assetId: string; currency: string; entry: Valuation | null; onClose: () => void }) {
    const { data, asOf, reload, toast } = useApp();
    const [amt, setAmt] = useState(toTyping(entry?.amount));
    const [date, setDate] = useState(entry?.date ?? (asOf > today() ? today() : asOf));
    const [note, setNote] = useState(entry?.note ?? "");
    const [err, setErr] = useState("");
    const exists = (data.valuations[assetId] ?? []).find((x) => x.date === date && x.id !== entry?.id);
    const save = async () => {
      const n = parseMoney(amt);
      if (n == null) return setErr("Type an amount.");
      try {
        if (entry) await updateValuation(entry.id, assetId, date, n, note || null);
        else await saveValuation(assetId, date, n, note || null);
        await reload();
        toast("Saved");
        onClose();
      } catch (e) { setErr(friendlyError(e)); }
    };
    return (
      <Modal title={entry ? "Fix this value" : "Add a value"} onClose={onClose}>
        <div className="form-grid">
          <div className="field"><label>Value</label><MoneyInput className="input big" value={amt} onChange={setAmt} currency={currency} autoFocus onKeyDown={(e) => e.key === "Enter" && save()} /></div>
          <div className="field"><label>Value as of</label><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ height: 50 }} /></div>
          <div className="field" style={{ gridColumn: "1 / -1" }}><label>Note (optional)</label><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Q3 statement, appraisal by…" /></div>
        </div>
        {exists && <div className="chip warn" style={{ whiteSpace: "normal" }}>There is already a value on {fmtDate(date)} ({money(exists.amount, currency)}). Saving replaces it.</div>}
        {err && <div className="err">{err}</div>}
        <div className="modal-foot">
          {entry && <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={async () => { await deleteValuation(entry.id); await reload(); toast("Value deleted"); onClose(); }}><Icon name="trash" size={14} /> Delete this value</button>}
          <button className="pill" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save}>Save</button>
        </div>
      </Modal>
    );
  }
