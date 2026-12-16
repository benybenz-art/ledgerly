import { describe, it, expect } from "vitest";
import { lookupFor, parseYahoo, parseCoinbase, priceUrl, tickerAndQty, convert } from "../src/lib/prices";
import type { Asset, Data } from "../src/lib/types";

const A = (p: Partial<Asset>): Asset => ({
  id: "x", code: null, name: "X", category_id: "securities", type_id: null, institution: null, account_no: null,
  currency: "PHP", acquired_on: null, acquisition_cost: null, status: "active", closed_on: null, notes: null, ...p,
});
const data = {
  types: [{ id: "t-stock", category_id: "securities", name: "Stock", icon: "", sort: 0 }, { id: "t-crypto", category_id: "securities", name: "Crypto", icon: "", sort: 2 }],
  fields: [{ id: "f-t", category_id: "securities", label: "Ticker / symbol", kind: "text", sort: 1 }, { id: "f-q", category_id: "securities", label: "Quantity", kind: "number", sort: 2 }],
  fieldValues: { jfc: { "f-t": "jfc", "f-q": "1,000" }, btc: { "f-t": "BTC", "f-q": "0.5" } },
  rates: { USD: [{ date: "2026-12-01", currency: "USD", rate: 58 }] },
  settings: { base_currency: "PHP", fallback_rates: {} },
} as unknown as Data;

describe("live prices", () => {
  it("reads ticker and quantity from the asset's details", () => {
    expect(tickerAndQty(data, A({ id: "jfc" }))).toEqual({ ticker: "JFC", qty: 1000, hasTickerField: true });
  });
  it("picks the source and symbol", () => {
    expect(lookupFor(data, A({ type_id: "t-stock" }), "JFC")).toEqual({ source: "yahoo", symbol: "JFC.PS" });
    expect(lookupFor(data, A({ type_id: "t-stock", currency: "USD" }), "VOO")).toEqual({ source: "yahoo", symbol: "VOO" });
    expect(lookupFor(data, A({ type_id: "t-stock" }), "PSE:ALI")).toEqual({ source: "yahoo", symbol: "ALI.PS" });
    expect(lookupFor(data, A({ type_id: "t-crypto" }), "ETH")).toEqual({ source: "coinbase", symbol: "ETH-PHP" });
    expect(lookupFor(data, A({ type_id: "t-stock" }), "BTC")).toEqual({ source: "coinbase", symbol: "BTC-PHP" }); // known coin
  });
  it("sends only the symbol and date", () => {
    expect(priceUrl("coinbase", "BTC-PHP", "2026-11-30", false)).toBe("https://api.coinbase.com/v2/prices/BTC-PHP/spot?date=2026-11-30");
    expect(priceUrl("yahoo", "JFC.PS", "2026-12-16", false)).toBe("https://query1.finance.yahoo.com/v8/finance/chart/JFC.PS?period1=1796515200&period2=1797552000&interval=1d");
  });
  it("takes the last close on or before the date, in the exchange's time zone", () => {
    // Manila is UTC+8: 01:30 UTC on the 15th is 09:30 on the 15th there.
    const t = (d: string) => Date.parse(d + "T01:30:00Z") / 1000;
    const body = JSON.stringify({ chart: { result: [{ meta: { currency: "PHP", gmtoffset: 28800 }, timestamp: [t("2026-12-11"), t("2026-12-14"), t("2026-12-15"), t("2026-12-16")], indicators: { quote: [{ close: [250, 251.2, null, 255] }] } }], error: null } });
    expect(parseYahoo(body, "2026-12-15", "JFC.PS")).toEqual({ price: 251.2, currency: "PHP", date: "2026-12-14", symbol: "JFC.PS", source: "yahoo" });
    expect(parseYahoo(body, "2026-12-16", "JFC.PS").price).toBe(255);
    expect(() => parseYahoo(JSON.stringify({ chart: { result: null, error: { description: "No data found, symbol may be delisted" } } }), "2026-12-16", "X.PS")).toThrow(/delisted/);
  });
  it("reads a Coinbase spot price and converts currencies with Ledgerly's rates", () => {
    expect(parseCoinbase('{"data":{"amount":"5512345.67","currency":"PHP"}}', "2026-12-16", "BTC-PHP").price).toBe(5512345.67);
    expect(convert(data, 100, "USD", "PHP", "2026-12-16")).toBe(5800);
    expect(convert(data, 100, "EUR", "PHP", "2026-12-16")).toBeNull();
  });
});
