import { describe, it, expect } from "vitest";
import { extractDetails, datesIn, amountsIn, fixDigits, termDays, detectKind } from "../src/lib/extract";
// Lines as the photo reader returned them for the fake documents in tests/fixtures/ocr (make-docs.py).
import ocr from "./fixtures/ocr/ocr-lines.json";

const known = ["BDO-Makati", "RCBC-Ortigas", "Metrobank-Makati"];
const v = (f: { value: unknown } | undefined) => f?.value;
const L = (...t: string[]) => t.map((text) => ({ text, conf: 0.95 }));

describe("reading dates, amounts and digits", () => {
  it("reads the date formats on Philippine papers", () => {
    expect(datesIn("March 5, 2026")).toEqual(["2026-03-05"]);
    expect(datesIn("Mar. 05 2026")).toEqual(["2026-03-05"]);
    expect(datesIn("From 15-Jan-2026 to 14-Jul-2026")).toEqual(["2026-01-15", "2026-07-14"]);
    expect(datesIn("03/05/2026")).toEqual(["2026-03-05"]); // month first
    expect(datesIn("25/05/2026")).toEqual(["2026-05-25"]); // day first when it can't be a month
    expect(datesIn("2026-12-31")).toEqual(["2026-12-31"]);
    expect(datesIn("February 30, 2026")).toEqual([]);
  });
  it("reads amounts with pesos, commas and OCR slips", () => {
    expect(amountsIn("PHP 1,000,000.00")).toEqual([1000000]);
    expect(amountsIn("P 20,000.00")).toEqual([20000]);
    expect(amountsIn("₱1,234.5")).toEqual([1234.5]);
    expect(amountsIn("1 000 000.00")).toEqual([1000000]);
    expect(amountsIn("1,OOO,000.00")).toEqual([1000000]);
    expect(amountsIn("Term 365 days, rate 5.5%")).toEqual([]);
  });
  it("fixes O/l only inside numbers", () => {
    expect(fixDigits("Ju1y 2O26 Jul")).toBe("Ju1y 2026 Jul");
    expect(fixDigits("14-Jul-2026")).toBe("14-Jul-2026");
  });
});

describe("time deposit certificates", () => {
  it("BDO-style form, clean scan and phone photo", () => {
    for (const f of ["bdo-td-photo.jpg"]) {
      const x = extractDetails((ocr as any)[f], known);
      expect(x.kind).toBe("td_certificate");
      expect(v(x.institution)).toBe("BDO-Makati");
      expect(v(x.accountNo)).toBe("0012-3456-7890");
      expect(v(x.amount)).toBe(1000000);
      expect(v(x.rate)).toBe(5.5);
      expect(v(x.startDate)).toBe("2026-03-05");
      expect(v(x.maturityDate)).toBe("2027-03-05");
      expect(v(x.currency)).toBe("PHP");
      expect(termDays(x)).toBe(365);
      expect([x.amount, x.rate, x.startDate, x.maturityDate, x.accountNo].every((q) => q?.sure)).toBe(true);
    }
  });
  it("RCBC-style table: values under their headings", () => {
    const x = extractDetails((ocr as any)["rcbc-td.png"], known);
    expect(v(x.institution)).toBe("RCBC-Ortigas");
    expect(v(x.branch)).toBe("Ortigas");
    expect(v(x.accountNo)).toBe("RC-778812-04");
    expect(v(x.amount)).toBe(500000);
    expect(v(x.rate)).toBe(4.25);
    expect(v(x.startDate)).toBe("2026-03-05");
    expect(v(x.maturityDate)).toBe("2026-09-05");
    expect(v(x.term)).toEqual({ n: 6, unit: "months" });
    expect(x.amount!.sure && x.maturityDate!.sure).toBe(true);
  });
  it("Metrobank-style dollar deposit with a From … to … period", () => {
    const x = extractDetails((ocr as any)["metrobank-td.png"], known);
    expect(v(x.institution)).toBe("Metrobank-Makati");
    expect(v(x.currency)).toBe("USD");
    expect(v(x.accountNo)).toBe("123-7-12345678-9");
    expect(v(x.amount)).toBe(20000);
    expect(v(x.rate)).toBe(3.75);
    expect(v(x.startDate)).toBe("2026-01-15");
    expect(v(x.maturityDate)).toBe("2026-07-14");
    expect(v(x.term)).toEqual({ n: 180, unit: "days" });
  });
  it("a new bank keeps its printed name", () => {
    const x = extractDetails(L("Security Bank Corporation", "Time Deposit Certificate", "Amount: PHP 100,000.00", "Maturity Date: 01/02/2027"), known);
    expect(v(x.institution)).toBe("Security Bank");
    expect(v(x.maturityDate)).toBe("2027-01-02");
  });
  it("marks dates in the wrong order as please check", () => {
    const x = extractDetails(L("BDO", "Time deposit", "Date of Placement: March 5, 2027", "Maturity Date: March 5, 2026"));
    expect(x.startDate!.sure).toBe(false);
    expect(x.maturityDate!.sure).toBe(false);
  });
  it("blurry lines are not marked sure", () => {
    const x = extractDetails([{ text: "BDO Time Deposit certificate", conf: 0.9 }, { text: "Principal Amount: PHP 1,000,000.00", conf: 0.5 }, { text: "Maturity Date: March 5, 2027", conf: 0.9 }]);
    expect(v(x.amount)).toBe(1000000);
    expect(x.amount!.sure).toBe(false);
  });
});

describe("property papers", () => {
  it("tax declaration: ARP number, location, area, market and assessed value", () => {
    const x = extractDetails((ocr as any)["tax-declaration.png"], known);
    expect(x.kind).toBe("tax_declaration");
    expect(v(x.accountNo)).toBe("24-0012-00345");
    expect(v(x.location)).toBe("Brgy. San Antonio, Makati City");
    expect(v(x.area)).toBe(250);
    expect(v(x.marketValue)).toBe(5000000);
    expect(v(x.assessedValue)).toBe(1000000);
    expect(v(x.year)).toBe(2026);
  });
  it("property tax receipt: receipt number, year, total paid, date", () => {
    for (const f of ["rpt-receipt.png", "rpt-receipt-photo.jpg"]) {
      const x = extractDetails((ocr as any)[f], known);
      expect(x.kind).toBe("tax_receipt");
      expect(v(x.accountNo)).toBe("1234567");
      expect(v(x.amount)).toBe(20000);
      expect(v(x.year)).toBe(2026);
      expect(v(x.datePaid)).toBe("2026-01-20");
    }
  });
  it("unknown papers say so", () => {
    expect(detectKind(L("Grocery list", "eggs", "milk"))).toBe("unknown");
  });
});
