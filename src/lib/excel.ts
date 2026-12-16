// Excel import (your existing workbook, or a Ledgerly export) and export.
// Everything runs inside the app; files never leave the computer.
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { termMath, termLabel } from "./deposits";
import type { Data, Asset } from "./types";
import type { Stmt } from "./db";
import { valueOf, totalsOn, isLiability, ownerOf, ownerBreakdown, shareLabel } from "./valuation";
import { assetUpsertStmts, valuationUpsert, rateUpsert, coOwnersStmts } from "./repo";
import { parseShare } from "./valuation";
import { kindOf, signed } from "./income";
import { slug } from "./schema";
import { uid } from "./format";

export interface PlanAsset {
  code: string; name: string; category: string; type: string; institution: string; account: string;
  currency: string; notes: string; acquired_on: string | null; acquisition_cost: number | null;
  status?: "active" | "closed"; closed_on?: string | null; fields: Record<string, string>;
  owner?: string | null; owner_share?: number | null;
  coowners?: { name: string; share: number }[];
}
export interface ImportPlan {
  source: "workbook" | "ledgerly";
  assets: PlanAsset[];
  valuations: { code: string; date: string; amount: number; note?: string | null }[];
  rates: { date: string; currency: string; rate: number }[];
  types: Record<string, string[]>; // category name -> type names
  fallbackRates: Record<string, number>;
  warnings: string[];
  check: { date: string; total: number; label: string } | null;
}

// ---------- cell helpers ----------
function raw(v: any): any {
  if (v && typeof v === "object" && !(v instanceof Date)) {
    if ("result" in v) return raw(v.result);
    if ("richText" in v) return v.richText.map((t: any) => t.text).join("");
    if ("text" in v) return v.text;
    if ("error" in v) return null;
  }
  return v;
}
const str = (v: any) => {
  const r = raw(v);
  if (r == null) return "";
  if (r instanceof Date) return iso(r);
  return String(r).trim();
};
const num = (v: any): number | null => {
  const r = raw(v);
  if (r == null || r === "") return null;
  if (typeof r === "number") return r;
  const n = Number(String(r).replace(/[,\s₱$]/g, ""));
  return Number.isFinite(n) ? n : null;
};
function iso(d: Date) {
  return d.toISOString().slice(0, 10);
}
const date = (v: any): string | null => {
  const r = raw(v);
  if (r instanceof Date) return iso(r);
  if (typeof r === "number" && r > 20000 && r < 80000) return iso(new Date(Date.UTC(1899, 11, 30) + r * 86400000));
  if (typeof r === "string" && /^\d{4}-\d{2}-\d{2}/.test(r)) return r.slice(0, 10);
  return null;
};

function findCell(ws: ExcelJS.Worksheet, pred: (s: string) => boolean): { row: number; col: number } | null {
  let found: { row: number; col: number } | null = null;
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    if (found) return;
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      if (!found && pred(str(cell.value).toLowerCase())) found = { row: r, col: c };
    });
  });
  return found;
}
function headerMap(ws: ExcelJS.Worksheet, row: number) {
  const m: Record<string, number> = {};
  ws.getRow(row).eachCell({ includeEmpty: false }, (cell, c) => {
    const k = str(cell.value).toLowerCase();
    if (k && !(k in m)) m[k] = c;
  });
  return m;
}
const sheet = (wb: ExcelJS.Workbook, name: string) => wb.worksheets.find((w) => w.name.trim().toLowerCase() === name.toLowerCase());

export async function readPlan(buffer: ArrayBuffer): Promise<ImportPlan> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await stripDrawings(buffer));
  if (sheet(wb, "Valuations") && sheet(wb, "Assets")) return readLedgerly(wb);
  if (sheet(wb, "Assets") || sheet(wb, "Value History") || sheet(wb, "Real Properties")) return readWorkbook(wb);
  throw new Error("This file doesn't look like your asset tracker workbook or a Ledgerly export. Expected sheets named Assets, Value History or Real Properties.");
}

/**
 * Remove sheet parts that import never reads. Data validation (dropdowns) and conditional formatting ranges
 * are expanded one cell at a time by the Excel reader, so a large range (for example a whole column)
 * makes it run out of room ("Too many properties to enumerate").
 */
export function stripSheetXml(xml: string): string {
  return xml
    .replace(/<drawing [^>]*\/>/g, "")
    .replace(/<legacyDrawing [^>]*\/>/g, "")
    .replace(/<legacyDrawingHF [^>]*\/>/g, "")
    .replace(/<tableParts[\s\S]*?<\/tableParts>/g, "")
    .replace(/<tableParts [^>]*\/>/g, "")
    .replace(/<dataValidations[\s\S]*?<\/dataValidations>/g, "")
    .replace(/<conditionalFormatting[\s\S]*?<\/conditionalFormatting>/g, "")
    .replace(/<extLst>[\s\S]*?<\/extLst>/g, "");
}

/** Charts, pictures and table definitions are not needed for import and trip up the Excel reader, so drop them first. */
async function stripDrawings(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/(drawings|charts|media|tables)\//.test(name)) zip.remove(name);
    else if (/^xl\/worksheets\/sheet[^/]*\.xml$/.test(name)) {
      const xml = await zip.file(name)!.async("string");
      zip.file(name, stripSheetXml(xml));
    } else if (/^xl\/worksheets\/_rels\/.*\.rels$/.test(name)) {
      const xml = await zip.file(name)!.async("string");
      zip.file(name, xml.replace(/<Relationship [^>]*Type="[^"]*\/(drawing|vmlDrawing|table)"[^>]*\/>/g, ""));
    }
  }
  // Named ranges are expanded cell by cell by the reader, and large ones can make it fail. Import doesn't use them.
  const wbx = zip.file("xl/workbook.xml");
  if (wbx) {
    const xml = await wbx.async("string");
    zip.file("xl/workbook.xml", xml.replace(/<definedNames>[\s\S]*?<\/definedNames>/g, "").replace(/<definedNames\s*\/>/g, ""));
  }
  const ct = zip.file("[Content_Types].xml");
  if (ct) {
    const xml = await ct.async("string");
    zip.file("[Content_Types].xml", xml.replace(/<Override [^>]*PartName="\/xl\/(drawings|charts|tables)\/[^"]*"[^>]*\/>/g, ""));
  }
  return zip.generateAsync({ type: "arraybuffer" });
}

function emptyPlan(source: ImportPlan["source"]): ImportPlan {
  return { source, assets: [], valuations: [], rates: [], types: {}, fallbackRates: {}, warnings: [], check: null };
}

// ---------- your existing workbook ----------
function readWorkbook(wb: ExcelJS.Workbook): ImportPlan {
  const plan = emptyPlan("workbook");
  const FIN = "Financial Assets", PROP = "Real Property";

  const as = sheet(wb, "Assets");
  if (as) {
    const h = findCell(as, (s) => s === "asset id");
    if (h) {
      const m = headerMap(as, h.row);
      for (let r = h.row + 1; r <= as.rowCount; r++) {
        const row = as.getRow(r);
        const code = str(row.getCell(m["asset id"]).value);
        if (!code) continue;
        plan.assets.push({
          code,
          name: str(row.getCell(m["asset name"] ?? 2).value) || code,
          category: FIN,
          type: str(row.getCell(m["asset type"] ?? 3).value),
          institution: str(row.getCell(m["institution"] ?? 4).value),
          account: str(row.getCell(m["account number"] ?? 5).value),
          currency: (str(row.getCell(m["currency"] ?? 6).value) || "PHP").toUpperCase(),
          notes: m["notes"] ? str(row.getCell(m["notes"]).value) : "",
          acquired_on: null, acquisition_cost: null, fields: {},
        });
      }
    }
  }

  const vh = sheet(wb, "Value History");
  if (vh) {
    const idCell = findCell(vh, (s) => s === "asset id");
    const dateCell = findCell(vh, (s) => s === "date");
    if (idCell && dateCell) {
      const cols: { col: number; code: string }[] = [];
      vh.getRow(idCell.row).eachCell({ includeEmpty: false }, (cell, c) => {
        const code = str(cell.value);
        if (c > idCell.col && code && code.toLowerCase() !== "asset id") cols.push({ col: c, code });
      });
      const rateCol = (() => {
        let rc = 0;
        vh.getRow(dateCell.row).eachCell({ includeEmpty: false }, (cell, c) => {
          if (/rate/i.test(str(cell.value))) rc = c;
        });
        return rc;
      })();
      const known = new Set(plan.assets.map((a) => a.code));
      for (const c of cols) if (!known.has(c.code)) plan.warnings.push(`Value History has a column for ${c.code}, which is not on the Assets sheet. Its values were skipped.`);
      for (let r = dateCell.row + 1; r <= vh.rowCount; r++) {
        const row = vh.getRow(r);
        const d = date(row.getCell(dateCell.col).value);
        if (!d) continue;
        if (rateCol) {
          const rate = num(row.getCell(rateCol).value);
          if (rate) plan.rates.push({ date: d, currency: "USD", rate });
        }
        for (const c of cols) {
          if (!known.has(c.code)) continue;
          const v = num(row.getCell(c.col).value);
          if (v != null) plan.valuations.push({ code: c.code, date: d, amount: v });
        }
      }
    }
  }

  const rp = sheet(wb, "Real Properties");
  if (rp) {
    const h = findCell(rp, (s) => s === "property id");
    if (h) {
      const m = headerMap(rp, h.row);
      const dateCols: { col: number; date: string }[] = [];
      rp.getRow(h.row).eachCell({ includeEmpty: false }, (cell, c) => {
        const d = date(cell.value);
        if (d) dateCols.push({ col: c, date: d });
      });
      for (let r = h.row + 1; r <= rp.rowCount; r++) {
        const row = rp.getRow(r);
        const code = str(row.getCell(m["property id"]).value);
        if (!code) continue;
        const area = m["area (sqm)"] ? str(row.getCell(m["area (sqm)"]).value) : "";
        plan.assets.push({
          code,
          name: str(row.getCell(m["property name"] ?? 2).value) || code,
          category: PROP,
          type: str(row.getCell(m["property type"] ?? 3).value),
          institution: m["location"] ? str(row.getCell(m["location"]).value) : "",
          account: m["title number"] ? str(row.getCell(m["title number"]).value) : "",
          currency: (str(row.getCell(m["currency"] ?? 9).value) || "PHP").toUpperCase(),
          notes: m["notes"] ? str(row.getCell(m["notes"]).value) : "",
          acquired_on: m["acquisition date"] ? date(row.getCell(m["acquisition date"]).value) : null,
          acquisition_cost: m["acquisition cost"] ? num(row.getCell(m["acquisition cost"]).value) : null,
          fields: area ? { "Area (sqm)": area } : {},
        });
        for (const dc of dateCols) {
          const v = num(row.getCell(dc.col).value);
          if (v != null) plan.valuations.push({ code, date: dc.date, amount: v });
        }
      }
    }
  }

  const st = sheet(wb, "Settings");
  if (st) {
    const f = findCell(st, (s) => s.startsWith("fallback usd to php"));
    if (f) {
      for (let c = f.col + 1; c <= f.col + 4; c++) {
        const v = num(st.getRow(f.row).getCell(c).value);
        if (v) { plan.fallbackRates.USD = v; break; }
      }
    }
    for (const [label, cat] of [["asset type", FIN], ["property type", PROP]] as const) {
      const hc = findCell(st, (s) => s === label);
      if (!hc) continue;
      const list: string[] = [];
      for (let r = hc.row + 1; r <= st.rowCount; r++) {
        const v = str(st.getRow(r).getCell(hc.col).value);
        if (!v) break;
        list.push(v);
      }
      plan.types[cat] = list;
    }
  }
  for (const a of plan.assets) if (a.type && !(plan.types[a.category] ?? []).includes(a.type)) (plan.types[a.category] ??= []).push(a.type);

  // The workbook's own figure, to compare against after import.
  const cs = sheet(wb, "Current Summary");
  if (cs) {
    const sel = findCell(cs, (s) => s === "selected as of date");
    const tot = findCell(cs, (s) => s === "overall total asset value");
    if (sel && tot) {
      const d = date(cs.getRow(sel.row + 1).getCell(sel.col).value);
      let total: number | null = null;
      for (let c = tot.col + 1; c <= tot.col + 3 && total == null; c++) total = num(cs.getRow(tot.row).getCell(c).value);
      if (d && total != null) plan.check = { date: d, total, label: "Overall Total Asset Value on the workbook's Current Summary" };
    }
  }
  const dupes = plan.assets.map((a) => a.code).filter((c, i, arr) => arr.indexOf(c) !== i);
  if (dupes.length) plan.warnings.push(`Duplicate IDs in the workbook: ${[...new Set(dupes)].join(", ")}. The last row wins.`);
  return plan;
}

/** "Ana Santos 33.3333%; Ben 1/3" -> [{name, share}] (entries without a readable share are skipped). */
export function parseCoOwners(text: string): { name: string; share: number }[] {
  const out: { name: string; share: number }[] = [];
  for (const part of text.split(";")) {
    const m = /^(.*\S)\s+(\S+)$/.exec(part.trim());
    if (!m) continue;
    const share = parseShare(m[2]);
    if (share == null || Number.isNaN(share)) continue;
    out.push({ name: m[1].trim(), share });
  }
  return out;
}

export function coOwnersText(list: { name: string; share: number }[] | undefined): string | null {
  if (!list?.length) return null;
  return list.map((c) => `${c.name} ${Math.round(c.share * 10000) / 10000}%`).join("; ");
}

// ---------- a Ledgerly export ----------
function readLedgerly(wb: ExcelJS.Workbook): ImportPlan {
  const plan = emptyPlan("ledgerly");
  const as = sheet(wb, "Assets")!;
  const m = headerMap(as, 1);
  const fieldCols = Object.entries(m).filter(([k]) => k.startsWith("field: "));
  for (let r = 2; r <= as.rowCount; r++) {
    const row = as.getRow(r);
    const g = (k: string) => (m[k] ? row.getCell(m[k]).value : null);
    const code = str(g("asset id"));
    if (!code) continue;
    // keep the original capitalisation of field labels
    const fixed: Record<string, string> = {};
    for (const [, c] of fieldCols) {
      const label = str(as.getRow(1).getCell(c).value).slice(7);
      const v = str(row.getCell(c).value);
      if (v) fixed[label] = v;
    }
    plan.assets.push({
      code, name: str(g("name")) || code, category: str(g("category")) || "Financial Assets", type: str(g("type")),
      institution: str(g("institution / location")), account: str(g("account / title number")),
      currency: (str(g("currency")) || "PHP").toUpperCase(), notes: str(g("notes")),
      acquired_on: date(g("acquired on")), acquisition_cost: num(g("acquisition cost")),
      status: str(g("status")).toLowerCase() === "closed" ? "closed" : "active", closed_on: date(g("closed on")),
      fields: fixed,
      ...(m["owner"] ? { owner: str(g("owner")) || null, owner_share: num(g("ownership %")) } : {}),
      ...(m["co-owners"] ? { coowners: parseCoOwners(str(g("co-owners"))) } : {}),
    });
  }
  const vs = sheet(wb, "Valuations")!;
  const vm = headerMap(vs, 1);
  for (let r = 2; r <= vs.rowCount; r++) {
    const row = vs.getRow(r);
    const code = str(row.getCell(vm["asset id"]).value);
    const d = date(row.getCell(vm["date"]).value);
    const v = num(row.getCell(vm["value"]).value);
    if (code && d && v != null) plan.valuations.push({ code, date: d, amount: v, note: vm["note"] ? str(row.getCell(vm["note"]).value) || null : null });
  }
  const rs = sheet(wb, "Exchange Rates");
  if (rs) {
    const rm = headerMap(rs, 1);
    const rateKey = Object.keys(rm).find((k) => k.startsWith("rate"))!;
    for (let r = 2; r <= rs.rowCount; r++) {
      const row = rs.getRow(r);
      const d = date(row.getCell(rm["date"]).value);
      const cur = str(row.getCell(rm["currency"]).value).toUpperCase();
      const v = num(row.getCell(rm[rateKey]).value);
      if (d && cur && v) plan.rates.push({ date: d, currency: cur, rate: v });
    }
  }
  const ts = sheet(wb, "Categories");
  if (ts) {
    for (let r = 2; r <= ts.rowCount; r++) {
      const c = str(ts.getRow(r).getCell(1).value), t = str(ts.getRow(r).getCell(2).value);
      if (c && t) (plan.types[c] ??= []).push(t);
    }
  }
  for (const a of plan.assets) if (a.type && !(plan.types[a.category] ?? []).includes(a.type)) (plan.types[a.category] ??= []).push(a.type);
  return plan;
}

// ---------- applying a plan ----------
export function planStatements(plan: ImportPlan, data: Data): { stmts: Stmt[]; added: number; updated: number } {
  const stmts: Stmt[] = [];
  const catByName = new Map(data.categories.map((c) => [c.name.toLowerCase(), c]));
  const catIds = new Map<string, string>();
  const typeIds = new Map<string, string>(); // "cat|type" -> id
  for (const t of data.types) typeIds.set(`${t.category_id}|${t.name.toLowerCase()}`, t.id);
  const fieldIds = new Map<string, string>();
  for (const f of data.fields) fieldIds.set(`${f.category_id}|${f.label.toLowerCase()}`, f.id);

  const catFor = (name: string) => {
    const key = name.toLowerCase();
    if (catIds.has(key)) return catIds.get(key)!;
    const ex = catByName.get(key) ?? (key === "real properties" ? catByName.get("real property") : undefined);
    if (ex) { catIds.set(key, ex.id); return ex.id; }
    const id = "c-" + slug(name) + "-" + uid().slice(0, 4);
    stmts.push({ sql: "INSERT INTO categories (id, name, sort) VALUES (?,?,?)", params: [id, name, 5] });
    catIds.set(key, id);
    return id;
  };
  const typeFor = (catId: string, name: string) => {
    if (!name) return null;
    const k = `${catId}|${name.toLowerCase()}`;
    if (typeIds.has(k)) return typeIds.get(k)!;
    const id = "t-" + slug(name) + "-" + uid().slice(0, 4);
    stmts.push({ sql: "INSERT INTO asset_types (id, category_id, name, icon, sort) VALUES (?,?,?,?,?)", params: [id, catId, name, guessIcon(name), 50] });
    typeIds.set(k, id);
    return id;
  };
  const fieldFor = (catId: string, label: string) => {
    const k = `${catId}|${label.toLowerCase()}`;
    if (fieldIds.has(k)) return fieldIds.get(k)!;
    const id = "f-" + slug(label) + "-" + uid().slice(0, 4);
    stmts.push({ sql: "INSERT INTO field_defs (id, category_id, label, kind, sort) VALUES (?,?,?,?,?)", params: [id, catId, label, "text", 50] });
    fieldIds.set(k, id);
    return id;
  };

  for (const [cat, list] of Object.entries(plan.types)) {
    const cid = catFor(cat);
    for (const t of list) typeFor(cid, t);
  }
  const ownerIds = new Map(data.owners.map((o) => [o.name.toLowerCase(), o.id]));
  const ownerFor = (name: string | null | undefined) => {
    if (!name) return null;
    const k = name.toLowerCase();
    if (ownerIds.has(k)) return ownerIds.get(k) === "me" ? null : ownerIds.get(k)!;
    const id = "o-" + uid().slice(0, 8);
    stmts.push({ sql: "INSERT INTO owners (id, name, kind, in_net_worth, sort) VALUES (?,?,?,?,?)", params: [id, name, "other", 1, 50] });
    // A new owner from the workbook counts in your net worth (you own 100% of it) until you set its shareholders.
    stmts.push({ sql: "INSERT INTO holdings (id, company_id, holder_id, share, sort) VALUES (?,?,?,?,?)", params: ["h-" + id, id, "me", 100, 0] });
    ownerIds.set(k, id);
    return id;
  };
  const byCode = new Map(data.assets.filter((a) => a.code).map((a) => [a.code!.toLowerCase(), a]));
  const idByCode = new Map<string, string>();
  let added = 0, updated = 0;
  for (const p of plan.assets) {
    const existing = byCode.get(p.code.toLowerCase());
    const catId = catFor(p.category);
    const asset: Asset = {
      id: existing?.id ?? uid(), code: p.code, name: p.name, category_id: catId, type_id: typeFor(catId, p.type),
      institution: p.institution || null, account_no: p.account || null, currency: p.currency || "PHP",
      acquired_on: p.acquired_on, acquisition_cost: p.acquisition_cost, status: p.status ?? existing?.status ?? "active",
      closed_on: p.closed_on ?? existing?.closed_on ?? null, notes: p.notes || null,
      // The old workbook has no owners: keep whatever was set in Ledgerly.
      owner_id: p.owner !== undefined ? ownerFor(p.owner) : existing?.owner_id ?? null,
      owner_share: p.owner_share !== undefined ? p.owner_share : existing?.owner_share ?? null,
    };
    existing ? updated++ : added++;
    const fv: Record<string, string> = {};
    for (const [label, v] of Object.entries(p.fields)) fv[fieldFor(catId, label)] = v;
    stmts.push(...assetUpsertStmts(asset, fv));
    if (p.coowners !== undefined) stmts.push(...coOwnersStmts(asset.id, p.coowners));
    idByCode.set(p.code.toLowerCase(), asset.id);
  }
  const batch = "import-" + uid().slice(0, 8);
  for (const v of plan.valuations) {
    const id = idByCode.get(v.code.toLowerCase());
    if (id) stmts.push(valuationUpsert(id, v.date, v.amount, v.note ?? null, batch));
  }
  for (const r of plan.rates) stmts.push(rateUpsert(r.date, r.currency, r.rate));
  if (Object.keys(plan.fallbackRates).length) {
    stmts.push({ sql: "INSERT OR REPLACE INTO settings VALUES ('fallback_rates', ?)", params: [JSON.stringify({ ...data.settings.fallback_rates, ...plan.fallbackRates })] });
  }
  return { stmts, added, updated };
}

function guessIcon(name: string) {
  const n = name.toLowerCase();
  if (/bank|saving|checking/.test(n)) return "bank";
  if (/deposit/.test(n)) return "clock";
  if (/trust|insur/.test(n)) return "shield";
  if (/stock|broker/.test(n)) return "chart";
  if (/crypto|bitcoin|coin/.test(n)) return "coin";
  if (/house|home/.test(n)) return "house";
  if (/condo|building|commercial/.test(n)) return "building";
  if (/lot|land|farm|agri/.test(n)) return "lot";
  if (/car|vehicle/.test(n)) return "car";
  if (/loan|card|debt/.test(n)) return "card";
  return "trend";
}

// ---------- export ----------
export async function exportWorkbook(data: Data, asOf: string): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Ledgerly";
  wb.created = new Date();
  const base = data.settings.base_currency;
  const cat = (id: string) => data.categories.find((c) => c.id === id)?.name ?? "";
  const typ = (id: string | null) => data.types.find((t) => t.id === id)?.name ?? "";
  const head = (ws: ExcelJS.Worksheet) => {
    const r = ws.getRow(1);
    r.font = { bold: true, color: { argb: "FFFFFFFF" } };
    r.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F1B2D" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };
  const money = "#,##0.00";

  // Summary
  const t = totalsOn(data, asOf);
  const sm = wb.addWorksheet("Summary");
  sm.columns = [
    { header: "Asset ID", width: 10 }, { header: "Name", width: 34 }, { header: "Category", width: 18 }, { header: "Type", width: 20 },
    { header: "Currency", width: 9 }, { header: "Value", width: 16 }, { header: `Value in ${base}`, width: 18 }, { header: "Valued on", width: 12 }, { header: "Status", width: 22 },
  ];
  head(sm);
  for (const a of data.assets) {
    const v = valueOf(data, a, asOf);
    const label = { valued: "Valued on this date", carried: "Carried forward", no_value: "No valuation yet", not_acquired: "Not yet acquired", closed: "Closed" }[v.status];
    const sign = isLiability(data, a) ? -1 : 1;
    sm.addRow([a.code, a.name, cat(a.category_id), typ(a.type_id), a.currency, v.amount, v.base == null ? null : sign * v.base, v.valuedOn ? new Date(v.valuedOn) : null, label]);
  }
  sm.addRow([]);
  sm.addRow(["", `As of ${asOf}`, "", "", "", "Total assets", t.assets]).font = { bold: true };
  sm.addRow(["", "", "", "", "", "Total liabilities", -t.liabilities]).font = { bold: true };
  sm.addRow(["", "", "", "", "", "Net worth", t.netWorth]).font = { bold: true };
  sm.getColumn(6).numFmt = money; sm.getColumn(7).numFmt = money; sm.getColumn(8).numFmt = "yyyy-mm-dd";

  // Assets (master list)
  const labels = [...new Set(data.fields.map((f) => f.label))];
  const as = wb.addWorksheet("Assets");
  as.columns = [
    { header: "Asset ID", width: 10 }, { header: "Name", width: 34 }, { header: "Category", width: 18 }, { header: "Type", width: 20 },
    { header: "Institution / Location", width: 30 }, { header: "Account / Title Number", width: 22 }, { header: "Currency", width: 9 },
    { header: "Acquired On", width: 12 }, { header: "Acquisition Cost", width: 16 }, { header: "Status", width: 9 }, { header: "Closed On", width: 12 }, { header: "Notes", width: 30 },
    { header: "Owner", width: 20 }, { header: "Ownership %", width: 12 }, { header: "Co-owners", width: 30 },
    ...labels.map((l) => ({ header: "Field: " + l, width: 16 })),
  ];
  head(as);
  for (const a of data.assets) {
    const fv = data.fieldValues[a.id] ?? {};
    const byLabel: Record<string, string> = {};
    for (const f of data.fields) if (f.category_id === a.category_id && fv[f.id] != null) byLabel[f.label] = fv[f.id];
    as.addRow([a.code, a.name, cat(a.category_id), typ(a.type_id), a.institution, a.account_no, a.currency,
      a.acquired_on ? new Date(a.acquired_on) : null, a.acquisition_cost, a.status, a.closed_on ? new Date(a.closed_on) : null, a.notes,
      ownerOf(data, a)?.name ?? "Personal", a.owner_share ?? 100, coOwnersText(data.coOwners[a.id]),
      ...labels.map((l) => byLabel[l] ?? null)]);
  }
  as.getColumn(8).numFmt = "yyyy-mm-dd"; as.getColumn(11).numFmt = "yyyy-mm-dd"; as.getColumn(9).numFmt = money;

  // Valuations (one row per value: easy to filter, pivot or re-import)
  const vs = wb.addWorksheet("Valuations");
  vs.columns = [{ header: "Asset ID", width: 10 }, { header: "Asset Name", width: 34 }, { header: "Date", width: 12 }, { header: "Value", width: 16 }, { header: "Currency", width: 9 }, { header: "Note", width: 30 }];
  head(vs);
  const rows: any[] = [];
  for (const a of data.assets) for (const v of data.valuations[a.id] ?? []) rows.push([a.code, a.name, new Date(v.date), v.amount, a.currency, v.note]);
  rows.sort((x, y) => +x[2] - +y[2] || String(x[0]).localeCompare(String(y[0])));
  vs.addRows(rows);
  vs.getColumn(3).numFmt = "yyyy-mm-dd"; vs.getColumn(4).numFmt = money;

  // Value grid, like the old Value History tab
  const grid = wb.addWorksheet("Value Grid");
  const dates = [...new Set(rows.map((r) => (r[2] as Date).toISOString().slice(0, 10)))].sort();
  grid.columns = [{ header: "Date", width: 12 }, ...data.assets.map((a) => ({ header: `${a.code ?? ""} ${a.name}`.trim(), width: 18 }))];
  head(grid);
  for (const d of dates) grid.addRow([new Date(d), ...data.assets.map((a) => data.valuations[a.id]?.find((v) => v.date === d)?.amount ?? null)]);
  grid.getColumn(1).numFmt = "yyyy-mm-dd";
  for (let c = 2; c <= data.assets.length + 1; c++) grid.getColumn(c).numFmt = money;

  // Exchange rates
  const rs = wb.addWorksheet("Exchange Rates");
  rs.columns = [{ header: "Date", width: 12 }, { header: "Currency", width: 10 }, { header: `Rate (${base} per 1 unit)`, width: 20 }];
  head(rs);
  for (const [cur, list] of Object.entries(data.rates)) for (const r of list) rs.addRow([new Date(r.date), cur, r.rate]);
  rs.getColumn(1).numFmt = "yyyy-mm-dd";

  // Owners (for your records): value of each and who owns it, as of the report date.
  if (data.owners.length > 1) {
    const os = wb.addWorksheet("Owners");
    os.columns = [{ header: "Owner", width: 28 }, { header: "Kind", width: 16 }, { header: "Owned by", width: 40 }, { header: "Own assets", width: 16 },
      { header: "Own loans", width: 16 }, { header: "Through holdings", width: 18 }, { header: `Value in ${base}`, width: 18 }, { header: "Typed value date", width: 14 }];
    head(os);
    const memo = new Map();
    const nm = (id: string) => data.owners.find((o) => o.id === id)?.name ?? id;
    for (const o of data.owners) {
      const x = ownerBreakdown(data, o.id, asOf, memo);
      const by = (data.holdings ?? []).filter((h) => h.company_id === o.id).map((h) => `${nm(h.holder_id)} ${shareLabel(h.share)}`).join("; ");
      os.addRow([o.name, { personal: "Person", company: "Corporation", joint: "Joint / family", other: "Other holder" }[o.kind] ?? o.kind, by, x.assets, -x.liabilities,
        x.via.reduce((t, v) => t + v.amount, 0), x.value, x.typed ? new Date(x.typed.date) : null]);
    }
    for (const c of [4, 5, 6, 7]) os.getColumn(c).numFmt = money;
    os.getColumn(8).numFmt = "yyyy-mm-dd";
  }

  // Income & costs (for your records)
  const incLines = Object.values(data.income ?? {}).flat().sort((x, y) => x.date.localeCompare(y.date));
  if (incLines.length) {
    const is = wb.addWorksheet("Income & Costs");
    is.columns = [{ header: "Date", width: 12 }, { header: "Asset ID", width: 10 }, { header: "Asset", width: 30 }, { header: "Kind", width: 22 }, { header: "Amount (+ income, − cost)", width: 22 }, { header: "Currency", width: 9 }, { header: "Note", width: 30 }];
    head(is);
    for (const x of incLines) {
      const a = data.assets.find((y) => y.id === x.asset_id);
      is.addRow([new Date(x.date), a?.code ?? "", a?.name ?? "", kindOf(x.kind).label, signed(x), a?.currency ?? "", x.note]);
    }
    is.getColumn(1).numFmt = "yyyy-mm-dd"; is.getColumn(5).numFmt = money;
  }

  // Insurance, reminders, loan payments (for your records; import reads only assets, values and rates)
  const code = (id: string | null) => (id ? data.assets.find((a) => a.id === id)?.code ?? "" : "");
  if (data.policies.length) {
    const ps = wb.addWorksheet("Insurance");
    ps.columns = [{ header: "Insurer", width: 26 }, { header: "Policy No.", width: 18 }, { header: "Kind", width: 16 }, { header: "Covers (Asset IDs)", width: 22 },
      { header: "Coverage", width: 16 }, { header: "Currency", width: 9 }, { header: "Premium", width: 14 }, { header: "Paid", width: 12 },
      { header: "Starts", width: 12 }, { header: "Ends", width: 12 }, { header: "Beneficiary", width: 20 }, { header: "Status", width: 10 }, { header: "Notes", width: 30 }];
    head(ps);
    for (const p of data.policies) ps.addRow([p.insurer, p.policy_no, p.kind, p.asset_ids.map(code).join(", "), p.coverage, p.currency, p.premium, p.premium_freq,
      p.start_date ? new Date(p.start_date) : null, p.end_date ? new Date(p.end_date) : null, p.beneficiary, p.status, p.notes]);
    ps.getColumn(5).numFmt = money; ps.getColumn(7).numFmt = money; ps.getColumn(9).numFmt = "yyyy-mm-dd"; ps.getColumn(10).numFmt = "yyyy-mm-dd";
  }
  if (data.reminders.length) {
    const rm = wb.addWorksheet("Reminders");
    rm.columns = [{ header: "Reminder", width: 34 }, { header: "Kind", width: 14 }, { header: "Asset ID", width: 10 }, { header: "Due", width: 12 }, { header: "Repeats", width: 12 },
      { header: "Amount", width: 14 }, { header: "Currency", width: 9 }, { header: "In assistant email", width: 12 }, { header: "Status", width: 9 }, { header: "Notes", width: 30 }];
    head(rm);
    for (const r of data.reminders) rm.addRow([r.title, r.kind, code(r.asset_id), new Date(r.due_date), r.repeat, r.amount, r.currency, r.for_assistant ? "Yes" : "No", r.status, r.notes]);
    rm.getColumn(4).numFmt = "yyyy-mm-dd"; rm.getColumn(6).numFmt = money;
  }
  const pays = Object.values(data.loanPayments).flat();
  if (pays.length) {
    const lp = wb.addWorksheet("Loan Payments");
    lp.columns = [{ header: "Asset ID", width: 10 }, { header: "Loan", width: 30 }, { header: "Date", width: 12 }, { header: "Amount", width: 14 }, { header: "Principal", width: 14 }, { header: "Interest", width: 14 }, { header: "Note", width: 30 }];
    head(lp);
    for (const p of pays.sort((x, y) => x.date.localeCompare(y.date))) lp.addRow([code(p.asset_id), data.assets.find((a) => a.id === p.asset_id)?.name, new Date(p.date), p.amount, p.principal, p.interest, p.note]);
    lp.getColumn(3).numFmt = "yyyy-mm-dd"; for (const c of [4, 5, 6]) lp.getColumn(c).numFmt = money;
  }

  const terms = Object.values(data.depositTerms ?? {}).flat();
  if (terms.length) {
    const td = wb.addWorksheet("Time Deposit Terms");
    td.columns = [{ header: "Asset ID", width: 10 }, { header: "Deposit", width: 30 }, { header: "Start", width: 12 }, { header: "Maturity", width: 12 }, { header: "Term", width: 11 },
      { header: "Principal", width: 15 }, { header: "Rate %", width: 8 }, { header: "Days basis", width: 9 }, { header: "Tax %", width: 7 }, { header: "Interest before tax", width: 15 },
      { header: "Tax", width: 13 }, { header: "Interest after tax", width: 15 }, { header: "Received", width: 13 }, { header: "At maturity", width: 14 }, { header: "Status", width: 11 }, { header: "Certificate no.", width: 16 }, { header: "Note", width: 24 }];
    head(td);
    for (const x of terms.sort((p, q) => (code(p.asset_id) ?? "").localeCompare(code(q.asset_id) ?? "") || p.start_date.localeCompare(q.start_date))) {
      const m = termMath(x);
      td.addRow([code(x.asset_id), data.assets.find((a) => a.id === x.asset_id)?.name, new Date(x.start_date), new Date(x.maturity_date), termLabel(x), x.principal, x.rate, x.basis, x.tax_rate,
        m.gross, m.tax, m.net, x.interest_received, x.at_maturity === "add" ? "Interest added" : "Paid out", x.outcome === "rolled" ? "Rolled over" : x.outcome === "withdrawn" ? "Withdrawn" : "Current", x.cert_no, x.note]);
    }
    td.getColumn(3).numFmt = "yyyy-mm-dd"; td.getColumn(4).numFmt = "yyyy-mm-dd"; for (const c of [6, 10, 11, 12, 13]) td.getColumn(c).numFmt = money;
  }

  // Categories and types
  const cs = wb.addWorksheet("Categories");
  cs.columns = [{ header: "Category", width: 22 }, { header: "Type", width: 24 }, { header: "Liability", width: 10 }];
  head(cs);
  for (const t2 of data.types) {
    const c = data.categories.find((c) => c.id === t2.category_id);
    if (c) cs.addRow([c.name, t2.name, c.is_liability ? "Yes" : "No"]);
  }

  // Files list (the files themselves stay inside the encrypted vault)
  const fs = wb.addWorksheet("Files");
  fs.columns = [{ header: "Asset ID", width: 10 }, { header: "Asset Name", width: 34 }, { header: "File", width: 36 }, { header: "Kind", width: 18 }, { header: "Document date", width: 14 }];
  head(fs);
  for (const f of data.attachments) {
    const a = data.assets.find((x) => x.id === f.asset_id);
    fs.addRow([a?.code, a?.name, f.name, f.kind, f.doc_date]);
  }

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}
