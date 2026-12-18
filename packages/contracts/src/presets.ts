import { z } from "zod";
import { ChecklistCategory, ChecklistItemType, KitType, StoreType } from "./enums";

/** SPEC 3.4.1 — one checklist entry contributed by a preset pack. */
export const PresetChecklistItem = z.object({
  preset_item_key: z.string().regex(/^[a-z0-9_]+$/),
  label: z.string().min(1),
  kit_type: KitType,
  category: ChecklistCategory,
  item_type: ChecklistItemType,
  store_type: StoreType,
  /** Fixed quantity, or per-person when per_person is true. */
  required_qty: z.number().nonnegative(),
  per_person: z.boolean().default(false),
});
export type PresetChecklistItem = z.infer<typeof PresetChecklistItem>;

/**
 * Numeric targets are optional: the most specific pack on the region path that
 * defines a value wins; checklists are unioned by preset_item_key.
 */
export const PresetPayload = z.object({
  water_l_per_person_per_day: z.number().positive().optional(),
  pet_water_ml_per_kg_per_day: z.number().positive().optional(),
  food_days_min: z.number().int().positive().optional(),
  food_days_max: z.number().int().positive().optional(),
  default_target_days: z.number().int().positive().optional(),
  checklist: z.array(PresetChecklistItem).default([]),
});
export type PresetPayload = z.infer<typeof PresetPayload>;

export const PresetPack = z.object({
  code: z.string().regex(/^[A-Z0-9_]+$/),
  region_code: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]+)*$/),
  version: z.number().int().positive(),
  source_url: z.url(),
  checked_on: z.iso.date(),
  payload: PresetPayload,
});
export type PresetPack = z.infer<typeof PresetPack>;
