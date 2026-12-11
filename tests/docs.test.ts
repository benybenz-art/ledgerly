import { describe, it, expect } from "vitest";
import { neededYear, defaultRules, missingDocs, docNeeds } from "../src/lib/docs";
import type { Asset, AttachmentMeta, Category } from "../src/lib/types";

const cat = (id: string, rules: any = null): Category => ({ id, name: id, icon: "x", color: "#000", sort: 1, is_liability: 0, institution_label: "", account_label: "", doc_kinds: [], doc_rules: rules });
const types = [
  { id: "t-td", category_id: "financial", name: "Time Deposit", icon: "", sort: 0 },
  { id: "t-bank", category_id: "financial", name: "Bank Account", icon: "", sort: 1 },
  { id: "t-mf", category_id: "financial", name: "Mutual Fund", icon: "", sort: 2 },
  { id: "t-hl", category_id: "property", name: "House and Lot", icon: "", sort: 0 },
];
const asset = (id: string, category_id: string, type_id: string | null, extra: Partial<Asset> = {}): Asset => ({ id, code: null, name: id, category_id, type_id, institution: null, account_no: null, currency: "PHP", acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: null, ...extra });
const file = (asset_id: string, kind: string, doc_date: string | null = null, added_at = "2026-03-01 10:00:00"): AttachmentMeta => ({ id: Math.random().toString(), asset_id, name: "f", kind, mime: "application/pdf", size: 1, doc_date, added_at });

describe("needed documents", () => {
  it("yearly documents are due after the payment month", () => {
    expect(neededYear(1, "2026-01-20")).toBe(2025);
    expect(neededYear(1, "2026-02-01")).toBe(2026);
    expect(neededYear(12, "2026-12-11")).toBe(2025);
  });
  it("defaults: TD needs a certificate, funds need the policy, bank accounts need nothing", () => {
    const r = defaultRules(cat("financial"), { types });
    expect(r).toEqual([{ kind: "Certificate", need: "once", types: ["t-td"] }, { kind: "Policy / contract", need: "once", types: ["t-mf"] }]);
    expect(defaultRules(cat("vehicles"), { types })).toEqual([]);
  });
  it("finds what's missing, honours labels, years, not-needed and closed assets", () => {
    const categories = [cat("financial"), cat("property")];
    const td = asset("td", "financial", "t-td"), bank = asset("bank", "financial", "t-bank"), home = asset("home", "property", "t-hl");
    const attachments = [file("td", "Certificate"), file("home", "Title"), file("home", "Property tax receipt", "2025-01-15")];
    const data = { types, categories, attachments } as any;
    expect(missingDocs(data, td, "2026-12-11")).toEqual([]);
    expect(missingDocs(data, bank, "2026-12-11")).toEqual([]);
    expect(missingDocs(data, home, "2026-12-11").map((m) => m.label)).toEqual(["Tax declaration", "2026 Property tax receipt"]);
    expect(missingDocs(data, home, "2026-01-10").map((m) => m.label)).toEqual(["Tax declaration"]);
    expect(missingDocs(data, { ...home, doc_skip: '["Tax declaration"]' }, "2026-01-10")).toEqual([]);
    expect(missingDocs(data, { ...home, status: "closed" }, "2026-12-11")).toEqual([]);
    expect(docNeeds(data, { ...home, acquired_on: "2027-02-01" }, "2026-12-11").map((n) => n.label)).toEqual(["Title", "Tax declaration"]);
  });
  it("saved rules replace the defaults", () => {
    const data = { types, categories: [cat("property", [{ kind: "Title", need: "once", types: [] }])], attachments: [] } as any;
    expect(missingDocs(data, asset("h", "property", "t-hl"), "2026-12-11").map((m) => m.label)).toEqual(["Title"]);
  });
});
