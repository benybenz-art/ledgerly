import { describe, it, expect } from "vitest";
import { termStmtsFromRead, termMath, maturityFrom, rolloverDraft, termFromNotes, depositSummary, undoRolloverStmts, rolloverStmts, blankTerm, type DepositTerm } from "../src/lib/deposits";
import type { Asset, Data } from "../src/lib/types";

const asset = { id: "a1", name: "BDO TD", category_id: "financial", currency: "PHP", status: "active", account_no: "TD-1" } as Asset;
const t = (p: Partial<DepositTerm> = {}): DepositTerm => blankTerm(asset, { start_date: "2026-03-05", maturity_date: "2027-03-05", term_n: 365, term_unit: "days", principal: 1_000_000, rate: 5.5, ...p });

describe("interest, tax and net yield", () => {
  it("the plan's example: 1,000,000 at 5.5% for 365 days", () => {
    const m = termMath(t());
    expect(m.days).toBe(365);
    expect(m.gross).toBe(55_000);
    expect(m.tax).toBe(11_000);
    expect(m.net).toBe(44_000);
    expect(m.netYield).toBe(4.4);
    expect(m.atMaturity).toBe(1_044_000);
  });
  it("360-day basis gives a bit more", () => {
    expect(termMath(t({ basis: 360 })).gross).toBe(55_763.89); // 1,000,000 × 5.5% × 365 ÷ 360
  });
  it("counts real days, including Feb 29", () => {
    const m = termMath(t({ start_date: "2028-01-01", maturity_date: "2029-01-01" }));
    expect(m.days).toBe(366);
    expect(m.gross).toBe(55_150.68);
  });
  it("exempt deposits have no tax", () => {
    const m = termMath(t({ tax_rate: 0 }));
    expect(m.tax).toBe(0);
    expect(m.net).toBe(55_000);
    expect(m.netYield).toBe(5.5);
  });
  it("180-day dollar deposit", () => {
    const m = termMath(t({ principal: 20_000, rate: 3.75, start_date: "2026-01-15", maturity_date: "2026-07-14" }));
    expect(m.days).toBe(180);
    expect(m.gross).toBe(369.86);
    expect(m.tax).toBe(73.97);
    expect(m.net).toBe(295.89);
  });
});

describe("maturity dates", () => {
  it("days, months and years", () => {
    expect(maturityFrom("2026-03-05", 180, "days")).toBe("2026-09-01");
    expect(maturityFrom("2026-03-05", 6, "months")).toBe("2026-09-05");
    expect(maturityFrom("2026-08-31", 6, "months")).toBe("2027-02-28"); // month end
    expect(maturityFrom("2028-02-29", 1, "years")).toBe("2029-02-28");
  });
});

describe("rollover", () => {
  it("interest added: new principal = old principal + interest after tax, same term", () => {
    const old = t({ term_n: 6, term_unit: "months", start_date: "2026-03-05", maturity_date: "2026-09-05", rate: 4.25, principal: 500_000 });
    const n = rolloverDraft(old);
    const m = termMath(old);
    expect(n.start_date).toBe("2026-09-05");
    expect(n.maturity_date).toBe("2027-03-05");
    expect(n.principal).toBe(500_000 + m.net);
    expect(n.id).not.toBe(old.id);
    expect(n.outcome).toBeNull();
  });
  it("interest paid out keeps the principal", () => {
    expect(rolloverDraft(t(), "paid").principal).toBe(1_000_000);
  });
  it("records the value on the new start date, updates the maturity box, and can be undone", () => {
    const old = t();
    const next = rolloverDraft(old);
    const fields = [{ id: "f-financial-maturity-date", category_id: "financial", label: "Maturity date", kind: "date", sort: 1 }] as Data["fields"];
    const vals: any[] = [];
    const st = rolloverStmts({ fields }, asset, old, next, 44_000, (id, d, amt, note) => { vals.push([id, d, amt, note]); return { sql: "VAL" }; });
    expect(vals).toEqual([["a1", "2027-03-05", 1_044_000, "rolled over"]]);
    expect(st.some((s) => s.sql.includes("field_values") && s.params?.[2] === next.maturity_date)).toBe(true);
    const data = { fields, depositTerms: { a1: [{ ...old, outcome: "rolled" as const, interest_received: 44_000 }, next] } };
    const undo = undoRolloverStmts(data, asset)!;
    expect(undo[0].params).toEqual([next.id]);
    expect(undo.some((s) => s.sql.includes("DELETE FROM valuations") && s.params?.[1] === "2027-03-05")).toBe(true);
    expect(undoRolloverStmts({ fields, depositTerms: { a1: [old] } }, asset)).toBeNull();
  });
});

describe("reading the v0.8.0 notes line", () => {
  it("rate, term and dates", () => {
    expect(termFromNotes("Old note\nTime deposit: 3.75% a year, 180 days, 2026-01-15 to 2026-07-14.")).toEqual({ rate: 3.75, term_n: 180, term_unit: "days", start_date: "2026-01-15", maturity_date: "2026-07-14" });
    expect(termFromNotes("Time deposit: 4.25% a year, 6 months.")).toEqual({ rate: 4.25, term_n: 6, term_unit: "months" });
    expect(termFromNotes("")).toEqual({});
  });
});

describe("overview summary", () => {
  it("adds up interest after tax maturing in 12 months, in pesos, your share only", () => {
    const usd = { ...asset, id: "a2", currency: "USD" } as Asset;
    const half = { ...asset, id: "a3", owner_share: 50 } as Asset;
    const far = { ...asset, id: "a4" } as Asset;
    const done = { ...asset, id: "a5" } as Asset;
    const data = {
      assets: [asset, usd, half, far, done],
      settings: { base_currency: "PHP", fallback_rates: { USD: 58 } },
      rates: {},
      depositTerms: {
        a1: [t()], // net 44,000, matures 2027-03-05
        a2: [t({ asset_id: "a2", principal: 20_000, rate: 3.75, start_date: "2026-01-15", maturity_date: "2027-01-14" })],
        a3: [t({ asset_id: "a3" })], // half of 44,000
        a4: [t({ asset_id: "a4", start_date: "2026-12-01", maturity_date: "2028-12-01" })], // beyond 12 months
        a5: [t({ asset_id: "a5", start_date: "2026-01-01", maturity_date: "2026-12-01" })], // matured
      },
    } as unknown as Data;
    const s = depositSummary(data, "2026-12-12");
    expect(s.count).toBe(5);
    expect(s.matured.map((m) => m.a.id)).toEqual(["a5"]);
    expect(s.next?.a.id).toBe("a2");
    const usdNet = termMath(data.depositTerms.a2[0]).net;
    expect(s.netNext12).toBeCloseTo(44_000 + 22_000 + usdNet * 58, 2);
  });
});

describe("terms read from a certificate", () => {
  const fields = [{ id: "f-financial-maturity-date", category_id: "financial", label: "Maturity date", kind: "date", sort: 1 }] as Data["fields"];
  const r = { principal: 1_000_000, start: "2026-03-05", maturity: "2027-03-05", rate: 5.5, cert: "TD-9", n: 1, unit: "years" as const };
  const ins = (st: { sql: string; params?: unknown[] }[]) => st.filter((s) => s.sql.includes("deposit_terms")).map((s) => s.params!);
  it("first certificate: a new current term", () => {
    const p = ins(termStmtsFromRead({ fields, depositTerms: {} }, asset, r));
    expect(p).toHaveLength(1);
    expect(p[0].slice(2, 8)).toEqual(["2026-03-05", "2027-03-05", 1, "years", 1_000_000, 5.5]);
  });
  it("same start date: corrects the current term", () => {
    const cur = t({ rate: 5 });
    const p = ins(termStmtsFromRead({ fields, depositTerms: { a1: [cur] } }, asset, r));
    expect(p).toHaveLength(1);
    expect(p[0][0]).toBe(cur.id);
    expect(p[0][7]).toBe(5.5);
  });
  it("starts at the old maturity: the old term is rolled, the new one current", () => {
    const cur = t({ start_date: "2025-03-05", maturity_date: "2026-03-05" });
    const p = ins(termStmtsFromRead({ fields, depositTerms: { a1: [cur] } }, asset, r));
    expect(p).toHaveLength(2);
    expect(p[0][0]).toBe(cur.id);
    expect(p[0][12]).toBe("rolled");
    expect(p[1][12]).toBeNull();
  });
});

describe("database and Excel export", () => {
  it("schema v7 stores terms, loadAll reads them, export has a Time Deposit Terms sheet", async () => {
    const { setBackendForTests } = await import("../src/lib/db");
    const { ensureSchema, loadAll, saveAsset, saveBatch } = await import("../src/lib/repo");
    const { exportWorkbook } = await import("../src/lib/excel");
    const { memoryBackend } = await import("./helpers");
    const { termUpsert } = await import("../src/lib/deposits");
    const ExcelJS = (await import("exceljs")).default;
    setBackendForTests(await memoryBackend());
    await ensureSchema();
    const a = { ...asset, code: "BANK-01-01", type_id: null, institution: "BDO", acquired_on: null, acquisition_cost: null, closed_on: null, notes: "" } as Asset;
    await saveAsset(a, {});
    await saveBatch([termUpsert(t())]);
    const data = await loadAll();
    expect(data.depositTerms.a1).toHaveLength(1);
    expect(data.depositTerms.a1[0].principal).toBe(1_000_000);
    const bytes = await exportWorkbook(data, "2026-12-12");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const ws = wb.getWorksheet("Time Deposit Terms")!;
    expect(ws.getRow(2).getCell(1).value).toBe("BANK-01-01");
    expect(ws.getRow(2).getCell(12).value).toBe(44_000);
    expect(ws.getRow(2).getCell(15).value).toBe("Current");
  });
});
