/** Turning readiness shortfalls into an ordered list of things to get — SPEC 3.4.0, 3.4.2. */
import type { GroceryItemView, ItemCategory, KitType, StoreType } from "@pantry/contracts";
import { normalizeItemName } from "@pantry/contracts";
import { type ChecklistEntry } from "./checklist";
import { FOOD_SUGGESTIONS, WATER_PACKAGE, foodSuggestionByName, packageLitres, type FoodSuggestion } from "./emergencyFood";
import type { Readiness } from "./readiness";

/** water → can opener → food → light & power → first aid → sanitation → documents → rest */
export type GapPriority = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const GAP_THEME: Record<GapPriority, string> = {
  0: "Water",
  1: "Food",
  2: "Food",
  3: "Power, light & first aid",
  4: "Power, light & first aid",
  5: "Sanitation",
  6: "Documents & cash",
  7: "Everything else",
};

export interface Gap {
  /** "water", "food", or the checklist entry's key. */
  key: string;
  priority: GapPriority;
  /** Name to use on the shopping list. */
  name: string;
  /** Litres, kilocalories or packages still missing. */
  missing: number;
  store_type: StoreType;
  est_cost_cents: number;
}

const KIT_SUFFIX: Record<KitType, string> = { HOME: "", GRAB_AND_GO: " (grab-and-go bag)", VEHICLE: " (vehicle kit)", WORKPLACE: " (workplace kit)" };

/** The same item in two kits is two things to buy, so the kit is part of the name. */
export function checklistListName(e: Pick<ChecklistEntry, "label" | "kit_type">): string {
  return `${e.label}${KIT_SUFFIX[e.kit_type]}`;
}

/** Rough Canadian prices, only for ordering gaps and splitting bundles. */
const EST_COST_CENTS: Record<string, number> = {
  manual_can_opener: 1000, flashlight: 2000, radio: 4500, extra_batteries: 1500, phone_charger_power_bank: 4000, first_aid_kit: 3500, medications: 3000,
  whistle: 500, masks: 300, garbage_bags: 800, moist_towelettes: 500, toiletries: 2000, seasonal_clothing_footwear: 0, emergency_blanket: 1000,
  water_purification_tablets: 1500, utensils_plates_cups: 1000, candles_matches: 1000, basic_tools: 4000, duct_tape_sheeting: 2000, hand_sanitizer: 400,
  toilet_paper: 1000, pen_paper: 300, gg_food_water: 1500, gg_phone_charger: 3000, gg_radio: 3000, gg_flashlight: 1500, gg_extra_batteries: 1000,
  gg_first_aid_meds: 2500, gg_toiletries: 1500, gg_clothing_blanket: 1000, gg_pen_notepad: 300, gg_whistle: 500, infant_supplies: 8000, pet_supplies: 5000,
};

function checklistPriority(e: ChecklistEntry): GapPriority {
  if (e.preset_item_key === "manual_can_opener") return 1;
  switch (e.category) {
    case "FOOD":
      return e.item_type === "CONSUMABLE" ? 2 : 7;
    case "POWER":
    case "COMMS":
      return 3;
    case "MEDICAL":
      return 4;
    case "SANITATION":
      return 5;
    case "DOCUMENTS":
      return 6;
    default:
      return 7;
  }
}

function byPriority(a: Gap, b: Gap): number {
  return a.priority - b.priority || a.est_cost_cents - b.est_cost_cents || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

const EPS = 1e-6;

/** Every shortfall, most important first; ties go to the cheapest. */
export function computeGaps(readiness: Readiness, checklist: readonly ChecklistEntry[]): Gap[] {
  const gaps: Gap[] = [];
  const water = readiness.water_needed_l - readiness.water_l;
  if (water > EPS) {
    gaps.push({ key: "water", priority: 0, name: "Drinking water", missing: water, store_type: "GROCERY", est_cost_cents: Math.ceil(water / WATER_PACKAGE.litres) * WATER_PACKAGE.est_cost_cents });
  }
  const food = readiness.kcal_needed - readiness.kcal;
  if (food > EPS) {
    // The stockpile itself comes before single food items of the same priority.
    gaps.push({ key: "food", priority: 2, name: "Shelf-stable food", missing: food, store_type: "GROCERY", est_cost_cents: 0 });
  }
  for (const e of checklist) {
    if (!e.needed || e.satisfied) continue;
    const missing = e.required_qty - (e.have_qty ?? 0);
    const unit = EST_COST_CENTS[e.preset_item_key ?? ""] ?? (e.item_type === "DOCUMENT" ? 0 : 1500);
    gaps.push({ key: e.key, priority: checklistPriority(e), name: checklistListName(e), missing, store_type: e.store_type, est_cost_cents: Math.round(unit * missing) });
  }
  return gaps.sort(byPriority);
}

/** e.g. "Food 14 days · Water 6 days · First aid kit missing" (SPEC 3.4.2). */
export function bottleneckLine(readiness: Readiness, gaps: readonly Gap[]): string {
  const d = (n: number) => {
    const w = Math.floor(n + 1e-9);
    return `${w} day${w === 1 ? "" : "s"}`;
  };
  const next = gaps.find((g) => g.key !== "water" && g.key !== "food");
  return [`Food ${d(readiness.food_days)}`, `Water ${d(readiness.water_days)}`, ...(next ? [`${next.name} missing`] : [])].join(" · ");
}

// ------------------------------------------------------------------ shopping lines

/** One thing to put on a shopping list for a gap. */
export interface BuildLine {
  gap_key: string;
  priority: GapPriority;
  name: string;
  qty: number;
  store_type: StoreType;
  est_cost_cents: number;
}

export function waterLine(litres: number): BuildLine {
  const qty = Math.ceil(litres / WATER_PACKAGE.litres - EPS);
  return { gap_key: "water", priority: 0, name: WATER_PACKAGE.name, qty, store_type: "GROCERY", est_cost_cents: qty * WATER_PACKAGE.est_cost_cents };
}

export function foodLine(f: FoodSuggestion, qty: number): BuildLine {
  return { gap_key: "food", priority: 2, name: f.name, qty, store_type: "GROCERY", est_cost_cents: qty * f.est_cost_cents };
}

export function checklistLine(g: Gap): BuildLine {
  return { gap_key: g.key, priority: g.priority, name: g.name, qty: g.missing, store_type: g.store_type, est_cost_cents: g.est_cost_cents };
}

/** The suggested food the household has least of, for its share. */
export function nextFood(kcalByName: ReadonlyMap<string, number>): FoodSuggestion {
  const have = kcalBySuggestion(kcalByName);
  return FOOD_SUGGESTIONS.reduce((best, f) => (have.get(f.slug)! / f.weight < have.get(best.slug)! / best.weight - EPS ? f : best));
}

function kcalBySuggestion(kcalByName: ReadonlyMap<string, number>): Map<string, number> {
  const have = new Map(FOOD_SUGGESTIONS.map((f) => [f.slug, 0]));
  for (const [name, k] of kcalByName) {
    const f = foodSuggestionByName(name);
    if (f) have.set(f.slug, have.get(f.slug)! + k);
  }
  return have;
}

/** A varied set of foods covering `kcal`, topping up whatever is lowest. */
export function planFood(kcal: number, kcalByName: ReadonlyMap<string, number>): BuildLine[] {
  const have = kcalBySuggestion(kcalByName);
  const packs = new Map<string, number>();
  for (let left = kcal; left > EPS; ) {
    const f = FOOD_SUGGESTIONS.reduce((best, x) => (have.get(x.slug)! / x.weight < have.get(best.slug)! / best.weight - EPS ? x : best));
    packs.set(f.slug, (packs.get(f.slug) ?? 0) + 1);
    have.set(f.slug, have.get(f.slug)! + f.kcal);
    left -= f.kcal;
  }
  return FOOD_SUGGESTIONS.filter((f) => packs.has(f.slug)).map((f) => foodLine(f, packs.get(f.slug)!));
}

/** Everything still missing, in priority order (ONE_BIG_BUY and "Add all missing"). */
export function planEverything(gaps: readonly Gap[], kcalByName: ReadonlyMap<string, number>): BuildLine[] {
  return gaps.flatMap((g) => (g.key === "water" ? [waterLine(g.missing)] : g.key === "food" ? planFood(g.missing, kcalByName) : [checklistLine(g)]));
}

// ------------------------------------------------------------------ matching list rows back to gaps

const NOTE = "gap:";
const DONE = "gap-done:";

/** Stored on the list row so a renamed item is still recognised. */
export function gapNote(key: string): string {
  return NOTE + key;
}
/** The purchase has been put away, or ticked on the checklist on `date`. */
export function gapDoneNote(key: string, date?: string): string {
  return DONE + key + (date ? `@${date}` : "");
}
/** The gap a finished row filled, and the day it was ticked if that was recorded. */
export function parseDoneNote(note: string | null): { key: string; date: string | null } | null {
  if (!note?.startsWith(DONE)) return null;
  const [key, date] = note.slice(DONE.length).split("@");
  return { key: key!, date: date ?? null };
}

type ListRow = Pick<GroceryItemView, "name" | "source_note" | "is_checked" | "target_qty" | "snoozed_until" | "reasons">;

/** Which gap a list row is meant to fill, or null. Rows already put away return null. */
export function gapKeyOf(row: Pick<ListRow, "name" | "source_note">, checklist: readonly Pick<ChecklistEntry, "key" | "label" | "kit_type">[]): string | null {
  if (row.source_note?.startsWith(DONE)) return null;
  if (row.source_note?.startsWith(NOTE)) return row.source_note.slice(NOTE.length);
  const name = normalizeItemName(row.name);
  if (name === normalizeItemName(WATER_PACKAGE.name)) return "water";
  if (foodSuggestionByName(name)) return "food";
  return checklist.find((e) => normalizeItemName(checklistListName(e)) === name)?.key ?? null;
}

/** What rows still to be bought (or bought but not put away) will add once stocked. */
export function onTheWay(rows: readonly ListRow[], checklist: readonly ChecklistEntry[]) {
  const keys = new Set<string>();
  const kcalByName = new Map<string, number>();
  let litres = 0;
  let kcal = 0;
  for (const r of rows) {
    const key = gapKeyOf(r, checklist);
    if (!key) continue;
    keys.add(key);
    if (key === "water") litres += (packageLitres({ name: r.name, package_size: null, package_unit: "count" }) ?? WATER_PACKAGE.litres) * r.target_qty;
    if (key === "food") {
      const k = (foodSuggestionByName(r.name)?.kcal ?? 300) * r.target_qty;
      kcal += k;
      kcalByName.set(r.name, (kcalByName.get(r.name) ?? 0) + k);
    }
  }
  return { keys, litres, kcal, kcalByName };
}

/** Defaults for a new catalog item created when a gap purchase is put away. */
export function newItemDefaults(name: string, gapKey: string | null, entry?: Pick<ChecklistEntry, "category">): { category: ItemCategory; package_size?: number; package_unit?: "ml" } {
  if (gapKey === "water") {
    const l = packageLitres({ name, package_size: null, package_unit: "count" });
    return l ? { category: "water", package_size: l * 1000, package_unit: "ml" } : { category: "water" };
  }
  if (gapKey === "food") return { category: foodSuggestionByName(name)?.category ?? "canned" };
  switch (entry?.category) {
    case "MEDICAL":
      return { category: "medical" };
    case "SANITATION":
      return { category: "hygiene" };
    case "POWER":
    case "COMMS":
    case "TOOLS":
      return { category: "tools" };
    default:
      return { category: "other" };
  }
}
