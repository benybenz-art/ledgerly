// Needed documents: which papers each asset should have, and which are still missing.
// Rules live on the category (Settings → Categories). Until Benz changes a category's rules,
// Ledgerly uses the defaults below. A file counts when its label ("What is it?") matches.
import type { Asset, AttachmentMeta, Category, Data, DocRule } from "./types";

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const TD = /time deposit|\btd\b|certificate of deposit/i;
const FUND = /fund|uitf|trust|investment|insurance|pension|retirement|\bvul\b|\bplan\b/i;

/** Ledgerly's starting rules for the built-in categories (nothing for categories you add). */
export function defaultRules(c: Category, data: Pick<Data, "types">): DocRule[] {
  const typeIds = (re: RegExp) => data.types.filter((t) => t.category_id === c.id && re.test(t.name)).map((t) => t.id);
  if (c.id === "property") {
    return [
      { kind: "Title", need: "once", types: [] },
      { kind: "Tax declaration", need: "once", types: [] },
      { kind: "Property tax receipt", need: "yearly", types: [], month: 1 },
    ];
  }
  if (c.id === "financial") {
    const out: DocRule[] = [];
    const td = typeIds(TD), funds = typeIds(FUND);
    if (td.length) out.push({ kind: "Certificate", need: "once", types: td });
    if (funds.length) out.push({ kind: "Policy / contract", need: "once", types: funds });
    return out;
  }
  return [];
}

export function rulesFor(c: Category | undefined, data: Pick<Data, "types">): DocRule[] {
  if (!c) return [];
  return c.doc_rules ?? defaultRules(c, data);
}

export function skipsOf(a: Asset): string[] {
  try { return a.doc_skip ? (JSON.parse(a.doc_skip) as string[]) : []; } catch { return []; }
}

export interface DocNeed {
  rule: DocRule;
  /** For yearly documents: the year that's needed. */
  year?: number;
  /** "Title" or "2026 Property tax receipt". */
  label: string;
  have: AttachmentMeta[];
  skipped: boolean;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const yearOf = (f: AttachmentMeta) => Number((f.doc_date || f.added_at || "").slice(0, 4)) || null;

/**
 * Yearly documents are due after the payment month: with month 1 (January), on 15 Feb 2026 the
 * 2026 receipt is needed; on 15 Jan 2026 the 2025 one still is.
 */
export function neededYear(month: number, on: string) {
  const y = Number(on.slice(0, 4)), m = Number(on.slice(5, 7));
  return m > month ? y : y - 1;
}

/** Every needed document for an asset, with the files that cover it. Closed assets need nothing. */
export function docNeeds(data: Pick<Data, "types" | "categories" | "attachments">, a: Asset, on: string): DocNeed[] {
  if (a.status === "closed") return [];
  const c = data.categories.find((x) => x.id === a.category_id);
  const rules = rulesFor(c, data).filter((r) => !r.types.length || (a.type_id != null && r.types.includes(a.type_id)));
  if (!rules.length) return [];
  const files = data.attachments.filter((f) => f.asset_id === a.id);
  const skips = skipsOf(a);
  return rules.map((rule) => {
    const skipped = skips.some((k) => same(k, rule.kind));
    if (rule.need === "yearly") {
      const year = neededYear(rule.month ?? 1, on);
      const have = files.filter((f) => same(f.kind, rule.kind) && yearOf(f) === year);
      return { rule, year, label: `${year} ${rule.kind}`, have, skipped };
    }
    return { rule, label: rule.kind, have: files.filter((f) => same(f.kind, rule.kind)), skipped };
  }).filter((n) => !(n.year && a.acquired_on && Number(a.acquired_on.slice(0, 4)) > n.year));
}

export function missingDocs(data: Pick<Data, "types" | "categories" | "attachments">, a: Asset, on: string): DocNeed[] {
  return docNeeds(data, a, on).filter((n) => !n.have.length && !n.skipped);
}

/** Short summary of a rule for Settings, e.g. "Needed · Time Deposit" or "Every year, after January". */
export function ruleText(r: DocRule | undefined, data: Pick<Data, "types">) {
  if (!r) return "Optional";
  const types = r.types.length ? " · " + r.types.map((id) => data.types.find((t) => t.id === id)?.name).filter(Boolean).join(", ") : "";
  return (r.need === "yearly" ? `Every year, after ${MONTHS[(r.month ?? 1) - 1]}` : "Needed") + types;
}
