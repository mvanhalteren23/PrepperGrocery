/**
 * Recurring staples — SPEC 3.0 and the `staples` table (SPEC 4).
 *
 * A staple is re-added to the grocery list (reason STAPLE) when either:
 * - its interval has passed since it was last added (or it was never added), or
 * - "add when below par" is on and stock across all zones is at or below the item's par level.
 * It is never re-added while an unchecked row for the same item is already on the list.
 */
import { daysBetween } from "./dates";

export interface StapleInput {
  id: string;
  catalog_item_id: string;
  interval_days: number | null;
  /** ISO timestamp or date of the last time it was added. */
  last_added_at: string | null;
  add_when_below_par: boolean;
}

export interface DueStaple {
  staple_id: string;
  catalog_item_id: string;
  why: "INTERVAL" | "BELOW_PAR";
}

export function dueStaples(args: {
  staples: readonly StapleInput[];
  today: string;
  /** Total packages on hand per catalog item, across all zones. */
  stock: ReadonlyMap<string, number>;
  /** Par level per catalog item (packages), when set. */
  par: ReadonlyMap<string, number | null>;
  /** Catalog items that already have an unchecked row on the list. */
  onList: ReadonlySet<string>;
}): DueStaple[] {
  const out: DueStaple[] = [];
  for (const s of args.staples) {
    if (args.onList.has(s.catalog_item_id)) continue;
    const par = args.par.get(s.catalog_item_id);
    const stock = args.stock.get(s.catalog_item_id) ?? 0;
    if (s.add_when_below_par && par != null && stock <= par) {
      out.push({ staple_id: s.id, catalog_item_id: s.catalog_item_id, why: "BELOW_PAR" });
      continue;
    }
    if (s.interval_days != null) {
      const last = s.last_added_at ? s.last_added_at.slice(0, 10) : null;
      if (!last || daysBetween(last, args.today) >= s.interval_days) {
        out.push({ staple_id: s.id, catalog_item_id: s.catalog_item_id, why: "INTERVAL" });
      }
    }
  }
  return out;
}
