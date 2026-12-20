// What the iPhone page may know, so one scan covers many assets: each open asset's ID, name,
// category and the document labels it can take (missing ones first). No values, account
// numbers or notes. Sealed with the session key before it leaves the computer.
import type { Asset, Data } from "./types";
import { docNeeds } from "./docs";
import { fileBase } from "./naming";

export interface PhoneKind { k: string; base: string; miss: boolean }
export interface PhoneAsset { id: string; code: string; name: string; cat: string; kinds: PhoneKind[]; miss: number }
export interface PhoneCatalog { assets: PhoneAsset[] }

/** "BANK-07-03 · BDO time deposit", or just the name when there's no ID. */
export function targetLabel(a: Pick<Asset, "code" | "name">): string {
  return a.code ? `${a.code} · ${a.name}` : a.name;
}

export function phoneCatalog(data: Pick<Data, "assets" | "categories" | "types" | "attachments">, on: string): PhoneCatalog {
  const cats = new Map(data.categories.map((c) => [c.id, c]));
  const assets = data.assets
    .filter((a) => a.status !== "closed")
    .map((a): PhoneAsset => {
      const needs = docNeeds(data, a, on);
      const missing = needs.filter((n) => !n.have.length && !n.skipped).map((n) => n.rule.kind);
      const seen = new Set<string>();
      const kinds: PhoneKind[] = [];
      const add = (k: string, miss: boolean) => {
        const key = k.trim().toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        kinds.push({ k, base: fileBase(a, k), miss });
      };
      missing.forEach((k) => add(k, true));
      needs.forEach((n) => add(n.rule.kind, false));
      (cats.get(a.category_id)?.doc_kinds ?? []).forEach((k) => add(k, false));
      add("Photo", false);
      add("Other", false);
      return { id: a.id, code: a.code ?? "", name: a.name, cat: cats.get(a.category_id)?.name ?? "", kinds, miss: missing.length };
    })
    .sort((x, y) => (x.code || "\uffff").localeCompare(y.code || "\uffff", undefined, { numeric: true }) || x.name.localeCompare(y.name));
  return { assets };
}
