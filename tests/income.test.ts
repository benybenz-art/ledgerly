import { describe, it, expect } from "vitest";
import { incomeReport, gainsReport, signed } from "../src/lib/income";
import { blankTerm } from "../src/lib/deposits";
import type { Asset, Data, Valuation } from "../src/lib/types";

const A = (p: Partial<Asset>): Asset => ({
  id: "x", code: null, name: "X", category_id: "property", type_id: null, institution: null, account_no: null,
  currency: "PHP", acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: null, ...p,
});
const V = (asset_id: string, date: string, amount: number): Valuation => ({ id: asset_id + date, asset_id, date, amount, note: null, batch_id: null });
const L = (asset_id: string, date: string, kind: string, amount: number) => ({ id: asset_id + date + kind, asset_id, date, kind, amount, note: null });
const D = (assets: Asset[], vals: Valuation[], extra: Partial<Data> = {}): Data => {
  const valuations: Data["valuations"] = {};
  for (const v of [...vals].sort((x, y) => x.date.localeCompare(y.date))) (valuations[v.asset_id] ??= []).push(v);
  return {
    categories: [
      { id: "property", name: "Property", icon: "", color: "", sort: 1, is_liability: 0, institution_label: "", account_label: "", doc_kinds: [] },
      { id: "financial", name: "Financial", icon: "", color: "", sort: 2, is_liability: 0, institution_label: "", account_label: "", doc_kinds: [] },
      { id: "liabilities", name: "Liabilities", icon: "", color: "", sort: 9, is_liability: 1, institution_label: "", account_label: "", doc_kinds: [] },
    ],
    types: [], fields: [], assets, fieldValues: {}, valuations, rates: { USD: [{ date: "2026-01-01", currency: "USD", rate: 58 }] }, attachments: [], trash: [], owners: [], policies: [], reminders: [], reminderLog: [],
    loanPayments: {}, depositTerms: {}, coOwners: {},
    settings: { base_currency: "PHP", fallback_rates: {}, auto_lock_minutes: 5, backup_folder: null, fetch_rates: false, stale_days: 60, change_warning_pct: 30 } as Data["settings"],
    ...extra,
  };
};

describe("income and costs", () => {
  const condo = A({ id: "condo", owner_share: 50 });
  const loan = A({ id: "loan", category_id: "liabilities", secures_id: "condo" });
  const car = A({ id: "car", category_id: "liabilities" });
  const td = A({ id: "td", category_id: "financial", currency: "USD" });
  const d = D([condo, loan, car, td], [], {
    income: { condo: [L("condo", "2026-01-05", "rent", 30_000), L("condo", "2026-02-05", "rent", 30_000), L("condo", "2026-03-10", "dues", 4_000), L("condo", "2025-12-05", "rent", 30_000)] },
    loanPayments: {
      loan: [{ id: "p1", asset_id: "loan", date: "2026-01-15", amount: 20_000, interest: 8_000, principal: 12_000, note: null }, { id: "p2", asset_id: "loan", date: "2026-02-15", amount: 20_000, interest: null, principal: null, note: null }],
      car: [{ id: "p3", asset_id: "car", date: "2026-03-01", amount: 10_000, interest: 1_000, principal: 9_000, note: null }],
    },
    depositTerms: { td: [blankTerm(td, { start_date: "2026-01-01", maturity_date: "2026-07-01", principal: 10_000, rate: 4, outcome: "rolled", interest_received: 160 }), blankTerm(td, { start_date: "2026-07-01", maturity_date: "2027-01-01", principal: 10_160, rate: 4 })] },
  });
  it("adds rent, costs and loan interest per property, at your share", () => {
    const r = incomeReport(d, "2026");
    const c = r.rows.find((x) => x.asset.id === "condo")!;
    expect(c.income).toBe(30_000); // 2 × 30k × 50%, the 2025 rent left out
    expect(c.costs).toBe(-2_000);
    expect(c.loanInterest).toBe(-8_000); // the loan is yours in full; it secures the condo
    expect(c.paymentsWithoutInterest).toBe(1);
    expect(c.net).toBe(20_000);
    expect(c.months[0]).toEqual({ income: 15_000, costs: 0, interest: -8_000 });
    expect(r.unlinkedInterest).toBe(-1_000); // car loan
    expect(r.tdInterest).toBe(160 * 58); // only the term that matured in 2026, in pesos
    expect(r.net).toBe(20_000 - 1_000 + 160 * 58);
  });
  it("signs costs negative", () => {
    expect(signed({ kind: "repairs", amount: 500 })).toBe(-500);
    expect(signed({ kind: "rent", amount: 500 })).toBe(500);
  });
});

describe("gains", () => {
  it("unrealized, realized this year and change in the year", () => {
    const lot = A({ id: "lot", acquisition_cost: 1_000_000, acquired_on: "2020-01-01" });
    const sold = A({ id: "sold", acquisition_cost: 500_000, status: "closed", closed_on: "2026-06-30" });
    const noCost = A({ id: "nc" });
    const d = D([lot, sold, noCost], [V("lot", "2025-12-01", 1_400_000), V("lot", "2026-11-30", 1_500_000), V("sold", "2026-06-01", 650_000), V("nc", "2026-01-01", 10)]);
    const g = gainsReport(d, "2026-12-31");
    expect(g.unrealized).toBe(500_000);
    expect(g.realizedInYear).toBe(150_000);
    expect(g.changeInYear).toBe(100_000);
    expect(g.noCost).toBe(1);
    expect(g.rows.find((r) => r.asset.id === "lot")!.pct).toBe(50);
  });
});
