// Data-entry progress: what is still missing on each asset, so Benz can see what's left to enter.
// Each check can be marked "Not needed" per asset (assets.entry_skip, a JSON list of check ids).
import type { Asset, Data } from "./types";
import { missingDocs, TD } from "./docs";

export type CheckId = "value" | "id" | "institution" | "account" | "docs" | "maturity" | "acquired";

export interface Gap { check: CheckId; label: string; detail?: string }

export interface CheckInfo { id: CheckId; group: string; where: "value" | "edit" | "files"; skippable: boolean }

/** In the order shown on the Overview. */
export const CHECKS: CheckInfo[] = [
  { id: "value", group: "No value yet", where: "value", skippable: false },
  { id: "id", group: "No ID", where: "edit", skippable: true },
  { id: "institution", group: "No institution or location", where: "edit", skippable: true },
  { id: "account", group: "No account or title number", where: "edit", skippable: true },
  { id: "docs", group: "Missing a document", where: "files", skippable: false },
  { id: "maturity", group: "Time deposit without a maturity date", where: "edit", skippable: true },
  { id: "acquired", group: "Property without acquired date or cost", where: "edit", skippable: true },
];
export const checkInfo = (id: CheckId) => CHECKS.find((c) => c.id === id)!;

export function entrySkips(a: Asset): CheckId[] {
  try { return a.entry_skip ? (JSON.parse(a.entry_skip) as CheckId[]) : []; } catch { return []; }
}

const blank = (s: string | null | undefined) => !(s ?? "").trim();

export function isTimeDeposit(data: Pick<Data, "types">, a: Asset): boolean {
  const t = data.types.find((x) => x.id === a.type_id);
  return a.category_id === "financial" && !!t && TD.test(t.name);
}

/** What's still missing on one asset (closed assets: nothing). `on`: today, for yearly documents. */
export function gapsOf(data: Data, a: Asset, on: string): Gap[] {
  if (a.status === "closed") return [];
  const cat = data.categories.find((c) => c.id === a.category_id);
  const skips = entrySkips(a);
  const out: Gap[] = [];
  const add = (check: CheckId, label: string, detail?: string) => { if (!skips.includes(check)) out.push({ check, label, detail }); };
  if (!(data.valuations[a.id]?.length)) add("value", "Value");
  if (blank(a.code)) add("id", "ID");
  if (blank(a.institution)) add("institution", cat?.institution_label || "Institution");
  if (blank(a.account_no)) add("account", cat?.account_label || "Account number");
  const docs = missingDocs(data, a, on);
  if (docs.length) out.push({ check: "docs", label: docs.length === 1 ? docs[0].label : `${docs.length} documents`, detail: docs.map((d) => d.label).join(", ") });
  if (isTimeDeposit(data, a)) {
    const f = data.fields.find((x) => x.category_id === "financial" && /maturity/i.test(x.label) && !x.hidden);
    if (f && blank(data.fieldValues[a.id]?.[f.id])) add("maturity", "Maturity date");
  }
  if (a.category_id === "property" && (blank(a.acquired_on) || a.acquisition_cost == null)) {
    add("acquired", blank(a.acquired_on) && a.acquisition_cost == null ? "Acquired date and cost" : blank(a.acquired_on) ? "Acquired date" : "Purchase price");
  }
  return out;
}

export interface Progress {
  total: number; // active assets
  complete: number;
  byAsset: Map<string, Gap[]>;
  groups: { check: CheckInfo; assets: Asset[] }[]; // only groups with something left
}

export function entryProgress(data: Data, on: string): Progress {
  const active = data.assets.filter((a) => a.status !== "closed");
  const byAsset = new Map<string, Gap[]>();
  for (const a of active) byAsset.set(a.id, gapsOf(data, a, on));
  const groups = CHECKS.map((check) => ({ check, assets: active.filter((a) => byAsset.get(a.id)!.some((g) => g.check === check.id)) })).filter((g) => g.assets.length);
  return { total: active.length, complete: active.filter((a) => !byAsset.get(a.id)!.length).length, byAsset, groups };
}
