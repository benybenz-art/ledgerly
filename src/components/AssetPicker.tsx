// Search-first asset picker, used by reminders (one asset) and insurance (several).
// Opens with the cursor in the search box; ↑/↓ move, Enter picks, Esc clears the search or closes.
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../lib/store";
import type { Asset } from "../lib/types";
import { Icon } from "./Icon";
import { AssetIcon } from "./ui";
import { money } from "../lib/format";
import { valueOf } from "../lib/valuation";
import { searchAssets, subLine, coverLine, recentIds, rememberPick } from "../lib/picker";
import { compareCodes } from "../lib/codes";

type Tab = { kind: "all" } | { kind: "cat"; id: string } | { kind: "owner"; id: string };

export function AssetPicker({
  multiple, value, onChange, startCategory, excludeLiabilities, onlyLiabilities, showCover, excludePolicyId, onDone, autoFocus = true,
}: {
  multiple?: boolean; value: string[]; onChange: (ids: string[]) => void; startCategory?: string | null;
  excludeLiabilities?: boolean; onlyLiabilities?: boolean; showCover?: boolean; excludePolicyId?: string; onDone?: () => void; autoFocus?: boolean;
}) {
  const { data, asOf } = useApp();
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Tab>(startCategory ? { kind: "cat", id: startCategory } : { kind: "all" });
  const [tabTouched, setTabTouched] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Follow the policy kind / reminder kind until the user picks a tab themselves.
  useEffect(() => {
    if (!tabTouched) setTab(startCategory ? { kind: "cat", id: startCategory } : { kind: "all" });
  }, [startCategory, tabTouched]);
  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, [autoFocus]);

  const liab = (a: Asset) => !!data.categories.find((c) => c.id === a.category_id)?.is_liability;
  const pool = useMemo(
    () => data.assets.filter((a) =>
      (!excludeLiabilities || !liab(a)) && (!onlyLiabilities || liab(a)) &&
      (showClosed || a.status !== "closed" || value.includes(a.id))),
    [data, excludeLiabilities, onlyLiabilities, showClosed, value],
  );
  const inTab = (a: Asset) => tab.kind === "all" || (tab.kind === "cat" ? a.category_id === tab.id : (a.owner_id || "me") === tab.id);
  const cats = data.categories.filter((c) => !c.hidden && pool.some((a) => a.category_id === c.id));
  const owners = data.owners.length > 1 ? data.owners.filter((o) => pool.some((a) => (a.owner_id || "me") === o.id)) : [];

  // Sections: with a search, one ranked list; without, "Recent" then each category.
  const sections = useMemo(() => {
    let base = pool.filter(inTab);
    if (selectedOnly) base = base.filter((a) => value.includes(a.id));
    if (q.trim()) {
      const hits = searchAssets(data, base, q);
      if (hits.length || tab.kind === "all") return [{ title: null as string | null, items: hits }];
      // Nothing in this tab: look everywhere rather than show an empty list.
      const anywhere = searchAssets(data, pool.filter((a) => !selectedOnly || value.includes(a.id)), q);
      return [{ title: anywhere.length ? "Not in this tab · matches in all assets" : null, items: anywhere }];
    }
    const out: { title: string | null; items: Asset[] }[] = [];
    if (tab.kind === "all" && !selectedOnly) {
      const rec = recentIds().map((id) => base.find((a) => a.id === id)).filter((a): a is Asset => !!a).slice(0, 5);
      if (rec.length) out.push({ title: "Recent", items: rec });
    }
    for (const c of data.categories) {
      const items = base.filter((a) => a.category_id === c.id).sort((x, y) => compareCodes(x.code ?? x.name, y.code ?? y.name));
      if (items.length) out.push({ title: tab.kind === "cat" ? null : c.name, items });
    }
    return out;
  }, [pool, tab, q, selectedOnly, value, data]);
  const flat = sections.flatMap((s) => s.items);
  useEffect(() => setActive(0), [q, tab, selectedOnly]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (a: Asset) => {
    rememberPick(a.id);
    if (multiple) {
      onChange(value.includes(a.id) ? value.filter((x) => x !== a.id) : [...value, a.id]);
      setQ("");
      inputRef.current?.focus();
    } else {
      onChange([a.id]);
      onDone?.();
    }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(flat.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (flat[active]) pick(flat[active]); }
    else if (e.key === "Escape") {
      // Esc clears the search first, then closes the picker, before it closes the whole form.
      if (q) { e.preventDefault(); e.stopPropagation(); setQ(""); }
      else if (onDone) { e.preventDefault(); e.stopPropagation(); onDone(); }
    }
  };
  const setTabBy = (t: Tab) => { setTab(t); setTabTouched(true); inputRef.current?.focus(); };
  const same = (t: Tab) => t.kind === tab.kind && (t.kind === "all" || (t as any).id === (tab as any).id);

  let i = -1;
  return (
    <div className="picker" onKeyDown={onKey}>
      <label className="pill" style={{ display: "flex", gap: 8, alignItems: "center", padding: "8px 12px" }}>
        <Icon name="search" size={16} color="#9CA3AF" />
        <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, ID, bank, account no., location, owner…"
          style={{ border: "none", outline: "none", flex: 1, background: "transparent", fontSize: 14 }} aria-label="Search assets" />
        {q && <button type="button" onClick={() => { setQ(""); inputRef.current?.focus(); }} title="Clear"><Icon name="x" size={14} /></button>}
      </label>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "8px 0", alignItems: "center" }}>
        <button type="button" className={"filter sm" + (same({ kind: "all" }) ? " on" : "")} onClick={() => setTabBy({ kind: "all" })}>All</button>
        {cats.map((c) => (
          <button type="button" key={c.id} className={"filter sm" + (same({ kind: "cat", id: c.id }) ? " on" : "")} onClick={() => setTabBy({ kind: "cat", id: c.id })}>
            <span style={{ display: "inline-flex", gap: 5, alignItems: "center" }}><Icon name={c.icon} size={13} />{c.name}</span>
          </button>
        ))}
        {owners.length > 0 && <span style={{ width: 1, height: 18, background: "#E5E7EB", margin: "0 2px" }} />}
        {owners.map((o) => (
          <button type="button" key={o.id} className={"filter sm" + (same({ kind: "owner", id: o.id }) ? " on" : "")} onClick={() => setTabBy({ kind: "owner", id: o.id })}>
            <span style={{ display: "inline-flex", gap: 5, alignItems: "center" }}><Icon name="user" size={12} />{o.name}</span>
          </button>
        ))}
        <div style={{ flex: 1 }} />
        {multiple && <label className="mut" style={{ fontSize: 12.5, display: "flex", gap: 5, alignItems: "center", textTransform: "none", letterSpacing: 0, fontWeight: 500 }}><input type="checkbox" checked={selectedOnly} onChange={(e) => setSelectedOnly(e.target.checked)} /> Selected only</label>}
        <label className="mut" style={{ fontSize: 12.5, display: "flex", gap: 5, alignItems: "center", textTransform: "none", letterSpacing: 0, fontWeight: 500 }}><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show closed</label>
      </div>
      <div ref={listRef} className="picker-list" role="listbox" aria-multiselectable={!!multiple}>
        {sections.map((s, si) => (
          <div key={si}>
            {s.title && <div className="picker-head">{s.title}</div>}
            {s.items.map((a) => {
              i++;
              const idx = i;
              const on = value.includes(a.id);
              const v = valueOf(data, a, asOf);
              const cover = showCover ? coverLine(data, a.id, asOf, excludePolicyId) : null;
              return (
                <div key={s.title + a.id} data-i={idx} role="option" aria-selected={on}
                  className={"picker-row" + (idx === active ? " active" : "") + (on ? " on" : "")}
                  onMouseMove={() => idx !== active && setActive(idx)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(a)}>
                  {multiple && <span className={"tick" + (on ? " on" : "")}>{on && <Icon name="check" size={12} color="#fff" />}</span>}
                  <AssetIcon data={data} asset={a} size={28} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>{a.name}{a.status === "closed" && <span className="chip g" style={{ fontSize: 10.5, marginLeft: 6 }}>Closed</span>}</div>
                    <div className="mut ellipsis" style={{ fontSize: 12 }}>{subLine(data, a) || " "}</div>
                    {cover && <div className="ellipsis" style={{ fontSize: 11.5, color: "#4338CA" }}><Icon name="umbrella" size={11} /> {cover}</div>}
                  </div>
                  <div className="mut" style={{ fontSize: 12.5, whiteSpace: "nowrap" }}>{v.amount != null ? money(v.amount, a.currency) : ""}</div>
                </div>
              );
            })}
          </div>
        ))}
        {!flat.length && <div className="mut" style={{ padding: 14, fontSize: 13 }}>{q ? "No assets match. Try fewer letters, or the last digits of the account number." : selectedOnly ? "Nothing selected yet." : "No assets here."}</div>}
      </div>
      <div className="mut" style={{ fontSize: 11.5, marginTop: 6 }}>↑ ↓ to move · Enter to {multiple ? "tick" : "choose"} · Esc to {q ? "clear" : onDone ? "close" : "go back"}</div>
    </div>
  );
}

/** A chosen asset shown as a tag with an ×. */
export function AssetTag({ id, onRemove }: { id: string; onRemove?: () => void }) {
  const { data } = useApp();
  const a = data.assets.find((x) => x.id === id);
  if (!a) return null;
  return (
    <span className="tag">
      <AssetIcon data={data} asset={a} size={18} />
      <span className="ellipsis" style={{ maxWidth: 220 }}>{a.code ? <span className="mut">{a.code} · </span> : null}{a.name}</span>
      {onRemove && <button type="button" title={`Remove ${a.name}`} onClick={onRemove}><Icon name="x" size={12} /></button>}
    </span>
  );
}
