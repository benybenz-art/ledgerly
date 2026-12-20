// File names from asset IDs: BANK-07-03-cert-1.jpg, BANK-07-03-cert-2.pdf, HOUSE-01-taxdec-1.jpg.
// Benz chose short codes (2026-12-20). The same rule runs in Rust for photos from the iPhone
// (src-tauri/src/capture.rs next_name): keep the two in step.
import type { Asset, AttachmentMeta } from "./types";

/** Short codes for the usual document labels ("What is it?"). Other labels are shortened automatically. */
export const SHORT: Record<string, string> = {
  "certificate": "cert",
  "tax declaration": "taxdec",
  "title": "title",
  "property tax receipt": "taxrcpt",
  "policy / contract": "policy",
  "policy": "policy",
  "contract": "contract",
  "statement": "stmt",
  "receipt": "rcpt",
  "official receipt": "or",
  "deed of sale": "deed",
  "photo": "photo",
  "pdf": "doc",
  "other": "doc",
};

/** "Tax declaration" → "taxdec"; a label of your own → its letters and digits, up to 10. */
export function shortKind(kind: string | null | undefined): string {
  const k = (kind ?? "").trim().toLowerCase();
  if (SHORT[k]) return SHORT[k];
  const s = k.replace(/[^a-z0-9]+/g, "").slice(0, 10);
  return s || "doc";
}

/** Safe in a file name on Mac and Windows: letters, digits, - and _ only. */
export function cleanPart(s: string): string {
  return s.trim().replace(/[\s/\\:*?"<>|.]+/g, "-").replace(/[^A-Za-z0-9_-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

/** The asset's ID (code), or its name when it has no ID yet. */
export function assetTag(a: Pick<Asset, "code" | "name">): string {
  return cleanPart(a.code ?? "") || cleanPart(a.name).slice(0, 24) || "asset";
}

/** "BANK-07-03-cert": the start of every file name for this asset and label. */
export function fileBase(a: Pick<Asset, "code" | "name">, kind: string | null | undefined): string {
  return `${assetTag(a)}-${shortKind(kind)}`;
}

export function extOf(mime: string | null | undefined, name?: string): string {
  const m = (mime ?? "").toLowerCase();
  if (m === "application/pdf") return "pdf";
  if (m === "image/jpeg" || m === "image/jpg") return "jpg";
  if (m === "image/png") return "png";
  if (m === "image/heic" || m === "image/heif") return "heic";
  const e = /\.([A-Za-z0-9]{1,5})$/.exec(name ?? "")?.[1];
  return e ? e.toLowerCase() : "bin";
}

/** The number in "BASE-<n>.ext", or 0 when the name doesn't follow the pattern. */
export function numberIn(name: string, base: string): number {
  const n = name.toLowerCase(), b = base.toLowerCase() + "-";
  if (!n.startsWith(b)) return 0;
  const m = /^(\d{1,6})\.[a-z0-9]{1,5}$/.exec(n.slice(b.length));
  return m ? Number(m[1]) : 0;
}

/** The next free name: BASE-1.jpg when there's none yet, else one past the highest number. */
export function nextFileName(base: string, ext: string, existing: string[]): string {
  const n = existing.reduce((m, x) => Math.max(m, numberIn(x, base)), 0);
  return `${base}-${n + 1}.${ext}`;
}

/**
 * Names a person didn't choose: what the iPhone, a scanner or Ledgerly gave the file. These get renamed
 * when a file is moved to an asset or labelled again. Names someone typed are left alone.
 */
export function isAutoName(name: string): boolean {
  return /^(iphone photo|img[_-]?\d|image(\s*\d+)?\.|photo(\s*\d+)?\.|scan[\s_-]|scanned document|dsc[_-]?\d|pxl_|\d{8}_\d{6})/i.test(name)
    || /-[a-z0-9]{1,10}-(p)?\d{1,6}\.[a-z0-9]{1,5}$/i.test(name);
}

/** New name when a file is labelled or moved: only for names a person didn't choose. */
export function autoRename(f: Pick<AttachmentMeta, "id" | "name" | "mime">, asset: Pick<Asset, "id" | "code" | "name">, kind: string, siblings: Pick<AttachmentMeta, "id" | "name">[]): string | null {
  if (!isAutoName(f.name)) return null;
  const base = fileBase(asset, kind);
  if (numberIn(f.name, base)) return null; // already right
  return nextFileName(base, extOf(f.mime, f.name), siblings.filter((s) => s.id !== f.id).map((s) => s.name));
}

export interface RenameStep { id: string; assetId: string; from: string; to: string }

/**
 * One-time tidy-up of files saved before automatic names: every file on an asset gets
 * <asset ID>-<label>-<n>, oldest first. Files already named that way keep their name and number.
 * Files on insurance policies and in the Inbox are left alone.
 */
export function renamePlan(assets: Pick<Asset, "id" | "code" | "name">[], files: AttachmentMeta[]): RenameStep[] {
  const out: RenameStep[] = [];
  for (const a of assets) {
    const mine = files.filter((f) => f.asset_id === a.id).sort((x, y) => (x.added_at || "").localeCompare(y.added_at || "") || x.id.localeCompare(y.id));
    const taken = mine.map((f) => f.name);
    for (const f of mine) {
      const base = fileBase(a, f.kind);
      if (numberIn(f.name, base)) continue;
      const to = nextFileName(base, extOf(f.mime, f.name), taken);
      taken.push(to);
      out.push({ id: f.id, assetId: a.id, from: f.name, to });
    }
  }
  return out;
}
