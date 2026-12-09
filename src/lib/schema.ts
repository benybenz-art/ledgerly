import type { Stmt } from "./db";

export const SCHEMA_VERSION = 1;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'grid', color TEXT NOT NULL DEFAULT '#2563EB',
  sort INTEGER NOT NULL DEFAULT 0, is_liability INTEGER NOT NULL DEFAULT 0,
  institution_label TEXT NOT NULL DEFAULT 'Institution', account_label TEXT NOT NULL DEFAULT 'Account number',
  doc_kinds TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS asset_types (
  id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'grid', sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS field_defs (
  id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  label TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text', sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY, code TEXT, name TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id), type_id TEXT REFERENCES asset_types(id),
  institution TEXT, account_no TEXT, currency TEXT NOT NULL DEFAULT 'PHP',
  acquired_on TEXT, acquisition_cost REAL, status TEXT NOT NULL DEFAULT 'active', closed_on TEXT,
  notes TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS field_values (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, field_id TEXT NOT NULL REFERENCES field_defs(id) ON DELETE CASCADE,
  value TEXT, PRIMARY KEY (asset_id, field_id)
);
CREATE TABLE IF NOT EXISTS valuations (
  id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  date TEXT NOT NULL, amount REAL NOT NULL, note TEXT, batch_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (asset_id, date)
);
CREATE INDEX IF NOT EXISTS ix_val_asset_date ON valuations(asset_id, date);
CREATE TABLE IF NOT EXISTS rates (
  date TEXT NOT NULL, currency TEXT NOT NULL, rate REAL NOT NULL, PRIMARY KEY (date, currency)
);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'other', mime TEXT, size INTEGER, doc_date TEXT,
  data BLOB, added_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

/** Suggested documents per category. */
const DOCS = {
  fin: ["Certificate", "Statement", "Policy / contract", "Other"],
  prop: ["Title", "Tax declaration", "Property tax receipt", "Photo", "Other"],
  sec: ["Stock certificate", "Statement", "Trade confirmation", "Other"],
  liab: ["Loan agreement", "Statement", "Other"],
};

export function seedStatements(): Stmt[] {
  const s: Stmt[] = [];
  const cat = (id: string, name: string, icon: string, color: string, sort: number, liab: number, inst: string, acct: string, docs: string[]) =>
    s.push({ sql: "INSERT INTO categories VALUES (?,?,?,?,?,?,?,?,?)", params: [id, name, icon, color, sort, liab, inst, acct, JSON.stringify(docs)] });
  const typ = (cat: string, name: string, icon: string, sort: number) =>
    s.push({ sql: "INSERT INTO asset_types VALUES (?,?,?,?,?)", params: [`t-${slug(name)}`, cat, name, icon, sort] });
  const fld = (cat: string, label: string, kind: string, sort: number) =>
    s.push({ sql: "INSERT INTO field_defs VALUES (?,?,?,?,?)", params: [`f-${cat}-${slug(label)}`, cat, label, kind, sort] });

  cat("financial", "Financial Assets", "bank", "#2563EB", 1, 0, "Institution", "Account number", DOCS.fin);
  [["Bank Account", "bank"], ["Time Deposit", "clock"], ["Trust Fund", "shield"], ["Investment", "trend"], ["Brokerage Account", "chart"], ["Other Financial Asset", "piggy"]]
    .forEach(([n, i], k) => typ("financial", n, i, k));

  cat("property", "Real Property", "house", "#4338CA", 2, 0, "Location", "Title number", DOCS.prop);
  [["House and Lot", "house"], ["Condominium", "building"], ["Lot", "lot"], ["Commercial Building", "building"], ["Agricultural Land", "lot"], ["Other Property", "house"]]
    .forEach(([n, i], k) => typ("property", n, i, k));
  fld("property", "Area (sqm)", "number", 1);

  cat("securities", "Stocks & Crypto", "trend", "#059669", 3, 0, "Broker / wallet", "Account / wallet ID", DOCS.sec);
  [["Stock", "chart"], ["ETF / Fund", "trend"], ["Crypto", "coin"]].forEach(([n, i], k) => typ("securities", n, i, k));
  fld("securities", "Ticker / symbol", "text", 1);
  fld("securities", "Quantity", "number", 2);

  cat("liabilities", "Liabilities", "card", "#DC2626", 9, 1, "Lender", "Loan / account number", DOCS.liab);
  [["Mortgage", "house"], ["Car Loan", "car"], ["Personal Loan", "card"], ["Credit Card", "card"]].forEach(([n, i], k) => typ("liabilities", n, i, k));
  fld("liabilities", "Interest rate (%)", "number", 1);
  fld("liabilities", "Maturity date", "date", 2);

  const set = (k: string, v: unknown) => s.push({ sql: "INSERT OR REPLACE INTO settings VALUES (?,?)", params: [k, JSON.stringify(v)] });
  set("base_currency", "PHP");
  set("fallback_rates", { USD: 58 });
  set("auto_lock_minutes", 5);
  set("backup_folder", null);
  set("fetch_rates", false);
  set("stale_days", 60);
  set("change_warning_pct", 30);
  s.push({ sql: "INSERT OR REPLACE INTO meta VALUES ('schema_version', ?)", params: [String(SCHEMA_VERSION)] });
  return s;
}

export function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}
