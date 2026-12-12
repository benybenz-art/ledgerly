// Finds the details that matter in the text read from a document (lib/ocr.ts).
// Works on plain lines of text so it can be tested without any images.
// Every value carries where it was found (line index) and how sure Ledgerly is; the review
// screen marks anything not sure as "Please check". Nothing here saves anything.

export type DocKind = "td_certificate" | "statement" | "tax_declaration" | "tax_receipt" | "unknown";

export interface Found<T> { value: T; line: number; sure: boolean }

export interface Extracted {
  kind: DocKind;
  institution?: Found<string>; // bank name as printed, or an existing institution it matches
  branch?: Found<string>;
  accountNo?: Found<string>; // account, certificate, TD/ARP or receipt number
  currency?: Found<string>;
  amount?: Found<number>; // TD principal / statement balance / tax receipt amount paid
  rate?: Found<number>; // % a year
  term?: Found<{ n: number; unit: "days" | "months" | "years" }>;
  startDate?: Found<string>; // ISO
  maturityDate?: Found<string>;
  statementDate?: Found<string>;
  location?: Found<string>;
  area?: Found<number>; // sqm
  assessedValue?: Found<number>;
  marketValue?: Found<number>;
  year?: Found<number>; // tax year covered
  datePaid?: Found<string>;
}

export interface Line { text: string; conf?: number }

// ---------- small readers ----------

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
};

/** Fixes letters OCR often reads in place of digits, inside number-like tokens only. */
export function fixDigits(s: string): string {
  return s.replace(/(?<![A-Za-z])[0-9OoIlSBZ][0-9OoIlSBZ,.\- ]*[0-9OoIlSBZ](?![A-Za-z])/g, (tok) =>
    /\d/.test(tok) && (tok.match(/\d/g)!.length >= tok.replace(/[,.\- ]/g, "").length / 2)
      ? tok.replace(/[Oo]/g, "0").replace(/[Il]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2")
      : tok);
}

/** Every date in a line, as ISO strings. Numeric dates are read month first (MM/DD/YYYY), as in the Philippines, unless the first number is over 12. */
export function datesIn(text: string): string[] {
  const t = fixDigits(text);
  const out: string[] = [];
  const re = new RegExp(
    [
      /(\d{4})-(\d{1,2})-(\d{1,2})/.source, // 2026-03-05
      /([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/.source, // March 5, 2026
      /(\d{1,2})[\s\-]+([A-Za-z]{3,9})\.?[\s\-,]+(\d{2,4})/.source, // 05-Mar-2026, 5 March 2026
      /(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/.source, // 03/05/2026
    ].join("|"), "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    let r: string | null = null;
    if (m[1]) r = iso(+m[1], +m[2], +m[3]);
    else if (m[4]) { const mo = MONTHS[m[4].toLowerCase()]; if (mo) r = iso(+m[6], mo, +m[5]); }
    else if (m[7]) { const mo = MONTHS[m[8].toLowerCase()]; if (mo) r = iso(+m[9], mo, +m[7]); }
    else if (m[10]) {
      const a = +m[10], b = +m[11], y = +m[12];
      r = a > 12 ? iso(y, b, a) : iso(y, a, b);
    }
    if (r) out.push(r);
  }
  return out;
}

/** Every money amount in a line: "1,000,000.00", "PHP 500,000", "₱ 25,000.50", "P1,234.56". Plain small integers are left out. */
export function amountsIn(text: string): number[] {
  const t = fixDigits(text).replace(/(\d)\s+(?=\d{3}\b)/g, "$1,"); // "1 000 000" -> "1,000,000"
  const out: number[] = [];
  const re = /(?:^|[^\d.,%])(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{4,}\.\d{2}|\d{1,3}\.\d{2})(?![\d%])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const n = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

const RATE_RE = /(\d{1,2}(?:[.,]\d{1,4})?)\s*%/;
const TERM_RE = /(\d{1,4})\s*-?\s*(days?|dys?|mos?\.?|months?|yrs?\.?|years?)\b/i;

// ---------- the document ----------

const KNOWN_BANKS: [RegExp, string][] = [
  [/\bBDO\b|banco de oro/i, "BDO"],
  [/\bRCBC\b|rizal commercial/i, "RCBC"],
  [/metrobank|metropolitan bank|\bMBTC\b/i, "Metrobank"],
  [/\bBPI\b|bank of the philippine islands/i, "BPI"],
  [/\bPNB\b|philippine national bank/i, "PNB"],
  [/security bank/i, "Security Bank"],
  [/land\s?bank/i, "Landbank"],
  [/china ?bank|china banking/i, "China Bank"],
  [/union ?bank/i, "UnionBank"],
  [/east ?west/i, "EastWest"],
  [/maybank/i, "Maybank"],
  [/\bPSBank\b|philippine savings bank/i, "PSBank"],
  [/\bDBP\b|development bank of the phil/i, "DBP"],
];

export function detectKind(lines: Line[]): DocKind {
  const all = lines.map((l) => l.text).join("\n").toLowerCase();
  const score = (res: RegExp[]) => res.reduce((s, r) => s + (r.test(all) ? 1 : 0), 0);
  const s: [DocKind, number][] = [
    ["tax_declaration", score([/tax declaration/, /\barp\b/, /assessed value/, /assessor/, /market value/, /\bpin\b/])],
    ["tax_receipt", score([/official receipt/, /real property tax/, /treasurer/, /\bform\s*(no\.?)?\s*56\b/, /amount paid|total amount/, /\bbasic\b.*\bsef\b|\bsef\b/])],
    ["td_certificate", score([/time deposit/, /certificate of (time )?deposit|\bctd\b/, /matur/, /placement/, /interest rate|% ?p\.?a/, /\bterm\b/])],
    ["statement", score([/statement of account|account statement|\bstatement\b/, /ending balance|closing balance|balance as of/, /beginning balance|opening balance/, /statement (date|period)/])],
  ];
  s.sort((a, b) => b[1] - a[1]);
  return s[0][1] >= 2 ? s[0][0] : "unknown";
}

/**
 * The value for a label:
 *  - on the same line ("Maturity Date: March 5, 2026");
 *  - in a table, the same column of the next line (labels on one line, values under them);
 *  - else the next line or the one after (form layout), unless `sameLine`.
 */
function afterLabel(lines: Line[], label: RegExp, read: (s: string) => unknown, sameLine = false): { text: string; line: number; same: boolean } | null {
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text;
    const m = label.exec(t);
    if (!m) continue;
    const cells = t.split(/\s{2,}/);
    // Which cell holds the label, and is there anything after the label in that cell?
    let at = 0, k = 0;
    for (; k < cells.length; k++) { const e = t.indexOf(cells[k], at) + cells[k].length; if (m.index < e) break; at = e; }
    const cellEnd = t.indexOf(cells[k] ?? "", at) + (cells[k]?.length ?? 0);
    const inCell = t.slice(m.index + m[0].length, cellEnd).replace(/^[\s:.\-#=]+/, "");
    const rest = t.slice(m.index + m[0].length).replace(/^[\s:.\-#=]+/, "");
    if (inCell && valueOk(read(inCell))) return { text: inCell, line: i, same: true };
    // "Label:  value" with the value in the next cell.
    if (!inCell && cells[k + 1] && valueOk(read(cells[k + 1]))) return { text: cells.slice(k + 1).join("  "), line: i, same: true };
    const isHeaderRow = cells.length >= 2 && !inCell && cells.every((c) => !/\d/.test(c));
    if (isHeaderRow) {
      for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) {
        const next = lines[j].text.split(/\s{2,}/);
        if (next.length === cells.length && valueOk(read(next[k]))) return { text: next[k], line: j, same: true };
      }
    }
    if (!isHeaderRow && rest && valueOk(read(rest))) return { text: rest, line: i, same: true };
    if (sameLine) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) {
      if (lines[j].text.trim() && valueOk(read(lines[j].text))) return { text: lines[j].text, line: j, same: false };
    }
  }
  return null;
}
const valueOk = (v: unknown) => v != null && v !== "" && !(Array.isArray(v) && !v.length) && !(typeof v === "number" && Number.isNaN(v));

const sureLine = (lines: Line[], i: number, same: boolean) => same && (lines[i].conf ?? 1) >= 0.75;

function find<T>(lines: Line[], label: RegExp, read: (s: string) => T | null | undefined, sameLine = false): Found<T> | undefined {
  const hit = afterLabel(lines, label, read, sameLine);
  if (!hit) return undefined;
  const v = read(hit.text);
  return v == null ? undefined : { value: v, line: hit.line, sure: sureLine(lines, hit.line, hit.same) };
}

const firstDate = (s: string) => datesIn(s)[0] ?? null;
const firstAmount = (s: string) => amountsIn(s)[0] ?? null;
const largestAmount = (s: string) => { const a = amountsIn(s); return a.length ? Math.max(...a) : null; };
const idToken = (s: string) => {
  const m = /([A-Z0-9][A-Z0-9\-/ ]{2,30}[0-9])/i.exec(fixDigits(s));
  if (!m) return null;
  const tok = m[1].trim().replace(/\s{2,}.*/, "");
  return (tok.match(/\d/g)?.length ?? 0) >= 3 ? tok : null;
};
const rateOf = (s: string) => { const m = RATE_RE.exec(fixDigits(s)); return m ? Number(m[1].replace(",", ".")) : null; };
const termOf = (s: string) => {
  const m = TERM_RE.exec(fixDigits(s));
  if (!m) return null;
  const u = m[2].toLowerCase();
  return { n: Number(m[1]), unit: (u.startsWith("d") ? "days" : u.startsWith("m") ? "months" : "years") as "days" | "months" | "years" };
};
const textValue = (s: string) => { const v = s.replace(/\s{2,}.*$/, "").trim(); return v.length >= 2 ? v : null; };

/**
 * Finds the details. `institutions`: names already used in Ledgerly; a printed bank name that
 * matches one of them (BDO + "Makati" branch -> "BDO-Makati") is returned as that name.
 */
export function extractDetails(lines: Line[], institutions: string[] = []): Extracted {
  const kind = detectKind(lines);
  const all = lines.map((l) => l.text).join("\n");
  const x: Extracted = { kind };

  // Bank and branch.
  for (let i = 0; i < Math.min(lines.length, 40) && !x.institution; i++) {
    for (const [re, name] of KNOWN_BANKS) if (re.test(lines[i].text)) { x.institution = { value: name, line: i, sure: true }; break; }
  }
  x.branch = find(lines, /\bbranch\b(?:\s*name)?\s*:/i, textValue, true);
  if (!x.branch) { // "… - Ortigas Center Branch"
    for (let i = 0; i < Math.min(lines.length, 8) && !x.branch; i++) {
      const m = /(?:^|[-–,]\s*)([A-Za-z][A-Za-z .]{2,40}?)\s+branch\b/i.exec(lines[i].text);
      if (m) x.branch = { value: m[1].replace(/^(metrobank|bdo|rcbc|bpi|pnb)\s*/i, "").replace(/\s+(main|center)$/i, "").trim(), line: i, sure: false };
    }
  }
  if (x.institution && institutions.length) {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const bank = norm(x.institution.value);
    const br = x.branch ? norm(x.branch.value) : "";
    const hits = institutions.filter((n) => norm(n).includes(bank === "metrobank" ? "metro" : bank));
    const best = (br && hits.find((n) => norm(n).includes(br.slice(0, 6)))) || (hits.length === 1 ? hits[0] : null);
    if (best) x.institution = { value: best, line: x.institution.line, sure: !!br || hits.length === 1 };
  }

  // Currency: dollars only when the paper says so.
  const usd = /\bUSD\b|US\s?\$|U\.S\. dollars?|dollar/i.exec(all);
  x.currency = { value: usd ? "USD" : "PHP", line: usd ? all.slice(0, usd.index).split("\n").length - 1 : 0, sure: !!usd || /\bPHP\b|₱|pesos?/i.test(all) };

  if (kind === "td_certificate" || kind === "unknown") {
    x.accountNo = find(lines, /\b(?:certificate|cert\.?|ctd|td|account|acct\.?|reference|ref\.?)\s*(?:no\.?|number|#)/i, idToken);
    x.amount = find(lines, /\b(?:principal(?: amount)?|amount of deposit|deposit amount|placement amount|face (?:value|amount)|amount)\b/i, firstAmount);
    x.rate = find(lines, /\b(?:interest rate|rate(?: of interest)?|interest)\b/i, rateOf);
    if (!x.rate) { const i = lines.findIndex((l) => RATE_RE.test(l.text) && /p\.?\s?a|per annum|interest|rate/i.test(l.text)); if (i >= 0) x.rate = { value: rateOf(lines[i].text)!, line: i, sure: false }; }
    x.term = find(lines, /\bterm\b|\btenor\b/i, termOf) ?? find(lines, /\bperiod\b/i, termOf);
    x.startDate = find(lines, /\b(?:date (?:of )?(?:placement|deposit|issue|issued)|placement date|issue date|value date|start date|date issued|deposit date|effective date|from)\b/i, firstDate);
    x.maturityDate = find(lines, /\bmaturity(?: date)?\b|\bdue date\b|\bmatures on\b|\bto\b(?=\s*:?\s*[A-Z0-9])/i, firstDate);
    // A line with two dates ("From 01/05/2026 to 04/05/2026") gives both.
    if (!x.startDate || !x.maturityDate) {
      const i = lines.findIndex((l) => datesIn(l.text).length >= 2);
      if (i >= 0) {
        const [a, b] = datesIn(lines[i].text);
        x.startDate ??= { value: a, line: i, sure: false };
        x.maturityDate ??= { value: b, line: i, sure: false };
      }
    }
    if (x.startDate && x.maturityDate && x.maturityDate.value <= x.startDate.value) {
      x.startDate.sure = false;
      x.maturityDate.sure = false;
    }
    if (!x.amount) { // the largest amount on the paper is usually the principal
      let best: Found<number> | undefined;
      lines.forEach((l, i) => amountsIn(l.text).forEach((n) => { if (!best || n > best.value) best = { value: n, line: i, sure: false }; }));
      x.amount = best;
    }
  }

  if (kind === "statement") {
    x.accountNo = find(lines, /\b(?:account|acct\.?)\s*(?:no\.?|number|#)/i, idToken);
    x.statementDate = find(lines, /\b(?:statement date|as of|period ending|statement period|for the period)\b/i, (s) => { const d = datesIn(s); return d.length ? d[d.length - 1] : null; });
    x.amount = find(lines, /\b(?:ending balance|closing balance|balance as of|available balance|current balance|ending)\b/i, (s) => { const a = amountsIn(s); return a.length ? a[a.length - 1] : null; });
  }

  if (kind === "tax_declaration") {
    x.accountNo = find(lines, /\b(?:tax declaration|td|arp)\s*(?:no\.?|number|#)/i, idToken);
    x.location = find(lines, /\b(?:location(?: of property)?|situated (?:at|in)|barangay|address)\b/i, textValue);
    x.area = find(lines, /\b(?:area|lot area|land area)\b/i, (s) => { const m = /([\d,]+(?:\.\d+)?)\s*(?:sq\.?\s*m|sqm|square meters?|m2|m²)/i.exec(fixDigits(s)); return m ? Number(m[1].replace(/,/g, "")) : null; });
    x.marketValue = find(lines, /\b(?:total )?market value\b/i, largestAmount, true);
    x.assessedValue = find(lines, /\b(?:total )?assessed value\b/i, largestAmount, true);
    // A table whose heading row names both: take the amounts in the heading's order, from the TOTAL row if there is one.
    const head = lines.findIndex((l) => /market value/i.test(l.text) && /assessed value/i.test(l.text));
    if (head >= 0) {
      const rows = lines.slice(head + 1).map((l, j) => ({ j: head + 1 + j, a: amountsIn(l.text), total: /\btotal\b/i.test(l.text) })).filter((r) => r.a.length >= 2);
      const r = rows.find((q) => q.total) ?? (rows.length === 1 ? rows[0] : null);
      if (r) {
        const mFirst = lines[head].text.search(/market value/i) < lines[head].text.search(/assessed value/i);
        const [mv, av] = mFirst ? r.a.slice(-2) : r.a.slice(-2).reverse();
        x.marketValue = { value: mv, line: r.j, sure: true };
        x.assessedValue = { value: av, line: r.j, sure: true };
      }
    }
    const total = lines.findIndex((l) => /\btotal\b/i.test(l.text) && amountsIn(l.text).length >= 2);
    if (total >= 0) {
      const a = amountsIn(lines[total].text);
      x.marketValue ??= { value: Math.max(...a), line: total, sure: false };
      x.assessedValue ??= { value: Math.min(...a.filter((n) => n > 0)), line: total, sure: false };
    }
    x.year = find(lines, /\b(?:effectivity|effective|taxable)\b.*?\b(?:year|yr)?/i, (s) => { const m = /\b(19|20)\d{2}\b/.exec(s); return m ? Number(m[0]) : null; });
  }

  if (kind === "tax_receipt") {
    x.accountNo = find(lines, /\b(?:o\.?\s?r\.?|official receipt|receipt|serial)\s*(?:no\.?|number|#)/i, idToken);
    x.amount = find(lines, /\b(?:total amount(?: paid)?|amount paid|total paid|grand total|total)\b/i, (s) => { const a = amountsIn(s); return a.length ? a[a.length - 1] : null; });
    x.datePaid = find(lines, /\b(?:date(?: paid)?|paid on)\b/i, firstDate);
    x.year = find(lines, /\b(?:for the (?:calendar )?year|tax year|year|c\.?y\.?|period covered)\b/i, (s) => { const m = /\b(19|20)\d{2}\b/.exec(s); return m ? Number(m[0]) : null; });
    if (!x.year && x.datePaid) x.year = { value: Number(x.datePaid.value.slice(0, 4)), line: x.datePaid.line, sure: false };
    x.location = find(lines, /\b(?:location|barangay|situated)\b/i, textValue);
    x.accountNo ??= find(lines, /\b(?:td|arp|tax dec\.?)\s*(?:no\.?|#)/i, idToken);
  }
  return x;
}

/** Days in a term, from the dates if both are known, else from the stated term. */
export function termDays(x: Extracted): number | null {
  if (x.startDate && x.maturityDate) return Math.round((Date.parse(x.maturityDate.value) - Date.parse(x.startDate.value)) / 86400000);
  if (!x.term) return null;
  const { n, unit } = x.term.value;
  return unit === "days" ? n : unit === "months" ? Math.round(n * 30.4167) : n * 365;
}

export const KIND_LABEL: Record<DocKind, string> = {
  td_certificate: "Time deposit certificate",
  statement: "Statement",
  tax_declaration: "Tax declaration",
  tax_receipt: "Property tax receipt",
  unknown: "Document",
};

/** The document label (v0.6.0 "What is it?") that matches each kind. */
export const KIND_DOC: Record<DocKind, string | null> = {
  td_certificate: "Certificate",
  statement: "Statement",
  tax_declaration: "Tax declaration",
  tax_receipt: "Property tax receipt",
  unknown: null,
};
