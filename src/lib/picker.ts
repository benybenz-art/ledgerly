// Logic behind the search-first asset picker (reminders and insurance).
import type { Asset, Data } from "./types";
import { matches, normalize } from "./search";
import { compareCodes } from "./codes";

/** "acct …1234" from any account number (the full number stays searchable). */
export function acctLast4(acct: string | null | undefined): string | null {
  const clean = (acct ?? "").replace(/[^A-Za-z0-9]/g, "");
  if (!clean) return null;
  return clean.length <= 4 ? `acct ${clean}` : `acct …${clean.slice(-4)}`;
}

/** Everything the picker searches: name, ID, type, category, institution, full account no., location / extra fields, owner, co-owners. */
export function searchFields(data: Data, a: Asset): (string | null | undefined)[] {
  return [
    a.name, a.code, a.institution, a.account_no,
    data.types.find((t) => t.id === a.type_id)?.name,
    data.categories.find((c) => c.id === a.category_id)?.name,
    data.owners.find((o) => o.id === (a.owner_id || "me"))?.name,
    ...Object.values(data.fieldValues[a.id] ?? {}),
    ...(data.coOwners?.[a.id] ?? []).map((c) => c.name),
  ];
}

/** Second line of a row: ID · type · institution · acct …1234 · owner. */
export function subLine(data: Data, a: Asset): string {
  const owner = data.owners.length > 1 || (a.owner_id && a.owner_id !== "me") ? data.owners.find((o) => o.id === (a.owner_id || "me"))?.name : null;
  return [a.code, data.types.find((t) => t.id === a.type_id)?.name, a.institution, acctLast4(a.account_no), owner].filter(Boolean).join(" · ");
}

/** Search results, best first: exact ID, then ID or name starting with the query, then the rest by ID. */
export function searchAssets(data: Data, list: Asset[], q: string): Asset[] {
  const hits = list.filter((a) => matches(q, searchFields(data, a)));
  const nq = normalize(q);
  const score = (a: Asset) => {
    const c = normalize(a.code), n = normalize(a.name);
    if (c && c === nq) return 0;
    if (c && c.startsWith(nq)) return 1;
    if (n.startsWith(nq)) return 2;
    if (n.includes(nq)) return 3;
    return 4;
  };
  return hits.sort((x, y) => score(x) - score(y) || compareCodes(x.code ?? x.name, y.code ?? y.name));
}

/** Which category tab to open on: fire/earthquake/flood policies on properties, car policies on vehicles, loan reminders on liabilities. */
export function startCategory(data: Data, ctx: { policyKind?: string | null; reminderKind?: string | null }): string | null {
  const has = (id: string | undefined) => (id && data.categories.some((c) => c.id === id && !c.hidden) ? id : null);
  const byName = (re: RegExp) => data.categories.find((c) => !c.hidden && re.test(c.name))?.id;
  const k = (ctx.policyKind ?? "").toLowerCase();
  if (/fire|earthquake|flood|typhoon/.test(k)) return has("property") ?? has(byName(/propert|real/i));
  if (/vehicle|car|comprehensive/.test(k)) {
    const v = has(byName(/vehic|car|auto/i));
    if (v) return v;
    // No vehicle category: use the category that holds a "vehicle"/"car" type.
    const t = data.types.find((x) => /vehic|car|auto/i.test(x.name));
    return t ? has(t.category_id) : null;
  }
  const r = (ctx.reminderKind ?? "").toLowerCase();
  if (r === "loan") return has("liabilities") ?? has(data.categories.find((c) => c.is_liability && !c.hidden)?.id);
  if (r === "tax") return has("property");
  if (r === "maturity") return has("financial");
  return null;
}

/** "Covered by Malayan (Fire), Pioneer (Earthquake)" for active policies on an asset. */
export function coverLine(data: Data, assetId: string, date: string, excludePolicyId?: string): string | null {
  const ps = data.policies.filter((p) => p.id !== excludePolicyId && p.status === "active" && (!p.end_date || p.end_date >= date) && p.asset_ids.includes(assetId));
  if (!ps.length) return null;
  return "Covered by " + ps.map((p) => `${p.insurer}${p.kind ? ` (${p.kind})` : ""}`).join(", ");
}

const RECENT_KEY = "pickerRecent";
export function recentIds(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch { return []; }
}
export function rememberPick(id: string) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentIds().filter((x) => x !== id)].slice(0, 20))); } catch { /* ignore */ }
}
