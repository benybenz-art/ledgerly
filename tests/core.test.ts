import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { setBackendForTests } from "../src/lib/db";
import { ensureSchema, loadAll, saveBatch } from "../src/lib/repo";
import { readPlan, planStatements, exportWorkbook, stripSheetXml } from "../src/lib/excel";
import { totalsOn, valueOf, latestDate } from "../src/lib/valuation";
import { matches, normalize } from "../src/lib/search";
import { memoryBackend } from "./helpers";

// The sample workbook is not committed; point LEDGERLY_SAMPLE at it to run the import tests.
const SAMPLE = process.env.LEDGERLY_SAMPLE ?? "";

describe("search ignores punctuation", () => {
  it("normalizes", () => {
    expect(normalize("XXXX-1001-001")).toBe("xxxx1001001");
    expect(normalize("TD-****-2003")).toBe("td2003");
  });
  it("matches account numbers typed without dashes", () => {
    const f = ["Emergency Fund Time Deposit", "Fictional Savings Bank", "TD-XXXX-2003"];
    expect(matches("2003", f)).toBe(true);
    expect(matches("tdxxxx2003", f)).toBe(true);
    expect(matches("td-xxxx 2003", f)).toBe(true);
    expect(matches("fictional time", f)).toBe(true);
    expect(matches("payroll", f)).toBe(false);
  });
});

describe.skipIf(!existsSync(SAMPLE))("import of the Excel tracker", () => {
  let data: Awaited<ReturnType<typeof loadAll>>;
  beforeAll(async () => {
    setBackendForTests(await memoryBackend());
    await ensureSchema();
    const buf = readFileSync(SAMPLE);
    const plan = await readPlan(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    expect(plan.source).toBe("workbook");
    expect(plan.assets).toHaveLength(15);
    expect(plan.check?.total).toBe(55301820);
    const { stmts, added } = planStatements(plan, await loadAll());
    expect(added).toBe(15);
    await saveBatch(stmts);
    data = await loadAll();
  });

  it("reproduces the workbook totals on 2026-09-30", () => {
    expect(latestDate(data)).toBe("2026-09-30");
    const t = totalsOn(data, "2026-09-30");
    expect(Math.round(t.netWorth)).toBe(55301820);
    const fin = data.categories.find((c) => c.name === "Financial Assets")!.id;
    const prop = data.categories.find((c) => c.name === "Real Property")!.id;
    expect(Math.round(t.byCategory[fin])).toBe(5431820);
    expect(Math.round(t.byCategory[prop])).toBe(49870000);
  });

  it("matches the workbook's monthly financial totals (Dashboard line chart)", () => {
    const fin = data.categories.find((c) => c.name === "Financial Assets")!.id;
    const expected: Record<string, number> = {
      "2026-01-31": 3281860, "2026-02-28": 3361147.5, "2026-03-31": 4877542, "2026-04-30": 5013853.5, "2026-05-31": 5024080.5,
      "2026-06-30": 5200472, "2026-07-31": 5214846.75, "2026-08-31": 5301904, "2026-09-30": 5431820,
    };
    for (const [d, v] of Object.entries(expected)) expect(totalsOn(data, d).byCategory[fin]).toBeCloseTo(v, 2);
  });

  it("carries values forward and marks missing ones", () => {
    const a3 = data.assets.find((a) => a.code === "A003")!;
    const v = valueOf(data, a3, "2026-09-30");
    expect(v.status).toBe("carried");
    expect(v.valuedOn).toBe("2026-07-31");
    const a8 = data.assets.find((a) => a.code === "A008")!;
    expect(valueOf(data, a8, "2026-02-28").status).toBe("no_value");
    const p1 = data.assets.find((a) => a.code === "P001")!;
    expect(valueOf(data, p1, "2015-01-01").status).toBe("not_acquired");
  });

  it("exports and re-imports without changing totals", async () => {
    const bytes = await exportWorkbook(data, "2026-09-30");
    const plan = await readPlan(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(plan.source).toBe("ledgerly");
    setBackendForTests(await memoryBackend());
    await ensureSchema();
    const { stmts } = planStatements(plan, await loadAll());
    await saveBatch(stmts);
    const again = await loadAll();
    expect(Math.round(totalsOn(again, "2026-09-30").netWorth)).toBe(55301820);
    expect(again.assets).toHaveLength(15);
  });
});

describe("import robustness", () => {
  it("drops dropdown, color-rule and extension ranges the reader would expand cell by cell", () => {
    const xml = `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><conditionalFormatting sqref="C:XFD"><cfRule type="expression"><formula>1</formula></cfRule></conditionalFormatting><dataValidations count="1"><dataValidation sqref="A1:XFD1048576" type="list"><formula1>X</formula1></dataValidation></dataValidations><drawing r:id="rId1"/><extLst><ext uri="x"><x14:dataValidations/></ext></extLst></worksheet>`;
    const out = stripSheetXml(xml);
    expect(out).toBe(`<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`);
  });
});
