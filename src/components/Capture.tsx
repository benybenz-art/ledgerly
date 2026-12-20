// Add from iPhone: the QR dialog, the "iPhone connected" pill, and the work done when
// photos arrive (refresh, and turn a "combine into one PDF" batch into a single PDF).
import { useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { useApp } from "../lib/store";
import { backend, b64decode, b64encode, friendlyError, type CaptureStatus } from "../lib/db";
import { imagesToPdf } from "../lib/pdf";
import { uid, today } from "../lib/format";
import { phoneCatalog } from "../lib/capturecatalog";
import { nextFileName } from "../lib/naming";
import { saveBatch } from "../lib/repo";
import { Icon } from "./Icon";
import { Modal } from "./ui";

export interface CaptureRequest { assetId: string | null; label: string }

/** Ask the app to show the QR for an asset (or the Inbox when assetId is null). */
export function openCapture(req: CaptureRequest) {
  window.dispatchEvent(new CustomEvent<CaptureRequest>("ledgerly-capture", { detail: req }));
}
/** Point the running phone session at another asset, without a new scan. */
export async function sendCaptureHere(req: CaptureRequest) {
  const s = await (await backend()).captureSwitch(req.assetId, req.label);
  window.dispatchEvent(new CustomEvent<CaptureStatus>("ledgerly-capture-status", { detail: s }));
  return s;
}

/** Current phone session (shared by every screen). */
export function useCaptureStatus(): CaptureStatus | null {
  const [s, setS] = useState<CaptureStatus | null>(null);
  useEffect(() => {
    const on = (e: Event) => setS((e as CustomEvent<CaptureStatus>).detail);
    window.addEventListener("ledgerly-capture-status", on);
    backend().then((b) => b.captureStatus()).then(setS).catch(() => {});
    return () => window.removeEventListener("ledgerly-capture-status", on);
  }, []);
  return s;
}

/**
 * Combine received photos into one PDF attachment, in order, and drop the single photos.
 * `rots` = extra quarter turns per page (same order as ids). Photos are turned upright first.
 */
export async function combineAttachments(ids: string[], name: string, assetId: string | null, policyId: string | null, dropOriginals: "delete" | "trash" | "keep", kind = "PDF", rots: number[] = []) {
  const b = await backend();
  const rows = await b.query(`SELECT id, mime FROM attachments WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  const mimeOf = new Map(rows.map((r) => [r.id, r.mime]));
  const images = [];
  for (const [i, id] of ids.entries()) images.push({ bytes: b64decode(await b.attachmentGet(id)), mime: String(mimeOf.get(id) ?? "image/jpeg"), rot: rots[i] ?? 0 });
  const pdf = await imagesToPdf(images);
  await b.attachmentPut({ id: uid(), asset_id: assetId, policy_id: policyId, name: name.endsWith(".pdf") ? name : name + ".pdf", kind, mime: "application/pdf", doc_date: null, data_b64: b64encode(pdf) });
  if (dropOriginals === "delete") await saveBatch(ids.map((id) => ({ sql: "DELETE FROM attachments WHERE id=?", params: [id] })));
  if (dropOriginals === "trash") await saveBatch(ids.map((id) => ({ sql: "UPDATE attachments SET deleted_at=datetime('now') WHERE id=?", params: [id] })));
}

export function CaptureHost() {
  const { reload, toast, isDesktop, data } = useApp();
  const [status, setStatus] = useState<CaptureStatus | null>(null);
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [keep, setKeep] = useState(() => localStorage.getItem("keepOriginal") === "1");
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const publish = (s: CaptureStatus | null) => {
    setStatus(s);
    if (s) window.dispatchEvent(new CustomEvent<CaptureStatus>("ledgerly-capture-status", { detail: s }));
  };

  // Open the QR when a screen asks for it.
  useEffect(() => {
    const on = async (e: Event) => {
      const req = (e as CustomEvent<CaptureRequest>).detail;
      setError("");
      setShow(true);
      try {
        publish(await (await backend()).captureStart(req.assetId, req.label, localStorage.getItem("keepOriginal") === "1"));
      } catch (err) {
        setError(friendlyError(err));
      }
    };
    window.addEventListener("ledgerly-capture", on);
    const st = (e: Event) => setStatus((e as CustomEvent<CaptureStatus>).detail);
    window.addEventListener("ledgerly-capture-status", st);
    return () => { window.removeEventListener("ledgerly-capture", on); window.removeEventListener("ledgerly-capture-status", st); };
  }, []);

  // Photos arriving.
  useEffect(() => {
    if (!isDesktop) return;
    let off: (() => void) | null = null;
    let timer = 0;
    const refresh = () => { window.clearTimeout(timer); timer = window.setTimeout(() => reloadRef.current(), 300); };
    backend().then((b) => b.onCapture(async (e) => {
      if (e.type === "received") {
        refresh();
        publish(await b.captureStatus());
      } else if (e.type === "target") {
        publish(await b.captureStatus());
      } else if (e.type === "group_done") {
        try {
          // BANK-07-03-cert-2.pdf: next number after the files already on the asset.
          let name = `Scan ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
          if (e.base && e.asset_id) {
            const names = (await b.query("SELECT name FROM attachments WHERE asset_id=? AND deleted_at IS NULL", [e.asset_id])).map((r) => String(r.name));
            name = nextFileName(e.base, "pdf", names);
          }
          await combineAttachments(e.ids, name, e.asset_id, null, "delete", e.kind || "PDF");
          toast(`${e.ids.length} pages combined into ${name.endsWith(".pdf") ? name : name + ".pdf"}`);
        } catch (err) {
          toast("Couldn't combine into a PDF: " + friendlyError(err) + ". The photos were kept.", "error");
        }
        refresh();
      } else if (e.type === "ended") {
        publish({ active: false, url: null, target: null, received: 0, idle_seconds: 0 });
        setShow(false);
        if (e.reason === "idle") toast("The iPhone session closed after 30 minutes without photos.");
      }
    })).then((u) => { off = u; });
    return () => { off?.(); window.clearTimeout(timer); };
  }, [isDesktop]);

  // The phone's asset list: sent when the session starts and whenever the data changes
  // (so a document that just arrived stops showing as missing).
  const active0 = !!status?.active;
  useEffect(() => {
    if (!active0 || !isDesktop) return;
    const t = window.setTimeout(() => {
      backend().then((b) => b.captureCatalog(JSON.stringify(phoneCatalog(data, today())))).catch(() => {});
    }, 200);
    return () => window.clearTimeout(t);
  }, [active0, isDesktop, data]);

  const done = async () => {
    await (await backend()).captureStop();
    publish({ active: false, url: null, target: null, received: 0, idle_seconds: 0 });
    setShow(false);
  };
  const toggleKeep = async (v: boolean) => {
    setKeep(v);
    localStorage.setItem("keepOriginal", v ? "1" : "0");
    if (status?.target) publish(await (await backend()).captureStart(status.target.asset_id, status.target.label, v));
  };

  const active = !!status?.active;
  const svg = (() => {
    if (!status?.url) return "";
    const q = qrcode(0, "M");
    q.addData(status.url);
    q.make();
    return q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  })();
  const inboxCount = data.attachments.filter((a) => !a.asset_id && !a.policy_id).length;

  return (
    <>
      {active && !show && (
        <div className="capture-pill">
          <Icon name="camera" size={16} />
          <span>iPhone connected · photos go to <b>{status!.target?.label}</b>{status!.received ? ` · ${status!.received} received` : ""}</span>
          <button className="pill" onClick={() => setShow(true)}>Show code</button>
          <button className="btn" onClick={done}>Done</button>
        </div>
      )}
      {show && (
        <Modal title="Add photos from your iPhone" icon={<Icon name="camera" size={20} />} onClose={() => setShow(false)}>
          {error ? (
            <div className="err" style={{ lineHeight: 1.6 }}>{error}</div>
          ) : !status?.url ? (
            <div className="mut">Getting ready…</div>
          ) : (
            <div style={{ display: "flex", gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
              <div style={{ width: 220, height: 220, background: "#fff", borderRadius: 12, border: "1px solid #E5E7EB", padding: 6 }} dangerouslySetInnerHTML={{ __html: svg }} />
              <div style={{ flex: "1 1 220px", fontSize: 14, lineHeight: 1.6 }}>
                <div className="lbl">Photos go to</div>
                <div style={{ fontWeight: 700, fontSize: 17 }}>{status.target?.label}</div>
                <ol style={{ paddingLeft: 18, margin: "10px 0" }}>
                  <li>Open the Camera on your iPhone and point it at the code.</li>
                  <li>Tap the link. Take photos, choose them, or pick a PDF.</li>
                  <li>They appear here, encrypted, as they arrive.</li>
                </ol>
                <div className="mut" style={{ fontSize: 12.5 }}>
                  Your phone and this computer must be on the same Wi-Fi (guest networks often block this). The connection is open only while this session runs and closes after 30 minutes without photos. The phone can see your asset IDs and names (to pick from), never values or account numbers.
                  {status.received ? <> <b>{status.received} received.</b></> : null}
                </div>
              </div>
            </div>
          )}
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}>
            <input type="checkbox" checked={keep} onChange={(e) => toggleKeep(e.target.checked)} /> Keep original photo size (otherwise about 2,500 px, still easy to read)
          </label>
          {inboxCount > 0 && status?.target?.asset_id == null && <div className="mut" style={{ fontSize: 12.5 }}>{inboxCount} file{inboxCount === 1 ? "" : "s"} waiting in the Inbox on the Overview.</div>}
          <div className="modal-foot">
            {active && <span className="mut" style={{ fontSize: 12.5, marginRight: "auto" }}>Tip: keep the phone page open and tap “Change” on it to pick the next asset. No new scan needed.</span>}
            <button className="pill" onClick={() => setShow(false)}>{active ? "Hide" : "Close"}</button>
            {active && <button className="btn" onClick={done}>Done</button>}
          </div>
        </Modal>
      )}
    </>
  );
}
