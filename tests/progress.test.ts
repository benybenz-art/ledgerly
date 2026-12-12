import { describe, it, expect } from "vitest";
import { gapsOf, entryProgress } from "../src/lib/progress";
import type { Asset, Data } from "../src/lib/types";

const asset = (p: Partial<Asset>): Asset => ({
  id: "x", code: "BANK-01-01", name: "X", category_id: "financial", type_id: "t-bank-account", institution: "BDO", account_no: "123",
  currency: "PHP", acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: null, ...p,
});
const base = (assets: Asset[], extra: Partial<Data> = {}): Data => ({
  categories: [
    { id: "financial", name: "Financial", icon: "bank", color: "", sort: 1, is_liability: 0, institution_label: "Institution", account_label: "Account number", doc_kinds: [] },
    { id: "property", name: "Real Property", icon: "house", color: "", sort: 2, is_liability: 0, institution_label: "Location", account_label: "Title number", doc_kinds: [], doc_rules: [] },
  ],
  types: [{ id: "t-bank-account", category_id: "financial", name: "Bank Account", icon: "", sort: 0 }, { id: "t-td", category_id: "financial", name: "Time Deposit", icon: "", sort: 1 }],
  fields: [{ id: "f-mat", category_id: "financial", label: "Maturity date", kind: "date", sort: 1 }],
  assets, fieldValues: {}, valuations: Object.fromEntries(assets.map((a) => [a.id, [{ id: "v", asset_id: a.id, date: "2026-01-01", amount: 1, note: null, batch_id: null }]])),
  rates: {}, attachments: [], trash: [], owners: [], policies: [], reminders: [], reminderLog: [], loanPayments: {}, depositTerms: {}, coOwners: {},
  settings: { base_currency: "PHP", fallback_rates: {}, auto_lock_minutes: 5, backup_folder: null, fetch_rates: false, stale_days: 60, change_warning_pct: 30 },
  ...extra,
});

describe("data-entry progress", () => {
  it("a complete bank account has no gaps", () => {
    const a = asset({});
    expect(gapsOf(base([a]), a, "2026-12-12")).toEqual([]);
  });
  it("finds missing value, ID, institution and account number", () => {
    const a = asset({ code: null, institution: " ", account_no: null });
    const d = base([a]);
    d.valuations = {};
    expect(gapsOf(d, a, "2026-12-12").map((g) => g.check)).toEqual(["value", "id", "institution", "account"]);
  });
  it("time deposits need a maturity date; certificates count as documents", () => {
    const a = asset({ type_id: "t-td" });
    const g = gapsOf(base([a]), a, "2026-12-12");
    expect(g.map((x) => x.check)).toEqual(["docs", "maturity"]);
    expect(g[0].detail).toBe("Certificate");
    const d = base([a], { fieldValues: { x: { "f-mat": "2027-03-01" } } });
    expect(gapsOf(d, a, "2026-12-12").map((x) => x.check)).toEqual(["docs"]);
  });
  it("property needs acquired date and cost, using the category's labels", () => {
    const a = asset({ category_id: "property", type_id: null, account_no: null, acquired_on: "2010-01-01" });
    const g = gapsOf(base([a]), a, "2026-12-12");
    expect(g.map((x) => x.label)).toEqual(["Title number", "Purchase price"]);
  });
  it("'not needed' hides a check; closed assets are left out", () => {
    const a = asset({ account_no: null, entry_skip: '["account"]' });
    const b = asset({ id: "y", code: null, status: "closed" });
    const p = entryProgress(base([a, b]), "2026-12-12");
    expect(p.total).toBe(1);
    expect(p.complete).toBe(1);
    expect(p.groups).toEqual([]);
  });
  it("groups assets by what's missing", () => {
    const a = asset({ code: null }), b = asset({ id: "y", code: null, account_no: "" });
    const p = entryProgress(base([a, b]), "2026-12-12");
    expect(p.groups.map((g) => [g.check.id, g.assets.length])).toEqual([["id", 2], ["account", 1]]);
  });
});
