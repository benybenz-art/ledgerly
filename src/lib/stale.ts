// "Needs a fresh value": one rule for the Overview, Assets and Update values.
//  - Limit in months: the asset's own (e.g. "check yearly"), else its category's, else the general
//    setting (Settings, in days).
//  - A snooze ("remind me in 3 months") hides it until that date.
//  - A time deposit is fresh while its term runs (its value is the principal until maturity);
//    once the maturity date passes without a rollover or withdrawal, it shows again.

import type { Asset, Data } from "./types";
import { valueOf, daysBetween } from "./valuation";
import { addMonths } from "./reminders";
import { currentTerm } from "./deposits";
import type { Stmt } from "./db";

export interface StaleInfo {
  a: Asset;
  stale: boolean;
  /** Date of the value in use (null = no value yet). */
  when: string | null;
  days: number;
  reason: "old" | "no_value" | "matured" | null;
  /** The limit used, for "older than 2 months". */
  limit: { months: number } | { days: number };
  snoozedUntil: string | null;
}

export function limitFor(data: Pick<Data, "categories" | "settings">, a: Asset): { months: number } | { days: number } {
  if (a.stale_months && a.stale_months > 0) return { months: a.stale_months };
  const c = data.categories.find((x) => x.id === a.category_id);
  if (c?.stale_months && c.stale_months > 0) return { months: c.stale_months };
  return { days: data.settings.stale_days || 60 };
}

/** The date after which a value taken on `valued` is stale. */
export function freshUntil(valued: string, limit: StaleInfo["limit"]): string {
  if ("months" in limit) return addMonths(valued, limit.months);
  return new Date(Date.parse(valued + "T00:00:00Z") + limit.days * 86400000).toISOString().slice(0, 10);
}

export function staleInfo(data: Data, a: Asset, on: string): StaleInfo | null {
  if (a.status === "closed") return null;
  const v = valueOf(data, a, on);
  if (v.status === "not_acquired" || v.status === "closed") return null;
  const limit = limitFor(data, a);
  const snoozedUntil = a.stale_until && a.stale_until > on ? a.stale_until : null;
  const base = { a, when: v.valuedOn, days: v.valuedOn ? daysBetween(v.valuedOn, on) : 99999, limit, snoozedUntil };
  const term = currentTerm(data, a.id);
  if (term) {
    if (term.maturity_date > on) return { ...base, stale: false, reason: null };
    return { ...base, stale: !snoozedUntil, reason: "matured" };
  }
  if (!v.valuedOn) return { ...base, stale: !snoozedUntil, reason: "no_value" };
  const old = freshUntil(v.valuedOn, limit) < on;
  return { ...base, stale: old && !snoozedUntil, reason: old ? "old" : null };
}

/** Everything that needs a fresh value, oldest first. */
export function staleList(data: Data, on: string): StaleInfo[] {
  const out: StaleInfo[] = [];
  for (const a of data.assets) {
    const s = staleInfo(data, a, on);
    if (s?.stale) out.push(s);
  }
  return out.sort((x, y) => y.days - x.days);
}

export function ageLabel(days: number): string {
  if (days >= 99999) return "no value yet";
  if (days < 45) return `${days} day${days === 1 ? "" : "s"} old`;
  const m = Math.round(days / 30.4);
  if (m < 24) return `${m} months old`;
  return `${Math.floor(days / 365)} years old`;
}

export function limitLabel(l: StaleInfo["limit"]): string {
  if ("days" in l) return `${l.days} days`;
  if (l.months === 12) return "a year";
  return l.months === 1 ? "1 month" : `${l.months} months`;
}

export function staleText(s: StaleInfo): string {
  if (s.reason === "matured") return "Matured: roll over or withdraw";
  if (s.reason === "no_value") return "No value yet";
  return `Last value ${ageLabel(s.days)} (limit ${limitLabel(s.limit)})`;
}

export function snoozeStmt(a: Asset, until: string | null): Stmt {
  return { sql: "UPDATE assets SET stale_until=? WHERE id=?", params: [until, a.id] };
}
export function ownLimitStmt(a: Asset, months: number | null): Stmt {
  return { sql: "UPDATE assets SET stale_months=? WHERE id=?", params: [months, a.id] };
}
