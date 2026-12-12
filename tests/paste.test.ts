import { describe, it, expect } from "vitest";
import { parsePaste, readAmount, splitCells } from "../src/lib/paste";

const assets = [
  { id: "a", code: "BANK-05-01", name: "BDO Savings", status: "active" },
  { id: "b", code: "BANK-05-02", name: "BDO TD", status: "active" },
  { id: "c", code: "BANK-07-01", name: "RCBC TD", status: "active" },
  { id: "d", code: "BANK-03-01", name: "Old account", status: "closed" },
];
const order = ["a", "b", "c"];

describe("reading amounts", () => {
  it("reads the usual Excel and peso formats", () => {
    expect(readAmount("1,234.50")).toBe(1234.5);
    expect(readAmount("₱1,234")).toBe(1234);
    expect(readAmount("PHP 2,000,000.00")).toBe(2000000);
    expect(readAmount("$ 99")).toBe(99);
    expect(readAmount("(1,234)")).toBe(-1234);
    expect(readAmount("-500")).toBe(-500);
    expect(readAmount("  ")).toBeNull();
    expect(Number.isNaN(readAmount("abc") as number)).toBe(true);
    expect(Number.isNaN(readAmount("1,2a3") as number)).toBe(true);
  });
  it("splits Windows and Mac line endings", () => {
    expect(splitCells("A\t1\r\nB\t2\r\n")).toEqual([["A", "1"], ["B", "2"]]);
  });
});

describe("paste with an ID column", () => {
  it("matches by ID in any order, dashes optional", () => {
    const r = parsePaste("BANK0701\t3,000\nBANK-05-01\t1,000.50", assets, order);
    expect(r.mode).toBe("by_id");
    expect(r.rows.map((x) => [x.assetId, x.amount, x.problem])).toEqual([["c", 3000, null], ["a", 1000.5, null]]);
  });
  it("skips a header row and blank values, and finds the value column after a name", () => {
    const r = parsePaste("ID\tName\tValue\nBANK-05-01\tBDO Savings\t100\nBANK-05-02\tBDO TD\t\n", assets, order);
    expect(r.skippedHeader).toBe(true);
    expect(r.rows.map((x) => [x.assetId, x.amount])).toEqual([["a", 100], ["b", null]]);
  });
  it("takes a text column after the value as a note", () => {
    const r = parsePaste("BANK-05-01\t100\tQ3 statement", assets, order);
    expect(r.rows[0].note).toBe("Q3 statement");
  });
  it("flags unknown IDs, duplicates, closed assets and non-numbers", () => {
    const r = parsePaste("BANK-99-01\t1\nBANK-05-01\t1\nBANK-05-01\t2\nBANK-03-01\t5\nBANK-07-01\tn/a", assets, order);
    expect(r.rows.map((x) => x.problem)).toEqual(["unknown_id", "duplicate", "duplicate", "closed", "not_number"]);
  });
  it("flags assets not in today's list", () => {
    const r = parsePaste("BANK-07-01\t1", assets, order, null, new Set(["a", "b"]));
    expect(r.rows[0].problem).toBe("closed");
  });
});

describe("paste a single column", () => {
  it("fills in screen order from the starting row", () => {
    const r = parsePaste("200\n\n300", assets, order, "b");
    expect(r.mode).toBe("in_order");
    expect(r.rows.map((x) => [x.assetId, x.amount])).toEqual([["b", 200], ["c", null], [null, 300]]);
    expect(r.rows[2].problem).toBe("no_row");
  });
  it("skips a header", () => {
    const r = parsePaste("Value\n1\n2", assets, order);
    expect(r.skippedHeader).toBe(true);
    expect(r.rows.map((x) => x.assetId)).toEqual(["a", "b"]);
  });
});
