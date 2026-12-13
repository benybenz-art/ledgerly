// Settings → Categories: a calm list, and one page per category.
// Nothing is deleted by a single click: in-use items can only be hidden, merged or moved,
// and every delete names what goes and asks "Keep" or "Delete". Hidden items come back from "Show hidden".
import { useEffect, useState } from "react";
import { useApp } from "../lib/store";
import { Icon, ICON_NAMES } from "../components/Icon";
import { Modal } from "../components/ui";
import { MoreMenu, Confirm } from "../components/Menu";
import { saveBatch } from "../lib/repo";
import { friendlyError, type Stmt } from "../lib/db";
import { slug } from "../lib/schema";
import { uid } from "../lib/format";
import type { AssetType, Category, Data, DocRule, FieldDef } from "../lib/types";
import { rulesFor, ruleText, MONTHS } from "../lib/docs";

export const BUILT_IN = new Set(["financial", "property", "securities", "liabilities"]);

export const catUse = (data: Data, id: string) => data.assets.filter((a) => a.category_id === id).length;
export const typeUse = (data: Data, id: string) => data.assets.filter((a) => a.type_id === id).length;
/** How many assets have a value in this extra field. */
export const fieldUse = (data: Data, id: string) => Object.values(data.fieldValues).filter((fv) => (fv[id] ?? "").toString().trim() !== "").length;

type Ask = { title: string; body: React.ReactNode; label?: string; run: () => Promise<void> } | null;

function useRun() {
  const { reload, toast } = useApp();
  return async (stmts: Stmt[], msg: string) => {
    try { await saveBatch(stmts); await reload(); toast(msg); return true; } catch (e) { toast(friendlyError(e), "error"); return false; }
  };
}

export function Categories() {
  const { data } = useApp();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [creating, setCreating] = useState(false);
  const run = useRun();
  const visible = data.categories.filter((c) => !c.hidden);
  const hidden = data.categories.filter((c) => c.hidden);
  const open = openId ? data.categories.find((c) => c.id === openId) : null;
  if (open) return <CategoryPage c={open} onBack={() => setOpenId(null)} />;

  const Row = ({ c }: { c: Category }) => {
    const n = catUse(data, c.id);
    const nt = data.types.filter((t) => t.category_id === c.id && !t.hidden).length;
    const nf = data.fields.filter((f) => f.category_id === c.id && !f.hidden).length;
    return (
      <div className="setrow click" data-nav tabIndex={0} onClick={() => !c.hidden && setOpenId(c.id)} style={{ opacity: c.hidden ? 0.7 : 1 }}>
        <div className="ico" style={{ width: 34, height: 34, background: c.color + "14", color: c.color }}><Icon name={c.icon} size={17} /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600 }}>{c.name} {c.is_liability ? <span className="chip dn" style={{ fontSize: 10.5, padding: "2px 7px" }}>Liability</span> : null}</div>
          <div className="mut" style={{ fontSize: 12.5 }}>{n} asset{n === 1 ? "" : "s"} · {nt} type{nt === 1 ? "" : "s"} · {nf} extra field{nf === 1 ? "" : "s"}</div>
        </div>
        {c.hidden
          ? <button className="pill" onClick={(e) => { e.stopPropagation(); run([{ sql: "UPDATE categories SET hidden=0 WHERE id=?", params: [c.id] }], `${c.name} restored`); }}><Icon name="restore" size={14} /> Restore</button>
          : <Icon name="chev" size={16} color="#9CA3AF" />}
      </div>
    );
  };

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div className="mut" style={{ flex: 1 }}>Each category can have its own types, extra fields and suggested documents. Click one to change it.</div>
        <button className="btn" onClick={() => setCreating(true)}><Icon name="plus" size={16} color="#fff" /> New category</button>
      </div>
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        {visible.map((c) => <Row key={c.id} c={c} />)}
      </div>
      {hidden.length > 0 && (
        <>
          <button className="btn ghost" style={{ alignSelf: "flex-start", fontSize: 13 }} onClick={() => setShowHidden(!showHidden)}>{showHidden ? "Hide" : "Show"} hidden ({hidden.length})</button>
          {showHidden && <div className="card" style={{ padding: 0, overflow: "hidden" }}>{hidden.map((c) => <Row key={c.id} c={c} />)}</div>}
        </>
      )}
      {creating && <CategoryEditor cat={null} onClose={() => setCreating(false)} onSaved={(id) => setOpenId(id)} />}
    </>
  );
}

function CategoryPage({ c, onBack }: { c: Category; onBack: () => void }) {
  const { data } = useApp();
  const run = useRun();
  const [ask, setAsk] = useState<Ask>(null);
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [rename, setRename] = useState<{ title: string; value: string; save: (v: string) => Promise<void> } | null>(null);
  const [adding, setAdding] = useState<"type" | "field" | "doc" | null>(null);
  const [ruleFor, setRuleFor] = useState<string | null>(null);
  const [showHiddenTypes, setShowHiddenTypes] = useState(false);
  const [showHiddenFields, setShowHiddenFields] = useState(false);
  const [merging, setMerging] = useState<AssetType | null>(null);
  const n = catUse(data, c.id);
  const types = data.types.filter((t) => t.category_id === c.id);
  const fields = data.fields.filter((f) => f.category_id === c.id);
  const builtIn = BUILT_IN.has(c.id);

  // Esc goes back to the list (unless a dialog is open or you are typing).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".overlay") || document.querySelector(".menu")) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
      e.preventDefault();
      onBack();
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onBack]);

  const catMenu = [
    { label: "Edit name, icon and labels", onClick: () => setEditing(true) },
    { label: "Hide category", onClick: () => setAsk({
      title: `Hide “${c.name}”?`, label: "Hide",
      body: <>It won't be offered when you add an asset. {n ? `Its ${n} asset${n === 1 ? "" : "s"} stay where they are and still count in your totals.` : ""} You can restore it from “Show hidden”.</>,
      run: async () => { if (await run([{ sql: "UPDATE categories SET hidden=1 WHERE id=?", params: [c.id] }], `${c.name} hidden`)) onBack(); },
    }) },
    ...(n ? [{ label: `Move its ${n} asset${n === 1 ? "" : "s"} to another category…`, onClick: () => setMoving(true) }] : []),
    ...(builtIn ? [] : [{
      label: "Delete category", danger: true, disabled: n > 0, hint: n ? "Move its assets to another category first" : undefined,
      onClick: () => setAsk({
        title: `Delete “${c.name}”?`,
        body: <>This removes the category “{c.name}” with its {types.length} type{types.length === 1 ? "" : "s"} and {fields.length} extra field{fields.length === 1 ? "" : "s"}. No assets are in it.</>,
        run: async () => { if (await run([{ sql: "DELETE FROM categories WHERE id=?", params: [c.id] }], `${c.name} deleted`)) onBack(); },
      }),
    }]),
  ];

  const typeRow = (t: AssetType) => {
    const used = typeUse(data, t.id);
    return (
      <div key={t.id} className="setrow" style={{ opacity: t.hidden ? 0.7 : 1 }}>
        <Icon name={t.icon} size={16} color="#6B7280" />
        <div style={{ flex: 1 }}>{t.name}</div>
        <span className="mut" style={{ fontSize: 12.5 }}>{used ? `${used} asset${used === 1 ? "" : "s"}` : "not used"}</span>
        {t.hidden ? <button className="pill" onClick={() => run([{ sql: "UPDATE asset_types SET hidden=0 WHERE id=?", params: [t.id] }], `${t.name} restored`)}><Icon name="restore" size={13} /> Restore</button> : (
          <MoreMenu items={[
            { label: "Rename", onClick: () => setRename({ title: "Rename type", value: t.name, save: async (v) => { await run([{ sql: "UPDATE asset_types SET name=? WHERE id=?", params: [v, t.id] }], "Type renamed"); } }) },
            { label: "Hide", onClick: () => run([{ sql: "UPDATE asset_types SET hidden=1 WHERE id=?", params: [t.id] }], `${t.name} hidden. Its assets keep it.`) },
            used
              ? { label: "Merge into another type…", onClick: () => setMerging(t) }
              : { label: "Delete", danger: true, onClick: () => setAsk({ title: `Delete the type “${t.name}”?`, body: <>No assets use “{t.name}”, so nothing else changes.</>, run: async () => { await run([{ sql: "DELETE FROM asset_types WHERE id=?", params: [t.id] }], `${t.name} deleted`); } }) },
          ]} />
        )}
      </div>
    );
  };

  const fieldRow = (f: FieldDef) => {
    const used = fieldUse(data, f.id);
    return (
      <div key={f.id} className="setrow" style={{ opacity: f.hidden ? 0.7 : 1 }}>
        <div style={{ flex: 1 }}>{f.label} <span className="mut" style={{ fontSize: 12.5 }}>· {f.kind}</span></div>
        <span className="mut" style={{ fontSize: 12.5 }}>{used ? `${used} asset${used === 1 ? " has" : "s have"} a value` : "no values"}</span>
        {f.hidden ? <button className="pill" onClick={() => run([{ sql: "UPDATE field_defs SET hidden=0 WHERE id=?", params: [f.id] }], `${f.label} restored`)}><Icon name="restore" size={13} /> Restore</button> : (
          <MoreMenu items={[
            { label: "Rename", onClick: () => setRename({ title: "Rename field", value: f.label, save: async (v) => { await run([{ sql: "UPDATE field_defs SET label=? WHERE id=?", params: [v, f.id] }], "Field renamed"); } }) },
            { label: "Hide (keeps the values)", onClick: () => run([{ sql: "UPDATE field_defs SET hidden=1 WHERE id=?", params: [f.id] }], `${f.label} hidden. Its values are kept.`) },
            { label: "Delete permanently…", danger: true, onClick: () => setAsk({
              title: `Delete the field “${f.label}”?`,
              body: used
                ? <><b>{used} asset{used === 1 ? "" : "s"}</b> will lose {used === 1 ? "its" : "their"} “{f.label}” value. Hiding the field instead keeps the values.</>
                : <>No asset has a value in “{f.label}”, so nothing else is lost.</>,
              run: async () => {
                if (!used) { await run([{ sql: "DELETE FROM field_defs WHERE id=?", params: [f.id] }], `${f.label} deleted`); return; }
                // Second confirmation when values would be lost.
                setAsk({
                  title: `Really delete ${used} value${used === 1 ? "" : "s"}?`, label: `Delete ${used} value${used === 1 ? "" : "s"}`,
                  body: <>The “{f.label}” values on {used} asset{used === 1 ? "" : "s"} can't be brought back after this (except from a backup).</>,
                  run: async () => { await run([{ sql: "DELETE FROM field_values WHERE field_id=?", params: [f.id] }, { sql: "DELETE FROM field_defs WHERE id=?", params: [f.id] }], `${f.label} deleted`); },
                });
                return "keep-open" as any;
              },
            }) },
          ]} />
        )}
      </div>
    );
  };

  const rules = rulesFor(c, data);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const docs = [...c.doc_kinds, ...rules.map((r) => r.kind).filter((k) => !c.doc_kinds.some((d) => same(d, k)))];
  const ruleOf = (d: string) => rules.find((r) => same(r.kind, d));
  const docsStmt = (list: string[]): Stmt => ({ sql: "UPDATE categories SET doc_kinds=? WHERE id=?", params: [JSON.stringify(list), c.id] });
  const rulesStmt = (list: DocRule[]): Stmt => ({ sql: "UPDATE categories SET doc_rules=? WHERE id=?", params: [JSON.stringify(list), c.id] });
  const saveDocs = (list: string[], msg: string) => run([docsStmt(list)], msg);
  const hiddenTypes = types.filter((t) => t.hidden), hiddenFields = fields.filter((f) => f.hidden);

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button className="iconbtn" onClick={onBack} aria-label="Back to categories" title="Back (Esc)"><Icon name="back" size={18} /></button>
        <div className="ico" style={{ background: c.color + "14", color: c.color }}><Icon name={c.icon} /></div>
        <div style={{ flex: 1 }}>
          <h2 style={{ fontSize: 20 }}>{c.name} {c.is_liability ? <span className="chip dn" style={{ fontSize: 11 }}>Liability</span> : null}</h2>
          <div className="mut" style={{ fontSize: 12.5 }}>{n} asset{n === 1 ? "" : "s"} · {c.institution_label} · {c.account_label}{builtIn ? " · built-in (can be renamed or hidden)" : ""}</div>
        </div>
        <MoreMenu label="Category actions" items={catMenu} />
      </div>

      <div className="card" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", padding: "12px 16px" }}>
        <span style={{ fontWeight: 600 }}>Ask for a fresh value after</span>
        <select className="input" style={{ width: 170 }} value={c.stale_months ?? 0}
          onChange={(e) => { const v = Number(e.target.value); run([{ sql: "UPDATE categories SET stale_months=? WHERE id=?", params: [v || null, c.id] }], v ? `${c.name}: fresh value after ${v === 12 ? "a year" : v + (v === 1 ? " month" : " months")}` : `${c.name}: uses the general setting`); }}>
          <option value={0}>General setting ({data.settings.stale_days || 60} days)</option>
          {[1, 2, 3, 6, 12, 24].map((m) => <option key={m} value={m}>{m === 12 ? "1 year" : m === 24 ? "2 years" : m === 1 ? "1 month" : `${m} months`}</option>)}
        </select>
        <span className="mut" style={{ fontSize: 12.5 }}>without a new value. Time deposits wait until maturity. Single assets can be snoozed or set to yearly on their own page.</span>
      </div>

      <Section title="Types" add="Add type" onAdd={() => setAdding("type")}>
        {types.filter((t) => !t.hidden).map(typeRow)}
        {!types.some((t) => !t.hidden) && <div className="setrow mut">No types yet.</div>}
        {hiddenTypes.length > 0 && <ShowHidden n={hiddenTypes.length} on={showHiddenTypes} toggle={() => setShowHiddenTypes(!showHiddenTypes)} />}
        {showHiddenTypes && hiddenTypes.map(typeRow)}
      </Section>

      <Section title="Extra fields" add="Add field" onAdd={() => setAdding("field")}>
        {fields.filter((f) => !f.hidden).map(fieldRow)}
        {!fields.some((f) => !f.hidden) && <div className="setrow mut">No extra fields yet. Add things like Plate number or Maturity date.</div>}
        {hiddenFields.length > 0 && <ShowHidden n={hiddenFields.length} on={showHiddenFields} toggle={() => setShowHiddenFields(!showHiddenFields)} />}
        {showHiddenFields && hiddenFields.map(fieldRow)}
      </Section>

      <Section title="Documents" add="Add document kind" onAdd={() => setAdding("doc")}>
        <div className="setrow mut" style={{ fontSize: 12.5 }}>Mark what each asset should have. Anything “needed” shows as missing on the asset until a file with that label is added.</div>
        {docs.map((d, i) => {
          const r = ruleOf(d);
          return (
            <div key={d + i} className="setrow">
              <Icon name="file" size={15} color="#6B7280" />
              <div style={{ flex: 1 }}>{d}</div>
              <button className={"filter sm" + (r ? " rule-on" : "")} onClick={() => setRuleFor(d)} title="Choose if this is needed">{ruleText(r, data)}</button>
              <MoreMenu items={[
                { label: "Needed or optional…", onClick: () => setRuleFor(d) },
                { label: "Rename", onClick: () => setRename({ title: "Rename document kind", value: d, save: async (v) => { await run([docsStmt(docs.map((x, j) => (j === i ? v : x))), rulesStmt(rules.map((x) => (same(x.kind, d) ? { ...x, kind: v } : x)))], "Renamed"); } }) },
                { label: "Remove from the list", danger: true, onClick: () => setAsk({ title: `Remove “${d}”?`, label: "Remove", body: <>Files already labelled “{d}” keep their label. It just won't be suggested for new files{r ? ", and it is no longer needed" : ""}.</>, run: async () => { await run([docsStmt(docs.filter((_, j) => j !== i)), ...(r ? [rulesStmt(rules.filter((x) => !same(x.kind, d)))] : [])], `${d} removed`); } }) },
              ]} />
            </div>
          );
        })}
        {!docs.length && <div className="setrow mut">No documents listed.</div>}
      </Section>

      {ask && <AskDialog ask={ask} onClose={() => setAsk(null)} setAsk={setAsk} />}
      {rename && <TextDialog title={rename.title} initial={rename.value} button="Save" onClose={() => setRename(null)} onSave={async (v) => { await rename.save(v); setRename(null); }} />}
      {adding === "type" && <TextDialog title={`Add a type to ${c.name}`} placeholder="e.g. Motorcycle" button="Add type" onClose={() => setAdding(null)}
        onSave={async (v) => { await run([{ sql: "INSERT INTO asset_types (id, category_id, name, icon, sort) VALUES (?,?,?,?,?)", params: ["t-" + slug(v) + "-" + uid().slice(0, 4), c.id, v, c.icon, 60] }], "Type added"); setAdding(null); }} />}
      {adding === "field" && <TextDialog title={`Add a field to ${c.name}`} placeholder="e.g. Plate number" button="Add field" kinds onClose={() => setAdding(null)}
        onSave={async (v, kind) => { await run([{ sql: "INSERT INTO field_defs (id, category_id, label, kind, sort) VALUES (?,?,?,?,?)", params: ["f-" + slug(v) + "-" + uid().slice(0, 4), c.id, v, kind ?? "text", 60] }], "Field added"); setAdding(null); }} />}
      {adding === "doc" && <TextDialog title="Add a suggested document" placeholder="e.g. OR/CR" button="Add" onClose={() => setAdding(null)}
        onSave={async (v) => { await saveDocs([...docs, v], "Added"); setAdding(null); }} />}
      {ruleFor && <RuleDialog kind={ruleFor} rule={ruleOf(ruleFor)} types={types.filter((t) => !t.hidden)} onClose={() => setRuleFor(null)}
        onSave={async (r) => { await run([rulesStmt([...rules.filter((x) => !same(x.kind, ruleFor)), ...(r ? [r] : [])]), ...(docs.some((d) => same(d, ruleFor)) && !c.doc_kinds.some((d) => same(d, ruleFor)) ? [docsStmt([...c.doc_kinds, ruleFor])] : [])], r ? `${ruleFor}: ${ruleText(r, data).toLowerCase()}` : `${ruleFor}: optional`); setRuleFor(null); }} />}
      {editing && <CategoryEditor cat={c} onClose={() => setEditing(false)} />}
      {moving && <MoveAssets c={c} onClose={() => setMoving(false)} />}
      {merging && <MergeType t={merging} onClose={() => setMerging(null)} />}
    </>
  );
}

function Section({ title, add, onAdd, children }: { title: string; add: string; onAdd: () => void; children: React.ReactNode }) {
  return (
    <div className="card" style={{ padding: 0, overflow: "visible" }}>
      <div style={{ display: "flex", alignItems: "center", padding: "14px 16px 8px" }}>
        <h3 style={{ flex: 1 }}>{title}</h3>
        <button className="pill" onClick={onAdd}><Icon name="plus" size={14} /> {add}</button>
      </div>
      <div>{children}</div>
    </div>
  );
}

function ShowHidden({ n, on, toggle }: { n: number; on: boolean; toggle: () => void }) {
  return <div className="setrow"><button className="btn ghost" style={{ fontSize: 12.5, padding: 0 }} onClick={toggle}>{on ? "Hide" : "Show"} hidden ({n})</button></div>;
}

function AskDialog({ ask, onClose, setAsk }: { ask: NonNullable<Ask>; onClose: () => void; setAsk: (a: Ask) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Confirm title={ask.title} onKeep={onClose} deleteLabel={ask.label} busy={busy} onDelete={async () => {
      setBusy(true);
      const r: any = await ask.run();
      setBusy(false);
      if (r !== "keep-open") setAsk(null);
    }}>{ask.body}</Confirm>
  );
}

function TextDialog({ title, initial = "", placeholder, button, kinds, onClose, onSave }: {
  title: string; initial?: string; placeholder?: string; button: string; kinds?: boolean; onClose: () => void; onSave: (v: string, kind?: string) => Promise<void>;
}) {
  const [v, setV] = useState(initial);
  const [kind, setKind] = useState("text");
  const ok = v.trim() && v.trim() !== initial;
  const go = () => ok && onSave(v.trim(), kinds ? kind : undefined);
  return (
    <Modal title={title} onClose={onClose}>
      <div style={{ display: "flex", gap: 8 }}>
        <input className="input" autoFocus value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} />
        {kinds && <select className="input" style={{ width: 120 }} value={kind} onChange={(e) => setKind(e.target.value)}><option value="text">Text</option><option value="number">Number</option><option value="date">Date</option></select>}
      </div>
      <div className="modal-foot"><button className="pill" onClick={onClose}>Cancel</button><button className="btn" disabled={!ok} onClick={go}>{button}</button></div>
    </Modal>
  );
}

function MergeType({ t, onClose }: { t: AssetType; onClose: () => void }) {
  const { data } = useApp();
  const run = useRun();
  const others = data.types.filter((x) => x.category_id === t.category_id && x.id !== t.id && !x.hidden);
  const [to, setTo] = useState(others[0]?.id ?? "");
  const n = typeUse(data, t.id);
  const target = others.find((x) => x.id === to);
  return (
    <Modal title={`Merge “${t.name}” into another type`} onClose={onClose}>
      {others.length ? (
        <>
          <div className="field"><label>Move its {n} asset{n === 1 ? "" : "s"} to</label>
            <select className="input" value={to} onChange={(e) => setTo(e.target.value)}>{others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          </div>
          <div className="mut" style={{ fontSize: 13 }}>Then “{t.name}” is removed. The assets keep everything else.</div>
        </>
      ) : <div>There is no other type in this category yet. Add one first, or hide “{t.name}”.</div>}
      <div className="modal-foot">
        <button className="pill" onClick={onClose}>Keep</button>
        <button className="btn" disabled={!target} onClick={async () => {
          if (await run([{ sql: "UPDATE assets SET type_id=? WHERE type_id=?", params: [to, t.id] }, { sql: "DELETE FROM asset_types WHERE id=?", params: [t.id] }], `${n} asset${n === 1 ? "" : "s"} moved to ${target!.name}`)) onClose();
        }}>Merge into {target?.name ?? "…"}</button>
      </div>
    </Modal>
  );
}

function MoveAssets({ c, onClose }: { c: Category; onClose: () => void }) {
  const { data } = useApp();
  const run = useRun();
  const others = data.categories.filter((x) => x.id !== c.id && !x.hidden);
  const [to, setTo] = useState(others[0]?.id ?? "");
  const n = catUse(data, c.id);
  const target = others.find((x) => x.id === to);
  return (
    <Modal title={`Move the assets in “${c.name}”`} onClose={onClose}>
      <div className="field"><label>Move all {n} asset{n === 1 ? "" : "s"} to</label>
        <select className="input" value={to} onChange={(e) => setTo(e.target.value)}>{others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      </div>
      <div className="mut" style={{ fontSize: 13, lineHeight: 1.6 }}>Their values, files, reminders and insurance stay with them. Their type is cleared (pick a new one in the new category), and the “{c.name}” extra field values stay in the old category's fields.</div>
      <div className="modal-foot">
        <button className="pill" onClick={onClose}>Keep</button>
        <button className="btn" disabled={!target} onClick={async () => {
          if (await run([{ sql: "UPDATE assets SET category_id=?, type_id=NULL WHERE category_id=?", params: [to, c.id] }], `${n} asset${n === 1 ? "" : "s"} moved to ${target!.name}`)) onClose();
        }}>Move to {target?.name ?? "…"}</button>
      </div>
    </Modal>
  );
}

export function CategoryEditor({ cat, onClose, onSaved }: { cat: Category | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const run = useRun();
  const [c, setC] = useState<Category>(cat ?? { id: "", name: "", icon: "gem", color: "#7C3AED", sort: 5, is_liability: 0, institution_label: "Institution", account_label: "Reference number", doc_kinds: ["Receipt", "Photo", "Other"] });
  const save = async () => {
    if (!c.name.trim()) return;
    const id = cat?.id ?? "c-" + slug(c.name) + "-" + uid().slice(0, 4);
    const ok = await run([{
      sql: `INSERT INTO categories (id,name,icon,color,sort,is_liability,institution_label,account_label,doc_kinds) VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name, icon=excluded.icon, color=excluded.color, is_liability=excluded.is_liability,
            institution_label=excluded.institution_label, account_label=excluded.account_label`,
      params: [id, c.name.trim(), c.icon, c.color, c.sort, c.is_liability, c.institution_label, c.account_label, JSON.stringify(c.doc_kinds)],
    }], cat ? "Category saved" : "Category added");
    if (ok) { onClose(); if (!cat) onSaved?.(id); }
  };
  const COLORS = ["#2563EB", "#4338CA", "#059669", "#7C3AED", "#DB2777", "#EA580C", "#CA8A04", "#0891B2", "#DC2626", "#475569"];
  return (
    <Modal title={cat ? `Edit ${cat.name}` : "New category"} onClose={onClose}>
      <div className="form-grid">
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Name</label><input className="input" autoFocus value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} placeholder="e.g. Vehicles" /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Icon</label><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{ICON_NAMES.map((i) => <button key={i} className="iconbtn" style={c.icon === i ? { borderColor: c.color, color: c.color, background: c.color + "14" } : {}} onClick={() => setC({ ...c, icon: i })}><Icon name={i} /></button>)}</div></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Colour</label><div style={{ display: "flex", gap: 8 }}>{COLORS.map((k) => <button key={k} onClick={() => setC({ ...c, color: k })} style={{ width: 28, height: 28, borderRadius: 8, background: k, outline: c.color === k ? "3px solid #111827" : "none", outlineOffset: 2 }} />)}</div></div>
        <div className="field"><label>Label for "institution"</label><input className="input" value={c.institution_label} onChange={(e) => setC({ ...c, institution_label: e.target.value })} /></div>
        <div className="field"><label>Label for "account number"</label><input className="input" value={c.account_label} onChange={(e) => setC({ ...c, account_label: e.target.value })} /></div>
        <label style={{ gridColumn: "1 / -1", display: "flex", gap: 8, alignItems: "center", fontSize: 13.5 }}><input type="checkbox" checked={!!c.is_liability} onChange={(e) => setC({ ...c, is_liability: e.target.checked ? 1 : 0 })} /> This is money I owe (subtract from net worth)</label>
      </div>
      <div className="modal-foot">
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" onClick={save} disabled={!c.name.trim()}>{cat ? "Save" : "Create category"}</button>
      </div>
    </Modal>
  );
}

/** Needed or optional, once or every year, and for which types. */
function RuleDialog({ kind, rule, types, onClose, onSave }: { kind: string; rule?: DocRule; types: AssetType[]; onClose: () => void; onSave: (r: DocRule | null) => Promise<void> }) {
  const [need, setNeed] = useState<"no" | "once" | "yearly">(rule?.need ?? "no");
  const [month, setMonth] = useState(rule?.month ?? 1);
  const [only, setOnly] = useState<string[]>(rule?.types ?? []);
  const [busy, setBusy] = useState(false);
  const opt = (v: typeof need, label: string, hint: string) => (
    <label className="radio-row"><input type="radio" checked={need === v} onChange={() => setNeed(v)} /><span><b>{label}</b><br /><span className="mut" style={{ fontSize: 12.5 }}>{hint}</span></span></label>
  );
  return (
    <Modal title={kind} onClose={onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {opt("no", "Optional", "Suggested when adding a file, never shown as missing.")}
        {opt("once", "Needed", "Shown as missing until one file with this label is added.")}
        {opt("yearly", "Needed every year", "For receipts and renewals: one file for each year.")}
      </div>
      {need === "yearly" && (
        <div className="field"><label>Show as missing after</label>
          <select className="input" value={month} onChange={(e) => setMonth(Number(e.target.value))} style={{ maxWidth: 220 }}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>
          <div className="mut" style={{ fontSize: 12 }}>The month it's usually paid. Uses the file's document date, or the day it was added.</div>
        </div>
      )}
      {need !== "no" && types.length > 0 && (
        <div className="field"><label>For which types?</label>
          <label className="radio-row"><input type="radio" checked={!only.length} onChange={() => setOnly([])} /> All types</label>
          <label className="radio-row"><input type="radio" checked={only.length > 0} onChange={() => setOnly(only.length ? only : [types[0].id])} /> Only these:</label>
          {only.length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingLeft: 24 }}>
            {types.map((t) => <button key={t.id} className={"filter sm" + (only.includes(t.id) ? " on" : "")} onClick={() => setOnly(only.includes(t.id) ? (only.length > 1 ? only.filter((x) => x !== t.id) : only) : [...only, t.id])}>{t.name}</button>)}
          </div>}
        </div>
      )}
      <div className="modal-foot">
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy} onClick={async () => { setBusy(true); await onSave(need === "no" ? null : { kind, need, types: only, ...(need === "yearly" ? { month } : {}) }); setBusy(false); }}>Save</button>
      </div>
    </Modal>
  );
}
