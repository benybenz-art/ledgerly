import type { Stmt } from "./db";

export const SCHEMA_VERSION = 8;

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
  // A fresh vault starts at version 1; migrate() brings it up to date like any older vault.
  s.push({ sql: "INSERT OR REPLACE INTO meta VALUES ('schema_version', '1')", params: [] });
  return s;
}

/**
 * Upgrades, in order. Each runs once, in one transaction, and records the new version.
 * v2: owners, insurance policies, reminders, loan payments; attachments can belong to a policy.
 * v5: needed documents (categories.doc_rules, assets.doc_skip).
 * v3: co-owners per asset; categories, types and extra fields can be hidden instead of deleted.
 * v6: data-entry progress: per-asset "not needed" checks (assets.entry_skip).
 * v7: time deposit terms, one row per term (lib/deposits.ts).
 * v8: "needs a fresh value" limits per category and per asset, and snoozes (lib/stale.ts).
 * v4: photo vault: attachments point to an encrypted file (blob), keep a small preview, and go to a 30-day trash.
 */
export const MIGRATIONS: { version: number; sql: string[] }[] = [
  {
    version: 2,
    sql: [
      `CREATE TABLE IF NOT EXISTS owners (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'personal',
        in_net_worth INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0)`,
      `INSERT OR IGNORE INTO owners VALUES ('me', 'Personal', 'personal', 1, 0)`,
      `ALTER TABLE assets ADD COLUMN owner_id TEXT REFERENCES owners(id) ON DELETE SET NULL`,
      `ALTER TABLE assets ADD COLUMN owner_share REAL`,
      `CREATE TABLE IF NOT EXISTS policies (
        id TEXT PRIMARY KEY, insurer TEXT NOT NULL, policy_no TEXT, kind TEXT, coverage REAL, currency TEXT NOT NULL DEFAULT 'PHP',
        premium REAL, premium_freq TEXT NOT NULL DEFAULT 'yearly', start_date TEXT, end_date TEXT, beneficiary TEXT, notes TEXT,
        status TEXT NOT NULL DEFAULT 'active', remind_days INTEGER NOT NULL DEFAULT 30,
        created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS policy_assets (
        policy_id TEXT NOT NULL REFERENCES policies(id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE, PRIMARY KEY (policy_id, asset_id))`,
      `CREATE TABLE IF NOT EXISTS reminders (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'other',
        asset_id TEXT REFERENCES assets(id) ON DELETE CASCADE, due_date TEXT NOT NULL,
        amount REAL, currency TEXT, repeat TEXT NOT NULL DEFAULT 'none', lead_days INTEGER NOT NULL DEFAULT 14,
        for_assistant INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open', done_on TEXT, notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS reminder_log (
        id TEXT PRIMARY KEY, reminder_id TEXT NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
        due_date TEXT NOT NULL, done_on TEXT NOT NULL, amount REAL, note TEXT)`,
      `CREATE TABLE IF NOT EXISTS loan_payments (
        id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        date TEXT NOT NULL, amount REAL NOT NULL, interest REAL, principal REAL, note TEXT)`,
      `CREATE TABLE attachments_v2 (
        id TEXT PRIMARY KEY, asset_id TEXT REFERENCES assets(id) ON DELETE CASCADE,
        policy_id TEXT REFERENCES policies(id) ON DELETE CASCADE,
        name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'other', mime TEXT, size INTEGER, doc_date TEXT,
        data BLOB, added_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `INSERT INTO attachments_v2 (id, asset_id, name, kind, mime, size, doc_date, data, added_at)
        SELECT id, asset_id, name, kind, mime, size, doc_date, data, added_at FROM attachments`,
      `DROP TABLE attachments`,
      `ALTER TABLE attachments_v2 RENAME TO attachments`,
      ...[["Original amount", "number", 3], ["Monthly payment", "number", 4], ["Term (months)", "number", 5], ["Payment day of month", "number", 6]].map(
        ([label, kind, sort]) => `INSERT OR IGNORE INTO field_defs (id, category_id, label, kind, sort)
          SELECT 'f-liabilities-${slug(String(label))}', 'liabilities', '${label}', '${kind}', ${sort} WHERE EXISTS (SELECT 1 FROM categories WHERE id='liabilities')`),
      `INSERT OR IGNORE INTO field_defs (id, category_id, label, kind, sort)
        SELECT 'f-financial-maturity-date', 'financial', 'Maturity date', 'date', 1 WHERE EXISTS (SELECT 1 FROM categories WHERE id='financial')`,
      `INSERT OR IGNORE INTO settings VALUES ('assistant_email', 'null')`,
      `INSERT OR IGNORE INTO settings VALUES ('assistant_name', 'null')`,
      `INSERT OR IGNORE INTO settings VALUES ('password_changed_at', 'null')`,
    ],
  },
  {
    version: 3,
    sql: [
      `CREATE TABLE IF NOT EXISTS asset_coowners (
        id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        name TEXT NOT NULL, share REAL NOT NULL, sort INTEGER NOT NULL DEFAULT 0)`,
      `ALTER TABLE categories ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE asset_types ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE field_defs ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 4,
    sql: [
      `ALTER TABLE attachments ADD COLUMN blob TEXT`,
      `ALTER TABLE attachments ADD COLUMN thumb BLOB`,
      `ALTER TABLE attachments ADD COLUMN deleted_at TEXT`,
      `INSERT OR IGNORE INTO settings VALUES ('last_offsite_backup', 'null')`,
    ],
  },
  {
    version: 5,
    sql: [
      // Needed documents per category (NULL = Ledgerly's defaults, see lib/docs.ts) and per-asset "not needed".
      `ALTER TABLE categories ADD COLUMN doc_rules TEXT`,
      `ALTER TABLE assets ADD COLUMN doc_skip TEXT`,
    ],
  },
  {
    version: 6,
    sql: [`ALTER TABLE assets ADD COLUMN entry_skip TEXT`],
  },
  {
    version: 7,
    sql: [
      `CREATE TABLE IF NOT EXISTS deposit_terms (
        id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        start_date TEXT NOT NULL, maturity_date TEXT NOT NULL, term_n INTEGER NOT NULL, term_unit TEXT NOT NULL DEFAULT 'days',
        principal REAL NOT NULL, rate REAL NOT NULL, basis INTEGER NOT NULL DEFAULT 365, tax_rate REAL NOT NULL DEFAULT 20,
        cert_no TEXT, at_maturity TEXT NOT NULL DEFAULT 'add', outcome TEXT, interest_received REAL, note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE INDEX IF NOT EXISTS deposit_terms_asset ON deposit_terms(asset_id)`,
    ],
  },
  {
    version: 8,
    sql: [
      `ALTER TABLE categories ADD COLUMN stale_months INTEGER`,
      `ALTER TABLE assets ADD COLUMN stale_until TEXT`,
      `ALTER TABLE assets ADD COLUMN stale_months INTEGER`,
      // Benz's limits (12 Dec 2026): Financial 2 months, Stocks & Crypto 1, Liabilities 2, Real Property 12.
      `UPDATE categories SET stale_months=2 WHERE id='financial'`,
      `UPDATE categories SET stale_months=1 WHERE id='securities'`,
      `UPDATE categories SET stale_months=2 WHERE id='liabilities'`,
      `UPDATE categories SET stale_months=12 WHERE id='property'`,
    ],
  },
  {
    // Look-through ownership. Owners that counted in your net worth become "you own 100%" of them,
    // so every total stays the same after the update.
    version: 9,
    sql: [
      `CREATE TABLE IF NOT EXISTS holdings (
        id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
        holder_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, share REAL NOT NULL, sort INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS owner_values (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
        date TEXT NOT NULL, amount REAL NOT NULL, note TEXT)`,
      `ALTER TABLE asset_coowners ADD COLUMN owner_id TEXT REFERENCES owners(id) ON DELETE SET NULL`,
      `UPDATE owners SET kind='other' WHERE id<>'me' AND kind='personal' AND in_net_worth=1`,
      `INSERT OR IGNORE INTO holdings (id, company_id, holder_id, share, sort) SELECT 'h-' || id, id, 'me', 100, 0 FROM owners WHERE id<>'me' AND in_net_worth=1`,
    ],
  },
  {
    // Income & costs per asset (rent, dividends, dues, tax, repairs…), and which property a loan secures.
    version: 10,
    sql: [
      `CREATE TABLE IF NOT EXISTS income (
        id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
        date TEXT NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, note TEXT)`,
      `CREATE INDEX IF NOT EXISTS income_asset ON income(asset_id)`,
      `ALTER TABLE assets ADD COLUMN secures_id TEXT REFERENCES assets(id) ON DELETE SET NULL`,
    ],
  },
];

export function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}
