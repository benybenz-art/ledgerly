// Owners and look-through ownership.
//
// An owner is a person (you, your spouse) or a holder such as a corporation, a joint account or a family trust.
// Each asset belongs to one owner (its owner_share is that owner's part; the rest is co-owners').
// A corporation or other holder can itself be owned by people or other corporations ("holdings", with %).
// What a person is worth = what they hold directly + their % of each corporation they hold,
// following corporations down any number of levels.
//
// A corporation's value is its assets minus its liabilities (each counted at the corporation's share),
// plus its % of any corporations it holds. If a value was typed in for it (for example equity from the
// audited financial statements), the latest typed value on or before the date is used instead.
import type { Asset, Data, Holding, Owner, OwnerValue } from "./types";
import { latestOnOrBefore } from "./valuation";

export const ME = "me";

export function isPerson(o: Owner | undefined | null) {
  return !!o && o.kind === "personal";
}

export function ownerName(data: Data, id: string) {
  return data.owners.find((o) => o.id === id)?.name ?? (id === ME ? "Personal" : "Unknown owner");
}

/** Who owns a corporation: its holdings rows (people or other corporations, with %). */
export function holdersOf(data: Data, companyId: string): Holding[] {
  return (data.holdings ?? []).filter((h) => h.company_id === companyId);
}

/** What an owner holds in other owners: its holdings rows as the holder. */
export function stakesOf(data: Data, holderId: string): Holding[] {
  return (data.holdings ?? []).filter((h) => h.holder_id === holderId);
}

/** Percent of a corporation that isn't listed (other shareholders you don't track). */
export function untracked(data: Data, companyId: string) {
  const s = holdersOf(data, companyId).reduce((t, h) => t + h.share, 0);
  return Math.max(0, 100 - s);
}

/** The typed-in value in force on a date, if any. */
export function typedValue(data: Data, ownerId: string, date: string): OwnerValue | null {
  return latestOnOrBefore(data.ownerValues?.[ownerId], date);
}

/**
 * Whether `holderId` holding a share of `companyId` would make a loop
 * (the company already owns, directly or through others, a part of the holder; or they are the same).
 */
export function wouldLoop(data: Data, companyId: string, holderId: string, holdings: Holding[] = data.holdings ?? []): boolean {
  if (companyId === holderId) return true;
  // A loop exists if companyId already holds holderId, directly or through others: walk up holderId's holders.
  const seen = new Set<string>();
  const stack = [holderId];
  while (stack.length) {
    const x = stack.pop()!;
    if (seen.has(x)) continue;
    seen.add(x);
    for (const h of holdings) if (h.company_id === x) {
      if (h.holder_id === companyId) return true;
      stack.push(h.holder_id);
    }
  }
  return false;
}

export interface LookThrough {
  /** Fraction (0–1) of each asset's full value that belongs to the owner. */
  weights: Map<string, number>;
  /** Corporations reached that have a typed value on the date: fraction of each that belongs to the owner. */
  typed: Map<string, number>;
}

function assetHolder(a: Asset) {
  return a.owner_id || ME;
}

/**
 * Follow an owner's holdings down through corporations and return the part of each asset (and of each
 * typed-value corporation) that belongs to it. The starting owner's own typed value is ignored, so this
 * also gives a corporation's value "from its assets".
 */
export function lookThrough(data: Data, ownerId: string, date: string): LookThrough {
  const weights = new Map<string, number>();
  const typed = new Map<string, number>();
  const direct = new Map<string, { a: Asset; w: number }[]>();
  for (const a of data.assets) {
    const own = Math.min(Math.max(a.owner_share == null || !(a.owner_share > 0) ? 100 : a.owner_share, 0), 100) / 100;
    (direct.get(assetHolder(a)) ?? direct.set(assetHolder(a), []).get(assetHolder(a))!).push({ a, w: own });
    for (const c of data.coOwners?.[a.id] ?? []) {
      if (!c.owner_id || c.owner_id === assetHolder(a)) continue;
      (direct.get(c.owner_id) ?? direct.set(c.owner_id, []).get(c.owner_id)!).push({ a, w: c.share / 100 });
    }
  }
  const holdings = data.holdings ?? [];
  const visit = (id: string, f: number, path: string[]) => {
    if (path.includes(id) || path.length > 20) return; // loops are blocked when saving; this is a guard
    for (const { a, w } of direct.get(id) ?? []) weights.set(a.id, (weights.get(a.id) ?? 0) + f * w);
    for (const h of holdings) {
      if (h.holder_id !== id || !(h.share > 0)) continue;
      const g = f * (h.share / 100);
      if (typedValue(data, h.company_id, date)) typed.set(h.company_id, (typed.get(h.company_id) ?? 0) + g);
      else visit(h.company_id, g, [...path, id]);
    }
  };
  visit(ownerId, 1, []);
  return { weights, typed };
}

/** The part of one asset that belongs to an owner (0–1), ignoring typed values. */
export function weightOf(data: Data, ownerId: string, assetId: string, date: string) {
  return lookThrough(data, ownerId, date).weights.get(assetId) ?? 0;
}

/** The fraction (0–1) of each owner that `holderId` owns, directly or through other owners. */
export function fractionsOf(data: Data, holderId: string = ME): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (id: string, f: number, path: string[]) => {
    if (path.includes(id) || path.length > 20) return;
    for (const h of stakesOf(data, id)) {
      const g = (f * h.share) / 100;
      out[h.company_id] = (out[h.company_id] ?? 0) + g;
      walk(h.company_id, g, [...path, id]);
    }
  };
  walk(holderId, 1, []);
  return out;
}
