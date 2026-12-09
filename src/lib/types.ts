export interface Category {
  id: string; name: string; icon: string; color: string; sort: number; is_liability: number;
  institution_label: string; account_label: string; doc_kinds: string[];
}
export interface AssetType { id: string; category_id: string; name: string; icon: string; sort: number }
export interface FieldDef { id: string; category_id: string; label: string; kind: "text" | "number" | "date"; sort: number }
export interface Asset {
  id: string; code: string | null; name: string; category_id: string; type_id: string | null;
  institution: string | null; account_no: string | null; currency: string;
  acquired_on: string | null; acquisition_cost: number | null; status: "active" | "closed"; closed_on: string | null;
  notes: string | null;
}
export interface Valuation { id: string; asset_id: string; date: string; amount: number; note: string | null; batch_id: string | null }
export interface Rate { date: string; currency: string; rate: number }
export interface AttachmentMeta { id: string; asset_id: string; name: string; kind: string; mime: string | null; size: number; doc_date: string | null; added_at: string }
export interface Settings {
  base_currency: string;
  fallback_rates: Record<string, number>;
  auto_lock_minutes: number;
  backup_folder: string | null;
  fetch_rates: boolean;
  stale_days: number;
  change_warning_pct: number;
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
  settings: Settings;
}
