import { z } from "zod";
import { DateType, PackageUnit, StoreType, ZoneTier } from "./enums";

/**
 * App-facing shapes of the household tables (SPEC 4). Sync bookkeeping
 * (server_seq, field HLCs, deleted_at) is hidden behind the Repository.
 */

export const Zone = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(100),
  tier: ZoneTier,
  sort_order: z.number().int(),
});
export type Zone = z.infer<typeof Zone>;

export const CatalogItem = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(200),
  brand: z.string().max(120).nullable(),
  barcode: z.string().max(64).nullable(),
  category: z.string().min(1).max(40),
  package_size: z.number().positive().nullable(),
  package_unit: PackageUnit,
  kcal_per_package: z.number().nonnegative().nullable(),
  par_level_packages: z.number().nonnegative().nullable(),
  default_zone_id: z.uuid().nullable(),
  shelf_life_days_default: z.number().int().nonnegative().nullable(),
});
export type CatalogItem = z.infer<typeof CatalogItem>;

export const Lot = z
  .object({
    id: z.uuid(),
    catalog_item_id: z.uuid(),
    zone_id: z.uuid(),
    date_value: z.iso.date().nullable(),
    date_type: DateType,
    opened_at: z.string().nullable(),
    /** Derived from the lot's events (SPEC 2.3). Read-only. */
    qty_packages: z.number().nonnegative(),
    created_at: z.string(),
  })
  .refine((l) => (l.date_type === "NONE") === (l.date_value === null), {
    message: "date_value must be set exactly when date_type is not NONE",
    path: ["date_value"],
  });
export type Lot = z.infer<typeof Lot>;

export const GroceryList = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  kind: z.enum(["MAIN", "EMERGENCY_BUILD"]),
});
export type GroceryList = z.infer<typeof GroceryList>;

export const Staple = z.object({
  id: z.uuid(),
  catalog_item_id: z.uuid(),
  interval_days: z.number().int().positive().nullable(),
  last_added_at: z.string().nullable(),
  add_when_below_par: z.boolean(),
});
export type Staple = z.infer<typeof Staple>;

export const Store = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  store_type: StoreType,
});
export type Store = z.infer<typeof Store>;

export const StoreAisle = z.object({
  id: z.uuid(),
  store_id: z.uuid(),
  aisle: z.string().min(1).max(60),
  sort_order: z.number().int(),
});
export type StoreAisle = z.infer<typeof StoreAisle>;
