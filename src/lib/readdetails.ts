// Turns what was read from a document (lib/extract.ts) into suggested changes for an asset.
// Pure: the review screen (screens/ReadDetails.tsx) shows these, the person ticks and edits
// them, and only then is anything saved.

import type { Asset, AssetType, FieldDef } from "./types";
import type { Extracted, Found } from "./extract";
import { KIND_DOC } from "./extract";
import type { ReadTerm } from "./deposits";

export type PropKey = "name" | "institution" | "account_no" | "currency" | "value" | "rate" | "notes" | "doc_date" | `field:${string}`;

export interface Proposal {
  key: PropKey;
  label: string;
  value: string;
  /** For "value": the date it is as of. */
  date?: string;
  /** What the asset has now (existing assets only). */
  current?: string;
  sure: boolean;
  /** Index of the line it came from, to draw a box on the picture. */
  line: number | null;
  on: boolean;
  input: "text" | "money" | "date" | "number" | "notes";
}

export interface ReadContext {
  asset?: Asset | null;
  fieldValues?: Record<string, string>;
  fields: FieldDef[]; // all field definitions
  types: AssetType[];
  /** Category to use when the document doesn't say (new assets). */
  categoryId: string;
  today: string;
}

export interface ReadPlan {
  categoryId: string;
  typeId: string | null;
  docKind: string | null;
  proposals: Proposal[];
  /** Time deposits: the stated term, so a rollover repeats it (e.g. 6 months rather than 184 days). */
  term?: { n: number; unit: "days" | "months" | "years" };
  /** Id of the category's Maturity date field, if it has one. */
  maturityField?: string;
}

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lines = (...f: (Found<unknown> | undefined)[]) => f.find((x) => x)?.line ?? null;
const sureAll = (...f: (Found<unknown> | undefined)[]) => f.every((x) => !x || x.sure);

/** Which category a document belongs to. */
export function categoryFor(x: Extracted, fallback: string): string {
  if (x.kind === "td_certificate" || x.kind === "statement") return "financial";
  if (x.kind === "tax_declaration" || x.kind === "tax_receipt") return "property";
  return fallback;
}

export function planFromDocument(x: Extracted, ctx: ReadContext): ReadPlan {
  const a = ctx.asset ?? null;
  const categoryId = a?.category_id ?? categoryFor(x, ctx.categoryId);
  const fields = ctx.fields.filter((f) => f.category_id === categoryId && !f.hidden);
  const fv = ctx.fieldValues ?? {};
  const out: Proposal[] = [];
  const add = (p: Omit<Proposal, "on"> & { on?: boolean }) => {
    const cur = (p.current ?? "").trim();
    // Existing asset: tick it only if the box is empty or already says the same.
    const on = p.on ?? (!a || !cur || norm(cur) === norm(p.value));
    out.push({ ...p, current: a ? p.current ?? "" : undefined, on });
  };

  const td = x.kind === "td_certificate";
  const prop = x.kind === "tax_declaration" || x.kind === "tax_receipt";
  const inst = x.institution?.value ?? "";

  if (!a) {
    let name = "";
    if (td && inst) name = `${inst} Time Deposit`;
    else if (x.kind === "statement" && inst) name = `${inst} account`;
    else if (prop && x.location) name = `Property in ${shortPlace(x.location.value)}`;
    if (name) add({ key: "name", label: "Name", value: name, sure: true, line: lines(x.institution, x.location), input: "text" });
  }
  if (x.institution && !prop) {
    const v = x.branch && !x.institution.value.toLowerCase().includes(x.branch.value.toLowerCase()) && !/-/.test(x.institution.value)
      ? `${x.institution.value} ${x.branch.value}` : x.institution.value;
    add({ key: "institution", label: "Bank", value: v, current: a?.institution ?? "", sure: x.institution.sure && (!x.branch || x.branch.sure), line: x.institution.line, input: "text" });
  }
  if (x.accountNo && !prop) add({ key: "account_no", label: td ? "Certificate / account no." : "Account number", value: x.accountNo.value, current: a?.account_no ?? "", sure: x.accountNo.sure, line: x.accountNo.line, input: "text" });
  // Currency: only for a new asset, and only when the paper actually says it (pesos are the default anyway).
  if (x.currency && !a && (x.currency.sure || x.currency.value !== "PHP")) {
    add({ key: "currency", label: "Currency", value: x.currency.value, sure: x.currency.sure, line: x.currency.line, input: "text" });
  }

  // Value: a time deposit is worth its principal until maturity (Benz, Q9).
  if ((td || x.kind === "statement") && x.amount) {
    const date = (td ? x.startDate?.value : x.statementDate?.value) ?? ctx.today;
    add({ key: "value", label: td ? "Value (principal)" : "Balance", value: money(x.amount.value), date, sure: x.amount.sure, line: x.amount.line, input: "money", on: true });
  }
  if (x.kind === "tax_declaration" && x.marketValue) {
    const date = x.year ? `${x.year.value}-01-01` : ctx.today;
    add({ key: "value", label: "Value (market value)", value: money(x.marketValue.value), date, sure: x.marketValue.sure, line: x.marketValue.line, input: "money", on: !a });
  }

  // Custom fields that exist in this category.
  const maturity = fields.find((f) => /maturity/i.test(f.label));
  // On a certificate the maturity date belongs with the rate and principal, so it is ticked even if it changes the box.
  if (maturity && x.maturityDate) add({ key: `field:${maturity.id}`, label: maturity.label, value: x.maturityDate.value, current: fv[maturity.id] ?? "", sure: x.maturityDate.sure, line: x.maturityDate.line, input: "date", ...(td ? { on: true } : {}) });
  const area = fields.find((f) => /area/i.test(f.label));
  if (area && x.area) add({ key: `field:${area.id}`, label: area.label, value: String(x.area.value), current: fv[area.id] ?? "", sure: x.area.sure, line: x.area.line, input: "number" });

  // Notes: details Ledgerly has no box for yet (rate and term get their own boxes in v0.9.0).
  const notes: string[] = [];
  // Time deposits: the rate goes into the deposit's terms (with the principal, start and maturity dates).
  if (td && x.rate) {
    add({ key: "rate", label: "Interest rate (% a year)", value: String(x.rate.value), sure: x.rate.sure, line: x.rate.line, input: "number", on: true });
  }
  if (x.kind === "tax_declaration") {
    const parts: string[] = [];
    if (x.accountNo) parts.push(`no. ${x.accountNo.value}`);
    if (x.year) parts.push(`effective ${x.year.value}`);
    if (x.assessedValue) parts.push(`assessed value ${money(x.assessedValue.value)}`);
    if (parts.length) notes.push(`Tax declaration ${parts.join(", ")}.`);
  }
  if (x.kind === "tax_receipt" && (x.amount || x.year)) {
    notes.push(`Property tax${x.year ? " " + x.year.value : ""} paid${x.amount ? " " + money(x.amount.value) : ""}${x.datePaid ? " on " + x.datePaid.value : ""}${x.accountNo ? ", O.R. " + x.accountNo.value : ""}.`);
  }
  if (notes.length) {
    const text = notes.join(" ");
    const already = !!a?.notes && norm(a.notes).includes(norm(text));
    add({ key: "notes", label: a ? "Add to notes" : "Notes", value: text, current: a?.notes ?? "",
      sure: sureAll(x.rate, x.term, x.startDate, x.maturityDate, x.assessedValue, x.year, x.datePaid),
      line: lines(x.rate, x.term, x.assessedValue, x.amount), input: "notes", on: !already });
  }

  // Date on the file itself (a yearly receipt counts for the year it was paid).
  const docDate = x.kind === "tax_receipt" ? x.datePaid ?? (x.year ? { value: `${x.year.value}-01-01`, line: x.year.line, sure: false } : undefined)
    : td ? x.startDate : x.kind === "statement" ? x.statementDate : undefined;
  if (docDate) add({ key: "doc_date", label: "Document date", value: docDate.value, sure: docDate.sure, line: docDate.line, input: "date", on: true });

  let typeId: string | null = a?.type_id ?? null;
  if (!a && td) typeId = ctx.types.find((t) => t.category_id === categoryId && !t.hidden && /time deposit|\btd\b/i.test(t.name))?.id ?? null;

  return { categoryId, typeId, docKind: KIND_DOC[x.kind], proposals: out, term: td && x.term ? x.term.value : undefined, maturityField: maturity?.id };
}

/** The ticked proposals, as changes. */
export function chosen(ps: Proposal[]) {
  const on = ps.filter((p) => p.on && p.value.trim());
  const get = (k: PropKey) => on.find((p) => p.key === k);
  const fields: Record<string, string> = {};
  for (const p of on) if (p.key.startsWith("field:")) fields[p.key.slice(6)] = p.value.trim();
  const v = get("value");
  const amount = v ? Number(v.value.replace(/[^0-9.-]/g, "")) : NaN;
  return {
    name: get("name")?.value.trim(),
    institution: get("institution")?.value.trim(),
    account_no: get("account_no")?.value.trim(),
    currency: get("currency")?.value.trim(),
    value: v && Number.isFinite(amount) ? { amount, date: v.date || "" } : undefined,
    notes: get("notes")?.value.trim(),
    rate: get("rate") ? Number(get("rate")!.value.replace(/[^0-9.]/g, "")) || undefined : undefined,
    docDate: get("doc_date")?.value.trim(),
    fields,
  };
}

/** A time deposit's terms from the ticked details, or null if something needed is missing. */
export function depositFrom(plan: Pick<ReadPlan, "term" | "maturityField">, c: ReturnType<typeof chosen>): ReadTerm | null {
  const maturity = plan.maturityField ? c.fields[plan.maturityField] : undefined;
  if (!c.rate || !c.value || !c.value.date || !maturity || maturity <= c.value.date) return null;
  return { principal: c.value.amount, start: c.value.date, maturity, rate: c.rate, cert: c.account_no ?? null, n: plan.term?.n, unit: plan.term?.unit };
}

/** Adds a line to notes without repeating it. */
export function appendNote(notes: string | null | undefined, add: string | undefined): string {
  const cur = (notes ?? "").trim();
  if (!add) return cur;
  if (norm(cur).includes(norm(add))) return cur;
  return cur ? `${cur}\n${add}` : add;
}

function norm(s: string) { return s.toLowerCase().replace(/[^a-z0-9.]/g, ""); }
function shortPlace(s: string) { return s.split(",").slice(0, 2).join(",").replace(/^(brgy\.?|barangay)\s*/i, "").trim(); }
