import { describe, it, expect } from "vitest";
import { institutionList, matchInstitutions, didYouMean, suggestForInstitution, normInst } from "../src/lib/institutions";

const A = (id: string, code: string | null, institution: string | null, category_id = "financial") => ({ id, code, institution, category_id });
const assets = [
  A("1", "BANK-05-01", "BDO-Makati"),
  A("2", "BANK-05-02", "BDO-Makati"),
  A("3", "BANK-07-01", "RCBC-Ayala"),
  A("4", "BANK-07-03", "RCBC-Ayala"),
  A("5", "BANK-03-01", "Metrobank-Makati"),
  A("6", "P001", "Makati City", "property"),
  A("7", null, "BPI-Ortigas"),
];

describe("institution autocomplete", () => {
  it("ignores capitals, dashes and spaces", () => {
    expect(normInst("BDO - Makati")).toBe(normInst("bdo-makati"));
  });
  it("lists institutions with their IDs", () => {
    const l = institutionList(assets);
    const bdo = l.find((i) => i.name === "BDO-Makati")!;
    expect(bdo.codes).toEqual(["BANK-05-01", "BANK-05-02"]);
    expect(l.find((i) => i.name === "BPI-Ortigas")!.codes).toEqual([]);
  });
  it("'Mak' finds Makati names, same category first", () => {
    const m = matchInstitutions(institutionList(assets), "Mak", "financial");
    expect(m.map((x) => x.name)).toEqual(["BDO-Makati", "Metrobank-Makati", "Makati City"]);
    expect(m[2].sameCategory).toBe(false);
    // In Real Property, the property location comes first.
    expect(matchInstitutions(institutionList(assets), "mak", "property")[0].name).toBe("Makati City");
  });
  it("suggests the existing spelling for a near miss", () => {
    const l = institutionList(assets);
    expect(didYouMean(l, "BDO Makati")?.name).toBe("BDO-Makati");
    expect(didYouMean(l, "BDO-Makatti")?.name).toBe("BDO-Makati");
    expect(didYouMean(l, "BDO-Makati")).toBeNull();
    expect(didYouMean(l, "Security Bank")).toBeNull();
  });
});

describe("ID from institution", () => {
  it("same branch gets the next account number", () => {
    const s = suggestForInstitution(assets, "financial", "BDO-Makati");
    expect(s[0].code).toBe("BANK-05-03");
    expect(s[0].label).toBe("Next at BDO-Makati");
  });
  it("matches the institution even if spelled with a space", () => {
    expect(suggestForInstitution(assets, "financial", "bdo makati")[0].code).toBe("BANK-05-03");
  });
  it("a new institution gets the next branch number", () => {
    const s = suggestForInstitution(assets, "financial", "BDO-Ortigas");
    expect(s[0].code).toBe("BANK-08-01");
    expect(s[0].label).toBe("New group for BDO-Ortigas");
  });
  it("continues the group of the newest ID when a bank has two groups", () => {
    const two = [...assets, A("8", "BANK-09-01", "BDO-Makati")];
    expect(suggestForInstitution(two, "financial", "BDO-Makati")[0].code).toBe("BANK-09-02");
  });
  it("an institution with no IDs yet starts a new group", () => {
    expect(suggestForInstitution(assets, "financial", "BPI-Ortigas")[0].code).toBe("BANK-08-01");
  });
  it("no institution: continue the latest ID as before", () => {
    expect(suggestForInstitution(assets, "financial", "")[0].code).toBe("BANK-07-04");
  });
  it("flat IDs with no groups just continue", () => {
    const flat = [A("1", "A001", "BDO"), A("2", "A002", "RCBC")];
    expect(suggestForInstitution(flat, "financial", "BPI")[0].code).toBe("A003");
  });
  it("leaves out the asset being edited", () => {
    expect(suggestForInstitution(assets, "financial", "BDO-Makati", "2")[0].code).toBe("BANK-05-02");
  });
});
