import { describe, it, expect } from "vitest";
import { extractDetails } from "../src/lib/extract";
import { planFromDocument, chosen, appendNote, depositFrom, type ReadContext } from "../src/lib/readdetails";
import type { Asset, AssetType, FieldDef } from "../src/lib/types";
import ocr from "./fixtures/ocr/ocr-lines.json";

const known = ["BDO-Makati", "RCBC-Ortigas", "Metrobank-Makati"];
const fields: FieldDef[] = [
  { id: "f-financial-maturity-date", category_id: "financial", label: "Maturity date", kind: "date", sort: 1 },
  { id: "f-property-area", category_id: "property", label: "Area (sqm)", kind: "number", sort: 1 },
];
const types: AssetType[] = [
  { id: "t-savings", category_id: "financial", name: "Savings", icon: "bank", sort: 0 },
  { id: "t-td", category_id: "financial", name: "Time Deposit", icon: "bank", sort: 1 },
];
const ctx = (extra: Partial<ReadContext> = {}): ReadContext => ({ fields, types, categoryId: "financial", today: "2026-12-12", ...extra });
const read = (f: string) => extractDetails((ocr as any)[f], known);
const get = (ps: { key: string }[], k: string) => ps.find((p) => p.key === k) as any;

describe("read details: new asset", () => {
  it("TD certificate fills bank, number, principal, maturity, and notes the rate", () => {
    const plan = planFromDocument(read("metrobank-td.png"), ctx());
    expect(plan.categoryId).toBe("financial");
    expect(plan.typeId).toBe("t-td");
    expect(plan.docKind).toBe("Certificate");
    const p = plan.proposals;
    expect(get(p, "institution").value).toBe("Metrobank-Makati");
    expect(get(p, "currency").value).toBe("USD");
    expect(get(p, "value").date).toBe("2026-01-15"); // principal as of the start date
    expect(get(p, "field:f-financial-maturity-date").value).toBe("2026-07-14");
    expect(get(p, "rate").value).toBe("3.75");
    expect(get(p, "notes")).toBeUndefined();
    expect(p.every((x) => x.on)).toBe(true);
    const c = chosen(p);
    expect(c.value!.amount).toBeGreaterThan(0);
    expect(c.fields["f-financial-maturity-date"]).toBe("2026-07-14");
    const dep = depositFrom(plan, c)!;
    expect(dep).toMatchObject({ start: "2026-01-15", maturity: "2026-07-14", rate: 3.75, principal: c.value!.amount });
    expect(depositFrom(plan, { ...c, rate: undefined })).toBeNull();
  });
  it("tax declaration goes to Real Property with market value and area", () => {
    const plan = planFromDocument(read("tax-declaration.png"), ctx());
    expect(plan.categoryId).toBe("property");
    expect(plan.docKind).toBe("Tax declaration");
    expect(get(plan.proposals, "value").label).toMatch(/market/i);
    expect(get(plan.proposals, "field:f-property-area")).toBeTruthy();
    expect(get(plan.proposals, "account_no")).toBeUndefined(); // TD no. is not a title number
    expect(get(plan.proposals, "notes").value).toMatch(/^Tax declaration/);
  });
  it("tax receipt: no value, paid amount in notes, file dated when paid", () => {
    const plan = planFromDocument(read("rpt-receipt.png"), ctx());
    expect(get(plan.proposals, "value")).toBeUndefined();
    expect(get(plan.proposals, "notes").value).toMatch(/^Property tax \d{4} paid/);
    expect(get(plan.proposals, "doc_date").value).toMatch(/^\d{4}-\d\d-\d\d$/);
  });
});

describe("read details: existing asset", () => {
  const asset: Asset = { id: "a1", code: "BANK-05-01", name: "Metrobank TD", category_id: "financial", type_id: "t-td", institution: "Metrobank-Makati",
    account_no: "999", currency: "USD", acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: "" } as Asset;
  it("keeps boxes that already differ unticked and shows what is there now", () => {
    const plan = planFromDocument(read("metrobank-td.png"), ctx({ asset, fieldValues: {} }));
    const acct = get(plan.proposals, "account_no");
    expect(acct.current).toBe("999");
    expect(acct.on).toBe(false);
    expect(get(plan.proposals, "institution").on).toBe(true); // same as now
    expect(get(plan.proposals, "field:f-financial-maturity-date").on).toBe(true); // empty now
    const later = planFromDocument(read("metrobank-td.png"), ctx({ asset, fieldValues: { "f-financial-maturity-date": "2026-01-14" } }));
    expect(get(later.proposals, "field:f-financial-maturity-date").on).toBe(true); // a certificate's dates belong together
    expect(get(plan.proposals, "name")).toBeUndefined();
    expect(get(plan.proposals, "currency")).toBeUndefined();
  });
  it("doesn't change the currency of an asset with a different one", () => {
    const plan = planFromDocument(read("metrobank-td.png"), ctx({ asset: { ...asset, currency: "PHP" } }));
    expect(get(plan.proposals, "currency")).toBeUndefined();
  });
  it("appends notes once", () => {
    expect(appendNote("Old note", "New")).toBe("Old note\nNew");
    expect(appendNote("Old note\nNew", "New")).toBe("Old note\nNew");
    expect(appendNote(null, "New")).toBe("New");
  });
});
