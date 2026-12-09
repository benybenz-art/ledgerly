import { useState } from "react";
import { useApp } from "../lib/store";
import { Modal } from "../components/ui";
import { Icon } from "../components/Icon";
import { readPlan, planStatements, type ImportPlan } from "../lib/excel";
import { saveBatch, loadAll } from "../lib/repo";
import { totalsOn, latestDate } from "../lib/valuation";
import { money, fmtDate } from "../lib/format";
import { pickFile } from "../lib/files";
import { friendlyError } from "../lib/db";

export default function ImportDialog({ onClose }: { onClose: () => void }) {
  const { data, reload, setAsOf, toast } = useApp();
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ added: number; updated: number; ours: number | null } | null>(null);

  const choose = async () => {
    const [f] = await pickFile(".xlsx,.xlsm");
    if (!f) return;
    setError("");
    setBusy(true);
    try {
      setFileName(f.name);
      setPlan(await readPlan(await f.arrayBuffer()));
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const { stmts, added, updated } = planStatements(plan, data);
      await saveBatch(stmts);
      const fresh = await loadAll();
      await reload();
      const ours = plan.check ? totalsOn(fresh, plan.check.date).assets : null;
      setResult({ added, updated, ours });
      const ld = latestDate(fresh);
      if (ld) setAsOf(ld);
      toast(`Imported ${added + updated} assets`);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const codes = new Set(data.assets.map((a) => a.code?.toLowerCase()));
  const byCat: Record<string, number> = {};
  plan?.assets.forEach((a) => (byCat[a.category] = (byCat[a.category] ?? 0) + 1));
  const matched = result && plan?.check && result.ours != null ? Math.abs(result.ours - plan.check.total) < 0.5 : null;

  return (
    <Modal title="Import from Excel" onClose={onClose} icon={<div className="ico" style={{ background: "#ECFDF5", color: "#047857" }}><Icon name="upload" /></div>}>
      {!plan && (
        <>
          <div style={{ lineHeight: 1.6, color: "#374151" }}>
            Choose your asset tracker workbook, or a file exported from Ledgerly. The file is read on this computer only. You'll see what will be imported before anything is saved.
          </div>
          <div className="drop" onClick={choose}>
            <Icon name="file" size={28} color="#9CA3AF" />
            <b style={{ color: "#374151", fontSize: 14 }}>{busy ? "Reading…" : "Choose an Excel file (.xlsx)"}</b>
          </div>
        </>
      )}
      {error && <div className="err">{error}</div>}
      {plan && !result && (
        <>
          <div className="card" style={{ background: "#F9FAFB" }}>
            <div className="mut" style={{ fontSize: 12.5 }}>{fileName} · {plan.source === "workbook" ? "Excel asset tracker" : "Ledgerly export"}</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 14, marginTop: 12 }}>
              <div><div className="lbl">Assets</div><div style={{ fontSize: 22, fontWeight: 700 }}>{plan.assets.length}</div><div className="mut" style={{ fontSize: 12 }}>{Object.entries(byCat).map(([k, v]) => `${v} ${k}`).join(" · ")}</div></div>
              <div><div className="lbl">Values</div><div style={{ fontSize: 22, fontWeight: 700 }}>{plan.valuations.length}</div><div className="mut" style={{ fontSize: 12 }}>{plan.valuations.length ? `${fmtDate([...plan.valuations].sort((a, b) => a.date.localeCompare(b.date))[0].date)} to ${fmtDate([...plan.valuations].sort((a, b) => b.date.localeCompare(a.date))[0].date)}` : ""}</div></div>
              <div><div className="lbl">Exchange rates</div><div style={{ fontSize: 22, fontWeight: 700 }}>{plan.rates.length}</div><div className="mut" style={{ fontSize: 12 }}>{[...new Set(plan.rates.map((r) => r.currency))].join(", ")}</div></div>
            </div>
          </div>
          {plan.assets.some((a) => codes.has(a.code.toLowerCase())) && (
            <div className="chip blue" style={{ whiteSpace: "normal", lineHeight: 1.5, padding: "8px 12px", borderRadius: 10 }}>
              {plan.assets.filter((a) => codes.has(a.code.toLowerCase())).length} assets already exist (same ID). Their details will be updated and values merged. Nothing is duplicated.
            </div>
          )}
          {plan.warnings.map((w, i) => <div key={i} className="chip warn" style={{ whiteSpace: "normal", lineHeight: 1.5, padding: "8px 12px", borderRadius: 10 }}><Icon name="alert" size={13} /> {w}</div>)}
          <div style={{ maxHeight: 220, overflow: "auto", border: "1px solid #F1F2F4", borderRadius: 10 }}>
            <table className="tbl">
              <thead><tr><th>ID</th><th>Name</th><th>Category</th><th>Type</th><th>Currency</th></tr></thead>
              <tbody>{plan.assets.map((a) => <tr key={a.code}><td>{a.code}</td><td>{a.name}</td><td>{a.category}</td><td>{a.type}</td><td>{a.currency}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="modal-foot">
            <button className="pill" onClick={() => setPlan(null)}>Choose another file</button>
            <button className="btn" disabled={busy} onClick={apply}>{busy ? "Importing…" : `Import ${plan.assets.length} assets`}</button>
          </div>
        </>
      )}
      {result && (
        <>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <div className="ico" style={{ background: "#ECFDF5", color: "#059669" }}><Icon name="check" /></div>
            <div><b>Imported.</b> {result.added} new, {result.updated} updated.</div>
          </div>
          {plan?.check && result.ours != null && (
            <div className="card" style={{ background: matched ? "#F0FDF4" : "#FEF2F2", borderColor: matched ? "#BBF7D0" : "#FECACA" }}>
              <div className="lbl">Total check for {fmtDate(plan.check.date)}</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 8 }}>
                <div><div className="mut" style={{ fontSize: 12 }}>Your workbook</div><b style={{ fontSize: 18 }}>{money(plan.check.total)}</b></div>
                <div><div className="mut" style={{ fontSize: 12 }}>Ledgerly</div><b style={{ fontSize: 18 }}>{money(result.ours)}</b></div>
              </div>
              <div style={{ marginTop: 8, fontSize: 13 }}>{matched ? "They match. Nothing was lost." : "They differ. Check the warnings above or the asset list, then tell me what you see."}</div>
            </div>
          )}
          <div className="modal-foot"><button className="btn" onClick={onClose}>Done</button></div>
        </>
      )}
    </Modal>
  );
}
