import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { ownerBreakdown, shareLabel, type OwnerBreakdown } from "../lib/valuation";
import { ME, isPerson, ownerName } from "../lib/ownership";
import { holdersText, KIND } from "./SettingsOwners";
import { money, fmtDate } from "../lib/format";

/** Reports → Owners: what each corporation is worth, and what each person is worth through them. */
export default function OwnersReport() {
  const { data, asOf, setAsOf, go } = useApp();
  const base = data.settings.base_currency;
  const [open, setOpen] = useState<string | null>(null);
  const b = useMemo(() => {
    const memo = new Map<string, OwnerBreakdown>();
    return Object.fromEntries(data.owners.map((o) => [o.id, ownerBreakdown(data, o.id, asOf, memo)]));
  }, [data, asOf]);
  const people = data.owners.filter(isPerson);
  const corps = data.owners.filter((o) => !isPerson(o));
  const n = (id: string) => (id === ME ? "You" : ownerName(data, id));

  const Detail = ({ x }: { x: OwnerBreakdown }) => (
    <tr><td colSpan={6} style={{ background: "#FAFBFF", padding: "10px 16px 14px 28px" }}>
      <table className="tbl" style={{ fontSize: 12.5 }}><tbody>
        <tr><td>Own assets</td><td className="num">{money(x.assets, base)}</td></tr>
        {x.liabilities > 0 && <tr><td>Own loans</td><td className="num">{money(-x.liabilities, base)}</td></tr>}
        {x.via.map((v) => <tr key={v.id}><td>{shareLabel(v.share)} of {n(v.id)} ({money(v.value, base)}{b[v.id]?.typed ? ", typed value" : ""})</td><td className="num">{money(v.amount, base)}</td></tr>)}
        <tr><td style={{ fontWeight: 650 }}>{x.typed ? "From assets and holdings" : "Total"}</td><td className="num" style={{ fontWeight: 650 }}>{money(x.computed, base)}</td></tr>
        {x.typed && <tr><td style={{ fontWeight: 650 }}>Value used: typed on {fmtDate(x.typed.date)}{x.typed.note ? ` (${x.typed.note})` : ""}</td><td className="num" style={{ fontWeight: 650 }}>{money(x.value, base)}</td></tr>}
      </tbody></table>
    </td></tr>
  );

  return (
    <>
      <div className="card" style={{ display: "flex", gap: 28, alignItems: "center", flexWrap: "wrap" }}>
        <div className="field"><label>As of</label><input className="input" type="date" value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)} /></div>
        <div className="mut" style={{ fontSize: 13, flex: 1, minWidth: 260 }}>A corporation is worth its assets minus its loans, plus its % of the corporations it owns (or the value you typed in). A person is worth what they own directly plus their % of each corporation. Click a row to see the parts.</div>
        <button className="pill" onClick={() => go({ name: "settings", tab: "owners" })}>Set up owners</button>
      </div>

      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "14px 16px" }}><h3>People</h3></div>
        <table className="tbl"><thead><tr><th>Person</th><th className="num">Directly</th><th>Through</th><th className="num">Through corporations</th><th className="num">Total</th><th /></tr></thead><tbody>
          {people.map((o) => {
            const x = b[o.id];
            const through = x.via.reduce((s, v) => s + v.amount, 0);
            return [
              <tr key={o.id} className="rowlink" onClick={() => setOpen(open === o.id ? null : o.id)}>
                <td style={{ fontWeight: 600 }}>{o.name}{o.id === ME && <span className="chip blue" style={{ marginLeft: 8, fontSize: 11 }}>You</span>}</td>
                <td className="num">{money(x.assets - x.liabilities, base)}</td>
                <td className="mut">{x.via.map((v) => `${n(v.id)} ${shareLabel(v.share)}`).join(" · ") || "—"}</td>
                <td className="num">{x.via.length ? money(through, base) : <span className="mut">—</span>}</td>
                <td className="num" style={{ fontWeight: 650 }}>{money(x.value, base)}</td>
                <td className="num mut">{open === o.id ? "▴" : "▾"}</td>
              </tr>,
              open === o.id && <Detail key={o.id + "d"} x={x} />,
            ];
          })}
        </tbody></table>
      </div>

      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ padding: "14px 16px" }}><h3>Corporations and joint holders</h3></div>
        {corps.length ? (
          <table className="tbl"><thead><tr><th>Name</th><th>Owned by</th><th className="num">Own assets − loans</th><th className="num">Holdings in others</th><th className="num">Value</th><th /></tr></thead><tbody>
            {corps.map((o) => {
              const x = b[o.id];
              return [
                <tr key={o.id} className="rowlink" onClick={() => setOpen(open === o.id ? null : o.id)}>
                  <td><b style={{ fontWeight: 600 }}>{o.name}</b> <span className="mut" style={{ fontSize: 12 }}>{KIND[o.kind]}</span></td>
                  <td className="mut">{holdersText(data, o.id)}</td>
                  <td className="num">{money(x.assets - x.liabilities, base)}</td>
                  <td className="num">{x.via.length ? money(x.via.reduce((s, v) => s + v.amount, 0), base) : <span className="mut">—</span>}</td>
                  <td className="num" style={{ fontWeight: 650 }}>{money(x.value, base)}{x.typed && <div className="mut" style={{ fontSize: 11, fontWeight: 400 }}>typed {fmtDate(x.typed.date, false)}</div>}</td>
                  <td className="num mut">{open === o.id ? "▴" : "▾"}</td>
                </tr>,
                open === o.id && <Detail key={o.id + "d"} x={x} />,
              ];
            })}
          </tbody></table>
        ) : <div className="mut" style={{ padding: "0 16px 16px", fontSize: 13 }}>No corporations yet. Add them in Settings → Owners.</div>}
      </div>
    </>
  );
}
