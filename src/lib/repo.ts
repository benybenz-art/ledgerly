import { backend, type Stmt, type Param } from "./db";
import { SCHEMA, seedStatements, MIGRATIONS } from "./schema";
import type { Asset, Data, IncomeLine, LoanPayment, Owner, Policy, Reminder, Settings, Valuation } from "./types";
import { uid } from "./format";

export async function ensureSchema() {
  const b = await backend();
  await b.script(SCHEMA);
  const m = await b.query("SELECT value FROM meta WHERE key='schema_version'");
  if (!m.length) await b.batch(seedStatements());
  await migrate();
}

async function migrate() {
  const b = await backend();
  const m = await b.query("SELECT value FROM meta WHERE key='schema_version'");
  let v = Number(m[0]?.value ?? 1);
  // Before updating a vault that already holds assets, keep a copy of it as it was.
  const pending = MIGRATIONS.filter((s) => s.version > v);
  if (pending.length) {
    const has = await b.query("SELECT 1 FROM assets LIMIT 1");
    // The update itself runs in one transaction, so a failed copy doesn't stop it.
    if (has.length) await b.backupBeforeUpdate(pending[pending.length - 1].version).catch((e) => console.warn("Before-update backup failed", e));
  }
  for (const step of MIGRATIONS) {
    if (step.version <= v) continue;
    await b.batch([...step.sql.map((sql) => ({ sql, params: [] as Param[] })), { sql: "INSERT OR REPLACE INTO meta VALUES ('schema_version', ?)", params: [String(step.version)] }]);
    v = step.version;
  }
}

export async function loadAll(): Promise<Data> {
  const b = await backend();
  const [cats, types, fields, assets, fvs, vals, rates, atts, sets, owners, pols, pas, rems, rlog, pays, coown, terms, holds, ovals, inc] = await Promise.all([
    b.query("SELECT * FROM categories ORDER BY sort, name"),
    b.query("SELECT * FROM asset_types ORDER BY sort, name"),
    b.query("SELECT * FROM field_defs ORDER BY sort, label"),
    b.query("SELECT * FROM assets ORDER BY code IS NULL, code, name"),
    b.query("SELECT * FROM field_values"),
    b.query("SELECT id, asset_id, date, amount, note, batch_id FROM valuations ORDER BY date"),
    b.query("SELECT * FROM rates ORDER BY date"),
    b.query("SELECT id, asset_id, policy_id, name, kind, mime, size, doc_date, added_at, thumb IS NOT NULL AS has_thumb, deleted_at FROM attachments ORDER BY added_at DESC"),
    b.query("SELECT * FROM settings"),
    b.query("SELECT * FROM owners ORDER BY sort, name"),
    b.query("SELECT * FROM policies ORDER BY status, end_date IS NULL, end_date"),
    b.query("SELECT * FROM policy_assets"),
    b.query("SELECT * FROM reminders ORDER BY due_date"),
    b.query("SELECT * FROM reminder_log ORDER BY done_on DESC"),
    b.query("SELECT * FROM loan_payments ORDER BY date"),
    b.query("SELECT * FROM asset_coowners ORDER BY sort, name"),
    b.query("SELECT * FROM deposit_terms ORDER BY start_date"),
    b.query("SELECT * FROM holdings ORDER BY sort"),
    b.query("SELECT * FROM owner_values ORDER BY date"),
    b.query("SELECT * FROM income ORDER BY date"),
  ]);
  const settings: any = {};
  for (const s of sets) settings[s.key] = JSON.parse(s.value);
  const data: Data = {
    categories: cats.map((c) => ({ ...c, doc_kinds: JSON.parse(c.doc_kinds || "[]"), doc_rules: c.doc_rules ? JSON.parse(c.doc_rules) : null })) as any,
    types: types as any,
    fields: fields as any,
    assets: assets as any,
    fieldValues: {},
    valuations: {},
    rates: {},
    attachments: atts.filter((x) => !x.deleted_at) as any,
    trash: atts.filter((x) => x.deleted_at) as any,
    owners: owners as any,
    policies: pols.map((p) => ({ ...p, asset_ids: pas.filter((x) => x.policy_id === p.id).map((x) => x.asset_id) })) as any,
    reminders: rems as any,
    reminderLog: rlog as any,
    loanPayments: {},
    depositTerms: {},
    coOwners: {},
    holdings: holds as any,
    ownerValues: {},
    income: {},
    settings: settings as Settings,
  };
  for (const p of pays) (data.loanPayments[p.asset_id] ??= []).push(p as any);
  for (const t of terms) (data.depositTerms[t.asset_id] ??= []).push(t as any);
  for (const x of inc) (data.income![x.asset_id] ??= []).push(x as any);
  for (const v of ovals) (data.ownerValues![v.owner_id] ??= []).push(v as any);
  for (const c of coown) (data.coOwners[c.asset_id] ??= []).push(c as any);
  for (const f of fvs) (data.fieldValues[f.asset_id] ??= {})[f.field_id] = f.value;
  for (const v of vals) (data.valuations[v.asset_id] ??= []).push(v as Valuation);
  for (const r of rates) (data.rates[r.currency] ??= []).push(r as any);
  return data;
}

export async function saveSetting(key: keyof Settings, value: unknown) {
  const b = await backend();
  await b.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", [key, JSON.stringify(value)]);
}

const ASSET_COLS = ["code", "name", "category_id", "type_id", "institution", "account_no", "currency", "acquired_on", "acquisition_cost", "status", "closed_on", "notes", "owner_id", "owner_share"] as const;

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

/** Replace an asset's co-owner list. */
export function coOwnersStmts(assetId: string, list: { name: string; share: number; owner_id?: string | null }[]): Stmt[] {
  return [
    { sql: "DELETE FROM asset_coowners WHERE asset_id=?", params: [assetId] },
    ...list.map((c, i) => ({ sql: "INSERT INTO asset_coowners (id, asset_id, name, share, sort, owner_id) VALUES (?,?,?,?,?,?)", params: [uid(), assetId, c.name.trim(), c.share, i, c.owner_id ?? null] as Param[] })),
  ];
}

// ---------- owners ----------
export function ownerUpsert(o: Owner): Stmt {
  return {
    sql: `INSERT INTO owners (id, name, kind, in_net_worth, sort) VALUES (?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name, kind=excluded.kind, in_net_worth=excluded.in_net_worth, sort=excluded.sort`,
    params: [o.id, o.name, o.kind, o.in_net_worth, o.sort],
  };
}

/** Replace who owns a corporation (people or other corporations, with %). */
export function holdersStmts(companyId: string, list: { holder_id: string; share: number }[]): Stmt[] {
  return [
    { sql: "DELETE FROM holdings WHERE company_id=?", params: [companyId] },
    ...list.map((h, i) => ({ sql: "INSERT INTO holdings (id, company_id, holder_id, share, sort) VALUES (?,?,?,?,?)", params: [uid(), companyId, h.holder_id, h.share, i] as Param[] })),
  ];
}
/** Replace the typed-in values of a corporation. */
export function ownerValuesStmts(ownerId: string, list: { date: string; amount: number; note?: string | null }[]): Stmt[] {
  return [
    { sql: "DELETE FROM owner_values WHERE owner_id=?", params: [ownerId] },
    ...list.map((v) => ({ sql: "INSERT INTO owner_values (id, owner_id, date, amount, note) VALUES (?,?,?,?,?)", params: [uid(), ownerId, v.date, v.amount, v.note ?? null] as Param[] })),
  ];
}
/** Delete an owner: its assets move to Personal, links and holdings go. */
export function ownerDeleteStmts(id: string): Stmt[] {
  return [
    { sql: "UPDATE assets SET owner_id=NULL WHERE owner_id=?", params: [id] },
    { sql: "UPDATE asset_coowners SET owner_id=NULL WHERE owner_id=?", params: [id] },
    { sql: "DELETE FROM holdings WHERE company_id=? OR holder_id=?", params: [id, id] },
    { sql: "DELETE FROM owner_values WHERE owner_id=?", params: [id] },
    { sql: "DELETE FROM owners WHERE id=?", params: [id] },
  ];
}

// ---------- insurance policies ----------
const POLICY_COLS = ["insurer", "policy_no", "kind", "coverage", "currency", "premium", "premium_freq", "start_date", "end_date", "beneficiary", "notes", "status", "remind_days"] as const;
export function policySaveStmts(p: Policy): Stmt[] {
  return [
    {
      sql: `INSERT INTO policies (id, ${POLICY_COLS.join(",")}) VALUES (?${",?".repeat(POLICY_COLS.length)})
            ON CONFLICT(id) DO UPDATE SET ${POLICY_COLS.map((c) => `${c}=excluded.${c}`).join(",")}`,
      params: [p.id, ...POLICY_COLS.map((c) => ((p as any)[c] ?? null) as Param)],
    },
    { sql: "DELETE FROM policy_assets WHERE policy_id=?", params: [p.id] },
    ...p.asset_ids.map((a) => ({ sql: "INSERT OR IGNORE INTO policy_assets VALUES (?,?)", params: [p.id, a] as Param[] })),
  ];
}

// ---------- reminders ----------
const REM_COLS = ["title", "kind", "asset_id", "due_date", "amount", "currency", "repeat", "lead_days", "for_assistant", "status", "done_on", "notes"] as const;
export function reminderSave(r: Reminder): Stmt {
  return {
    sql: `INSERT INTO reminders (id, ${REM_COLS.join(",")}) VALUES (?${",?".repeat(REM_COLS.length)})
          ON CONFLICT(id) DO UPDATE SET ${REM_COLS.map((c) => `${c}=excluded.${c}`).join(",")}`,
    params: [r.id, ...REM_COLS.map((c) => ((r as any)[c] ?? null) as Param)],
  };
}

// ---------- loan payments ----------
export function incomeSave(x: IncomeLine): Stmt {
  return {
    sql: `INSERT INTO income (id, asset_id, date, kind, amount, note) VALUES (?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET date=excluded.date, kind=excluded.kind, amount=excluded.amount, note=excluded.note`,
    params: [x.id, x.asset_id, x.date, x.kind, x.amount, x.note],
  };
}
/** Which property a loan secures (kept out of ASSET_COLS so other saves never clear it). */
export function securesStmt(loanId: string, propertyId: string | null): Stmt {
  return { sql: "UPDATE assets SET secures_id=? WHERE id=?", params: [propertyId, loanId] };
}
export function incomeDelete(id: string): Stmt {
  return { sql: "DELETE FROM income WHERE id=?", params: [id] };
}

export function loanPaymentSave(p: LoanPayment): Stmt {
  return {
    sql: `INSERT INTO loan_payments (id, asset_id, date, amount, interest, principal, note) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET date=excluded.date, amount=excluded.amount, interest=excluded.interest, principal=excluded.principal, note=excluded.note`,
    params: [p.id, p.asset_id, p.date, p.amount, p.interest, p.principal, p.note],
  };
}
