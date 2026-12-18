import { z } from "zod";
import { GroceryReason, StoreType } from "./enums";
import { HlcString } from "./hlc";

/** SPEC 4 — grocery_list_items */
export const GroceryListItem = z.object({
  id: z.uuid(),
  household_id: z.uuid(),
  list_id: z.uuid(),
  catalog_item_id: z.uuid().nullable(),
  name: z.string().min(1).max(200),
  /** Lower-cased, trimmed, single-spaced name used for duplicate merging (SPEC 2.4). */
  normalized_name: z.string().min(1).max(200),
  target_qty: z.number().finite().positive(),
  unit: z.string().max(20).nullable(),
  reasons: z.array(GroceryReason).min(1),
  store_type: StoreType,
  aisle: z.string().max(60).nullable(),
  is_checked: z.boolean(),
  checked_by: z.uuid().nullable(),
  checked_at: z.string().nullable(),
  snoozed_until: z.string().nullable(),
  batch_id: z.uuid().nullable(),
  source_note: z.string().max(500).nullable(),
  merged_into_id: z.uuid().nullable(),
  hlc: HlcString,
  deleted_at: z.string().nullable(),
});
export type GroceryListItem = z.infer<typeof GroceryListItem>;

/** Shared normalizer so client and server merge on exactly the same key. */
export function normalizeItemName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}
