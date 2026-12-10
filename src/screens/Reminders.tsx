import { useMemo, useState } from "react";
import { useApp } from "../lib/store";
import { Icon } from "../components/Icon";
import { Modal, MoneyInput, parseMoney, toTyping, Empty } from "../components/ui";
import { money, fmtDate, today } from "../lib/format";
import { saveBatch, reminderSave, saveSetting } from "../lib/repo";
import { backend, friendlyError } from "../lib/db";
import { CURRENCIES } from "../lib/currencies";
import type { Reminder, Repeat } from "../lib/types";
import { AssetPicker, AssetTag } from "../components/AssetPicker";
import { startCategory } from "../lib/picker";
import {
  allUpcoming, REMINDER_KINDS, REPEAT_LABEL, kindIcon, kindLabel, markDoneStmts, snoozeStmt, addMonths, nextDue,
  paymentsForMonth, paymentsEmail, mailtoLink, monthName, blankReminder, type Upcoming,
} from "../lib/reminders";

export default function Reminders() {
  const { data, go } = useApp();
  const [edit, setEdit] = useState<Reminder | null>(null);
  const [done, setDone] = useState<Reminder | null>(null);
  const [emailing, setEmailing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const t = today();
  const items = useMemo(() => allUpcoming(data, t), [data, t]);
  const overdue = items.filter((u) => u.days < 0);
  const soon = items.filter((u) => u.days >= 0 && u.days <= Math.max(u.lead, 30));
  const later = items.filter((u) => u.days > Math.max(u.lead, 30));
  const doneRecently = data.reminderLog.slice(0, 8);
  const forAssistant = data.reminders.filter((r) => r.for_assistant && r.status === "open").length;

  const group = (title: string, list: Upcoming[], tone?: string) =>
    list.length > 0 && (
      <div className="card" style={{ padding: 0 }}>
        <div style={{ padding: "14px 18px 6px", display: "flex", alignItems: "center", gap: 8 }}><h3 style={{ color: tone }}>{title}</h3><span className="mut" style={{ fontSize: 13 }}>{list.length}</span></div>
        {list.map((u) => <Row key={u.key} u={u} onEdit={setEdit} onDone={setDone} />)}
      </div>
    );

  return (
    <>
      <div className="top">
        <div><h1>Reminders</h1><div className="sub">Taxes, payments, renewals and maturities in one place.</div></div>
        <div className="sp" />
        <button className="pill" onClick={() => setEmailing(true)}><Icon name="mail" size={15} /> Payments email{forAssistant ? ` · ${forAssistant}` : ""}</button>
        <button className="btn" onClick={() => setEdit(blankReminder({ due_date: t, currency: data.settings.base_currency }))}><Icon name="plus" size={16} color="#fff" /> Add reminder</button>
      </div>

      {!items.length && (
        <div className="card"><Empty icon="bell" title="Nothing coming up">
          <div style={{ maxWidth: 460, lineHeight: 1.6 }}>Add reminders for property tax, loan payments or documents that expire. Insurance renewals and time deposit maturity dates appear here automatically once you enter them.</div>
          <button className="btn" onClick={() => setEdit(blankReminder({ due_date: t, currency: data.settings.base_currency }))}><Icon name="plus" size={16} color="#fff" /> Add reminder</button>
        </Empty></div>
      )}
      {group("Overdue", overdue, "#B91C1C")}
      {group("Coming up", soon)}
      {later.length > 0 && (showAll ? group("Later", later) : (
        <button className="pill" style={{ alignSelf: "flex-start" }} onClick={() => setShowAll(true)}>Show {later.length} later reminder{later.length > 1 ? "s" : ""}</button>
      ))}
      {doneRecently.length > 0 && (
        <div className="card">
          <h3 style={{ marginBottom: 6 }}>Recently done</h3>
          {doneRecently.map((l) => {
            const r = data.reminders.find((x) => x.id === l.reminder_id);
            return (
              <div key={l.id} style={{ display: "flex", gap: 10, padding: "8px 0", borderTop: "1px solid #F1F2F4", fontSize: 13.5, alignItems: "center" }}>
                <Icon name="check" size={15} color="#059669" />
                <span style={{ flex: 1 }}>{r?.title ?? "Reminder"}{l.note ? <span className="mut"> · {l.note}</span> : null}</span>
                {l.amount != null && <span>{money(l.amount, r?.currency || data.settings.base_currency)}</span>}
                <span className="mut" style={{ width: 150, textAlign: "right" }}>due {fmtDate(l.due_date, false)} · done {fmtDate(l.done_on, false)}</span>
              </div>
            );
          })}
        </div>
      )}
      <div className="mut" style={{ fontSize: 12.5 }}>Ledgerly shows reminders while it's open: here, on Overview and on each asset. <button className="btn ghost" style={{ fontSize: 12.5, padding: 0 }} onClick={() => go({ name: "insurance" })}>Insurance policies →</button></div>

      {edit && <ReminderForm r={edit} onClose={() => setEdit(null)} />}
      {done && <DoneDialog r={done} onClose={() => setDone(null)} />}
      {emailing && <PaymentsEmail onClose={() => setEmailing(false)} />}
    </>
  );
}

export function Row({ u, onEdit, onDone, compact }: { u: Upcoming; onEdit: (r: Reminder) => void; onDone: (r: Reminder) => void; compact?: boolean }) {
  const { data, go, reload, toast } = useApp();
  const when = u.days < 0 ? `${-u.days} day${u.days === -1 ? "" : "s"} overdue` : u.days === 0 ? "Today" : u.days === 1 ? "Tomorrow" : `in ${u.days} days`;
  const tone = u.days < 0 ? "dn" : u.days <= 7 ? "warn" : "g";
  const open = () => (u.policy ? go({ name: "insurance", id: u.policy.id }) : u.reminder ? onEdit(u.reminder) : u.asset ? go({ name: "asset", id: u.asset.id }) : null);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, padding: compact ? "9px 0" : "10px 18px", borderTop: "1px solid #F1F2F4" }}>
      <div className="ico" style={{ width: 32, height: 32, borderRadius: 9, background: "#F3F4F6", color: "#374151" }}><Icon name={kindIcon(u.kind)} size={16} /></div>
      <div style={{ flex: 1, minWidth: 0, cursor: "pointer" }} onClick={open}>
        <div className="ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>{u.title}</div>
        <div className="mut ellipsis" style={{ fontSize: 12 }}>
          {[kindLabel(u.kind), u.asset && u.source === "reminder" ? u.asset.name : null, u.reminder && u.reminder.repeat !== "none" ? REPEAT_LABEL[u.reminder.repeat] : null, u.reminder?.for_assistant ? "in assistant email" : null].filter(Boolean).join(" · ")}
        </div>
      </div>
      {u.amount != null && <span style={{ fontWeight: 600, fontSize: 13.5 }}>{money(u.amount, u.currency || data.settings.base_currency)}</span>}
      <div style={{ width: compact ? 112 : 150, textAlign: "right" }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{fmtDate(u.date, !compact)}</div>
        <span className={"chip " + tone} style={{ fontSize: 11, padding: "2px 7px" }}>{when}</span>
      </div>
      {compact && u.reminder && <button className="iconbtn" style={{ width: 30, height: 30 }} title="Mark done" onClick={() => onDone(u.reminder!)}><Icon name="check" size={14} /></button>}
      {!compact && (
        <div style={{ display: "flex", gap: 4, width: 190, justifyContent: "flex-end" }}>
          {u.reminder ? (
            <>
              <button className="btn ghost" style={{ fontSize: 12.5 }} title="Push it back a week" onClick={async () => { await saveBatch([snoozeStmt(u.reminder!, addDays(u.date < today() ? today() : u.date, 7))]); await reload(); toast("Snoozed for a week"); }}>Snooze</button>
              <button className="pill" style={{ padding: "5px 10px", fontSize: 12.5 }} onClick={() => onDone(u.reminder!)}><Icon name="check" size={14} /> Done</button>
            </>
          ) : (
            <button className="pill" style={{ padding: "5px 10px", fontSize: 12.5 }} onClick={open}>{u.policy ? "Open policy" : "Update date"}</button>
          )}
        </div>
      )}
    </div>
  );
}

function addDays(iso: string, n: number) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function ReminderForm({ r: init, onClose }: { r: Reminder; onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const [r, setR] = useState<Reminder>(init);
  const [amount, setAmount] = useState(toTyping(init.amount));
  const [err, setErr] = useState("");
  const [picking, setPicking] = useState(false);
  const exists = data.reminders.some((x) => x.id === r.id);
  const asset = r.asset_id ? data.assets.find((a) => a.id === r.asset_id) : null;
  const currency = r.currency || asset?.currency || data.settings.base_currency;
  const save = async () => {
    if (!r.title.trim()) return setErr("Give it a short name, e.g. “Property tax, Lot 2”.");
    if (!r.due_date) return setErr("Pick the due date.");
    await saveBatch([reminderSave({ ...r, title: r.title.trim(), amount: parseMoney(amount), currency })]);
    await reload();
    toast(exists ? "Reminder saved" : "Reminder added");
    onClose();
  };
  return (
    <Modal title={exists ? "Edit reminder" : "Add a reminder"} onClose={onClose} wide>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {REMINDER_KINDS.filter((k) => k.id !== "renewal").map((k) => (
          <button key={k.id} className={"filter" + (r.kind === k.id ? " on" : "")} onClick={() => setR({ ...r, kind: k.id, repeat: r.repeat === "none" && (k.id === "tax") ? "yearly" : r.repeat === "none" && k.id === "loan" ? "monthly" : r.repeat })}>
            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Icon name={k.icon} size={14} />{k.label}</span>
          </button>
        ))}
      </div>
      <div className="form-grid">
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>What is it?</label><input className="input" autoFocus value={r.title} placeholder="e.g. Real property tax, Lot 2" onChange={(e) => setR({ ...r, title: e.target.value })} /></div>
        <div className="field"><label>Due date</label><input className="input" type="date" value={r.due_date} onChange={(e) => setR({ ...r, due_date: e.target.value })} /></div>
        <div className="field"><label>Repeats</label>
          <select className="input" value={r.repeat} onChange={(e) => setR({ ...r, repeat: e.target.value as Repeat })}>
            {Object.entries(REPEAT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div className="field"><label>Amount (optional)</label><MoneyInput value={amount} onChange={setAmount} currency={currency} /></div>
        <div className="field"><label>Currency</label>
          <select className="input" value={currency} onChange={(e) => setR({ ...r, currency: e.target.value })}>
            {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
          </select>
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>For which asset (optional)</label>
          {!picking ? (
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              {r.asset_id && <AssetTag id={r.asset_id} onRemove={() => setR({ ...r, asset_id: null })} />}
              <button type="button" className="pill" onClick={() => setPicking(true)}><Icon name="search" size={14} /> {r.asset_id ? "Change" : "Choose an asset"}</button>
            </div>
          ) : (
            <AssetPicker value={r.asset_id ? [r.asset_id] : []} startCategory={startCategory(data, { reminderKind: r.kind })}
              onChange={(ids) => setR({ ...r, asset_id: ids[0] ?? null, currency: r.currency ?? data.assets.find((a) => a.id === ids[0])?.currency ?? null })}
              onDone={() => setPicking(false)} />
          )}
        </div>
        <div className="field"><label>Remind me</label>
          <select className="input" value={r.lead_days} onChange={(e) => setR({ ...r, lead_days: Number(e.target.value) })}>
            {[3, 7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} days before</option>)}
          </select>
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Notes (optional)</label><input className="input" value={r.notes ?? ""} placeholder="e.g. Pay at the municipal treasurer, bring last year's receipt" onChange={(e) => setR({ ...r, notes: e.target.value || null })} /></div>
      </div>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13.5 }}>
        <input type="checkbox" checked={!!r.for_assistant} onChange={(e) => setR({ ...r, for_assistant: e.target.checked ? 1 : 0 })} style={{ marginTop: 3 }} />
        <span>Include in my assistant's monthly payments email<br /><span className="mut" style={{ fontSize: 12.5 }}>Only the name, amount and due date are included. Nothing else from Ledgerly.</span></span>
      </label>
      {r.repeat !== "none" && r.due_date && <div className="mut" style={{ fontSize: 12.5 }}>After you mark it done, the next one is due {fmtDate(nextDue(r))}.</div>}
      {err && <div className="err">{err}</div>}
      <div className="modal-foot">
        {exists && <button className="btn ghost" style={{ color: "#DC2626", marginRight: "auto" }} onClick={async () => { await saveBatch([{ sql: "DELETE FROM reminders WHERE id=?", params: [r.id] }]); await reload(); toast("Reminder deleted"); onClose(); }}>Delete</button>}
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" onClick={save}>{exists ? "Save" : "Add reminder"}</button>
      </div>
    </Modal>
  );
}

export function DoneDialog({ r, onClose }: { r: Reminder; onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const [on, setOn] = useState(today());
  const [amount, setAmount] = useState(toTyping(r.amount));
  const [note, setNote] = useState("");
  const next = nextDue(r);
  return (
    <Modal title={`Mark “${r.title}” done`} onClose={onClose}>
      <div className="form-grid">
        <div className="field"><label>Done on</label><input className="input" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></div>
        <div className="field"><label>Amount paid (optional)</label><MoneyInput value={amount} onChange={setAmount} currency={r.currency || data.settings.base_currency} /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Note (optional)</label><input className="input" value={note} placeholder="e.g. OR no. 123456" onChange={(e) => setNote(e.target.value)} /></div>
      </div>
      <div className="mut" style={{ fontSize: 13 }}>{next ? `The next one will be due ${fmtDate(next)}.` : "This reminder will be closed."} Attach the receipt to the asset's Files if you have one.</div>
      <div className="modal-foot">
        <button className="pill" onClick={onClose}>Cancel</button>
        <button className="btn" onClick={async () => { await saveBatch(markDoneStmts(r, on, parseMoney(amount), note || null)); await reload(); toast(next ? `Done. Next due ${fmtDate(next, false)}` : "Done"); onClose(); }}>Mark done</button>
      </div>
    </Modal>
  );
}

function PaymentsEmail({ onClose }: { onClose: () => void }) {
  const { data, reload, toast } = useApp();
  const thisMonth = today().slice(0, 7) + "-01";
  const [month, setMonth] = useState(addMonths(thisMonth, 1));
  const [to, setTo] = useState(data.settings.assistant_email ?? "");
  const [name, setName] = useState(data.settings.assistant_name ?? "");
  const lines = paymentsForMonth(data, month);
  const { subject, body } = paymentsEmail(lines, month, name.trim() || null);
  const picked = data.reminders.filter((r) => r.for_assistant && r.status === "open");
  const remember = async () => {
    if ((to || null) !== (data.settings.assistant_email ?? null)) await saveSetting("assistant_email" as any, to.trim() || null);
    if ((name || null) !== (data.settings.assistant_name ?? null)) await saveSetting("assistant_name" as any, name.trim() || null);
    await reload();
  };
  return (
    <Modal title="Payments email for your assistant" icon={<Icon name="mail" size={20} />} onClose={onClose} wide>
      <div className="mut" style={{ fontSize: 13.5, lineHeight: 1.6 }}>
        Lists only the item, amount and due date of reminders you ticked “Include in my assistant's email” ({picked.length} now). Ledgerly doesn't send anything itself: it opens the email in your own mail app, or you copy it.
      </div>
      <div className="form-grid">
        <div className="field"><label>Month</label>
          <select className="input" value={month} onChange={(e) => setMonth(e.target.value)}>
            {[0, 1, 2, 3].map((n) => addMonths(thisMonth, n)).map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
          </select>
        </div>
        <div className="field"><label>Assistant's first name (optional)</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label>Assistant's email</label><input className="input" type="email" value={to} placeholder="name@example.com" onChange={(e) => setTo(e.target.value)} /></div>
      </div>
      <div style={{ border: "1px solid #E5E7EB", borderRadius: 10, padding: 14, background: "#FAFAFB", fontSize: 13.5 }}>
        <div style={{ fontWeight: 600, marginBottom: 8 }}>{subject}</div>
        <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0, lineHeight: 1.55 }}>{body}</pre>
      </div>
      {!picked.length && <div className="chip warn" style={{ alignSelf: "flex-start" }}><Icon name="alert" size={13} /> No reminders are marked for your assistant yet. Edit a reminder and tick the box.</div>}
      <div className="modal-foot">
        <button className="pill" onClick={async () => { await navigator.clipboard.writeText(`${subject}\n\n${body}`); await remember(); toast("Email text copied"); }}><Icon name="copy" size={15} /> Copy text</button>
        <button className="btn" onClick={async () => {
          try { await remember(); await (await backend()).openMail(mailtoLink(to.trim() || null, subject, body)); toast("Opened in your mail app. Check it, then press Send."); }
          catch (e) { toast("Couldn't open your mail app: " + friendlyError(e) + ". Use Copy text instead.", "error"); }
        }}><Icon name="mail" size={15} color="#fff" /> Open in mail app</button>
      </div>
    </Modal>
  );
}
