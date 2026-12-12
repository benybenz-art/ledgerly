import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { entryProgress, entrySkips, checkInfo, type CheckId, type Gap } from "../lib/progress";
import { saveBatch } from "../lib/repo";
import { today } from "../lib/format";
import { Icon } from "./Icon";
import { AssetIcon } from "./ui";
import type { Asset } from "../lib/types";

/** Marks a check "not needed" for one asset (or undoes it). */
export async function setEntrySkip(a: Asset, check: CheckId, skip: boolean) {
  const list = entrySkips(a).filter((c) => c !== check);
  await saveBatch([{ sql: "UPDATE assets SET entry_skip=? WHERE id=?", params: [JSON.stringify(skip ? [...list, check] : list), a.id] }]);
}

/** Overview card: how much of the data entry is done, and what's left, grouped. */
export function EntryProgressCard() {
  const { data, go, reload, toast } = useApp();
  const p = useMemo(() => entryProgress(data, today()), [data]);
  const [open, setOpen] = useState<CheckId | null>(null);
  if (!p.total || !p.groups.length) return null;
  const pct = Math.round((p.complete / p.total) * 100);

  const fix = (a: Asset, check: CheckId) => {
    const w = checkInfo(check).where;
    go({ name: "asset", id: a.id, open: w === "edit" ? "edit" : w === "value" ? "value" : undefined });
  };
  const skip = async (a: Asset, check: CheckId) => {
    await setEntrySkip(a, check, true);
    await reload();
    toast(`Marked "not needed" for ${a.name}. Undo on its page.`);
  };

  return (
    <div className="card" style={{ padding: "16px 20px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <h3 style={{ flex: 1 }}>Data entry</h3>
        <button className="btn ghost" style={{ fontSize: 12.5 }} onClick={() => { sessionStorage.setItem("assetsIncomplete", "1"); go({ name: "assets" }); }}>Show on Assets</button>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 6 }}>
        <div style={{ flex: 1, height: 8, background: "#EEF0F3", borderRadius: 9 }}><div style={{ width: `${pct}%`, height: 8, background: "#10B981", borderRadius: 9 }} /></div>
        <span style={{ fontSize: 13, fontWeight: 650, whiteSpace: "nowrap" }}>{p.complete} of {p.total} complete ({pct}%)</span>
      </div>
      <div style={{ marginTop: 8 }}>
        {p.groups.map(({ check, assets }) => (
          <div key={check.id} style={{ borderTop: "1px solid #F1F2F4" }}>
            <button style={{ display: "flex", width: "100%", alignItems: "center", gap: 10, padding: "9px 0", textAlign: "left" }} onClick={() => setOpen(open === check.id ? null : check.id)} aria-expanded={open === check.id}>
              <span style={{ display: "inline-flex", transform: open === check.id ? "rotate(90deg)" : undefined, transition: "transform .15s" }}><Icon name="chev" size={14} color="#9CA3AF" /></span>
              <span style={{ flex: 1, fontSize: 13.5, fontWeight: 600 }}>{check.group}</span>
              <span className="chip g" style={{ fontSize: 12 }}>{assets.length}</span>
            </button>
            {open === check.id && (
              <div style={{ paddingBottom: 8 }}>
                {assets.slice(0, 12).map((a) => {
                  const g = p.byAsset.get(a.id)!.find((x) => x.check === check.id) as Gap;
                  return (
                    <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0 6px 24px" }}>
                      <AssetIcon data={data} asset={a} size={26} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="ellipsis" style={{ fontSize: 13, fontWeight: 600 }}>{a.code ? <span className="mut" style={{ fontWeight: 500 }}>{a.code} · </span> : null}{a.name}</div>
                        {g.detail && <div className="mut ellipsis" style={{ fontSize: 12 }}>{g.detail}</div>}
                      </div>
                      {check.skippable && <button className="btn ghost" style={{ fontSize: 12 }} title="This doesn't apply to this asset" onClick={() => skip(a, check.id)}>Not needed</button>}
                      <button className="pill" style={{ fontSize: 12, padding: "4px 10px" }} onClick={() => fix(a, check.id)}>{check.where === "value" ? "Add value" : check.where === "files" ? "Add file" : "Fill in"}</button>
                    </div>
                  );
                })}
                {assets.length > 12 && <button className="btn ghost" style={{ fontSize: 12.5, marginLeft: 24 }} onClick={() => { sessionStorage.setItem("assetsIncomplete", check.id); go({ name: "assets" }); }}>Show all {assets.length} on Assets</button>}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
