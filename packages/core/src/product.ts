/** Turning an Open Food Facts record into our product details — SPEC 3.2. */
import type { ItemCategory, ProductInfo } from "@pantry/contracts";

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim().slice(0, max).trim();
  return s || null;
};
const number = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
};

const UNITS: Record<string, { unit: "g" | "ml"; per: number }> = {
  g: { unit: "g", per: 1 }, gr: { unit: "g", per: 1 }, kg: { unit: "g", per: 1000 }, mg: { unit: "g", per: 0.001 }, oz: { unit: "g", per: 28.35 }, lb: { unit: "g", per: 453.6 }, lbs: { unit: "g", per: 453.6 },
  ml: { unit: "ml", per: 1 }, cl: { unit: "ml", per: 10 }, dl: { unit: "ml", per: 100 }, l: { unit: "ml", per: 1000 }, "fl oz": { unit: "ml", per: 29.57 },
};

/** "540 mL", "6 x 355 ml", "1,5 L", "15 oz (425 g)" → total size. Metric wins when both are printed. */
export function parsePackageSize(s: string | null | undefined): { size: number; unit: "g" | "ml" } | null {
  if (!s) return null;
  const found = [...s.toLowerCase().matchAll(/(?:(\d+)\s*[x×*]\s*)?(\d+(?:[.,]\d+)?)\s*(fl\.? ?oz|kg|mg|gr?|lbs?|oz|ml|cl|dl|l)\b/g)].map((m) => {
    const u = UNITS[m[3]!.replace(/\./g, "").replace(/fl ?oz/, "fl oz")]!;
    return { size: Number(m[1] ?? 1) * Number(m[2]!.replace(",", ".")) * u.per, unit: u.unit, metric: !/oz|lb/.test(m[3]!) };
  });
  const best = found.find((f) => f.metric) ?? found[0];
  return best && best.size > 0 ? { size: Math.round(best.size * 10) / 10, unit: best.unit } : null;
}

// First match wins, so the storage-relevant answer comes first: canned peaches are "canned", not "produce".
const CATEGORY_TAGS: readonly [RegExp, ItemCategory][] = [
  [/^en:(spring-|mineral-|natural-mineral-|drinking-|table-)?waters?$/, "water"],
  [/canned|^en:tinned|preserved-(vegetables|fruits|legumes)/, "canned"],
  [/^en:(frozen-(vegetables|fruits)|fresh-(vegetables|fruits)|fruits|vegetables|salads)$/, "produce"],
  [/^en:(plant-based-milk|milk-substitute)/, "beverage"],
  [/^en:(milk-powders|powdered-milks)/, "dry_goods"],
  [/^en:(dairies|milks|cheeses|yogurts|butters|creams|fermented-milk-products)$/, "dairy"],
  [/^en:(meats|poultries|fishes|seafood|eggs|sausages|hams|tofu)/, "protein"],
  [/^en:(beverages|juices-and-nectars|sodas|coffees|teas|beers|wines)$/, "beverage"],
  [/^en:(cereals|pastas|rices|legumes|dried|breads|biscuits|crackers|snacks|nuts|spreads|nut-butters|flours|sugars|breakfast|condiments|sauces|soups|sweet|chocolates|groceries|baking|oils|fats|vegetable-oils|cooking|meals|bars|honeys)/, "dry_goods"],
];

export function categoryFromTags(tags: unknown): ItemCategory {
  const list = Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
  for (const [re, c] of CATEGORY_TAGS) if (list.some((t) => re.test(t))) return c;
  return "other";
}

/** Null when the record has no usable name: a nameless product is no better than typing it in. */
export function productFromOpenFoodFacts(barcode: string, p: Record<string, unknown>): ProductInfo | null {
  const name = text(p.product_name_en, 200) ?? text(p.product_name, 200);
  if (!name) return null;
  const amount = number(p.product_quantity);
  const unit = typeof p.product_quantity_unit === "string" ? UNITS[p.product_quantity_unit.toLowerCase()] : undefined;
  const size = amount && unit ? { size: Math.round(amount * unit.per * 10) / 10, unit: unit.unit } : parsePackageSize(text(p.quantity, 100));
  const per100 = number((p.nutriments as Record<string, unknown> | undefined)?.["energy-kcal_100g"]);
  // Pure fat is 900 kcal per 100 g, so anything above that is a data-entry mistake.
  const kcal = size && per100 && per100 <= 900 ? Math.round((per100 * size.size) / 100) : null;
  return {
    barcode,
    name,
    brand: text(typeof p.brands === "string" ? p.brands.split(",")[0] : null, 120),
    category: categoryFromTags(p.categories_tags),
    package_size: size?.size ?? null,
    package_unit: size?.unit ?? null,
    kcal_per_package: kcal,
  };
}
