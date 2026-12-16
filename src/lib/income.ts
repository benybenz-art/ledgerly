// Income, costs and gains (Reports → Income & gains, and the Income & costs card on an asset).
//
// Income lines are typed on each asset (rent, dividends…; dues, property tax, repairs…), in the asset's currency.
// Time deposit interest comes from past terms automatically: the interest received, else the estimate after tax.
// Loan interest comes from recorded loan payments; a loan that "secures" a property counts against that property.
// Every amount is converted to the home currency at the rate on its own date, and counted at the owner's share
// (yours by default, through corporations too; see lib/ownership.ts).
//
// Gains: unrealized = value on the date − purchase price (assets still held, with a purchase price);
//        realized   = last value before it was closed − purchase price (closed/sold assets);
//        value change over the year = value at year end − value at the start of the year.
import type { Asset, Data, IncomeLine } from "./types";
import { isLiability, rateOn, valueOf, latestOnOrBefore } from "./valuation";
import { lookThrough, ME } from "./ownership";
import { termsOf, termMath } from "./deposits";

export interface IncomeKind { id: string; label: string; cost: boolean }
export const INCOME_KINDS: IncomeKind[] = [
  { id: "rent", label: "Rent", cost: false },
  { id: "dividend", label: "Dividend", cost: false },
  { id: "interest", label: "Interest", cost: false },
  { id: "other_income", label: "Other income", cost: false },
  { id: "dues", label: "Dues / association", cost: true },
  { id: "property_tax", label: "Real property tax", cost: true },
  { id: "repairs", label: "Repairs / maintenance", cost: true },
  { id: "other_cost", label: "Other cost", cost: true },
];
export const kindOf = (id: string) => INCOME_KINDS.find((k) => k.id === id) ?? { id, label: id, cost: false };
/** Signed amount: income positive, cost negative. */
export const signed = (x: Pick<IncomeLine, "kind" | "amount">) => (kindOf(x.kind).cost ? -Math.abs(x.amount) : Math.abs(x.amount));

export interface AssetIncome {
  asset: Asset;
  income: number; costs: number; tdInterest: number; loanInterest: number; net: number;
  /** Months 0–11: income, costs (negative), loan interest (negative). */
  months: { income: number; costs: number; interest: number }[];
  byKind: Record<string, number>;
  /** Loan payments in the year without an interest part. */
  paymentsWithoutInterest: number;
  /** Loans whose interest is counted here. */
  loans: Asset[];
}

export interface IncomeReport {
  year: string; owner: string;
  rows: AssetIncome[]; // assets with anything in the year
  income: number; costs: number; tdInterest: number; loanInterest: number; net: number;
  /** Loan interest of loans that aren't linked to a property. */
  unlinkedInterest: number;
  missingRates: string[];
}

const toBase = (data: Data, amount: number, currency: string, date: string, missing: Set<string>) => {
  const r = rateOn(data, currency, date);
  if (r == null) { missing.add(currency); return 0; }
  return amount * r;
};

export function incomeReport(data: Data, year: string, owner = ME): IncomeReport {
  const end = `${year}-12-31`;
  const w = lookThrough(data, owner, end).weights;
  const missing = new Set<string>();
  const rows = new Map<string, AssetIncome>();
  const row = (a: Asset): AssetIncome => {
    let r = rows.get(a.id);
    if (!r) {
      r = { asset: a, income: 0, costs: 0, tdInterest: 0, loanInterest: 0, net: 0, months: Array.from({ length: 12 }, () => ({ income: 0, costs: 0, interest: 0 })), byKind: {}, paymentsWithoutInterest: 0, loans: [] };
      rows.set(a.id, r);
    }
    return r;
  };
  const inYear = (d: string) => d.slice(0, 4) === year;
  const month = (d: string) => Number(d.slice(5, 7)) - 1;
  let unlinked = 0;

  for (const a of data.assets) {
    const share = w.get(a.id) ?? 0;
    // Typed income and costs.
    for (const x of data.income?.[a.id] ?? []) {
      if (!inYear(x.date) || !(share > 0)) continue;
      const v = toBase(data, signed(x), a.currency, x.date, missing) * share;
      const r = row(a);
      r.byKind[x.kind] = (r.byKind[x.kind] ?? 0) + v;
      if (v >= 0) { r.income += v; r.months[month(x.date)].income += v; } else { r.costs += v; r.months[month(x.date)].costs += v; }
    }
    // Time deposit interest: terms that matured in the year.
    for (const t of termsOf(data, a.id)) {
      if (!t.outcome || !inYear(t.maturity_date) || !(share > 0)) continue;
      const net = t.interest_received ?? termMath(t).net;
      const v = toBase(data, net, a.currency, t.maturity_date, missing) * share;
      const r = row(a);
      r.tdInterest += v; r.months[month(t.maturity_date)].income += v;
    }
    // Loan interest: on the property the loan secures, else on the loan itself.
    if (isLiability(data, a)) {
      const target = (a.secures_id && data.assets.find((x) => x.id === a.secures_id)) || a;
      for (const p of data.loanPayments[a.id] ?? []) {
        if (!inYear(p.date) || !(share > 0)) continue;
        const r = row(target);
        if (p.interest == null) { r.paymentsWithoutInterest++; continue; }
        const v = toBase(data, p.interest, a.currency, p.date, missing) * share;
        r.loanInterest -= v; r.months[month(p.date)].interest -= v;
        if (!r.loans.includes(a)) r.loans.push(a);
        if (target === a) unlinked -= v;
      }
    }
  }
  const list = [...rows.values()];
  for (const r of list) r.net = r.income + r.costs + r.tdInterest + r.loanInterest;
  list.sort((x, y) => Math.abs(y.net) - Math.abs(x.net));
  const sum = (k: "income" | "costs" | "tdInterest" | "loanInterest" | "net") => list.reduce((s, r) => s + r[k], 0);
  return { year, owner, rows: list, income: sum("income"), costs: sum("costs"), tdInterest: sum("tdInterest"), loanInterest: sum("loanInterest"), net: sum("net"), unlinkedInterest: unlinked, missingRates: [...missing] };
}

export interface GainRow {
  asset: Asset;
  cost: number | null; // purchase price at the owner's share, home currency
  value: number | null; // value on the date (held) or last value before closing (sold)
  gain: number | null; pct: number | null;
  sold: boolean; soldOn: string | null;
  /** Value change within the year (held at both ends), home currency at the owner's share. */
  change: number | null;
}

export interface GainsReport {
  rows: GainRow[];
  unrealized: number; realizedInYear: number; changeInYear: number;
  /** Held assets with no purchase price (not in unrealized). */
  noCost: number;
}

/** Gains for the owner as of `date` (the year's end or today), with "this year" = the calendar year of `date`. */
export function gainsReport(data: Data, date: string, owner = ME): GainsReport {
  const year = date.slice(0, 4);
  const start = `${Number(year) - 1}-12-31`;
  const w = lookThrough(data, owner, date).weights;
  const rows: GainRow[] = [];
  let unrealized = 0, realized = 0, change = 0, noCost = 0;
  for (const a of data.assets) {
    if (isLiability(data, a)) continue;
    const share = w.get(a.id) ?? 0;
    if (!(share > 0)) continue;
    const sold = a.status === "closed" && !!a.closed_on && a.closed_on <= date;
    const rate = (d: string) => rateOn(data, a.currency, d);
    let value: number | null = null;
    if (sold) {
      // Last value before it was closed (the sale price if that was recorded as its last value).
      const list = data.valuations[a.id] ?? [];
      const v = latestOnOrBefore(list, a.closed_on!) ?? list[list.length - 1] ?? null;
      const r = v ? rate(a.closed_on!) : null;
      value = v && r != null ? v.amount * r * share : null;
    } else {
      const v = valueOf(data, a, date);
      value = v.base != null ? v.base * share : null;
    }
    const cr = rate(a.acquired_on ?? date) ?? rate(date);
    const cost = a.acquisition_cost != null && cr != null ? a.acquisition_cost * cr * share : null;
    const gain = cost != null && value != null ? value - cost : null;
    // Change in the year, for assets held on both dates.
    const s = valueOf(data, a, start), e = valueOf(data, a, date);
    const ch = !sold && s.base != null && e.base != null ? (e.base - s.base) * share : null;
    if (ch != null) change += ch;
    if (sold) { if (gain != null && a.closed_on!.slice(0, 4) === year) realized += gain; }
    else if (gain != null) unrealized += gain;
    else if (value != null && cost == null) noCost++;
    if (value == null && cost == null) continue;
    rows.push({ asset: a, cost, value, gain, pct: gain != null && cost ? (gain / cost) * 100 : null, sold, soldOn: sold ? a.closed_on : null, change: ch });
  }
  rows.sort((x, y) => Math.abs(y.gain ?? 0) - Math.abs(x.gain ?? 0));
  return { rows, unrealized, realizedInYear: realized, changeInYear: change, noCost };
}
