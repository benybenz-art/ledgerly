// Paste from Excel into Update values.
//
// Excel copies cells as text: one line per row, a tab between cells.
// Two ways to paste:
//   - with an ID column (ID + value, maybe a name or note): rows are matched by ID,
//     so their order doesn't matter;
//   - a single column of values: filled from a starting asset downward, in the order on screen.
// Blank cells are skipped ("blank = unchanged", as in the Excel tracker).
import { normalize } from "./search";

export interface PasteAsset { id: string; code: string | null; name: string; status: string }

export type Problem = "unknown_id" | "duplicate" | "not_number" | "closed" | "no_row";

export interface PasteRow {
  line: number; // 1-based line in the pasted text
  idText: string | null; // as pasted (null in single-column mode)
  assetId: string | null;
  amount: number | null; // null = blank (skipped) or not a number
  raw: string; // the value cell as pasted
  note: string | null;
  problem: Problem | null;
}

export interface PasteResult { mode: "by_id" | "in_order"; rows: PasteRow[]; skippedHeader: boolean }

/** Splits copied text into rows of cells. */
export function splitCells(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.map((l) => l.split("\t").map((c) => c.trim()));
}

/**
 * Reads an amount the way people type it in Excel: "1,234.50", "₱1,234", "PHP 1,234", "$ 99",
 * "(1,234)" for a negative, "-1234". Returns null for a blank cell, NaN for anything else.
 */
export function readAmount(cell: string): number | null {
  let s = cell.trim();
  if (!s || s === "-" || s === "—") return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/^(php|usd|eur|jpy|sgd|hkd|gbp|aud|cad|chf|cny)\b/i, "").replace(/\b(php|usd|eur|jpy|sgd|hkd|gbp|aud|cad|chf|cny)$/i, "");
  s = s.replace(/[₱$€¥£\s ]/g, "").replace(/,/g, "");
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(s)) return NaN;
  const n = Number(s);
  return neg ? -n : n;
}

const isNum = (c: string) => { const n = readAmount(c); return n != null && !Number.isNaN(n); };

/**
 * Works out which column holds IDs and which holds values, then matches each row.
 * `assets`: every asset (closed ones are flagged); `order`: the asset ids as listed on screen,
 * used when there is no ID column; `startId`: where a single column starts (default: the first row);
 * `available`: the assets that can take a value on this date (others are flagged).
 */
export function parsePaste(text: string, assets: PasteAsset[], order: string[], startId?: string | null, available?: Set<string>): PasteResult {
  const grid = splitCells(text);
  const byCode = new Map<string, PasteAsset>();
  for (const a of assets) if (a.code) byCode.set(normalize(a.code), a);
  const findId = (c: string) => (normalize(c) ? byCode.get(normalize(c)) : undefined);

  const width = Math.max(0, ...grid.map((r) => r.length));
  // The ID column is the one with the most cells that are known IDs.
  let idCol = -1, idHits = 0;
  for (let c = 0; c < width; c++) {
    const hits = grid.filter((r) => r[c] && findId(r[c])).length;
    if (hits > idHits) { idCol = c; idHits = hits; }
  }

  if (idCol < 0) {
    // Single column of values (or several columns with no IDs: use the last numeric column).
    let valCol = 0, best = -1;
    for (let c = 0; c < width; c++) {
      const n = grid.filter((r) => r[c] && isNum(r[c])).length;
      if (n >= best) { best = n; valCol = c; }
    }
    let rows = grid;
    let skippedHeader = false;
    if (rows.length > 1 && rows[0][valCol] && !isNum(rows[0][valCol])) { rows = rows.slice(1); skippedHeader = true; }
    const start = Math.max(0, startId ? order.indexOf(startId) : 0);
    const out: PasteRow[] = rows.map((r, i) => {
      const raw = r[valCol] ?? "";
      const amount = readAmount(raw);
      const assetId = order[start + i] ?? null;
      return {
        line: i + 1 + (skippedHeader ? 1 : 0), idText: null, assetId, raw, note: null,
        amount: amount != null && Number.isNaN(amount) ? null : amount,
        problem: !assetId ? "no_row" : amount != null && Number.isNaN(amount) ? "not_number" : null,
      };
    });
    return { mode: "in_order", rows: out, skippedHeader };
  }

  // Value column: the column (other than the ID) with the most numbers; on a tie, the rightmost.
  let valCol = -1, best = 0;
  for (let c = 0; c < width; c++) {
    if (c === idCol) continue;
    const n = grid.filter((r) => r[c] && isNum(r[c])).length;
    if (n >= best && n > 0) { best = n; valCol = c; }
  }
  // A text column after the values is taken as a note.
  let noteCol = -1;
  if (valCol >= 0) {
    for (let c = valCol + 1; c < width; c++) {
      if (c === idCol) continue;
      const filled = grid.filter((r) => r[c]);
      if (filled.length && filled.every((r) => !isNum(r[c]))) { noteCol = c; break; }
    }
  }
  const seen = new Map<string, number>();
  let skippedHeader = false;
  const out: PasteRow[] = [];
  grid.forEach((r, i) => {
    const idText = r[idCol] ?? "";
    const raw = valCol >= 0 ? r[valCol] ?? "" : "";
    if (!idText && !raw) return; // empty line
    const a = findId(idText);
    if (i === 0 && !a && raw && !isNum(raw)) { skippedHeader = true; return; } // header row
    const amount = readAmount(raw);
    const row: PasteRow = {
      line: i + 1, idText, assetId: a?.id ?? null, raw, note: noteCol >= 0 ? r[noteCol] || null : null,
      amount: amount != null && Number.isNaN(amount) ? null : amount, problem: null,
    };
    if (!a) row.problem = "unknown_id";
    else if (amount != null && Number.isNaN(amount)) row.problem = "not_number";
    else if (a.status === "closed" || (available && !available.has(a.id))) row.problem = "closed";
    if (a) seen.set(a.id, (seen.get(a.id) ?? 0) + 1);
    out.push(row);
  });
  for (const row of out) if (row.assetId && (seen.get(row.assetId) ?? 0) > 1 && !row.problem) row.problem = "duplicate";
  return { mode: "by_id", rows: out, skippedHeader };
}

export const PROBLEM_LABEL: Record<Problem, string> = {
  unknown_id: "ID not found",
  duplicate: "Same ID twice",
  not_number: "Not a number",
  closed: "Sold, closed or not yet owned",
  no_row: "More values than assets",
};
