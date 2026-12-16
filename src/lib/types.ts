export interface Category {
  id: string; name: string; icon: string; color: string; sort: number; is_liability: number;
  institution_label: string; account_label: string; doc_kinds: string[]; hidden?: number;
  /** Needed documents; null = Ledgerly's defaults (lib/docs.ts). */
  doc_rules?: DocRule[] | null;
  /** Months without a new value before an asset "needs a fresh value"; null = the general setting. */
  stale_months?: number | null;
}
/** A document an asset should have: once, or one for every year (shown missing after `month`). types: [] = every type. */
export interface DocRule { kind: string; need: "once" | "yearly"; types: string[]; month?: number }
export interface AssetType { id: string; category_id: string; name: string; icon: string; sort: number; hidden?: number }
export interface FieldDef { id: string; category_id: string; label: string; kind: "text" | "number" | "date"; sort: number; hidden?: number }
export interface Asset {
  id: string; code: string | null; name: string; category_id: string; type_id: string | null;
  institution: string | null; account_no: string | null; currency: string;
  acquired_on: string | null; acquisition_cost: number | null; status: "active" | "closed"; closed_on: string | null;
  notes: string | null;
  owner_id?: string | null; owner_share?: number | null;
  /** Document kinds marked "not needed" for this asset (JSON list in the db). */
  doc_skip?: string | null;
  /** Data-entry checks marked "not needed" for this asset (JSON list of check ids, lib/progress.ts). */
  entry_skip?: string | null;
  /** Don't ask for a fresh value before this date (snooze). */
  stale_until?: string | null;
  /** Own limit in months (e.g. 12 for "check yearly"); null = the category's. */
  stale_months?: number | null;
  /** A loan: the property (asset id) it secures, so its interest counts against that property's rent. */
  secures_id?: string | null;
}
/** A line of income or cost on an asset, in the asset's currency. Amount is positive; the kind says which. */
export interface IncomeLine { id: string; asset_id: string; date: string; kind: string; amount: number; note: string | null }
/** A co-owner of one asset. owner_id links the name to an owner (Settings → Owners), so their total includes it. */
export interface CoOwner { id: string; asset_id: string; name: string; share: number; sort: number; owner_id?: string | null }
/** holder_id owns `share` percent of company_id (a corporation, joint account or other non-person owner). */
export interface Holding { id: string; company_id: string; holder_id: string; share: number; sort: number }
/** A value typed in for a corporation (in the base currency), e.g. equity from audited statements. */
export interface OwnerValue { id: string; owner_id: string; date: string; amount: number; note: string | null }
/** kind "personal" = a person; the others can be owned by people or corporations (holdings). in_net_worth is no longer used (v9 turned it into holdings). */
export interface Owner { id: string; name: string; kind: "personal" | "joint" | "company" | "other"; in_net_worth: number; sort: number }
export interface Policy {
  id: string; insurer: string; policy_no: string | null; kind: string | null; coverage: number | null; currency: string;
  premium: number | null; premium_freq: "monthly" | "quarterly" | "semiannual" | "yearly" | "single"; start_date: string | null; end_date: string | null;
  beneficiary: string | null; notes: string | null; status: "active" | "expired"; remind_days: number; asset_ids: string[];
}
export type Repeat = "none" | "monthly" | "quarterly" | "semiannual" | "yearly";
export interface Reminder {
  id: string; title: string; kind: string; asset_id: string | null; due_date: string; amount: number | null; currency: string | null;
  repeat: Repeat; lead_days: number; for_assistant: number; status: "open" | "done"; done_on: string | null; notes: string | null;
}
export interface ReminderLog { id: string; reminder_id: string; due_date: string; done_on: string; amount: number | null; note: string | null }
export interface LoanPayment { id: string; asset_id: string; date: string; amount: number; interest: number | null; principal: number | null; note: string | null }
export interface Valuation { id: string; asset_id: string; date: string; amount: number; note: string | null; batch_id: string | null }
export interface Rate { date: string; currency: string; rate: number }
export interface AttachmentMeta { id: string; asset_id: string | null; policy_id?: string | null; name: string; kind: string; mime: string | null; size: number; doc_date: string | null; added_at: string; has_thumb?: number; deleted_at?: string | null }
export interface Settings {
  base_currency: string;
  fallback_rates: Record<string, number>;
  auto_lock_minutes: number;
  backup_folder: string | null;
  fetch_rates: boolean;
  /** Allow "Get prices" (stocks via Yahoo Finance, crypto via Coinbase); only tickers and dates are sent. */
  fetch_prices?: boolean;
  stale_days: number;
  change_warning_pct: number;
  assistant_email?: string | null;
  assistant_name?: string | null;
  password_changed_at?: string | null;
  /** When a backup last went to a folder or file outside Ledgerly's own data folder. */
  last_offsite_backup?: string | null;
}
export interface Data {
  categories: Category[];
  types: AssetType[];
  fields: FieldDef[];
  assets: Asset[];
  fieldValues: Record<string, Record<string, string>>; // asset -> field -> value
  valuations: Record<string, Valuation[]>; // asset -> sorted by date asc
  rates: Record<string, Rate[]>; // currency -> sorted by date asc
  attachments: AttachmentMeta[];
  trash: AttachmentMeta[]; // deleted files, kept 30 days
  owners: Owner[];
  policies: Policy[];
  reminders: Reminder[];
  reminderLog: ReminderLog[];
  loanPayments: Record<string, LoanPayment[]>; // asset -> sorted by date asc
  depositTerms: Record<string, import("./deposits").DepositTerm[]>; // asset -> sorted by start date asc
  coOwners: Record<string, CoOwner[]>; // asset -> sorted
  holdings?: Holding[];
  income?: Record<string, IncomeLine[]>; // asset -> sorted by date asc
  ownerValues?: Record<string, OwnerValue[]>; // owner -> sorted by date asc
  settings: Settings;
}
