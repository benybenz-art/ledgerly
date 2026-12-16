// Optional online prices for stocks, ETFs and crypto (Settings → Currencies & rates, off by default).
// Only the ticker symbol and the date are sent, for example "JFC.PS on 2026-12-16". No amounts, names or accounts.
// Sources (the desktop app calls them from src-tauri/src/prices.rs; the webview can't reach Yahoo itself):
//  - Yahoo Finance daily closes for stocks and ETFs. Philippine Stock Exchange symbols end in ".PS" (JFC → JFC.PS).
//    This is not an official, documented service: it can change or stop without notice.
//  - Coinbase spot prices for crypto (documented as needing no sign-in), e.g. BTC-PHP, ETH-USD.
import type { Asset, Data } from "./types";
import { backend } from "./db";
import { rateOn } from "./valuation";
import { today } from "./format";

export type Source = "yahoo" | "coinbase";
export interface Quote { price: number; currency: string; date: string; symbol: string; source: Source }

/** Coins looked up on Coinbase even when the asset's type isn't named "Crypto". */
const COINS = new Set(["BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "LTC", "BCH", "DOT", "AVAX", "LINK", "MATIC", "USDC", "USDT"]);

export function priceUrl(source: Source, symbol: string, date: string, latest: boolean) {
  if (source === "coinbase") return `https://api.coinbase.com/v2/prices/${encodeURIComponent(symbol)}/spot${latest ? "" : `?date=${date}`}`;
  const day = Date.parse(date + "T00:00:00Z") / 1000;
  return `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${day - 10 * 86400}&period2=${day + 2 * 86400}&interval=1d`;
}

/** The ticker and quantity boxes of an asset (any category that has fields named like that). */
export function tickerAndQty(data: Data, a: Asset) {
  const fields = data.fields.filter((f) => f.category_id === a.category_id);
  const fv = data.fieldValues[a.id] ?? {};
  const tf = fields.find((f) => /ticker|symbol/i.test(f.label));
  const qf = fields.find((f) => /quantity|shares|units|\bqty\b|coins/i.test(f.label));
  const ticker = tf ? (fv[tf.id] ?? "").trim().toUpperCase() : "";
  const qtyText = qf ? (fv[qf.id] ?? "").replace(/,/g, "").trim() : "";
  const qty = qtyText ? Number(qtyText) : NaN;
  return { ticker, qty: Number.isFinite(qty) ? qty : null, hasTickerField: !!tf };
}

export function isCrypto(data: Data, a: Asset, ticker: string) {
  const type = data.types.find((t) => t.id === a.type_id)?.name ?? "";
  return /crypto|coin/i.test(type) || COINS.has(ticker.replace(/-.*$/, ""));
}

/** Where to look an asset up: Coinbase "BTC-PHP" for crypto; Yahoo for stocks ("JFC.PS" for a peso stock typed as "JFC"). */
export function lookupFor(data: Data, a: Asset, ticker: string): { source: Source; symbol: string } {
  if (isCrypto(data, a, ticker)) return { source: "coinbase", symbol: ticker.includes("-") ? ticker : `${ticker}-${a.currency}` };
  if (/[.^=:]/.test(ticker)) return { source: "yahoo", symbol: ticker.replace(/^PSE:(.+)$/, "$1.PS") };
  return { source: "yahoo", symbol: a.currency === "PHP" ? `${ticker}.PS` : ticker };
}

/** Yahoo chart answer → the last close on or before the date (in the exchange's own time zone). */
export function parseYahoo(body: string, date: string, symbol: string): Quote {
  const j = JSON.parse(body);
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error(j?.chart?.error?.description || `No price found for ${symbol}.`);
  const off = Number(r.meta?.gmtoffset ?? 0);
  const ts: number[] = r.timestamp ?? [];
  const close: (number | null)[] = r.indicators?.quote?.[0]?.close ?? [];
  let best: Quote | null = null;
  ts.forEach((t, i) => {
    const d = new Date((t + off) * 1000).toISOString().slice(0, 10);
    const c = close[i];
    if (d <= date && c != null && c > 0) best = { price: c, currency: String(r.meta?.currency ?? "").toUpperCase(), date: d, symbol, source: "yahoo" };
  });
  if (!best) throw new Error(`No closing price for ${symbol} on or before ${date}.`);
  return best;
}

export function parseCoinbase(body: string, date: string, symbol: string): Quote {
  const j = JSON.parse(body);
  const n = Number(j?.data?.amount);
  if (!(n > 0)) throw new Error(j?.errors?.[0]?.message || `No price found for ${symbol}.`);
  return { price: n, currency: String(j.data.currency ?? "").toUpperCase(), date, symbol, source: "coinbase" };
}

/** Convert a price into the asset's currency with the rates in Ledgerly (null if a rate is missing). */
export function convert(data: Data, amount: number, from: string, to: string, date: string) {
  if (from === to) return amount;
  const a = rateOn(data, from, date), b = rateOn(data, to, date);
  return a != null && b != null && b > 0 ? (amount * a) / b : null;
}

export interface PriceFill { asset: Asset; amount: number; note: string; quote: Quote }
export interface PriceSkip { asset: Asset; reason: string }

async function quote(source: Source, symbol: string, date: string): Promise<Quote> {
  const latest = date >= today();
  const body = await (await backend()).priceFetch(source, symbol, date, latest);
  return source === "yahoo" ? parseYahoo(body, date, symbol) : parseCoinbase(body, date, symbol);
}

/** Look up every asset that has a ticker, and work out quantity × price on the date. */
export async function fetchPrices(data: Data, assets: Asset[], date: string, onProgress?: (done: number, total: number) => void) {
  const fills: PriceFill[] = [], skips: PriceSkip[] = [];
  const todo = assets.map((a) => ({ a, ...tickerAndQty(data, a) })).filter((x) => x.ticker);
  let done = 0;
  for (const { a, ticker, qty } of todo) {
    onProgress?.(done++, todo.length);
    if (qty == null || !(qty > 0)) { skips.push({ asset: a, reason: "No quantity. Type how many shares or coins in its details." }); continue; }
    const { source, symbol } = lookupFor(data, a, ticker);
    try {
      let q: Quote;
      try {
        q = await quote(source, symbol, date);
      } catch (e) {
        // Coinbase may not list a coin in every currency: try US dollars and convert.
        if (source !== "coinbase" || symbol.endsWith("-USD")) throw e;
        q = await quote(source, symbol.replace(/-[A-Z]+$/, "-USD"), date);
      }
      const price = convert(data, q.price, q.currency, a.currency, date);
      if (price == null) { skips.push({ asset: a, reason: `The price is in ${q.currency}. Add a ${q.currency} rate for this date first.` }); continue; }
      const amount = Math.round(qty * price * 100) / 100;
      const per = q.currency === a.currency ? `${fmtNum(q.price)}` : `${fmtNum(q.price)} ${q.currency}`;
      fills.push({ asset: a, amount, quote: q, note: `${fmtNum(qty)} × ${per} (${q.symbol}${q.date !== date ? `, close ${q.date}` : ""})` });
    } catch (e) {
      skips.push({ asset: a, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  onProgress?.(todo.length, todo.length);
  return { fills, skips };
}

function fmtNum(n: number) {
  return n.toLocaleString("en-US", { maximumFractionDigits: 8 });
}
