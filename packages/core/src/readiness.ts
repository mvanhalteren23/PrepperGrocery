/** Emergency readiness: water and food days — SPEC 3.4.2. */
import type { CatalogItem, EmergencyProfile, Lot, LotSwap, Zone, ZoneTier } from "@pantry/contracts";
import { daysBetween } from "./dates";
import { packageKcal, packageLitres } from "./emergencyFood";
import type { ResolvedPreset } from "./presets";
import { effectiveDate } from "./shelfLife";

/** Zones whose stock counts toward readiness. */
export const STORAGE_TIERS: ReadonlySet<ZoneTier> = new Set(["LONG_TERM", "EMERGENCY_KIT"]);

/** How long past a BEST_BEFORE date stock still counts as usable (quality date, not safety). */
export const BEST_BEFORE_GRACE_DAYS: Record<string, number> = { canned: 365, dry_goods: 180, water: 180, beverage: 90, tools: 180, hygiene: 365, other: 30 };

type DatedLot = Pick<Lot, "date_value" | "date_type">;
type ShelfItem = Pick<CatalogItem, "category" | "shelf_life_days_default">;

/** Usable = not past an EXPIRY date, and not past a BEST_BEFORE date by more than the category's grace. */
export function isUsable(lot: DatedLot, item: ShelfItem, today: string): boolean {
  const eff = effectiveDate(lot, item);
  if (!eff) return true;
  const grace = eff.kind === "EXPIRY" ? 0 : (BEST_BEFORE_GRACE_DAYS[item.category] ?? 0);
  return daysBetween(today, eff.date) + grace >= 0;
}

/** Food that keeps without a fridge: packaged categories, or anything whose own shelf life is 90+ days. */
export function isShelfStableFood(item: Pick<CatalogItem, "category" | "shelf_life_days_default" | "kcal_per_package">): boolean {
  const life = item.shelf_life_days_default;
  switch (item.category) {
    case "canned":
    case "dry_goods":
    case "beverage":
      return life == null || life >= 90;
    case "protein":
    case "dairy":
    case "produce":
      return life != null && life >= 90;
    case "other":
      return item.kcal_per_package != null && (life == null || life >= 90);
    default:
      return false;
  }
}

export const KCAL_PER_DAY = { adult: 2000, child: 1400, infant: 800 } as const;

export interface DailyNeeds {
  people: number;
  water_l: number;
  kcal: number;
}

export function dailyNeeds(
  p: Pick<EmergencyProfile, "adults" | "children" | "infants" | "pet_weights_kg" | "heat_multiplier" | "daily_kcal_target">,
  preset: Pick<ResolvedPreset, "water_l_per_person_per_day" | "pet_water_ml_per_kg_per_day">,
): DailyNeeds {
  const people = p.adults + p.children + p.infants;
  const pets = p.pet_weights_kg.reduce((s, kg) => s + kg, 0);
  return {
    people,
    water_l: people * preset.water_l_per_person_per_day * p.heat_multiplier + (pets * preset.pet_water_ml_per_kg_per_day) / 1000,
    kcal: p.daily_kcal_target ?? p.adults * KCAL_PER_DAY.adult + p.children * KCAL_PER_DAY.child + p.infants * KCAL_PER_DAY.infant,
  };
}

export interface Readiness {
  target_days: number;
  needs: DailyNeeds;
  water_l: number;
  water_needed_l: number;
  water_days: number;
  kcal: number;
  kcal_needed: number;
  food_days: number;
  /** min(water, food), one decimal, rounded down. */
  days_ready: number;
  bottleneck: "WATER" | "FOOD";
  /** Items counted with a guessed calorie figure. */
  estimated_items: { id: string; name: string }[];
  /** Water whose package size is unknown, so it counts as zero. */
  unsized_water: { id: string; name: string }[];
  /** Usable calories per item name, to keep suggestions varied. */
  kcal_by_name: Map<string, number>;
}

export interface StockInput {
  lots: readonly Lot[];
  zones: readonly Pick<Zone, "id" | "tier">[];
  items: readonly CatalogItem[];
  swaps?: readonly LotSwap[];
  today: string;
}

const EPS = 1e-9;
const floor1 = (n: number) => Math.floor(n * 10 + EPS) / 10;

export function computeReadiness(
  profile: EmergencyProfile,
  preset: ResolvedPreset,
  stock: StockInput,
  opts: { /** Drift alerts ignore lots that are mid-swap (SPEC 3.3.2): count them even past their date. */ ignoreSwaps?: boolean } = {},
): Readiness {
  const needs = dailyNeeds(profile, preset);
  const tier = new Map(stock.zones.map((z) => [z.id, z.tier]));
  const items = new Map(stock.items.map((i) => [i.id, i]));
  const swaps = new Map((stock.swaps ?? []).map((s) => [s.lot_id, s.state]));
  const inStorage = (l: Lot) => STORAGE_TIERS.has(tier.get(l.zone_id)!);

  /** The replacement has been bought and put away: a later-dated storage lot of the same item exists. */
  const replaced = (lot: Lot, item: CatalogItem) => {
    if (swaps.get(lot.id) !== "BOUGHT") return false;
    const mine = effectiveDate(lot, item)?.date;
    return stock.lots.some((o) => o.id !== lot.id && o.catalog_item_id === lot.catalog_item_id && o.qty_packages > 0 && inStorage(o) && (effectiveDate(o, item)?.date ?? "9") > (mine ?? ""));
  };

  let water = 0;
  let kcal = 0;
  const estimated = new Map<string, string>();
  const unsized = new Map<string, string>();
  const kcalByName = new Map<string, number>();
  for (const lot of stock.lots) {
    const item = items.get(lot.catalog_item_id);
    if (!item || !(lot.qty_packages > 0)) continue;
    const daily = tier.get(lot.zone_id) === "DAILY_PANTRY";
    if (!inStorage(lot) && !(daily && profile.include_daily_pantry && item.category !== "water")) continue;
    const midSwap = swaps.get(lot.id) === "ON_LIST";
    if (!(opts.ignoreSwaps && midSwap) && !isUsable(lot, item, stock.today)) continue;
    if (replaced(lot, item)) continue;
    if (item.category === "water") {
      const l = packageLitres(item);
      if (l == null) unsized.set(item.id, item.name);
      else water += l * lot.qty_packages;
    } else if (isShelfStableFood(item)) {
      const k = packageKcal(item);
      if (!k) continue;
      if (k.estimated) estimated.set(item.id, item.name);
      kcal += k.kcal * lot.qty_packages;
      kcalByName.set(item.name, (kcalByName.get(item.name) ?? 0) + k.kcal * lot.qty_packages);
    }
  }
  const water_days = needs.water_l > 0 ? water / needs.water_l : 0;
  const food_days = needs.kcal > 0 ? kcal / needs.kcal : 0;
  const list = (m: Map<string, string>) => [...m].map(([id, name]) => ({ id, name }));
  return {
    target_days: profile.target_days,
    needs,
    water_l: water,
    water_needed_l: needs.water_l * profile.target_days,
    water_days,
    kcal,
    kcal_needed: needs.kcal * profile.target_days,
    food_days,
    days_ready: floor1(Math.min(water_days, food_days)),
    bottleneck: water_days <= food_days ? "WATER" : "FOOD",
    estimated_items: list(estimated),
    unsized_water: list(unsized),
    kcal_by_name: kcalByName,
  };
}

/** Whole days shown to people; never rounds up, so readiness is never overstated. */
export function wholeDays(days: number): number {
  return Math.floor(days + EPS);
}

const plural = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** e.g. "Ready for 6 of 14 days · Water is the bottleneck" (SPEC 3.0). */
export function readinessHeadline(r: Readiness): string {
  const d = Math.min(wholeDays(r.water_days), wholeDays(r.food_days));
  if (d >= r.target_days) return `Ready for ${plural(r.target_days)}`;
  const even = wholeDays(r.water_days) === wholeDays(r.food_days);
  return `Ready for ${d} of ${plural(r.target_days)}${even ? "" : ` · ${r.bottleneck === "WATER" ? "Water" : "Food"} is the bottleneck`}`;
}
