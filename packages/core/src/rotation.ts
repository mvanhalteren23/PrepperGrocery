/** Rotating stored food, water and supplies before they get old — SPEC 3.3.2. */
import type { LotSwap } from "@pantry/contracts";
import { daysBetween } from "./dates";
import { STORAGE_TIERS, type StockInput } from "./readiness";
import { effectiveDate } from "./shelfLife";

/** Days before its date that a stored lot should be replaced. */
export function rotationWindowDays(category: string): number {
  return category === "canned" || category === "dry_goods" || category === "beverage" ? 60 : 30;
}

export interface RotationEntry {
  lot_id: string;
  catalog_item_id: string;
  item_name: string;
  zone_id: string;
  qty_packages: number;
  date: string;
  days_left: number;
  /** Past a hard expiry date: throw it out rather than move it to the pantry. */
  expired: boolean;
  /** NONE until a replacement goes on the list. */
  swap: LotSwap["state"] | "NONE";
}

export function rotationList(stock: StockInput): RotationEntry[] {
  const zones = new Map(stock.zones.map((z) => [z.id, z.tier]));
  const items = new Map(stock.items.map((i) => [i.id, i]));
  const swaps = new Map((stock.swaps ?? []).map((s) => [s.lot_id, s.state]));
  const out: RotationEntry[] = [];
  for (const lot of stock.lots) {
    const item = items.get(lot.catalog_item_id);
    if (!item || !(lot.qty_packages > 0) || !STORAGE_TIERS.has(zones.get(lot.zone_id)!)) continue;
    const eff = effectiveDate(lot, item);
    if (!eff) continue;
    const days_left = daysBetween(stock.today, eff.date);
    if (days_left > rotationWindowDays(item.category)) continue;
    out.push({
      lot_id: lot.id,
      catalog_item_id: item.id,
      item_name: item.name,
      zone_id: lot.zone_id,
      qty_packages: lot.qty_packages,
      date: eff.date,
      days_left,
      expired: eff.kind === "EXPIRY" && days_left < 0,
      swap: swaps.get(lot.id) ?? "NONE",
    });
  }
  return out.sort((a, b) => a.days_left - b.days_left || a.item_name.localeCompare(b.item_name));
}

/** Replacements to put on the list: one per item, covering all of its due lots. */
export function replacementsToAdd(entries: readonly RotationEntry[], skipLots: ReadonlySet<string> = new Set()): { catalog_item_id: string; name: string; qty: number; lot_ids: string[] }[] {
  const byItem = new Map<string, { catalog_item_id: string; name: string; qty: number; lot_ids: string[] }>();
  for (const e of entries) {
    if (e.swap !== "NONE" || skipLots.has(e.lot_id)) continue;
    const r = byItem.get(e.catalog_item_id) ?? { catalog_item_id: e.catalog_item_id, name: e.item_name, qty: 0, lot_ids: [] };
    r.qty += e.qty_packages;
    r.lot_ids.push(e.lot_id);
    byItem.set(e.catalog_item_id, r);
  }
  return [...byItem.values()];
}
