/** Stocking what was scanned or read from a receipt (SPEC 3.2). */
import { normalizeItemName, type CatalogItem, type DateType, type EventSource, type GroceryItemView, type HouseholdRepository, type ItemCategory, type Lot, type NewCatalogItem, type ProductInfo, type ReceiptItem } from "@pantry/contracts";
import { defaultDateFor, isSnoozed, isStoreCode, matchNames, type NameMatch } from "@pantry/core";
import { defaultZoneFor, findCatalogItemByName, lotFor } from "./actions";
import { runEmergencyPlan, stockPurchase, tickPurchase } from "./emergencyActions";

/** Rows still to be bought, on either list. */
async function openRows(repo: HouseholdRepository, today: string): Promise<GroceryItemView[]> {
  const [main, build] = await Promise.all([repo.getMainList(), repo.getBuildList()]);
  const rows = await Promise.all([repo.listGroceryItems(main.id), build ? repo.listGroceryItems(build.id) : []]);
  return rows.flat().filter((r) => !isSnoozed(r, today));
}

/** The list row a product satisfies: same catalog item, or the same name. */
export async function findListRow(repo: HouseholdRepository, item: { id?: string | null; name: string }, today: string): Promise<GroceryItemView | null> {
  const rows = await openRows(repo, today);
  const name = normalizeItemName(item.name);
  return rows.find((r) => (item.id && r.catalog_item_id === item.id) || normalizeItemName(r.name) === name) ?? null;
}

/** Details from a lookup, in the shape a catalog item stores them. */
function catalogFields(p: Pick<ProductInfo, "brand" | "category" | "package_size" | "package_unit" | "kcal_per_package">): Partial<NewCatalogItem> {
  return { brand: p.brand, category: p.category, package_size: p.package_size, package_unit: p.package_unit ?? "count", kcal_per_package: p.kcal_per_package };
}

/**
 * Remember what a barcode is. An item the household already has under that name gets the
 * barcode and any details it's missing; otherwise a new item is made. Codes printed by a
 * store carry a price or weight, so they're never remembered.
 */
export async function rememberProduct(repo: HouseholdRepository, barcode: string, p: Omit<ProductInfo, "barcode">, existing?: CatalogItem | null): Promise<CatalogItem> {
  const code = isStoreCode(barcode) ? null : barcode;
  const known = existing ?? (await findCatalogItemByName(repo, p.name));
  if (!known || (known.barcode && known.barcode !== code && !existing)) return repo.createCatalogItem({ name: p.name, barcode: code, ...catalogFields(p) });
  const patch: Partial<CatalogItem> = {};
  if (code && !known.barcode) patch.barcode = code;
  if (known.brand == null && p.brand) patch.brand = p.brand;
  if (known.category === "other" && p.category !== "other") patch.category = p.category;
  if (known.package_size == null && p.package_size) Object.assign(patch, { package_size: p.package_size, package_unit: p.package_unit });
  // Calories go with a package size, so don't mix them with a size the household entered.
  if (known.kcal_per_package == null && known.package_size == null && p.kcal_per_package != null) patch.kcal_per_package = p.kcal_per_package;
  if (Object.keys(patch).length) await repo.updateCatalogItem(known.id, patch);
  return { ...known, ...patch };
}

export interface StockOptions {
  zone_id: string;
  qty: number;
  date_value: string | null;
  date_type: DateType;
  source: EventSource;
}

/** Add stock of a known item, ticking it off the list if it was on there. */
export async function stockItem(repo: HouseholdRepository, item: CatalogItem, opts: StockOptions, today: string): Promise<{ lot: Lot; row: GroceryItemView | null; oldLots: Lot[] }> {
  const done = await stockWithoutPlan(repo, item, opts, today, await findListRow(repo, item, today));
  await runEmergencyPlan(repo, today);
  return done;
}

async function stockWithoutPlan(repo: HouseholdRepository, item: CatalogItem, opts: StockOptions, today: string, row: GroceryItemView | null) {
  if (!(opts.qty > 0)) throw new Error("Quantity must be more than zero.");
  if (row) {
    await repo.updateGroceryItem(row.id, { is_checked: true });
    const { lot, oldLots } = await stockPurchase(repo, row, { ...opts, catalog_item_id: item.id }, today);
    return { lot, row, oldLots };
  }
  if (!item.default_zone_id) await repo.updateCatalogItem(item.id, { default_zone_id: opts.zone_id });
  const lot = await lotFor(repo, { catalog_item_id: item.id, zone_id: opts.zone_id, date_value: opts.date_value, date_type: opts.date_type });
  await repo.recordEvent({ event_type: "ADD", lot_id: lot.id, delta_qty: opts.qty, source: opts.source });
  return { lot, row: null, oldLots: [] as Lot[] };
}

// ------------------------------------------------------------------ receipts

export interface ReceiptLine {
  key: string;
  raw_text: string;
  name: string;
  brand: string | null;
  category: ItemCategory;
  qty: number;
  package_size: number | null;
  package_unit: "g" | "ml" | "count" | null;
  /** Low-confidence reads start unticked so a person looks at them. */
  include: boolean;
  zone_id: string | null;
  catalog_item_id: string | null;
  /** The list row this line buys. `sure` is false when it's only a suggestion. */
  match: NameMatch | null;
}

/** Below this the model is guessing. */
export const RECEIPT_CONFIDENCE = 0.55;

/** Turn what the receipt says into rows to review: known items, list matches and zones filled in. */
export async function prepareReceipt(repo: HouseholdRepository, items: readonly ReceiptItem[], today: string): Promise<ReceiptLine[]> {
  const [catalog, zones, rows] = await Promise.all([repo.listCatalogItems(), repo.listZones(), openRows(repo, today)]);
  const known = matchNames(items, catalog);
  const listed = matchNames(items, rows);
  return items.map((i, n) => {
    const item = known[n]?.sure ? catalog.find((c) => c.id === known[n]!.id)! : null;
    return {
      key: String(n),
      raw_text: i.raw_text,
      name: item?.name ?? i.name,
      brand: i.brand,
      category: i.category,
      qty: i.quantity,
      package_size: i.package_size,
      package_unit: i.package_unit,
      include: i.confidence >= RECEIPT_CONFIDENCE,
      zone_id: defaultZoneFor(item ?? { default_zone_id: null, category: i.category }, zones)?.id ?? null,
      catalog_item_id: item?.id ?? null,
      match: listed[n]!,
    };
  });
}

/** Put a reviewed receipt away and tick its items off the list. Returns what happened. */
export async function applyReceipt(repo: HouseholdRepository, lines: readonly ReceiptLine[], today: string): Promise<{ stocked: number; ticked: number }> {
  let stocked = 0;
  let ticked = 0;
  const chosen = lines.filter((l) => l.include && l.name.trim() && l.qty > 0);
  if (chosen.some((l) => !l.zone_id)) throw new Error("Choose where each item goes.");
  for (const l of chosen) {
    const row = l.match?.sure ? ((await openRows(repo, today)).find((r) => r.id === l.match!.id) ?? null) : null;
    if (row) {
      ticked++;
      await repo.updateGroceryItem(row.id, { is_checked: true });
      // A flashlight goes on the emergency checklist, not into stock.
      if (await tickPurchase(repo, row, today)) continue;
    }
    const catalog = await repo.listCatalogItems();
    const item =
      catalog.find((c) => c.id === (row?.catalog_item_id ?? l.catalog_item_id)) ??
      (await findCatalogItemByName(repo, row?.name ?? l.name)) ??
      (await repo.createCatalogItem({ name: (row?.name ?? l.name).trim(), brand: l.brand, category: l.category, default_zone_id: l.zone_id, package_size: l.package_size, package_unit: l.package_unit ?? "count" }));
    await stockWithoutPlan(repo, item, { zone_id: l.zone_id!, qty: l.qty, ...defaultDateFor(item, today), source: "RECEIPT" }, today, row);
    stocked++;
  }
  await runEmergencyPlan(repo, today);
  return { stocked, ticked };
}
