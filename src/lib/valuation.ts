// The valuation rules carried over from the Excel workbook:
//  - an asset's value on a date is its latest valuation on or before that date
//    (blank = unchanged, the earlier value carries forward);
//  - an asset with no valuation yet is left out of totals;
//  - a property/asset before its acquisition date is "not yet acquired";
//  - a foreign amount converts at the latest rate on or before the date,
//    else the fallback rate in Settings;
//  - liabilities subtract from net worth.
import type { Asset, Data, Valuation } from "./types";
import { lookThrough, typedValue, ME } from "./ownership";

export type Status = "valued" | "carried" | "no_value" | "not_acquired" | "closed";

export interface AssetValue {
  asset: Asset;
  status: Status;
  amount: number | null; // in the asset's own currency
  base: number | null; // converted to the base currency (positive, even for liabilities)
  valuedOn: string | null;
  previous: Valuation | null; // the valuation before the one in use
  rate: number | null;
}

export function latestOnOrBefore<T extends { date: string }>(list: T[] | undefined, date: string): T | null {
  if (!list || !list.length) return null;
  let lo = 0, hi = list.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].date <= date) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans >= 0 ? list[ans] : null;
}

export function rateOn(data: Data, currency: string, date: string): number | null {
  if (currency === data.settings.base_currency) return 1;
  const r = latestOnOrBefore(data.rates[currency], date);
  if (r) return r.rate;
  const f = data.settings.fallback_rates[currency];
  return typeof f === "number" && f > 0 ? f : null;
}

export function valueOf(data: Data, asset: Asset, date: string): AssetValue {
  const base: AssetValue = { asset, status: "no_value", amount: null, base: null, valuedOn: null, previous: null, rate: null };
  if (asset.status === "closed" && asset.closed_on && asset.closed_on <= date) return { ...base, status: "closed" };
  if (asset.acquired_on && asset.acquired_on > date) return { ...base, status: "not_acquired" };
  const list = data.valuations[asset.id] ?? [];
  const v = latestOnOrBefore(list, date);
  if (!v) return base;
  const idx = list.indexOf(v);
  const rate = rateOn(data, asset.currency, date);
  return {
    asset,
    status: v.date === date ? "valued" : "carried",
    amount: v.amount,
    base: rate == null ? null : v.amount * rate,
    valuedOn: v.date,
    previous: idx > 0 ? list[idx - 1] : null,
    rate,
  };
}

export function isLiability(data: Data, a: Asset) {
  return !!data.categories.find((c) => c.id === a.category_id)?.is_liability;
}

/** Owner of an asset; assets with no owner belong to "Personal". */
export function ownerOf(data: Data, a: Asset) {
  return data.owners.find((o) => o.id === (a.owner_id || "me")) ?? data.owners[0] ?? null;
}
/** The part of an asset that is yours: its ownership share (100% unless set). */
export function shareOf(a: Asset) {
  const s = a.owner_share;
  return s == null || !(s > 0) ? 1 : Math.min(s, 100) / 100;
}
/**
 * Read an ownership share typed as a percent ("50", "33.333", "33.33%") or a fraction ("1/3", "2 / 3").
 * Returns the percent (1/3 → 33.333…%, kept exact), null for empty, or NaN when it can't be read or is outside 0–100.
 */
export function parseShare(text: string): number | null {
  const t = text.trim().replace(/%$/, "").trim();
  if (!t) return null;
  const frac = t.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  const n = frac ? (Number(frac[1]) / Number(frac[2])) * 100 : /^\d*\.?\d+$|^\d+\.$/.test(t) ? Number(t) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : NaN;
}
/** A share for display: up to 2 decimals ("33.33%", "50%"). */
export function shareLabel(pct: number) {
  return `${Math.round(pct * 100) / 100}%`;
}

/** Whether any part of an asset counts in your net worth (directly or through corporations you hold). */
export function countsInNetWorth(data: Data, a: Asset, date = "9999-12-31") {
  return (lookThrough(data, ME, date).weights.get(a.id) ?? 0) > 0;
}

export interface TotalsOptions {
  /** Every asset at its owner's share, whoever the owner is (no look-through). */
  allOwners?: boolean;
  /** Count full values instead of the ownership share (with allOwners). */
  fullValue?: boolean;
  /** Whose totals: an owner id (default you). People and corporations both work. */
  owner?: string;
}

export interface Totals {
  assets: number; liabilities: number; netWorth: number;
  byCategory: Record<string, number>; byType: Record<string, number>; byCurrency: Record<string, number>; byOwner: Record<string, number>;
  /** Corporations counted at a typed-in value (their assets aren't in the other breakdowns): your part of each. */
  typed: { id: string; amount: number }[];
  counted: number; missingRates: string[];
}

export function totalsOn(data: Data, date: string, filter?: (a: Asset) => boolean, opts: TotalsOptions = {}): Totals {
  const t: Totals = { assets: 0, liabilities: 0, netWorth: 0, byCategory: {}, byType: {}, byCurrency: {}, byOwner: {}, typed: [], counted: 0, missingRates: [] };
  const look = opts.allOwners ? null : lookThrough(data, opts.owner ?? ME, date);
  for (const a of data.assets) {
    if (filter && !filter(a)) continue;
    const w = look ? look.weights.get(a.id) ?? 0 : opts.fullValue ? 1 : shareOf(a);
    if (!(w > 0)) continue;
    const v = valueOf(data, a, date);
    if (v.amount == null) continue;
    if (v.base == null) {
      if (!t.missingRates.includes(a.currency)) t.missingRates.push(a.currency);
      continue;
    }
    const amt = v.base * w;
    t.counted++;
    const owner = a.owner_id || "me";
    if (isLiability(data, a)) {
      t.liabilities += amt;
      t.byOwner[owner] = (t.byOwner[owner] ?? 0) - amt;
    } else {
      t.assets += amt;
      const type = a.type_id ?? "none";
      t.byType[type] = (t.byType[type] ?? 0) + amt;
      t.byCurrency[a.currency] = (t.byCurrency[a.currency] ?? 0) + amt;
      t.byOwner[owner] = (t.byOwner[owner] ?? 0) + amt;
    }
    t.byCategory[a.category_id] = (t.byCategory[a.category_id] ?? 0) + amt;
  }
  if (look && !filter) {
    for (const [id, f] of look.typed) {
      const amt = typedValue(data, id, date)!.amount * f;
      t.typed.push({ id, amount: amt });
      if (amt >= 0) t.assets += amt; else t.liabilities -= amt;
      t.byOwner[id] = (t.byOwner[id] ?? 0) + amt;
    }
  }
  t.netWorth = t.assets - t.liabilities;
  return t;
}

/** A corporation's (or any owner's) value on a date: the typed value if one applies, else from its assets. */
export function ownerValueOn(data: Data, ownerId: string, date: string) {
  const typed = ownerId === ME ? null : typedValue(data, ownerId, date);
  const t = totalsOn(data, date, undefined, { owner: ownerId });
  return { value: typed ? typed.amount : t.netWorth, computed: t.netWorth, typed, totals: t };
}

/** All dates that carry a valuation or a rate, ascending. */
export function allDates(data: Data): string[] {
  const s = new Set<string>();
  for (const l of Object.values(data.valuations)) for (const v of l) s.add(v.date);
  for (const l of Object.values(data.rates)) for (const r of l) s.add(r.date);
  return [...s].sort();
}

export function latestDate(data: Data): string | null {
  let m: string | null = null;
  for (const l of Object.values(data.valuations)) for (const v of l) if (!m || v.date > m) m = v.date;
  return m;
}

export function series(data: Data, from: string | null, to: string, pick: (t: Totals) => number, filter?: (a: Asset) => boolean, opts?: TotalsOptions) {
  const dates = allDates(data).filter((d) => (!from || d >= from) && d <= to);
  if (!dates.length || dates[dates.length - 1] !== to) dates.push(to);
  return dates.map((d) => ({ date: d, value: pick(totalsOn(data, d, filter, opts)) }));
}

/** Days between two ISO dates. */
export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}

export interface OwnerBreakdown {
  id: string;
  /** Its own assets and liabilities (at its share), in the base currency. */
  assets: number; liabilities: number;
  /** Its % of other owners (corporations), at their value on the date. */
  via: { id: string; share: number; value: number; amount: number }[];
  /** From assets and holdings; `value` is the typed value instead when one applies. */
  computed: number; value: number;
  typed: import("./types").OwnerValue | null;
}

/** Where an owner's value comes from: its own assets and loans, plus its % of each corporation it holds. */
export function ownerBreakdown(data: Data, id: string, date: string, memo: Map<string, OwnerBreakdown> = new Map(), path: string[] = []): OwnerBreakdown {
  const hit = memo.get(id);
  if (hit) return hit;
  let assets = 0, liabilities = 0;
  for (const a of data.assets) {
    const holder = a.owner_id || ME;
    let w = holder === id ? shareOf(a) : 0;
    for (const c of data.coOwners?.[a.id] ?? []) if (c.owner_id === id && c.owner_id !== holder) w += c.share / 100;
    if (!(w > 0)) continue;
    const v = valueOf(data, a, date);
    if (v.base == null) continue;
    if (isLiability(data, a)) liabilities += v.base * w; else assets += v.base * w;
  }
  const via = path.includes(id) ? [] : (data.holdings ?? []).filter((h) => h.holder_id === id && h.share > 0).map((h) => {
    const child = ownerBreakdown(data, h.company_id, date, memo, [...path, id]);
    return { id: h.company_id, share: h.share, value: child.value, amount: (child.value * h.share) / 100 };
  });
  const computed = assets - liabilities + via.reduce((s, x) => s + x.amount, 0);
  const typed = id === ME ? null : typedValue(data, id, date);
  const out = { id, assets, liabilities, via, computed, value: typed ? typed.amount : computed, typed };
  memo.set(id, out);
  return out;
}
