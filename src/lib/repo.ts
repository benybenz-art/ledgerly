import { backend, type Stmt, type Param } from "./db";
import { SCHEMA, seedStatements } from "./schema";
import type { Asset, Data, Settings, Valuation } from "./types";
import { uid } from "./format";

export async function ensureSchema() {
  const b = await backend();
  await b.script(SCHEMA);
  const m = await b.query("SELECT value FROM meta WHERE key='schema_version'");
  if (!m.length) await b.batch(seedStatements());
}

export async function loadAll(): Promise<Data> {
  const b = await backend();
  const [cats, types, fields, assets, fvs, vals, rates, atts, sets] = await Promise.all([
    b.query("SELECT * FROM categories ORDER BY sort, name"),
    b.query("SELECT * FROM asset_types ORDER BY sort, name"),
    b.query("SELECT * FROM field_defs ORDER BY sort, label"),
    b.query("SELECT * FROM assets ORDER BY code IS NULL, code, name"),
    b.query("SELECT * FROM field_values"),
    b.query("SELECT id, asset_id, date, amount, note, batch_id FROM valuations ORDER BY date"),
    b.query("SELECT * FROM rates ORDER BY date"),
    b.query("SELECT id, asset_id, name, kind, mime, size, doc_date, added_at FROM attachments ORDER BY added_at DESC"),
    b.query("SELECT * FROM settings"),
  ]);
  const settings: any = {};
  for (const s of sets) settings[s.key] = JSON.parse(s.value);
  const data: Data = {
    categories: cats.map((c) => ({ ...c, doc_kinds: JSON.parse(c.doc_kinds || "[]") })) as any,
    types: types as any,
    fields: fields as any,
    assets: assets as any,
    fieldValues: {},
    valuations: {},
    rates: {},
    attachments: atts as any,
    settings: settings as Settings,
  };
  for (const f of fvs) (data.fieldValues[f.asset_id] ??= {})[f.field_id] = f.value;
  for (const v of vals) (data.valuations[v.asset_id] ??= []).push(v as Valuation);
  for (const r of rates) (data.rates[r.currency] ??= []).push(r as any);
  return data;
}

export async function saveSetting(key: keyof Settings, value: unknown) {
  const b = await backend();
  await b.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", [key, JSON.stringify(value)]);
}

const ASSET_COLS = ["code", "name", "category_id", "type_id", "institution", "account_no", "currency", "acquired_on", "acquisition_cost", "status", "closed_on", "notes"] as const;

export function assetUpsertStmts(a: Asset, fieldValues: Record<string, string>): Stmt[] {
  const vals = ASSET_COLS.map((c) => (a as any)[c] ?? null) as Param[];
  const out: Stmt[] = [
    {
      sql: `INSERT INTO assets (id, ${ASSET_COLS.join(",")}) VALUES (?${",?".repeat(ASSET_COLS.length)})
            ON CONFLICT(id) DO UPDATE SET ${ASSET_COLS.map((c) => `${c}=excluded.${c}`).join(",")}, updated_at=datetime('now')`,
      params: [a.id, ...vals],
    },
  ];
  for (const [fid, v] of Object.entries(fieldValues)) {
    out.push(
      v === "" || v == null
        ? { sql: "DELETE FROM field_values WHERE asset_id=? AND field_id=?", params: [a.id, fid] }
        : { sql: "INSERT OR REPLACE INTO field_values VALUES (?,?,?)", params: [a.id, fid, v] },
    );
  }
  return out;
}

export async function saveAsset(a: Asset, fieldValues: Record<string, string>) {
  const b = await backend();
  await b.batch(assetUpsertStmts(a, fieldValues));
}

export async function deleteAsset(id: string) {
  const b = await backend();
  await b.execute("DELETE FROM assets WHERE id=?", [id]);
}

export function valuationUpsert(asset_id: string, date: string, amount: number, note: string | null, batch_id: string | null): Stmt {
  return {
    sql: `INSERT INTO valuations (id, asset_id, date, amount, note, batch_id) VALUES (?,?,?,?,?,?)
          ON CONFLICT(asset_id, date) DO UPDATE SET amount=excluded.amount, note=COALESCE(excluded.note, valuations.note), batch_id=excluded.batch_id`,
    params: [uid(), asset_id, date, amount, note, batch_id],
  };
}

export async function saveValuation(asset_id: string, date: string, amount: number, note: string | null) {
  const b = await backend();
  await b.batch([valuationUpsert(asset_id, date, amount, note, null)]);
}

/** Edit an existing entry, possibly moving it to another date. */
export async function updateValuation(id: string, asset_id: string, date: string, amount: number, note: string | null) {
  const b = await backend();
  await b.batch([
    { sql: "DELETE FROM valuations WHERE asset_id=? AND date=? AND id<>?", params: [asset_id, date, id] },
    { sql: "UPDATE valuations SET date=?, amount=?, note=? WHERE id=?", params: [date, amount, note, id] },
  ]);
}

export async function deleteValuation(id: string) {
  const b = await backend();
  await b.execute("DELETE FROM valuations WHERE id=?", [id]);
}

export function rateUpsert(date: string, currency: string, rate: number): Stmt {
  return { sql: "INSERT OR REPLACE INTO rates VALUES (?,?,?)", params: [date, currency, rate] };
}

export async function saveBatch(stmts: Stmt[]) {
  const b = await backend();
  return b.batch(stmts);
}

export async function nextCode(prefix: string): Promise<string> {
  const b = await backend();
  const rows = await b.query("SELECT code FROM assets WHERE code LIKE ?", [prefix + "%"]);
  let max = 0;
  for (const r of rows) {
    const n = parseInt(String(r.code).slice(prefix.length), 10);
    if (n > max) max = n;
  }
  return prefix + String(max + 1).padStart(3, "0");
}
