// Asset IDs that continue the owner's own pattern.
//
// A code is read as  head + number + tail, e.g.
//   "BANK-07-03" -> head "BANK-07-", number 3 (2 digits)
//   "MAK-01"     -> head "MAK-",     number 1 (2 digits)
//   "CEB-001"    -> head "CEB-",     number 1 (3 digits)
// "Next in group" = highest number with the same head + 1, keeping the
// group's digit width. "New group" goes one level up: BANK-07-03 -> BANK-08-01.

export interface CodeParts { head: string; num: number; width: number; tail: string }

export function parseCode(code: string | null | undefined): CodeParts | null {
  const m = /^(.*?)(\d+)(\D*)$/.exec((code ?? "").trim());
  if (!m) return null;
  return { head: m[1], num: parseInt(m[2], 10), width: m[2].length, tail: m[3] };
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");
const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

/** Natural order: BANK-7-2 < BANK-07-10. */
export function compareCodes(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/** Next free code in the group `head…tail`. Width comes from the group, else `width`. */
export function nextInGroup(codes: string[], head: string, tail = "", width = 2): string {
  let max = 0;
  let w = 0;
  for (const c of codes) {
    const p = parseCode(c);
    if (!p || !same(p.head, head) || !same(p.tail, tail)) continue;
    if (p.num > max) max = p.num;
    w = Math.max(w, p.width);
  }
  return head + pad(max + 1, w || width) + tail;
}

/** One level up: for BANK-07-03, the first code of the next group, BANK-08-01. */
export function nextGroup(codes: string[], base: string): string | null {
  const p = parseCode(base);
  if (!p) return null;
  const parent = parseCode(p.head.replace(/\D+$/, "")); // "BANK-07-" -> "BANK-07"
  if (!parent) return null;
  const sep = p.head.slice(parent.head.length + String(parent.num).padStart(parent.width, "0").length);
  let max = 0;
  let w = parent.width;
  for (const c of codes) {
    const q = parseCode(c);
    if (!q || !same(q.tail, p.tail)) continue;
    const r = parseCode(q.head.replace(/\D+$/, ""));
    if (!r || !same(r.head, parent.head)) continue;
    if (r.num > max) max = r.num;
    w = Math.max(w, r.width);
  }
  return parent.head + pad(max + 1, w) + sep + pad(1, p.width) + p.tail;
}

export interface CodeSuggestion { code: string; label: string }

/**
 * Suggestions for a new asset.
 * - `codes`: codes already used in this category (all assets, not just active)
 * - `allCodes`: every code in the vault (to skip anything already taken)
 * - `base`: the code to continue from (e.g. the latest asset at the same bank)
 */
export function suggestCodes(codes: string[], allCodes: string[], base?: string | null): CodeSuggestion[] {
  const out: CodeSuggestion[] = [];
  const add = (code: string | null, label: string) => {
    if (!code || out.some((s) => same(s.code, code))) return;
    if (allCodes.some((c) => same(c, code))) return;
    out.push({ code, label });
  };
  const sorted = [...codes].filter((c) => parseCode(c)).sort(compareCodes);
  const b = base && parseCode(base) ? base : sorted[sorted.length - 1];
  if (!b) return out;
  const p = parseCode(b)!;
  add(nextInGroup(allCodes, p.head, p.tail, p.width), `Next ${groupName(b)}`);
  add(nextGroup(allCodes, b), "Start a new group");
  return out;
}

/** "BANK-07-03" -> "BANK-07-##", "MAK-01" -> "MAK-##" (for labels). */
export function groupName(code: string): string {
  const p = parseCode(code);
  return p ? p.head + "#".repeat(p.width) + p.tail : code;
}

/** If the user typed just a prefix such as "CEB" or "CEB-", the next free code for it. */
export function completePrefix(typed: string, codes: string[], allCodes: string[]): string | null {
  const t = typed.trim();
  if (!t || /\d$/.test(t)) return null;
  // Borrow separator and width from the latest code in the category.
  const sorted = [...codes].filter((c) => parseCode(c)).sort(compareCodes);
  const ref = parseCode(sorted[sorted.length - 1]);
  const sepMatch = ref ? /(\W+)$/.exec(ref.head) : null;
  const head = /\W$/.test(t) ? t : t + (sepMatch ? sepMatch[1] : "-");
  return nextInGroup(allCodes, head, "", ref?.width ?? 2);
}

export function findDuplicate<T extends { id: string; code: string | null }>(code: string, assets: T[], selfId?: string): T | undefined {
  const c = code.trim();
  if (!c) return undefined;
  return assets.find((a) => a.id !== selfId && a.code != null && same(a.code.trim(), c));
}
