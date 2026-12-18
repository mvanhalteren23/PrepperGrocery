import { z } from "zod";

/** SPEC 3.1 — storage zone tiers */
export const ZoneTier = z.enum(["DAILY_FRIDGE", "FREEZER", "DAILY_PANTRY", "LONG_TERM", "EMERGENCY_KIT"]);
export type ZoneTier = z.infer<typeof ZoneTier>;

/** SPEC 3.3.1 — what a lot's date means */
export const DateType = z.enum(["BEST_BEFORE", "EXPIRY", "PACKED_ON", "NONE"]);
export type DateType = z.infer<typeof DateType>;

export const StoreType = z.enum(["GROCERY", "PHARMACY", "HARDWARE", "OTHER"]);
export type StoreType = z.infer<typeof StoreType>;

/** SPEC 3.4.0 */
export const BuildPace = z.enum(["ONE_BIG_BUY", "OVER_TIME", "DRIP"]);
export type BuildPace = z.infer<typeof BuildPace>;

export const KitType = z.enum(["HOME", "GRAB_AND_GO", "VEHICLE", "WORKPLACE"]);
export type KitType = z.infer<typeof KitType>;

export const ChecklistItemType = z.enum(["CONSUMABLE", "DURABLE", "DOCUMENT"]);
export type ChecklistItemType = z.infer<typeof ChecklistItemType>;

export const ChecklistCategory = z.enum([
  "WATER",
  "FOOD",
  "MEDICAL",
  "POWER",
  "COMMS",
  "SANITATION",
  "DOCUMENTS",
  "TOOLS",
  "PET",
]);
export type ChecklistCategory = z.infer<typeof ChecklistCategory>;

export const MemberRole = z.enum(["OWNER", "EDITOR", "VIEWER"]);
export type MemberRole = z.infer<typeof MemberRole>;

/** SPEC 2.3 */
export const InventoryEventType = z.enum(["ADD", "CONSUME", "ADJUST", "SET", "TRANSFER", "EXPIRE"]);
export type InventoryEventType = z.infer<typeof InventoryEventType>;

export const EventSource = z.enum(["MANUAL", "BARCODE", "RECEIPT", "PHOTO_DIFF", "API"]);
export type EventSource = z.infer<typeof EventSource>;

/** SPEC 3.0 — grocery list reason badges */
export const GroceryReason = z.enum([
  "LOW_STOCK",
  "STAPLE",
  "EXPIRY_REPLACEMENT",
  "EMERGENCY_BUILD",
  "EMERGENCY_GAP",
  "RECIPE",
  "MANUAL",
  "API",
]);
export type GroceryReason = z.infer<typeof GroceryReason>;

export const GroceryListKind = z.enum(["MAIN", "EMERGENCY_BUILD"]);
export type GroceryListKind = z.infer<typeof GroceryListKind>;

/** SPEC 4 — catalog package units */
export const PackageUnit = z.enum(["count", "g", "ml"]);
export type PackageUnit = z.infer<typeof PackageUnit>;

/** SPEC 3.1.2 — vision categories */
export const ItemCategory = z.enum([
  "produce",
  "dairy",
  "protein",
  "canned",
  "dry_goods",
  "beverage",
  "hygiene",
  "medical",
  "tools",
  "water",
  "other",
]);
export type ItemCategory = z.infer<typeof ItemCategory>;

export const FillLevel = z.enum(["full", "mostly_full", "half", "low", "empty"]);
export type FillLevel = z.infer<typeof FillLevel>;

/** SPEC 3.1.2 — fraction of one package each fill level represents */
export const FILL_LEVEL_FRACTION: Record<FillLevel, number> = {
  full: 1.0,
  mostly_full: 0.75,
  half: 0.5,
  low: 0.2,
  empty: 0,
};

export const DiffAction = z.enum([
  "UNCHANGED",
  "DECREASED",
  "INCREASED",
  "ADDED",
  "CONSUMED",
  "NOT_VISIBLE",
]);
export type DiffAction = z.infer<typeof DiffAction>;

export const PriorSpotVisibility = z.enum([
  "VISIBLE_EMPTY",
  "OCCLUDED",
  "OUT_OF_FRAME",
  "NOT_APPLICABLE",
]);
export type PriorSpotVisibility = z.infer<typeof PriorSpotVisibility>;

export const SnapshotStatus = z.enum(["UPLOADED", "PROCESSING", "READY", "FAILED"]);
export type SnapshotStatus = z.infer<typeof SnapshotStatus>;
