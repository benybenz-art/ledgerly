import { describe, it, expect } from "vitest";
import { setBackendForTests } from "../src/lib/db";
import { ensureSchema, loadAll, saveBatch } from "../src/lib/repo";
import { memoryBackend } from "./helpers";
import { totalsOn, ownerValueOn } from "../src/lib/valuation";
import { lookThrough, wouldLoop, untracked } from "../src/lib/ownership";
import { changeBetween } from "../src/lib/changes";
import type { Asset, Data, Holding, Owner, Valuation } from "../src/lib/types";

const A = (p: Partial<Asset>): Asset => ({
  id: "x", code: null, name: "X", category_id: "financial", type_id: null, institution: null, account_no: null,
  currency: "PHP", acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: null, ...p,
});
const V = (asset_id: string, date: string, amount: number): Valuation => ({ id: asset_id + date, asset_id, date, amount, note: null, batch_id: null });
const O = (id: string, kind: Owner["kind"] = "company"): Owner => ({ id, name: id, kind, in_net_worth: 0, sort: 0 });
const H = (company_id: string, holder_id: string, share: number): Holding => ({ id: company_id + holder_id, company_id, holder_id, share, sort: 0 });
const D = (assets: Asset[], vals: Valuation[], extra: Partial<Data> = {}): Data => {
  const valuations: Data["valuations"] = {};
  for (const v of [...vals].sort((x, y) => x.date.localeCompare(y.date))) (valuations[v.asset_id] ??= []).push(v);
  return {
    categories: [
      { id: "financial", name: "Financial", icon: "", color: "", sort: 1, is_liability: 0, institution_label: "", account_label: "", doc_kinds: [] },
      { id: "liabilities", name: "Liabilities", icon: "", color: "", sort: 9, is_liability: 1, institution_label: "", account_label: "", doc_kinds: [] },
    ],
    types: [], fields: [], assets, fieldValues: {}, valuations, rates: {}, attachments: [], trash: [], owners: [O("me", "personal"), O("ana", "personal"), O("hold"), O("alpha"), O("beta")],
    policies: [], reminders: [], reminderLog: [], loanPayments: {}, depositTerms: {}, coOwners: {},
    settings: { base_currency: "PHP", fallback_rates: {}, auto_lock_minutes: 5, backup_folder: null, fetch_rates: false, stale_days: 60, change_warning_pct: 30 } as Data["settings"],
    ...extra,
  };
};

// Benz's example: Holding owns 100% of Alpha and 60% of Beta. You own 70% of Holding, Ana 30%.
const day = "2026-12-31";
const base = () => D(
  [A({ id: "cash" }), A({ id: "h1", owner_id: "hold" }), A({ id: "a1", owner_id: "alpha" }), A({ id: "aloan", owner_id: "alpha", category_id: "liabilities" }), A({ id: "b1", owner_id: "beta" })],
  [V("cash", "2026-12-01", 1_000), V("h1", "2026-12-01", 10_000), V("a1", "2026-12-01", 50_000), V("aloan", "2026-12-01", 20_000), V("b1", "2026-12-01", 100_000)],
  { holdings: [H("hold", "me", 70), H("hold", "ana", 30), H("alpha", "hold", 100), H("beta", "hold", 60)] },
);

describe("look-through ownership", () => {
  it("values each corporation from its assets and holdings", () => {
    const d = base();
    expect(ownerValueOn(d, "alpha", day).value).toBe(30_000); // 50k − 20k loan
    expect(ownerValueOn(d, "beta", day).value).toBe(100_000);
    expect(ownerValueOn(d, "hold", day).value).toBe(10_000 + 30_000 + 60_000);
    expect(untracked(d, "beta")).toBe(40); // Holding has 60%, the rest is not tracked
    expect(untracked(d, "hold")).toBe(0);
  });
  it("gives each person their part through every level", () => {
    const d = base();
    expect(totalsOn(d, day).netWorth).toBeCloseTo(1_000 + 0.7 * 100_000);
    expect(totalsOn(d, day, undefined, { owner: "ana" }).netWorth).toBeCloseTo(0.3 * 100_000);
    expect(lookThrough(d, "me", day).weights.get("b1")).toBeCloseTo(0.7 * 0.6);
    // Liabilities stay liabilities in the breakdown.
    expect(totalsOn(d, day).liabilities).toBeCloseTo(0.7 * 20_000);
  });
  it("uses a typed-in value instead of the assets from its date", () => {
    const d = base();
    d.ownerValues = { alpha: [{ id: "v", owner_id: "alpha", date: "2026-12-15", amount: 80_000, note: null }] };
    expect(ownerValueOn(d, "alpha", day).value).toBe(80_000);
    expect(ownerValueOn(d, "alpha", day).computed).toBe(30_000);
    expect(ownerValueOn(d, "alpha", "2026-12-10").value).toBe(30_000); // before the typed value
    const t = totalsOn(d, day);
    expect(t.netWorth).toBeCloseTo(1_000 + 0.7 * (10_000 + 80_000 + 60_000));
    expect(t.typed).toEqual([{ id: "alpha", amount: expect.closeTo(56_000) }]);
    // What changed adds up even when a typed value starts in the period.
    const c = changeBetween(d, "2026-12-10", day);
    const sum = Object.values(c.parts).reduce((x, y) => x + y, 0);
    expect(sum).toBeCloseTo(c.change);
    expect(c.change).toBeCloseTo(0.7 * (80_000 - 30_000));
  });
  it("counts a co-owner's part for the owner they are linked to", () => {
    const d = base();
    d.assets.push(A({ id: "condo", owner_share: 50 }));
    d.valuations.condo = [V("condo", "2026-12-01", 8_000)];
    d.coOwners = { condo: [{ id: "c", asset_id: "condo", name: "Ana", share: 50, sort: 0, owner_id: "ana" }] };
    expect(totalsOn(d, day, undefined, { owner: "ana" }).netWorth).toBeCloseTo(0.3 * 100_000 + 4_000);
    expect(totalsOn(d, day).netWorth).toBeCloseTo(1_000 + 0.7 * 100_000 + 4_000);
  });
  it("blocks circular ownership", () => {
    const d = base();
    expect(wouldLoop(d, "hold", "alpha")).toBe(true); // Alpha can't own part of Holding: Holding owns Alpha
    expect(wouldLoop(d, "hold", "hold")).toBe(true);
    expect(wouldLoop(d, "beta", "alpha")).toBe(false); // sister companies are fine
    expect(wouldLoop(d, "alpha", "me")).toBe(false);
  });
  it("keeps the old rule when there are no holdings: other owners are shown separately", () => {
    const d = base();
    d.holdings = [];
    expect(totalsOn(d, day).netWorth).toBe(1_000);
    expect(totalsOn(d, day, undefined, { allOwners: true }).byOwner.beta).toBe(100_000);
  });
});

describe("v9 update keeps totals", () => {
  it("turns 'counted in my net worth' owners into you owning 100% of them", async () => {
    const b = await memoryBackend();
    setBackendForTests(b);
    await ensureSchema();
    // Pretend the vault is at v8 with two owners: Joint (counted) and a corporation (shown separately).
    await saveBatch([
      { sql: "DELETE FROM holdings" }, { sql: "INSERT OR REPLACE INTO meta VALUES ('schema_version','8')" },
      { sql: "INSERT INTO owners VALUES ('j','Joint','joint',1,1)" }, { sql: "INSERT INTO owners VALUES ('c','Corp','company',0,2)" },
      { sql: "INSERT INTO owners VALUES ('p','Spouse','personal',1,3)" },
      { sql: "DROP TABLE holdings" }, { sql: "DROP TABLE owner_values" },
      // Later versions too, so they can run again.
      { sql: "DROP TABLE income" }, { sql: "ALTER TABLE assets DROP COLUMN secures_id" },
    ]);
    // asset_coowners.owner_id already exists from v9; recreate it without the column like v8 had.
    await saveBatch([
      { sql: "DROP TABLE asset_coowners" },
      { sql: "CREATE TABLE asset_coowners (id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, name TEXT NOT NULL, share REAL NOT NULL, sort INTEGER NOT NULL DEFAULT 0)" },
    ]);
    await ensureSchema();
    const d = await loadAll();
    expect(d.holdings!.map((h) => [h.company_id, h.holder_id, h.share]).sort()).toEqual([["j", "me", 100], ["p", "me", 100]]);
    expect(d.owners.find((o) => o.id === "p")!.kind).toBe("other"); // a counted "person" becomes a holder you own
  });
});
