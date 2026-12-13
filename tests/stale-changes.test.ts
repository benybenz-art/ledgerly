import { describe, it, expect } from "vitest";
import { staleInfo, staleList, ageLabel, limitFor } from "../src/lib/stale";
import { monthChange, changeBetween } from "../src/lib/changes";
import { totalsOn } from "../src/lib/valuation";
import { blankTerm } from "../src/lib/deposits";
import type { Asset, Data, Valuation } from "../src/lib/types";

const A = (p: Partial<Asset>): Asset => ({
  id: "x", code: null, name: "X", category_id: "financial", type_id: null, institution: null, account_no: null,
  currency: "PHP", acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: null, ...p,
});
const V = (asset_id: string, date: string, amount: number): Valuation => ({ id: asset_id + date, asset_id, date, amount, note: null, batch_id: null });
const D = (assets: Asset[], vals: Valuation[], extra: Partial<Data> = {}): Data => {
  const valuations: Data["valuations"] = {};
  for (const v of [...vals].sort((x, y) => x.date.localeCompare(y.date))) (valuations[v.asset_id] ??= []).push(v);
  return {
    categories: [
      { id: "financial", name: "Financial", icon: "", color: "", sort: 1, is_liability: 0, institution_label: "", account_label: "", doc_kinds: [], stale_months: 2 },
      { id: "securities", name: "Stocks", icon: "", color: "", sort: 2, is_liability: 0, institution_label: "", account_label: "", doc_kinds: [], stale_months: 1 },
      { id: "property", name: "Property", icon: "", color: "", sort: 3, is_liability: 0, institution_label: "", account_label: "", doc_kinds: [], stale_months: 12 },
      { id: "liabilities", name: "Liabilities", icon: "", color: "", sort: 9, is_liability: 1, institution_label: "", account_label: "", doc_kinds: [], stale_months: 2 },
      { id: "other", name: "Other", icon: "", color: "", sort: 10, is_liability: 0, institution_label: "", account_label: "", doc_kinds: [] },
    ],
    types: [], fields: [], assets, fieldValues: {}, valuations, rates: {}, attachments: [], trash: [], owners: [], policies: [], reminders: [], reminderLog: [],
    loanPayments: {}, depositTerms: {}, coOwners: {},
    settings: { base_currency: "PHP", fallback_rates: { USD: 58 }, auto_lock_minutes: 5, backup_folder: null, fetch_rates: false, stale_days: 60, change_warning_pct: 30 } as Data["settings"],
    ...extra,
  };
};

describe("needs a fresh value", () => {
  const on = "2026-12-13";
  it("uses Benz's limits per category", () => {
    const fin = A({ id: "f" }), stk = A({ id: "s", category_id: "securities" }), prop = A({ id: "p", category_id: "property" }), oth = A({ id: "o", category_id: "other" });
    const d = D([fin, stk, prop, oth], [V("f", "2026-10-01", 1), V("s", "2026-11-01", 1), V("p", "2026-01-01", 1), V("o", "2026-10-01", 1)]);
    expect(staleInfo(d, fin, on)!.stale).toBe(true); // 2 months passed on Dec 1
    expect(staleInfo(d, stk, on)!.stale).toBe(true); // 1 month
    expect(staleInfo(d, prop, on)!.stale).toBe(false); // 12 months not yet
    expect(staleInfo(d, oth, on)!.stale).toBe(true); // falls back to 60 days
    expect(limitFor(d, oth)).toEqual({ days: 60 });
    expect(staleInfo(d, fin, "2026-12-01")!.stale).toBe(false); // exactly 2 months: still fresh
  });
  it("own limit and snooze", () => {
    const yearly = A({ id: "y", stale_months: 12 }), snoozed = A({ id: "z", stale_until: "2027-03-13" });
    const d = D([yearly, snoozed], [V("y", "2026-06-01", 1), V("z", "2026-06-01", 1)]);
    expect(staleInfo(d, yearly, on)!.stale).toBe(false);
    expect(staleInfo(d, snoozed, on)!.stale).toBe(false);
    expect(staleInfo(d, snoozed, "2027-03-14")!.stale).toBe(true);
  });
  it("time deposits are fresh during the term and stale once matured", () => {
    const td = A({ id: "t" });
    const d = D([td], [V("t", "2026-01-15", 1)], { depositTerms: { t: [blankTerm(td, { start_date: "2026-01-15", maturity_date: "2027-01-15", principal: 1, rate: 5 })] } });
    expect(staleInfo(d, td, on)!.stale).toBe(false);
    const m = staleInfo(d, td, "2027-01-15")!;
    expect(m.stale).toBe(true);
    expect(m.reason).toBe("matured");
  });
  it("closed, not yet acquired and no value", () => {
    const closed = A({ id: "c", status: "closed", closed_on: "2026-05-01" }), later = A({ id: "l", acquired_on: "2027-01-01" }), none = A({ id: "n" });
    const d = D([closed, later, none], [V("c", "2026-01-01", 1)]);
    expect(staleList(d, on).map((s) => [s.a.id, s.reason])).toEqual([["n", "no_value"]]);
  });
  it("age labels", () => {
    expect(ageLabel(1)).toBe("1 day old");
    expect(ageLabel(244)).toBe("8 months old");
    expect(ageLabel(800)).toBe("2 years old");
  });
});

describe("what changed in a month", () => {
  it("the plan's dollar example splits into value and exchange rate", () => {
    const usd = A({ id: "u", currency: "USD" });
    const d = D([usd], [V("u", "2026-10-15", 10_000), V("u", "2026-11-20", 10_200)], {
      rates: { USD: [{ date: "2026-10-31", currency: "USD", rate: 57 }, { date: "2026-11-30", currency: "USD", rate: 58 }] },
    });
    const c = monthChange(d, "2026-11");
    expect(c.start).toBe("2026-10-31");
    expect(c.end).toBe("2026-11-30");
    expect(c.parts.value).toBeCloseTo(11_400, 6);
    expect(c.parts.fx).toBeCloseTo(10_200, 6);
    expect(c.change).toBeCloseTo(21_600, 6);
  });
  it("new, closed, loans paid down and carried values; parts add up to the change", () => {
    const keep = A({ id: "k" }), carry = A({ id: "c" }), fresh = A({ id: "n" }), sold = A({ id: "s", status: "closed", closed_on: "2026-11-10" });
    const loan = A({ id: "L", category_id: "liabilities" }), half = A({ id: "h", owner_share: 50 });
    const d = D([keep, carry, fresh, sold, loan, half], [
      V("k", "2026-10-01", 100_000), V("k", "2026-11-30", 110_000),
      V("c", "2026-09-01", 50_000),
      V("n", "2026-11-15", 30_000),
      V("s", "2026-10-01", 20_000),
      V("L", "2026-10-01", 500_000), V("L", "2026-11-05", 480_000),
      V("h", "2026-10-01", 1_000_000), V("h", "2026-11-30", 1_200_000),
    ]);
    const c = monthChange(d, "2026-11");
    expect(c.parts.value).toBe(10_000 + 100_000); // k, and half of h's 200,000
    expect(c.parts.added).toBe(30_000);
    expect(c.parts.closed).toBe(-20_000);
    expect(c.parts.loans).toBe(20_000);
    expect(c.parts.fx).toBe(0);
    const sum = Object.values(c.parts).reduce((s, v) => s + v, 0);
    expect(sum).toBeCloseTo(c.change, 6);
    expect(c.change).toBeCloseTo(totalsOn(d, "2026-11-30").netWorth - totalsOn(d, "2026-10-31").netWorth, 6);
    expect(c.carried.map((a) => a.id)).toEqual(["c"]);
    expect(c.movers[0].a.id).toBe("h");
  });
  it("a month in progress stops at today", () => {
    const d = D([A({ id: "k" })], [V("k", "2026-11-01", 1)]);
    expect(monthChange(d, "2026-12", "2026-12-13").end).toBe("2026-12-13");
    expect(changeBetween(d, "2026-10-31", "2026-11-30").parts.added).toBe(1);
  });
});
