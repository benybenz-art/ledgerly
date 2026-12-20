// One-time tidy-up: give files saved before automatic names the <asset ID>-<label>-<n> pattern.
import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { renamePlan } from "../lib/naming";
import { saveBatch } from "../lib/repo";
import { friendlyError } from "../lib/db";
import { Modal } from "../components/ui";

export default function RenameFiles({ onClose }: { onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const plan = useMemo(() => renamePlan(data.assets, data.attachments), [data]);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const nameOf = new Map(data.assets.map((a) => [a.id, a.code ? `${a.code} · ${a.name}` : a.name]));
  const chosen = plan.filter((p) => !skip.has(p.id));
  const apply = async () => {
    setBusy(true);
    try {
      await saveBatch(chosen.map((p) => ({ sql: "UPDATE attachments SET name=? WHERE id=?", params: [p.to, p.id] })));
      await reload();
      toast(`${chosen.length} file${chosen.length === 1 ? "" : "s"} renamed`);
      onClose();
    } catch (e) {
      toast(friendlyError(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Rename files to asset IDs" onClose={onClose} wide>
      <div className="mut" style={{ marginTop: -8, fontSize: 13.5, lineHeight: 1.55 }}>
        Files on each asset get its ID, a short label and a number, oldest first: <b>BANK-07-03-cert-1</b>, <b>-cert-2</b>, <b>HOUSE-01-taxdec-1</b>. Only the name inside Ledgerly changes; the photo or PDF itself is untouched. Untick any you want to keep as they are. Files in the Inbox and on insurance policies are left alone.
      </div>
      {!plan.length ? <div style={{ padding: "18px 0" }}>Every file already follows the pattern. Nothing to rename.</div> : (
        <div style={{ maxHeight: "52vh", overflowY: "auto", border: "1px solid #EEF0F3", borderRadius: 10 }}>
          {plan.map((p) => (
            <label key={p.id} className="setrow" style={{ cursor: "pointer", gap: 10 }}>
              <input type="checkbox" checked={!skip.has(p.id)} onChange={(e) => setSkip((s) => { const n = new Set(s); if (e.target.checked) n.delete(p.id); else n.add(p.id); return n; })} />
              <span style={{ flex: "0 0 30%" }} className="ellipsis mut">{nameOf.get(p.assetId)}</span>
              <span style={{ flex: 1, minWidth: 0 }} className="ellipsis">{p.from}</span>
              <span className="mut">→</span>
              <b style={{ flex: 1, minWidth: 0 }} className="ellipsis">{p.to}</b>
            </label>
          ))}
        </div>
      )}
      <div className="modal-foot">
        <button className="pill" onClick={onClose}>Cancel</button>
        {plan.length > 0 && <button className="btn" disabled={busy || !chosen.length} onClick={apply}>{busy ? "Renaming…" : `Rename ${chosen.length} file${chosen.length === 1 ? "" : "s"}`}</button>}
      </div>
    </Modal>
  );
}
