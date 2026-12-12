import { useMemo, useState } from "react";
import { matchInstitutions, didYouMean, normInst, type Institution } from "../lib/institutions";

/**
 * Institution / location box with suggestions from names already used.
 * Each suggestion shows its IDs. Picking one (or "New: …") calls onPick so the form can fill in the ID.
 */
export function InstitutionInput({ value, onChange, onPick, list, categoryId, categoryName }: {
  value: string;
  onChange: (v: string) => void;
  onPick: (name: string, isNew: boolean) => void;
  list: Institution[];
  categoryId: string;
  categoryName?: (id: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const matches = useMemo(() => matchInstitutions(list, value, categoryId), [list, value, categoryId]);
  const exact = matches.some((m) => m.key === normInst(value));
  const showNew = !!value.trim() && !exact;
  const rows = [...matches.map((m) => ({ kind: "inst" as const, m })), ...(showNew ? [{ kind: "new" as const }] : [])];
  const near = !open && value.trim() ? didYouMean(list, value) : null;

  const pick = (i: number) => {
    const r = rows[i];
    if (!r) return;
    if (r.kind === "inst") { onChange(r.m.name); onPick(r.m.name, false); }
    else onPick(value.trim(), true);
    setOpen(false);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!open || !rows.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(rows.length - 1, a + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); pick(active); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
  };

  const codesLabel = (codes: string[]) => (codes.length <= 3 ? codes.join(", ") : `${codes.slice(0, 3).join(", ")} +${codes.length - 3} more`);

  return (
    <div style={{ position: "relative" }}>
      <input className="input" value={value} role="combobox" aria-expanded={open && rows.length > 0} aria-autocomplete="list"
        onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(0); }}
        onFocus={() => value.trim() && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={onKey} />
      {open && rows.length > 0 && (
        <div className="picker-list inst-list" role="listbox">
          {rows.map((r, i) => (
            <div key={r.kind === "inst" ? r.m.key : "__new"} role="option" aria-selected={i === active}
              className={"picker-row" + (i === active ? " active" : "")}
              onMouseDown={(e) => { e.preventDefault(); pick(i); }} onMouseEnter={() => setActive(i)}>
              {r.kind === "inst" ? (
                <div style={{ flex: 1, minWidth: 0, opacity: r.m.sameCategory ? 1 : 0.6 }}>
                  <div className="ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>{r.m.name}</div>
                  <div className="mut ellipsis" style={{ fontSize: 12 }}>
                    {r.m.codes.length ? codesLabel(r.m.codes) : `${r.m.count} asset${r.m.count === 1 ? "" : "s"}, no ID yet`}
                    {!r.m.sameCategory && categoryName ? ` · in ${r.m.categories.map(categoryName).join(", ")}` : ""}
                  </div>
                </div>
              ) : (
                <div style={{ flex: 1, fontSize: 13.5 }}>New: <b>“{value.trim()}”</b> <span className="mut" style={{ fontSize: 12 }}>starts a new ID group</span></div>
              )}
            </div>
          ))}
        </div>
      )}
      {near && (
        <div style={{ fontSize: 12, marginTop: 4 }}>
          <span className="mut">Did you mean </span>
          <button type="button" className="link" style={{ paddingLeft: 0 }} onClick={() => { onChange(near.name); onPick(near.name, false); }}>{near.name}</button>
          <span className="mut">? It's already used{near.codes.length ? ` (${codesLabel(near.codes)})` : ""}.</span>
        </div>
      )}
    </div>
  );
}
