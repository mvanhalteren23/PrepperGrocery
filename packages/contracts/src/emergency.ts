/**
 * Emergency preparedness: entities and data access — SPEC 3.4, 3.3.2, 3.3.3, 4.
 *
 * Checklist rows are an overlay: the list itself comes from the bundled preset packs,
 * and a row is stored only once the household confirms, links, skips or adds an item.
 * Row ids for preset items and notification states are derived from their natural key,
 * so two phones touching the same item offline edit the same row.
 */
import { z } from "zod";
import { BuildPace, ChecklistCategory, ChecklistItemType, KitType, StoreType } from "./enums";
import type { GroceryList } from "./entities";
import type { PantryRepository } from "./repository";

export const EmergencyProfile = z.object({
  region_code: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]+)*$/),
  target_days: z.number().int().min(1).max(365),
  build_pace: BuildPace,
  drip_items_on_list: z.number().int().min(1).max(10),
  target_completion_date: z.iso.date().nullable(),
  budget_per_bundle_cents: z.number().int().positive().nullable(),
  adults: z.number().int().nonnegative(),
  children: z.number().int().nonnegative(),
  infants: z.number().int().nonnegative(),
  pet_weights_kg: z.array(z.number().positive()),
  heat_multiplier: z.union([z.literal(1), z.literal(2)]),
  daily_kcal_target: z.number().int().positive().nullable(),
  include_daily_pantry: z.boolean(),
  paused: z.boolean(),
  /** Null until the household has answered the setup questions. */
  onboarded_on: z.iso.date().nullable(),
  bundle_interval_days: z.union([z.literal(7), z.literal(14)]),
  last_bundle_on: z.iso.date().nullable(),
});
export type EmergencyProfile = z.infer<typeof EmergencyProfile>;

/** Stored state of one checklist item. */
export const ChecklistRow = z.object({
  id: z.uuid(),
  /** Null for an item the household added itself. */
  preset_item_key: z.string().nullable(),
  kit_type: KitType,
  category: ChecklistCategory,
  item_type: ChecklistItemType,
  /** Consumables only: the inventory item that satisfies this row. */
  catalog_item_id: z.uuid().nullable(),
  /** 0 means the household decided it doesn't need this item. */
  required_qty: z.number().nonnegative(),
  is_confirmed: z.boolean(),
  next_review_date: z.iso.date().nullable(),
  store_type: StoreType,
  label: z.string().min(1).max(200),
});
export type ChecklistRow = z.infer<typeof ChecklistRow>;

export const NotificationState = z.object({
  rule_key: z.string().min(1).max(100),
  /** '' when the rule isn't about a lot. */
  lot_key: z.string(),
  status: z.enum(["OPEN", "ACTED", "SNOOZED"]),
  snoozed_until: z.string().nullable(),
});
export type NotificationState = z.infer<typeof NotificationState>;

/**
 * A stored lot being replaced (SPEC 3.3.2).
 * - ON_LIST: the replacement is on the grocery list, not bought yet
 * - BOUGHT: it has been ticked off
 * - REMOVED: it was taken off the list without buying it
 */
export interface LotSwap {
  lot_id: string;
  list_item_id: string;
  state: "ON_LIST" | "BOUGHT" | "REMOVED";
}

export type ChecklistPatch = Partial<Pick<ChecklistRow, "catalog_item_id" | "required_qty" | "is_confirmed" | "next_review_date" | "label" | "store_type">>;

export interface EmergencyRepository {
  getEmergencyProfile(): Promise<EmergencyProfile>;
  updateEmergencyProfile(patch: Partial<EmergencyProfile>): Promise<void>;

  listChecklistRows(): Promise<ChecklistRow[]>;
  /** Store state for a preset item, creating its row the first time. */
  savePresetItem(item: Pick<ChecklistRow, "kit_type" | "category" | "item_type" | "store_type" | "label" | "required_qty"> & { preset_item_key: string }, patch: ChecklistPatch): Promise<void>;
  createChecklistItem(input: Omit<ChecklistRow, "id" | "preset_item_key">): Promise<ChecklistRow>;
  updateChecklistItem(id: string, patch: ChecklistPatch): Promise<void>;
  deleteChecklistItem(id: string): Promise<void>;

  /** The separate "Emergency kit build" list (SPEC 3.4.0 ONE_BIG_BUY), or null if there isn't one. */
  getBuildList(): Promise<GroceryList | null>;
  ensureBuildList(): Promise<GroceryList>;

  listLotSwaps(): Promise<LotSwap[]>;
  setLotSwap(lot_id: string, list_item_id: string | null): Promise<void>;

  listNotificationStates(): Promise<NotificationState[]>;
  setNotificationState(state: NotificationState): Promise<void>;
}

/** Everything the app's screens use. */
export type HouseholdRepository = PantryRepository & EmergencyRepository;
