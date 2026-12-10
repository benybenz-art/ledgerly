import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { setBackendForTests } from "../src/lib/db";
import { ensureSchema, loadAll, saveBatch } from "../src/lib/repo";
import { readPlan, planStatements, exportWorkbook, stripSheetXml } from "../src/lib/excel";
import { totalsOn, valueOf, latestDate } from "../src/lib/valuation";
import { matches, normalize } from "../src/lib/search";
import { memoryBackend } from "./helpers";
import { addMonths, blankReminder, paymentsForMonth, paymentsEmail, markDoneStmts } from "../src/lib/reminders";
import { monthsLeft } from "../src/screens/AssetExtras";
import { parseShare, shareLabel } from "../src/lib/valuation";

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

describe("phase 1: owners, reminders, loans", () => {
  it("adds months without spilling into the next month", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-03-31", 12)).toBe("2027-03-31");
  });

  it("estimates months left on a loan: n = −ln(1 − rB/P) / ln(1 + r)", () => {
    // ₱1,000,000 at 6% a year, ₱11,102.05 a month is a 10-year loan: 120 payments.
    expect(monthsLeft(1_000_000, 11102.05, 6)).toBe(120);
    expect(monthsLeft(120_000, 10_000, 0)).toBe(12);
    expect(monthsLeft(1_000_000, 4_000, 6)).toBeNull(); // payment below the interest
  });

  it("migrates a vault, then counts owners and shares in net worth", async () => {
    setBackendForTests(await memoryBackend());
    await ensureSchema();
    let d = await loadAll();
    expect(d.owners.map((o) => o.id)).toEqual(["me"]);
    const corp = { id: "corp", name: "Sample Holdings Inc.", kind: "company" as const, in_net_worth: 0, sort: 1 };
    const mk = (id: string, owner_id: string | null, owner_share: number | null) => ({
      id, code: id, name: id, category_id: "financial", type_id: null, institution: null, account_no: null, currency: "PHP",
      acquired_on: null, acquisition_cost: null, status: "active" as const, closed_on: null, notes: null, owner_id, owner_share,
    });
    const { assetUpsertStmts, valuationUpsert, ownerUpsert, reminderSave } = await import("../src/lib/repo");
    await saveBatch([
      ownerUpsert(corp),
      ...assetUpsertStmts(mk("A1", null, null), {}), valuationUpsert("A1", "2026-12-01", 1000, null, null),
      ...assetUpsertStmts(mk("A2", null, 50), {}), valuationUpsert("A2", "2026-12-01", 4000, null, null),
      ...assetUpsertStmts(mk("A3", "corp", null), {}), valuationUpsert("A3", "2026-12-01", 9000, null, null),
    ]);
    d = await loadAll();
    expect(totalsOn(d, "2026-12-31").netWorth).toBe(1000 + 2000); // corporation shown separately, half of A2
    const all = totalsOn(d, "2026-12-31", undefined, { allOwners: true });
    expect(all.byOwner.corp).toBe(9000);

    // v3: co-owners are stored per asset; hidden flags exist.
    const { coOwnersStmts } = await import("../src/lib/repo");
    await saveBatch(coOwnersStmts("A2", [{ name: "Ana", share: 25 }, { name: "Ben", share: 25 }]));
    d = await loadAll();
    expect(d.coOwners.A2.map((c) => c.name)).toEqual(["Ana", "Ben"]);
    expect(d.categories.every((c) => c.hidden === 0)).toBe(true);
    expect(d.owners.map((o) => o.id)).toEqual(["me", "corp"]); // co-owners are not owners

    // Reminders: a monthly one lands in the assistant email; marking it done moves it a month.
    const r = { ...blankReminder({ title: "Car loan", amount: 15000, currency: "PHP", due_date: "2027-01-05", repeat: "monthly", for_assistant: 1 }) };
    await saveBatch([reminderSave(r), reminderSave({ ...blankReminder({ title: "Secret", due_date: "2027-01-20" }) })]);
    d = await loadAll();
    const lines = paymentsForMonth(d, "2027-01-01");
    expect(lines).toEqual([{ title: "Car loan", date: "2027-01-05", amount: 15000, currency: "PHP" }]);
    const mail = paymentsEmail(lines, "2027-01-01", "Ana");
    expect(mail.subject).toBe("Payments due: January 2027");
    expect(mail.body).toContain("- Car loan: ₱15,000, due Jan 5");
    expect(mail.body).not.toContain("Secret");
    await saveBatch(markDoneStmts(d.reminders.find((x) => x.title === "Car loan")!, "2027-01-04", 15000, null));
    d = await loadAll();
    expect(d.reminders.find((x) => x.title === "Car loan")!.due_date).toBe("2027-02-05");
    expect(d.reminderLog).toHaveLength(1);
  });
});

describe("ownership share input", () => {
  it("reads percents and fractions", () => {
    expect(parseShare("50")).toBe(50);
    expect(parseShare("33.333")).toBe(33.333);
    expect(parseShare("33.33%")).toBe(33.33);
    expect(parseShare("33.")).toBe(33);
    expect(parseShare("1/3")).toBeCloseTo(100 / 3, 12);
    expect(parseShare(" 2 / 3 ")).toBeCloseTo(200 / 3, 12);
    expect(parseShare("")).toBeNull();
    expect(parseShare("abc")).toBeNaN();
    expect(parseShare("150")).toBeNaN();
    expect(parseShare("0")).toBeNaN();
    expect(shareLabel(100 / 3)).toBe("33.33%");
    // A third of ₱3,000,000 counts as ₱1,000,000.
    expect(3_000_000 * (parseShare("1/3")! / 100)).toBeCloseTo(1_000_000, 6);
  });
});
