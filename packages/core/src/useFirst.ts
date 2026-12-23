/**
 * "Use first" list — SPEC 3.0 (home dashboard) and 3.3 (dates, Expiring Soon).
 *
 * Shows stock in daily zones (fridge, pantry) that is nearing or past its date:
 * - fresh items (produce, dairy, protein): within 3 days
 * - packaged items: within 14 days
 * Past a BEST_BEFORE date the item is "check before use" (quality date, not waste).
 * Past an EXPIRY date it is "replace". Undated stock never appears.
 */
import type { DateType, ZoneTier } from "@pantry/contracts";
import { daysBetween } from "./dates";
import { FRESH_CATEGORIES, effectiveDate } from "./shelfLife";

export const FRESH_LEAD_DAYS = 3;
export const PACKAGED_LEAD_DAYS = 14;
export const USE_FIRST_TIERS: ReadonlySet<ZoneTier> = new Set(["DAILY_FRIDGE", "DAILY_PANTRY"]);

export type UseFirstStatus = "DUE_SOON" | "PAST_BEST_BEFORE" | "EXPIRED";

export interface UseFirstInput {
  lots: readonly { id: string; catalog_item_id: string; zone_id: string; date_value: string | null; date_type: DateType; qty_packages: number }[];
  zones: readonly { id: string; tier: ZoneTier; name: string }[];
  items: readonly { id: string; name: string; category?: string | null; shelf_life_days_default?: number | null }[];
  today: string;
}

export interface UseFirstEntry {
  lot_id: string;
  catalog_item_id: string;
  item_name: string;
  zone_id: string;
  zone_name: string;
  qty_packages: number;
  date: string;
  date_kind: "BEST_BEFORE" | "EXPIRY";
  /** Days until the date; negative when past it. */
  days_left: number;
  status: UseFirstStatus;
}

export function useFirstList(input: UseFirstInput): UseFirstEntry[] {
  const zones = new Map(input.zones.map((z) => [z.id, z]));
  const items = new Map(input.items.map((i) => [i.id, i]));
  const out: UseFirstEntry[] = [];
  for (const lot of input.lots) {
    if (!(lot.qty_packages > 0)) continue;
    const zone = zones.get(lot.zone_id);
    const item = items.get(lot.catalog_item_id);
    if (!zone || !item || !USE_FIRST_TIERS.has(zone.tier)) continue;
    const eff = effectiveDate(lot, item);
    if (!eff) continue;
    const days_left = daysBetween(input.today, eff.date);
    const lead = FRESH_CATEGORIES.has(item.category ?? "") ? FRESH_LEAD_DAYS : PACKAGED_LEAD_DAYS;
    if (days_left > lead) continue;
    const status: UseFirstStatus = days_left >= 0 ? "DUE_SOON" : eff.kind === "EXPIRY" ? "EXPIRED" : "PAST_BEST_BEFORE";
    out.push({
      lot_id: lot.id,
      catalog_item_id: lot.catalog_item_id,
      item_name: item.name,
      zone_id: zone.id,
      zone_name: zone.name,
      qty_packages: lot.qty_packages,
      date: eff.date,
      date_kind: eff.kind,
      days_left,
      status,
    });
  }
  // Expired first, then by date, then name.
  const rank = (s: UseFirstStatus) => (s === "EXPIRED" ? 0 : 1);
  return out.sort((a, b) => rank(a.status) - rank(b.status) || a.days_left - b.days_left || a.item_name.localeCompare(b.item_name));
}

/** Short, plain label for a lot's date, e.g. "Best before in 2 days", "Expired 3 days ago". */
export function dateLabel(e: Pick<UseFirstEntry, "date_kind" | "days_left">): string {
  const n = Math.abs(e.days_left);
  const days = `${n} day${n === 1 ? "" : "s"}`;
  if (e.date_kind === "EXPIRY") {
    if (e.days_left > 0) return `Expires in ${days}`;
    if (e.days_left === 0) return "Expires today";
    return `Expired ${days} ago`;
  }
  if (e.days_left > 0) return `Best before in ${days}`;
  if (e.days_left === 0) return "Best before today";
  return `Past best-before by ${days} — check before use`;
}
