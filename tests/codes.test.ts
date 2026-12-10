import { describe, it, expect } from "vitest";
import { parseCode, nextInGroup, nextGroup, suggestCodes, completePrefix, findDuplicate } from "../src/lib/codes";

const banks = ["BANK-01-01", "BANK-01-02", "BANK-07-01", "BANK-07-03", "BANK-03-01"];
describe("asset IDs", () => {
  it("parses head, number and width", () => {
    expect(parseCode("BANK-07-03")).toEqual({ head: "BANK-07-", num: 3, width: 2, tail: "" });
    expect(parseCode("CEB-001")).toEqual({ head: "CEB-", num: 1, width: 3, tail: "" });
    expect(parseCode("HOUSE")).toBeNull();
  });
  it("continues a group and starts a new one", () => {
    expect(nextInGroup(banks, "BANK-07-")).toBe("BANK-07-04");
    expect(nextInGroup(banks, "BANK-01-")).toBe("BANK-01-03");
    expect(nextGroup(banks, "BANK-01-02")).toBe("BANK-08-01");
    expect(nextGroup(["AXA-01-02", "AXA-02-01"], "AXA-01-02")).toBe("AXA-03-01");
    expect(nextGroup(["MAK-01"], "MAK-01")).toBeNull();
  });
  it("keeps each prefix's own digit width", () => {
    const props = ["MAK-01", "MAK-02", "CEB-001"];
    expect(nextInGroup(props, "CEB-")).toBe("CEB-002");
    expect(nextInGroup(props, "MAK-")).toBe("MAK-03");
    expect(nextInGroup(["A009"], "A")).toBe("A010");
  });
  it("suggests from a base and skips taken codes", () => {
    const s = suggestCodes(banks, banks, "BANK-07-01");
    expect(s.map((x) => x.code)).toEqual(["BANK-07-04", "BANK-08-01"]);
    expect(suggestCodes([], [])).toEqual([]);
  });
  it("completes a typed prefix", () => {
    expect(completePrefix("CEB", ["MAK-01", "CEB-001"], ["MAK-01", "CEB-001"])).toBe("CEB-002");
    expect(completePrefix("BAG", ["MAK-01"], ["MAK-01"])).toBe("BAG-01");
    expect(completePrefix("BAG-02", ["MAK-01"], ["MAK-01"])).toBeNull();
  });
  it("finds duplicates ignoring case and spaces", () => {
    const a = [{ id: "1", code: "BANK-01-01" }, { id: "2", code: null }];
    expect(findDuplicate(" bank-01-01 ", a)?.id).toBe("1");
    expect(findDuplicate("BANK-01-01", a, "1")).toBeUndefined();
  });
});

import { parseCoOwners, coOwnersText } from "../src/lib/excel";
describe("co-owners in Excel", () => {
  it("round-trips names and exact shares", () => {
    const list = parseCoOwners("Ana Santos 33.3333%; Ben 1/3; bad");
    expect(list.map((c) => c.name)).toEqual(["Ana Santos", "Ben"]);
    expect(list[1].share).toBeCloseTo(100 / 3, 6);
    expect(coOwnersText(list)).toBe("Ana Santos 33.3333%; Ben 33.3333%");
  });
});

import { fitWithin } from "../src/lib/images";
describe("photo shrinking", () => {
  it("fits the long side to 2,500 px and never enlarges", () => {
    expect(fitWithin(4032, 3024, 2500)).toEqual({ w: 2500, h: 1875, scale: 2500 / 4032 });
    expect(fitWithin(3024, 4032, 2500).h).toBe(2500);
    expect(fitWithin(1200, 800, 2500)).toEqual({ w: 1200, h: 800, scale: 1 });
  });
});
