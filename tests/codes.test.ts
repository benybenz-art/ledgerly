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

import { imagesToPdf } from "../src/lib/pdf";
describe("combine into PDF", () => {
  it("makes one page per photo, in order", async () => {
    const jpg = Uint8Array.from(atob("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAeACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+ZP3EKKKKACiiigAooooAKKKKACiiigD/9k="), (c) => c.charCodeAt(0)); // 40×30 red JPEG
    const pdf = await imagesToPdf([{ bytes: jpg, mime: "image/jpeg" }, { bytes: jpg, mime: "image/jpeg" }]);
    const { PDFDocument } = await import("pdf-lib");
    const d = await PDFDocument.load(pdf);
    expect(d.getPageCount()).toBe(2);
    expect(Math.round(d.getPage(0).getWidth())).toBe(842);
  });
});
