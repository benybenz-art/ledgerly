// Institution / location autocomplete for Add asset.
//
// Typing "Mak" suggests every institution already used that contains "mak"
// (capitals, dashes and spaces ignored), e.g. "BDO-Makati", with its IDs.
// Picking one fills in the ID:
//   - an institution already in this category -> next number in the group of
//     its newest ID (BANK-05-02 -> BANK-05-03);
//   - a new institution -> a new group (latest BANK-07-03 -> BANK-08-01).
import { compareCodes, nextGroup, nextInGroup, parseCode, suggestCodes, type CodeSuggestion } from "./codes";

export interface InstAsset { id: string; code: string | null; category_id: string; institution: string | null }

export interface Institution {
  name: string; // spelling as stored (the most used one if spellings differ)
  key: string; // normalized
  codes: string[]; // IDs at this institution, natural order
  count: number;
  categories: string[];
}

/** "BDO - Makati" -> "bdomakati". */
export function normInst(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
}

/** Every institution used, grouped by normalized name. */
export function institutionList(assets: InstAsset[], selfId?: string): Institution[] {
  const map = new Map<string, { names: Map<string, number>; codes: string[]; count: number; cats: Set<string> }>();
  for (const a of assets) {
    if (a.id === selfId) continue;
    const raw = (a.institution ?? "").trim();
    const key = normInst(raw);
    if (!key) continue;
    let e = map.get(key);
    if (!e) map.set(key, (e = { names: new Map(), codes: [], count: 0, cats: new Set() }));
    e.names.set(raw, (e.names.get(raw) ?? 0) + 1);
    e.count++;
    e.cats.add(a.category_id);
    if (a.code) e.codes.push(a.code);
  }
  return [...map.entries()].map(([key, e]) => ({
    key,
    name: [...e.names.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0][0],
    codes: e.codes.sort(compareCodes),
    count: e.count,
    categories: [...e.cats],
  }));
}

export interface InstMatch extends Institution { sameCategory: boolean }

/** Suggestions for what was typed: same category first, then names that start with it, then the rest. */
export function matchInstitutions(list: Institution[], typed: string, categoryId: string, limit = 8): InstMatch[] {
  const t = normInst(typed);
  if (!t) return [];
  return list
    .filter((i) => i.key.includes(t))
    .map((i) => ({ ...i, sameCategory: i.categories.includes(categoryId) }))
    .sort((x, y) =>
      Number(y.sameCategory) - Number(x.sameCategory) ||
      Number(y.key.startsWith(t)) - Number(x.key.startsWith(t)) ||
      y.count - x.count ||
      x.name.localeCompare(y.name))
    .slice(0, limit);
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/**
 * An existing name the typed one is probably meant to be, written differently:
 * "BDO Makati" for "BDO-Makati", or one or two letters off ("BDO-Makatti").
 * Null when the typed name is exactly an existing one, or nothing is close.
 */
export function didYouMean(list: Institution[], typed: string): Institution | null {
  const raw = typed.trim();
  const t = normInst(raw);
  if (t.length < 4) return null;
  const same = list.find((i) => i.key === t);
  if (same) return same.name === raw ? null : same;
  let best: Institution | null = null;
  let bestD = 3;
  for (const i of list) {
    if (i.key.length < 5) continue;
    const d = editDistance(t, i.key);
    if (d < bestD) { best = i; bestD = d; }
  }
  return bestD <= (t.length >= 8 ? 2 : 1) ? best : null;
}

/** Codes at this institution in this category (natural order). */
export function codesAt(assets: InstAsset[], categoryId: string, institution: string | null | undefined, selfId?: string): string[] {
  const k = normInst(institution);
  if (!k) return [];
  return assets
    .filter((a) => a.id !== selfId && a.category_id === categoryId && a.code && normInst(a.institution) === k)
    .map((a) => a.code!)
    .sort(compareCodes);
}

/**
 * ID suggestions for a new asset at `institution`.
 * - known institution in this category: next in the group of its newest ID, then "start a new group";
 * - new institution: a new group first (next branch number);
 * - no institution: the old behaviour (continue the latest ID in the category).
 */
export function suggestForInstitution(assets: InstAsset[], categoryId: string, institution: string | null | undefined, selfId?: string): CodeSuggestion[] {
  const allCodes = assets.filter((a) => a.id !== selfId && a.code).map((a) => a.code!);
  const catCodes = assets.filter((a) => a.id !== selfId && a.category_id === categoryId && a.code).map((a) => a.code!);
  const name = (institution ?? "").trim();
  if (!normInst(name)) return suggestCodes(catCodes, allCodes, null);
  const here = codesAt(assets, categoryId, name, selfId).filter((c) => parseCode(c));
  if (here.length) {
    // The group of the newest ID at this institution (highest in natural order).
    const base = here[here.length - 1];
    const p = parseCode(base)!;
    const out: CodeSuggestion[] = [{ code: nextInGroup(allCodes, p.head, p.tail, p.width), label: `Next at ${name}` }];
    const ng = nextGroup(allCodes, base);
    if (ng && !out.some((s) => s.code === ng)) out.push({ code: ng, label: "Start a new group" });
    return out;
  }
  // New institution: start the next group after the latest ID in the category.
  const sorted = catCodes.filter((c) => parseCode(c)).sort(compareCodes);
  const latest = sorted[sorted.length - 1];
  if (!latest) return [];
  const ng = nextGroup(allCodes, latest);
  const rest = suggestCodes(catCodes, allCodes, latest).filter((s) => s.code !== ng);
  return ng ? [{ code: ng, label: `New group for ${name}` }, ...rest] : rest;
}
