/**
 * What the app suggests buying for emergency food and water, and how it estimates
 * calories when an item has none (SPEC 3.4.2). Prices are rough Canadian shelf
 * prices used only to order gaps and split bundles; they are never shown as quotes.
 */
import type { CatalogItem, ItemCategory } from "@pantry/contracts";
import { normalizeItemName } from "@pantry/contracts";

export const WATER_PACKAGE = { name: "Drinking water (4 L jug)", litres: 4, est_cost_cents: 250 } as const;

export interface FoodSuggestion {
  slug: string;
  name: string;
  category: "canned" | "dry_goods";
  kcal: number;
  est_cost_cents: number;
  /** Share of the emergency calories to aim for, relative to the others. Low-calorie cans get less, or the plan is mostly tins. */
  weight: number;
}

/** Shelf-stable foods that need no cooking. Calories are typical label values. */
export const FOOD_SUGGESTIONS: readonly FoodSuggestion[] = [
  { slug: "beans", name: "Canned beans (540 mL)", category: "canned", kcal: 450, est_cost_cents: 180, weight: 1 },
  { slug: "stew", name: "Canned stew or chili (425 g)", category: "canned", kcal: 400, est_cost_cents: 400, weight: 1 },
  { slug: "peanut_butter", name: "Peanut butter (1 kg)", category: "dry_goods", kcal: 5900, est_cost_cents: 700, weight: 2 },
  { slug: "crackers", name: "Crackers (450 g box)", category: "dry_goods", kcal: 2000, est_cost_cents: 400, weight: 2 },
  { slug: "granola_bars", name: "Granola bars (box)", category: "dry_goods", kcal: 800, est_cost_cents: 400, weight: 1 },
  { slug: "trail_mix", name: "Nuts or trail mix (1 kg)", category: "dry_goods", kcal: 5000, est_cost_cents: 1400, weight: 2 },
  { slug: "fish", name: "Canned tuna or salmon (170 g)", category: "canned", kcal: 180, est_cost_cents: 250, weight: 0.3 },
  { slug: "fruit", name: "Canned fruit (398 mL)", category: "canned", kcal: 220, est_cost_cents: 250, weight: 0.3 },
];

/** Used when neither the item nor a suggestion says how many calories a package has. */
export const CATEGORY_KCAL: Partial<Record<ItemCategory, number>> = {
  canned: 300,
  dry_goods: 1500,
  beverage: 200,
  protein: 400,
  dairy: 500,
  produce: 200,
};

const byName = new Map(FOOD_SUGGESTIONS.map((f) => [normalizeItemName(f.name), f]));

export function foodSuggestionByName(name: string): FoodSuggestion | null {
  return byName.get(normalizeItemName(name)) ?? null;
}

type KcalItem = Pick<CatalogItem, "name" | "category" | "kcal_per_package">;

/** Calories in one package; `estimated` when nobody entered them. */
export function packageKcal(item: KcalItem): { kcal: number; estimated: boolean } | null {
  if (item.kcal_per_package != null) return { kcal: item.kcal_per_package, estimated: false };
  const guess = foodSuggestionByName(item.name)?.kcal ?? CATEGORY_KCAL[item.category as ItemCategory];
  return guess == null ? null : { kcal: guess, estimated: true };
}

/** Litres in one package, from its size or else its name ("24 x 500 mL", "4 L jug"). Null when unknown. */
export function packageLitres(item: Pick<CatalogItem, "name" | "package_size" | "package_unit">): number | null {
  if (item.package_unit === "ml" && item.package_size != null) return item.package_size / 1000;
  const n = item.name.replace(/(\d),(\d)/g, "$1.$2");
  const m = /(?:(\d+)\s*[x×]\s*)?(\d+(?:\.\d+)?)\s*(ml|millilit(?:re|er)s?|l|lit(?:re|er)s?)\b/i.exec(n);
  if (!m) return null;
  const size = Number(m[2]) / (m[3]!.toLowerCase().startsWith("m") ? 1000 : 1);
  const litres = Number(m[1] ?? 1) * size;
  return litres > 0 ? litres : null;
}
