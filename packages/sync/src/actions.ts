/**
 * Household actions that take several repository calls (SPEC 3.0). They only use
 * the PantryRepository interface, so they behave the same on the in-memory and the
 * real data layer, and they're tested here rather than in screens.
 */
import { normalizeItemName, type AddGroceryResult, type CatalogItem, type DateType, type EventSource, type GroceryItemView, type GroceryReason, type Lot, type NewCatalogItem, type NewGroceryItem, type PantryRepository, type StoreType, type Zone } from "@pantry/contracts";
import { defaultDateFor, dueStaples, findMatchingLot, findUsableStock, type StockMatch } from "@pantry/core";

const FRIDGE_CATEGORIES = new Set(["dairy", "produce", "protein"]);

/** Where new stock of an item goes by default: its own default zone, else fridge for fresh food, else pantry. */
export function defaultZoneFor(item: Pick<CatalogItem, "default_zone_id" | "category"> | null, zones: readonly Zone[]): Zone | null {
  if (item?.default_zone_id) {
    const z = zones.find((z) => z.id === item.default_zone_id);
    if (z) return z;
  }
  const tier = item && FRIDGE_CATEGORIES.has(item.category) ? "DAILY_FRIDGE" : "DAILY_PANTRY";
  return zones.find((z) => z.tier === tier) ?? zones.find((z) => z.tier === "DAILY_PANTRY" || z.tier === "DAILY_FRIDGE") ?? zones[0] ?? null;
}

export async function findCatalogItemByName(repo: PantryRepository, name: string): Promise<CatalogItem | null> {
  const key = normalizeItemName(name);
  return (await repo.listCatalogItems()).find((c) => normalizeItemName(c.name) === key) ?? null;
}

/** Find-or-create a lot of an item in a zone with a given date. */
export async function lotFor(repo: PantryRepository, target: { catalog_item_id: string; zone_id: string; date_value: string | null; date_type: DateType }): Promise<Lot> {
  const existing = findMatchingLot(await repo.listLots({ zone_id: target.zone_id, catalog_item_id: target.catalog_item_id, include_empty: true }), target);
  return existing ?? (await repo.createLot({ ...target }));
}

/** Move packages from a lot into another zone (TRANSFER), keeping the lot's date. */
export async function moveStock(repo: PantryRepository, from: Lot, to_zone_id: string, qty: number): Promise<Lot> {
  if (from.zone_id === to_zone_id) throw new Error("Stock is already in that zone.");
  const amount = Math.min(qty, from.qty_packages);
  if (!(amount > 0)) throw new Error("There is nothing to move.");
  const dest = await lotFor(repo, { catalog_item_id: from.catalog_item_id, zone_id: to_zone_id, date_value: from.date_value, date_type: from.date_type });
  await repo.recordEvent({ event_type: "TRANSFER", lot_id: from.id, to_lot_id: dest.id, delta_qty: amount });
  return dest;
}

export interface AddToListResult {
  item: GroceryItemView;
  /** True when the item was already on the list and its quantity was raised instead. */
  merged: boolean;
  /** Usable stock of the same item at home (for the duplicate-purchase banner). */
  stock: StockMatch[];
}

/** Add to the grocery list, linking to a known item by name, and report stock already at home (SPEC 3.0). */
export async function addToList(
  repo: PantryRepository,
  input: { name: string; target_qty?: number; unit?: string | null; store_type?: StoreType; aisle?: string | null; reasons?: GroceryReason[]; catalog_item_id?: string | null },
  today: string,
): Promise<AddToListResult> {
  const name = input.name.trim();
  if (!name) throw new Error("Enter an item name.");
  const list = await repo.getMainList();
  const { item: result, merged } = await addLinked(repo, { ...input, name, list_id: list.id });
  const [lots, zones, items] = await Promise.all([repo.listLots(), repo.listZones(), repo.listCatalogItems()]);
  const stock = findUsableStock({ query: { catalog_item_id: result.catalog_item_id, name }, lots, zones, items, today });
  return { item: result, merged, stock };
}

/** Add a row linked to the catalog item of the same name, if there is one. */
export async function addLinked(repo: PantryRepository, input: NewGroceryItem): Promise<AddGroceryResult> {
  const { name, list_id } = input;
  const catalogId = input.catalog_item_id ?? (await findCatalogItemByName(repo, name))?.id ?? null;
  // A row already on the list with the same name but no catalog link is the same item:
  // add by name so it merges, then link it.
  const key = normalizeItemName(name);
  const unlinkedTwin = catalogId
    ? (await repo.listGroceryItems(list_id)).find((g) => !g.catalog_item_id && normalizeItemName(g.name) === key)
    : undefined;
  const { item, merged } = await repo.addGroceryItem({ ...input, catalog_item_id: unlinkedTwin ? null : catalogId });
  if (unlinkedTwin && catalogId && !item.catalog_item_id) {
    await repo.updateGroceryItem(item.id, { catalog_item_id: catalogId });
    return { item: { ...item, catalog_item_id: catalogId }, merged };
  }
  return { item, merged };
}

export interface CheckInOptions {
  zone_id: string;
  qty: number;
  date_value: string | null;
  date_type: DateType;
  /** Category for an item that isn't in the catalog yet. */
  category?: string;
  /** Other details for an item that isn't in the catalog yet. */
  newItem?: Pick<NewCatalogItem, "package_size" | "package_unit">;
  /** Stock this item instead of the one the list row names. */
  catalog_item_id?: string | null;
  source?: EventSource;
}

/** Put a bought grocery item into inventory (SPEC 3.0 one-tap check-in): an ADD event, never a direct quantity write. */
export async function checkIn(repo: PantryRepository, groceryItem: GroceryItemView, opts: CheckInOptions): Promise<Lot> {
  if (!(opts.qty > 0)) throw new Error("Quantity must be more than zero.");
  const linked = opts.catalog_item_id ?? groceryItem.catalog_item_id;
  let catalog = linked ? ((await repo.listCatalogItems()).find((c) => c.id === linked) ?? null) : null;
  catalog ??= await findCatalogItemByName(repo, groceryItem.name);
  catalog ??= await repo.createCatalogItem({ name: groceryItem.name, category: opts.category ?? "other", default_zone_id: opts.zone_id, ...opts.newItem });
  if (groceryItem.catalog_item_id !== catalog.id) await repo.updateGroceryItem(groceryItem.id, { catalog_item_id: catalog.id });
  if (!catalog.default_zone_id) await repo.updateCatalogItem(catalog.id, { default_zone_id: opts.zone_id });
  const lot = await lotFor(repo, { catalog_item_id: catalog.id, zone_id: opts.zone_id, date_value: opts.date_value, date_type: opts.date_type });
  await repo.recordEvent({ event_type: "ADD", lot_id: lot.id, delta_qty: opts.qty, source: opts.source ?? "MANUAL" });
  return lot;
}

/** Defaults for the check-in prompt: zone, quantity and an estimated date (SPEC 3.0, 3.3.1). */
export async function checkInDefaults(repo: PantryRepository, groceryItem: GroceryItemView, today: string) {
  const [items, zones] = await Promise.all([repo.listCatalogItems(), repo.listZones()]);
  const catalog =
    (groceryItem.catalog_item_id && items.find((c) => c.id === groceryItem.catalog_item_id)) ||
    items.find((c) => normalizeItemName(c.name) === normalizeItemName(groceryItem.name)) ||
    null;
  const zone = defaultZoneFor(catalog, zones);
  const date = defaultDateFor(catalog ?? { category: null }, today);
  return { catalog, zone, zones, qty: groceryItem.target_qty, ...date };
}

/** Add any staples that are due (SPEC 3.0 recurring staples). Returns how many were added. */
export async function addDueStaples(repo: PantryRepository, today: string, nowIso: string): Promise<number> {
  const [staples, items, lots, list] = await Promise.all([repo.listStaples(), repo.listCatalogItems(), repo.listLots(), repo.getMainList()]);
  if (staples.length === 0) return 0;
  const onList = new Set((await repo.listGroceryItems(list.id)).map((g) => g.catalog_item_id).filter((x): x is string => !!x));
  const stock = new Map<string, number>();
  for (const l of lots) stock.set(l.catalog_item_id, (stock.get(l.catalog_item_id) ?? 0) + l.qty_packages);
  const due = dueStaples({ staples, today, stock, par: new Map(items.map((i) => [i.id, i.par_level_packages])), onList });
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const d of due) {
    const item = byId.get(d.catalog_item_id);
    if (!item) continue;
    await repo.addGroceryItem({ list_id: list.id, name: item.name, catalog_item_id: item.id, reasons: d.why === "BELOW_PAR" ? ["STAPLE", "LOW_STOCK"] : ["STAPLE"] });
    await repo.updateStaple(d.staple_id, { last_added_at: nowIso });
  }
  return due.length;
}
