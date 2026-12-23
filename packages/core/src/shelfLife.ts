/**
 * Default dates for new stock — SPEC 3.0 (check-in), 3.2 (barcode), 3.3.1 (dates).
 *
 * When stock is checked in without a printed date, the lot gets an estimated
 * best-before from the item's own shelf life, else its category's. The person can
 * always change it. Categories with no sensible default (tools, hygiene, other)
 * get no date.
 */
import type { DateType, ItemCategory } from "@pantry/contracts";
import { addDays } from "./dates";

/** Typical refrigerated / shelf life in days, by category. Null = no default date. */
export const CATEGORY_SHELF_LIFE_DAYS: Record<ItemCategory, number | null> = {
  produce: 7,
  dairy: 7, // SPEC 3.2 example: milk +7 days
  protein: 4,
  canned: 730, // SPEC 3.2 example: canned beans +24 months
  dry_goods: 365,
  beverage: 180,
  water: 365,
  medical: 365,
  hygiene: null,
  tools: null,
  other: null,
};

/** Categories treated as fresh for "use first" lead times (SPEC 3.3.3). */
export const FRESH_CATEGORIES: ReadonlySet<string> = new Set(["produce", "dairy", "protein"]);

export function isItemCategory(c: string | null | undefined): c is ItemCategory {
  return !!c && c in CATEGORY_SHELF_LIFE_DAYS;
}

export function shelfLifeDays(item: { category?: string | null; shelf_life_days_default?: number | null }): number | null {
  if (item.shelf_life_days_default != null) return item.shelf_life_days_default;
  return isItemCategory(item.category) ? CATEGORY_SHELF_LIFE_DAYS[item.category] : null;
}

export interface DefaultDate {
  date_value: string | null;
  date_type: DateType;
}

/** Estimated best-before for stock arriving today, or no date. */
export function defaultDateFor(item: { category?: string | null; shelf_life_days_default?: number | null }, today: string): DefaultDate {
  const days = shelfLifeDays(item);
  return days == null ? { date_value: null, date_type: "NONE" } : { date_value: addDays(today, days), date_type: "BEST_BEFORE" };
}

/**
 * The date to compare against today: PACKED_ON is converted to an estimated
 * best-before (SPEC 3.3.1); NONE has no date.
 */
export function effectiveDate(
  lot: { date_value: string | null; date_type: DateType },
  item: { category?: string | null; shelf_life_days_default?: number | null },
): { date: string; kind: "BEST_BEFORE" | "EXPIRY" } | null {
  if (!lot.date_value || lot.date_type === "NONE") return null;
  if (lot.date_type === "PACKED_ON") {
    const days = shelfLifeDays(item);
    return days == null ? null : { date: addDays(lot.date_value, days), kind: "BEST_BEFORE" };
  }
  return { date: lot.date_value, kind: lot.date_type };
}
