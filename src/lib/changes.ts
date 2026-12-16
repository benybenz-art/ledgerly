// "What changed" in a month: net worth at the start and end, and where the change came from.
// Uses the same valuation rules as everything else (lib/valuation.ts), so the parts always add
// up to the change shown on the Overview.
//
// For an asset held all month, in the home currency:
//   value effect = (amount at end − amount at start) × rate at start
//   rate effect  = amount at end × (rate at end − rate at start)
// The two add up exactly to (amount × rate at end) − (amount × rate at start).
// Example: $10,000 at ₱57 → $10,200 at ₱58: value 200 × 57 = ₱11,400, rate 10,200 × 1 = ₱10,200,
// total ₱21,600 = 591,600 − 570,000.

import type { Asset, Data } from "./types";
import { valueOf, totalsOn, isLiability } from "./valuation";
import { lookThrough, ME } from "./ownership";

export type PartKey = "value" | "fx" | "added" | "closed" | "loans";

export const PART_LABEL: Record<PartKey, string> = {
  value: "Value changes",
  fx: "Exchange rates",
  added: "New assets",
  closed: "Closed or sold",
  loans: "Loans paid down",
};

export interface Mover { a: Asset; amount: number; kind: "value" | "added" | "closed"; fx: number }

export interface MonthChange {
  month: string; // YYYY-MM
  start: string; // the day before the month starts
  end: string; // the month's last day (or `upTo` if earlier)
  nwStart: number;
  nwEnd: number;
  change: number;
  pct: number | null;
  parts: Record<PartKey, number>;
  movers: Mover[]; // every asset that moved net worth, biggest effect first
  /** Assets held all month with no new value in it (their earlier value carries). */
  carried: Asset[];
  missingRates: string[];
}

function dayBefore(iso: string) {
  return new Date(Date.parse(iso + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
}
function lastDay(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function monthChange(data: Data, month: string, upTo?: string): MonthChange {
  const start = dayBefore(`${month}-01`);
  let end = lastDay(month);
  if (upTo && upTo < end) end = upTo;
  return changeBetween(data, start, end, month);
}

export function changeBetween(data: Data, start: string, end: string, month = end.slice(0, 7)): MonthChange {
  const parts: Record<PartKey, number> = { value: 0, fx: 0, added: 0, closed: 0, loans: 0 };
  const movers: Mover[] = [];
  const carried: Asset[] = [];
  const missing = new Set<string>();
  // Your part of each asset (directly or through corporations), on each date.
  const lookS = lookThrough(data, ME, start), lookE = lookThrough(data, ME, end);
  for (const a of data.assets) {
    const ws = lookS.weights.get(a.id) ?? 0, we = lookE.weights.get(a.id) ?? 0;
    if (!(ws > 0) && !(we > 0)) continue;
    const s0 = valueOf(data, a, start), e0 = valueOf(data, a, end);
    // A part that is 0 on one date counts as "not there" on that date.
    const s = ws > 0 ? s0 : { ...s0, amount: null, base: null };
    const e = we > 0 ? e0 : { ...e0, amount: null, base: null };
    const sign = isLiability(data, a) ? -1 : 1;
    const k = we * sign;
    const has = (v: typeof s) => v.amount != null && v.base != null;
    if ((s.amount != null && s.base == null) || (e.amount != null && e.base == null)) missing.add(a.currency);
    if (!has(s) && !has(e)) continue;
    if (!has(s)) {
      const amt = e.base! * k;
      parts.added += amt;
      movers.push({ a, amount: amt, kind: "added", fx: 0 });
      continue;
    }
    if (!has(e)) {
      const amt = -s.base! * ws * sign;
      parts.closed += amt;
      movers.push({ a, amount: amt, kind: "closed", fx: 0 });
      continue;
    }
    const fxEff = e.amount! * (e.rate! - s.rate!) * k;
    const valueEff = (e.base! * we - s.base! * ws) * sign - fxEff; // = (end − start amount) × start rate × share when the share is unchanged
    if (sign < 0) parts.loans += valueEff; else parts.value += valueEff;
    parts.fx += fxEff;
    if (valueEff || fxEff) movers.push({ a, amount: valueEff + fxEff, kind: "value", fx: fxEff });
    if (!e.valuedOn || e.valuedOn <= start) carried.push(a);
  }
  const tS = totalsOn(data, start), tE = totalsOn(data, end);
  // Corporations counted at a typed-in value: their change is a value change.
  parts.value += tE.typed.reduce((x, y) => x + y.amount, 0) - tS.typed.reduce((x, y) => x + y.amount, 0);
  const nwStart = tS.netWorth;
  const nwEnd = tE.netWorth;
  const change = nwEnd - nwStart;
  movers.sort((x, y) => Math.abs(y.amount) - Math.abs(x.amount));
  return { month, start, end, nwStart, nwEnd, change, pct: nwStart ? (change / Math.abs(nwStart)) * 100 : null, parts, movers, carried, missingRates: [...missing] };
}

/** Months that have any value or rate, newest first, for the month picker. */
export function monthsWithData(data: Data, upTo: string): string[] {
  const s = new Set<string>();
  for (const l of Object.values(data.valuations)) for (const v of l) if (v.date <= upTo) s.add(v.date.slice(0, 7));
  s.add(upTo.slice(0, 7));
  return [...s].sort().reverse();
}

export function monthTitle(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
