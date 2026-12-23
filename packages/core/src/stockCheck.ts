/**
 * Duplicate-purchase check — SPEC 3.0.
 *
 * When something is added to the grocery list, look for usable stock of the same
 * item in every zone. Usable = quantity above zero and not past a hard EXPIRY date.
 * Stock outside the daily zones (long-term, emergency kit, freezer) can be moved
 * into daily use instead of buying more.
 */
import type { DateType, ZoneTier } from "@pantry/contracts";
import { normalizeItemName } from "@pantry/contracts";
import { daysBetween } from "./dates";
import { effectiveDate } from "./shelfLife";

export const DAILY_TIERS: ReadonlySet<ZoneTier> = new Set(["DAILY_FRIDGE", "DAILY_PANTRY"]);

export interface StockMatch {
  lot_id: string;
  catalog_item_id: string;
  zone_id: string;
  zone_name: string;
  zone_tier: ZoneTier;
  qty_packages: number;
  date: string | null;
  days_left: number | null;
  /** True when the stock is outside the daily zones and could be moved into daily use. */
  can_move_to_daily: boolean;
}

export function findUsableStock(args: {
  query: { catalog_item_id?: string | null; name: string };
  lots: readonly { id: string; catalog_item_id: string; zone_id: string; date_value: string | null; date_type: DateType; qty_packages: number }[];
  zones: readonly { id: string; name: string; tier: ZoneTier }[];
  items: readonly { id: string; name: string; category?: string | null; shelf_life_days_default?: number | null }[];
  today: string;
}): StockMatch[] {
  const zones = new Map(args.zones.map((z) => [z.id, z]));
  const key = normalizeItemName(args.query.name);
  const matchingItems = new Map(
    args.items
      .filter((i) => (args.query.catalog_item_id ? i.id === args.query.catalog_item_id : normalizeItemName(i.name) === key))
      .map((i) => [i.id, i]),
  );
  const out: StockMatch[] = [];
  for (const lot of args.lots) {
    const item = matchingItems.get(lot.catalog_item_id);
    const zone = zones.get(lot.zone_id);
    if (!item || !zone || !(lot.qty_packages > 0)) continue;
    const eff = effectiveDate(lot, item);
    const days_left = eff ? daysBetween(args.today, eff.date) : null;
    if (eff?.kind === "EXPIRY" && days_left! < 0) continue; // expired stock isn't usable
    out.push({
      lot_id: lot.id,
      catalog_item_id: lot.catalog_item_id,
      zone_id: zone.id,
      zone_name: zone.name,
      zone_tier: zone.tier,
      qty_packages: lot.qty_packages,
      date: eff?.date ?? null,
      days_left,
      can_move_to_daily: !DAILY_TIERS.has(zone.tier),
    });
  }
  // Soonest date first (FIFO); undated last.
  return out.sort((a, b) => (a.days_left ?? Infinity) - (b.days_left ?? Infinity));
}

/** One-line banner text, e.g. "You have 2 in Basement, best before in 45 days." */
export function stockBannerText(matches: readonly StockMatch[]): string | null {
  if (matches.length === 0) return null;
  const total = matches.reduce((s, m) => s + m.qty_packages, 0);
  const first = matches[0]!;
  const where = new Set(matches.map((m) => m.zone_name)).size === 1 ? `in ${first.zone_name}` : `across ${new Set(matches.map((m) => m.zone_name)).size} places`;
  const when =
    first.days_left == null ? "" : first.days_left >= 0 ? `, earliest dated in ${first.days_left} day${first.days_left === 1 ? "" : "s"}` : ", earliest is past its best-before";
  const qty = Number.isInteger(total) ? String(total) : total.toFixed(1);
  return `You already have ${qty} ${where}${when}.`;
}

/** The lot in a zone with the same item and date, to move stock into (or null to create one). */
export function findMatchingLot<L extends { id: string; catalog_item_id: string; zone_id: string; date_value: string | null; date_type: DateType }>(
  lots: readonly L[],
  target: { catalog_item_id: string; zone_id: string; date_value: string | null; date_type: DateType },
): L | null {
  return (
    lots.find(
      (l) =>
        l.catalog_item_id === target.catalog_item_id &&
        l.zone_id === target.zone_id &&
        l.date_value === target.date_value &&
        l.date_type === target.date_type,
    ) ?? null
  );
}
