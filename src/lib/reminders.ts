// Reminders: the ones you add, plus dates Ledgerly already knows about
// (insurance policy end dates, maturity / expiry dates on assets).
import type { Asset, Data, Policy, Reminder, Repeat } from "./types";
import { symbolOf } from "./currencies";
import { uid } from "./format";
import type { Stmt } from "./db";
import { reminderSave } from "./repo";

export const REPEAT_LABEL: Record<Repeat, string> = {
  none: "Once", monthly: "Every month", quarterly: "Every 3 months", semiannual: "Every 6 months", yearly: "Every year",
};
const STEP: Record<Repeat, number> = { none: 0, monthly: 1, quarterly: 3, semiannual: 6, yearly: 12 };

export const REMINDER_KINDS: { id: string; label: string; icon: string }[] = [
  { id: "payment", label: "Payment / bill", icon: "card" },
  { id: "tax", label: "Property tax", icon: "house" },
  { id: "maturity", label: "Maturity", icon: "clock" },
  { id: "renewal", label: "Insurance renewal", icon: "shield" },
  { id: "document", label: "Document expiry", icon: "file" },
  { id: "loan", label: "Loan payment", icon: "card" },
  { id: "other", label: "Other", icon: "bell" },
];
export const kindLabel = (k: string) => REMINDER_KINDS.find((x) => x.id === k)?.label ?? "Other";
export const kindIcon = (k: string) => REMINDER_KINDS.find((x) => x.id === k)?.icon ?? "bell";

/** Add months to an ISO date, keeping the day where it can (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
export function nextDue(r: Pick<Reminder, "due_date" | "repeat">): string | null {
  const s = STEP[r.repeat];
  return s ? addMonths(r.due_date, s) : null;
}
export function daysUntil(from: string, to: string) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
}

export interface Upcoming {
  key: string;
  source: "reminder" | "policy" | "field";
  kind: string;
  title: string;
  date: string;
  days: number; // negative = overdue
  lead: number;
  amount: number | null;
  currency: string | null;
  asset: Asset | null;
  reminder?: Reminder;
  policy?: Policy;
}

const DATE_FIELD = /matur|expir|valid until|renew/i;

/** Everything with a date, open and still relevant, sorted with overdue first. */
export function allUpcoming(data: Data, today: string): Upcoming[] {
  const out: Upcoming[] = [];
  const assetById = (id: string | null) => (id ? data.assets.find((a) => a.id === id) ?? null : null);
  for (const r of data.reminders) {
    if (r.status !== "open") continue;
    out.push({ key: "r:" + r.id, source: "reminder", kind: r.kind, title: r.title, date: r.due_date, days: daysUntil(today, r.due_date), lead: r.lead_days,
      amount: r.amount, currency: r.currency, asset: assetById(r.asset_id), reminder: r });
  }
  for (const p of data.policies) {
    if (p.status !== "active" || !p.end_date) continue;
    const covered = p.asset_ids.map((id) => assetById(id)?.name).filter(Boolean).join(", ");
    out.push({ key: "p:" + p.id, source: "policy", kind: "renewal", title: `Renew ${p.insurer}${p.kind ? " " + p.kind.toLowerCase() : ""} policy${covered ? " · " + covered : ""}`,
      date: p.end_date, days: daysUntil(today, p.end_date), lead: p.remind_days, amount: p.premium_freq !== "single" ? p.premium : null, currency: p.currency,
      asset: assetById(p.asset_ids[0] ?? null), policy: p });
  }
  for (const a of data.assets) {
    if (a.status === "closed") continue;
    const fv = data.fieldValues[a.id] ?? {};
    for (const f of data.fields) {
      if (f.kind !== "date" || f.category_id !== a.category_id || !DATE_FIELD.test(f.label)) continue;
      const d = fv[f.id];
      if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      const days = daysUntil(today, d);
      if (days < -30) continue; // long past: the asset was probably rolled over
      out.push({ key: `f:${a.id}:${f.id}`, source: "field", kind: /expir|valid/i.test(f.label) ? "document" : "maturity",
        title: `${a.name}: ${f.label.toLowerCase()}`, date: d, days, lead: 30, amount: null, currency: null, asset: a });
    }
  }
  return out.sort((x, y) => x.date.localeCompare(y.date));
}

/** The ones to show now: overdue, or within their reminder window. */
export function dueSoon(data: Data, today: string) {
  return allUpcoming(data, today).filter((u) => u.days <= u.lead);
}

/** Mark a reminder done: log it, then move a repeating one to its next date or close a one-off. */
export function markDoneStmts(r: Reminder, doneOn: string, amount: number | null, note: string | null): Stmt[] {
  const log: Stmt = {
    sql: "INSERT INTO reminder_log (id, reminder_id, due_date, done_on, amount, note) VALUES (?,?,?,?,?,?)",
    params: [uid(), r.id, r.due_date, doneOn, amount, note],
  };
  const next = nextDue(r);
  return [log, reminderSave(next ? { ...r, due_date: next } : { ...r, status: "done", done_on: doneOn })];
}

export function snoozeStmt(r: Reminder, until: string): Stmt {
  return reminderSave({ ...r, due_date: until });
}

// ---------- the assistant's monthly "Payments due" email ----------

export interface PaymentLine { title: string; date: string; amount: number | null; currency: string | null }

/** Reminders marked for the assistant that fall in the month starting at monthStart (YYYY-MM-01). */
export function paymentsForMonth(data: Data, monthStart: string): PaymentLine[] {
  const end = addMonths(monthStart, 1);
  const out: PaymentLine[] = [];
  for (const r of data.reminders) {
    if (!r.for_assistant || r.status !== "open") continue;
    let d = r.due_date;
    // Walk a repeating reminder forward into the month.
    for (let guard = 0; guard < 400 && d < end; guard++) {
      if (d >= monthStart) out.push({ title: r.title, date: d, amount: r.amount, currency: r.currency });
      const n = nextDue({ due_date: d, repeat: r.repeat });
      if (!n) break;
      d = n;
    }
    // An overdue one-off that is still open is listed too, so it is not forgotten.
    if (r.repeat === "none" && r.due_date < monthStart) out.push({ title: r.title + " (overdue)", date: r.due_date, amount: r.amount, currency: r.currency });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthName = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const shortDate = (iso: string) => `${SHORT[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;

/** Plain amount for the email (never hidden or masked). */
export function plainMoney(v: number, currency: string) {
  const dec = v % 1 === 0 ? 0 : 2;
  return symbolOf(currency).trim() + v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

/** The email text: item, amount and due date only. No balances, values, account numbers or documents. */
export function paymentsEmail(lines: PaymentLine[], monthStart: string, assistantName: string | null): { subject: string; body: string } {
  const subject = `Payments due: ${monthName(monthStart)}`;
  const hi = assistantName ? `Hi ${assistantName},` : "Hi,";
  const rows = lines.length
    ? lines.map((l) => `- ${l.title}: ${l.amount != null ? plainMoney(l.amount, l.currency || "PHP") : "amount to follow"}, due ${shortDate(l.date)}`).join("\n")
    : "- Nothing due this month.";
  const body = `${hi}\n\nHere are the payments due in ${monthName(monthStart)}:\n\n${rows}\n\nPlease send me the receipt after each payment. Thank you!`;
  return { subject, body };
}

export function mailtoLink(to: string | null, subject: string, body: string) {
  return `mailto:${encodeURIComponent(to ?? "").replace(/%40/g, "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function blankReminder(partial: Partial<Reminder> = {}): Reminder {
  return {
    id: uid(), title: "", kind: "payment", asset_id: null, due_date: "", amount: null, currency: null, repeat: "none", lead_days: 14,
    for_assistant: 0, status: "open", done_on: null, notes: null, ...partial,
  };
}
