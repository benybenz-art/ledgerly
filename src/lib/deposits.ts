// Time deposits: one row per term (deposit_terms, schema v7). The current term has no outcome;
// past terms are "rolled" (renewed) or "withdrawn". Pure math here; screens/Deposits.tsx shows it.
//
// Interest  = principal × rate% × days ÷ basis      (basis 365 by default, 360 if the bank uses it)
// Final tax = interest × tax%                        (20% default for peso and dollar deposits)
// Net       = interest − tax
// Net yield = rate × (1 − tax%)

import type { Asset, Data } from "./types";
import type { Stmt } from "./db";
import { addMonths, daysUntil } from "./reminders";
import { uid } from "./format";
import { rateOn } from "./valuation";

export type TermUnit = "days" | "months" | "years";
export type AtMaturity = "add" | "paid"; // interest added to principal, or paid out

export interface DepositTerm {
  id: string;
  asset_id: string;
  start_date: string;
  maturity_date: string;
  term_n: number;
  term_unit: TermUnit;
  principal: number;
  rate: number; // % a year, before tax
  basis: 365 | 360;
  tax_rate: number; // %; 0 = exempt
  cert_no: string | null;
  at_maturity: AtMaturity;
  /** Past terms: "rolled" or "withdrawn". Null = the current term. */
  outcome: "rolled" | "withdrawn" | null;
  /** Interest actually received after tax (past terms; may differ from the estimate). */
  interest_received: number | null;
  note: string | null;
}

export const DEFAULT_TAX = 20;

const cents = (n: number) => Math.round(n * 100) / 100;

export function addDays(iso: string, n: number): string {
  const d = new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000);
  return d.toISOString().slice(0, 10);
}

/** Maturity date from a start date and a stated term (months keep the day; Jan 31 + 1 month = Feb 28/29). */
export function maturityFrom(start: string, n: number, unit: TermUnit): string {
  if (unit === "days") return addDays(start, n);
  return addMonths(start, unit === "months" ? n : n * 12);
}

export function termDays(t: Pick<DepositTerm, "start_date" | "maturity_date">): number {
  return Math.max(0, daysUntil(t.start_date, t.maturity_date));
}

export interface TermMath { days: number; gross: number; tax: number; net: number; netYield: number; atMaturity: number }

export function termMath(t: Pick<DepositTerm, "start_date" | "maturity_date" | "principal" | "rate" | "basis" | "tax_rate" | "at_maturity">): TermMath {
  const days = termDays(t);
  const gross = cents((t.principal * (t.rate / 100) * days) / (t.basis || 365));
  const tax = cents(gross * (t.tax_rate / 100));
  const net = cents(gross - tax);
  return { days, gross, tax, net, netYield: Math.round(t.rate * (1 - t.tax_rate / 100) * 10000) / 10000, atMaturity: cents(t.principal + net) };
}

export function termLabel(t: Pick<DepositTerm, "term_n" | "term_unit">) {
  const u = t.term_n === 1 ? t.term_unit.replace(/s$/, "") : t.term_unit;
  return `${t.term_n} ${u}`;
}

export function termsOf(data: Pick<Data, "depositTerms">, assetId: string): DepositTerm[] {
  return data.depositTerms[assetId] ?? [];
}
export function currentTerm(data: Pick<Data, "depositTerms">, assetId: string): DepositTerm | null {
  const list = termsOf(data, assetId);
  return list.find((t) => !t.outcome) ?? null;
}

/** The suggested next term: starts at the old maturity, same length, same rate until the person types the new one. */
export function rolloverDraft(old: DepositTerm, mode: AtMaturity = old.at_maturity): DepositTerm {
  const m = termMath(old);
  const start = old.maturity_date;
  return {
    ...old,
    id: uid(),
    start_date: start,
    maturity_date: maturityFrom(start, old.term_n, old.term_unit),
    principal: mode === "add" ? m.atMaturity : old.principal,
    at_maturity: mode,
    outcome: null,
    interest_received: null,
    note: null,
  };
}

// ---------- saving ----------

const COLS = "id, asset_id, start_date, maturity_date, term_n, term_unit, principal, rate, basis, tax_rate, cert_no, at_maturity, outcome, interest_received, note";

export function termUpsert(t: DepositTerm): Stmt {
  return {
    sql: `INSERT OR REPLACE INTO deposit_terms (${COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [t.id, t.asset_id, t.start_date, t.maturity_date, t.term_n, t.term_unit, t.principal, t.rate, t.basis, t.tax_rate, t.cert_no, t.at_maturity, t.outcome, t.interest_received, t.note],
  };
}

/** Keeps the asset's Maturity date box (used by reminders and the data-entry checklist) in step with the current term. */
export function maturityFieldStmt(data: Pick<Data, "fields">, a: Asset, date: string | null): Stmt[] {
  const f = data.fields.find((x) => x.category_id === a.category_id && x.kind === "date" && /maturity/i.test(x.label));
  if (!f) return [];
  return [date
    ? { sql: "INSERT OR REPLACE INTO field_values (asset_id, field_id, value) VALUES (?,?,?)", params: [a.id, f.id, date] }
    : { sql: "DELETE FROM field_values WHERE asset_id=? AND field_id=?", params: [a.id, f.id] }];
}

export const ROLL_NOTE = "rolled over";

/** Roll over: close the old term, start the new one, and record the deposit's value on the new start date. */
export function rolloverStmts(data: Pick<Data, "fields">, a: Asset, old: DepositTerm, next: DepositTerm, received: number | null, valuation: (assetId: string, date: string, amount: number, note: string) => Stmt): Stmt[] {
  return [
    termUpsert({ ...old, outcome: "rolled", interest_received: received }),
    termUpsert({ ...next, asset_id: a.id, outcome: null }),
    valuation(a.id, next.start_date, next.principal, ROLL_NOTE),
    { sql: "UPDATE assets SET account_no=COALESCE(?, account_no) WHERE id=?", params: [next.cert_no && next.cert_no !== old.cert_no ? next.cert_no : null, a.id] },
    ...maturityFieldStmt(data, a, next.maturity_date),
  ];
}

/** Undo the latest rollover: drop the current term and make the one before it current again. */
export function undoRolloverStmts(data: Pick<Data, "fields" | "depositTerms">, a: Asset): Stmt[] | null {
  const list = termsOf(data, a.id);
  const cur = list.find((t) => !t.outcome);
  const prev = [...list].filter((t) => t.outcome === "rolled").sort((x, y) => y.start_date.localeCompare(x.start_date))[0];
  if (!cur || !prev || prev.maturity_date !== cur.start_date) return null;
  return [
    { sql: "DELETE FROM deposit_terms WHERE id=?", params: [cur.id] },
    termUpsert({ ...prev, outcome: null, interest_received: null }),
    { sql: "DELETE FROM valuations WHERE asset_id=? AND date=? AND note=?", params: [a.id, cur.start_date, ROLL_NOTE] },
    ...maturityFieldStmt(data, a, prev.maturity_date),
  ];
}

// ---------- overview ----------

export interface DepositSummary { count: number; netNext12: number; matured: { a: Asset; t: DepositTerm }[]; next: { a: Asset; t: DepositTerm } | null; missingRate: number }

/** Interest after tax from deposits maturing in the next 12 months, in the home currency. */
export function depositSummary(data: Data, today: string): DepositSummary {
  const base = data.settings.base_currency;
  const until = addMonths(today, 12);
  let netNext12 = 0, count = 0, missingRate = 0;
  const matured: DepositSummary["matured"] = [];
  let next: DepositSummary["next"] = null;
  for (const a of data.assets) {
    if (a.status === "closed") continue;
    const t = currentTerm(data, a.id);
    if (!t) continue;
    count++;
    if (t.maturity_date <= today) { matured.push({ a, t }); continue; }
    if (!next || t.maturity_date < next.t.maturity_date) next = { a, t };
    if (t.maturity_date > until) continue;
    const share = a.owner_share != null ? a.owner_share / 100 : 1;
    const net = termMath(t).net * share;
    if (a.currency === base) netNext12 += net;
    else {
      const r = rateOn(data, a.currency, today);
      if (r == null) missingRate++;
      else netNext12 += net * r;
    }
  }
  return { count, netNext12: cents(netNext12), matured, next, missingRate };
}

// ---------- reading old notes (v0.8.0 wrote "Time deposit: 3.75% a year, 180 days, 2026-01-15 to 2026-07-14.") ----------

export function termFromNotes(notes: string | null | undefined): Partial<Pick<DepositTerm, "rate" | "term_n" | "term_unit" | "start_date" | "maturity_date">> {
  const s = notes ?? "";
  const out: ReturnType<typeof termFromNotes> = {};
  const r = /([\d.]+)\s*%\s*(?:a year|p\.?a\.?|per annum)/i.exec(s);
  if (r) out.rate = Number(r[1]);
  const t = /\b(\d{1,4})\s*(days?|months?|years?)\b/i.exec(s);
  if (t) { out.term_n = Number(t[1]); out.term_unit = (t[2].toLowerCase().replace(/s?$/, "s")) as TermUnit; }
  const d = /(\d{4}-\d\d-\d\d)\s*to\s*(\d{4}-\d\d-\d\d)/.exec(s);
  if (d) { out.start_date = d[1]; out.maturity_date = d[2]; }
  return out;
}

export function blankTerm(a: Asset, partial: Partial<DepositTerm> = {}): DepositTerm {
  return {
    id: uid(), asset_id: a.id, start_date: "", maturity_date: "", term_n: 0, term_unit: "days", principal: 0, rate: 0,
    basis: 365, tax_rate: DEFAULT_TAX, cert_no: a.account_no || null, at_maturity: "add", outcome: null, interest_received: null, note: null,
    ...partial,
  };
}

export interface ReadTerm { principal: number; start: string; maturity: string; rate: number; cert: string | null; n?: number; unit?: TermUnit }

/**
 * Terms read from a certificate (Read details). Same start date as the current term: a correction.
 * Starts on or after the current maturity: the bank's new certificate after a rollover. Otherwise: a new first term.
 */
export function termStmtsFromRead(data: Pick<Data, "fields" | "depositTerms">, a: Asset, r: ReadTerm): Stmt[] {
  const cur = currentTerm(data, a.id);
  const days = daysUntil(r.start, r.maturity);
  const fields = {
    start_date: r.start, maturity_date: r.maturity, principal: r.principal, rate: r.rate,
    term_n: r.n ?? days, term_unit: r.n ? r.unit ?? "days" : ("days" as TermUnit), cert_no: r.cert ?? cur?.cert_no ?? a.account_no ?? null,
  };
  const field = maturityFieldStmt(data, a, r.maturity);
  if (!cur) return [termUpsert(blankTerm(a, fields)), ...field];
  if (r.start >= cur.maturity_date) {
    return [termUpsert({ ...cur, outcome: "rolled", interest_received: termMath(cur).net }), termUpsert({ ...blankTerm(a, fields), tax_rate: cur.tax_rate, basis: cur.basis, at_maturity: cur.at_maturity }), ...field];
  }
  return [termUpsert({ ...cur, ...fields }), ...field];
}
