import { describe, it, expect } from "vitest";
import { acctLast4, searchAssets, startCategory, coverLine, subLine } from "../src/lib/picker";

const mk = (id: string, code: string, name: string, category_id: string, extra: any = {}) => ({
  id, code, name, category_id, type_id: null, institution: null, account_no: null, currency: "PHP", acquired_on: null,
  acquisition_cost: null, status: "active", closed_on: null, notes: null, owner_id: null, owner_share: null, ...extra,
});
const data: any = {
  categories: [
    { id: "financial", name: "Financial Assets", is_liability: 0 }, { id: "property", name: "Real Properties", is_liability: 0 },
    { id: "liabilities", name: "Liabilities", is_liability: 1 },
  ],
  types: [{ id: "t-car", category_id: "financial", name: "Vehicle" }],
  owners: [{ id: "me", name: "Personal" }, { id: "j", name: "Joint" }],
  assets: [
    mk("1", "BANK-01-01", "BDO Savings", "financial", { institution: "BDO Makati", account_no: "0012-3456-7890" }),
    mk("2", "MAK-01", "Condo Makati", "property", { owner_id: "j" }),
    mk("3", "BANK-01-02", "Makati time deposit", "financial"),
  ],
  fieldValues: { "2": { loc: "Salcedo Village" } },
  coOwners: {},
  policies: [{ id: "p1", insurer: "Malayan", kind: "Fire", status: "active", end_date: "2027-06-01", asset_ids: ["2"] },
             { id: "p2", insurer: "Pioneer", kind: "Earthquake", status: "active", end_date: null, asset_ids: ["2"] }],
};

describe("asset picker", () => {
  it("shows last 4 account digits but searches the full number", () => {
    expect(acctLast4("0012-3456-7890")).toBe("acct …7890");
    expect(searchAssets(data, data.assets, "345678").map((a: any) => a.id)).toEqual(["1"]);
  });
  it("searches location fields and owner, ignoring punctuation", () => {
    expect(searchAssets(data, data.assets, "salcedo").map((a: any) => a.id)).toEqual(["2"]);
    expect(searchAssets(data, data.assets, "joint").map((a: any) => a.id)).toEqual(["2"]);
    expect(searchAssets(data, data.assets, "bank0102")[0].id).toBe("3");
  });
  it("ranks ID matches before name matches", () => {
    expect(searchAssets(data, data.assets, "mak").map((a: any) => a.id)).toEqual(["2", "3", "1"]);
  });
  it("opens on a sensible category", () => {
    expect(startCategory(data, { policyKind: "Fire" })).toBe("property");
    expect(startCategory(data, { policyKind: "Vehicle" })).toBe("financial");
    expect(startCategory(data, { reminderKind: "loan" })).toBe("liabilities");
    expect(startCategory(data, { policyKind: "Life" })).toBeNull();
  });
  it("lists existing cover and the second line", () => {
    expect(coverLine(data, "2", "2026-12-10")).toBe("Covered by Malayan (Fire), Pioneer (Earthquake)");
    expect(coverLine(data, "2", "2026-12-10", "p1")).toBe("Covered by Pioneer (Earthquake)");
    expect(subLine(data, data.assets[0])).toBe("BANK-01-01 · BDO Makati · acct …7890 · Personal");
  });
});
