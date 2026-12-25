/**
 * Sample household for development mode (issue #10): a few zones, items with dates
 * relative to today, a grocery list and a store with aisles — enough to see every
 * screen in a realistic state without signing in.
 */
import type { PantryRepository } from "@pantry/contracts";
import { HlcClock, addDays, assistantNote } from "@pantry/core";
import { SyncEngine } from "./engine";
import { MemoryStore } from "./memoryStore";
import { EngineRepository, offlineTransport } from "./repository";

export const DEV_HOUSEHOLD_ID = "00000000-0000-4000-8000-00000000d0e0";
export const DEV_USER_ID = "00000000-0000-4000-8000-00000000d0e1";

/** An offline, in-memory repository with no data yet (the main list exists, as after a first pull). */
export async function createMemoryRepository(newId: () => string): Promise<EngineRepository> {
  let ms = Date.now();
  const engine: SyncEngine = new SyncEngine({
    store: new MemoryStore(),
    transport: offlineTransport(),
    clock: new HlcClock({ deviceId: "dev", now: () => Math.max(Date.now(), ++ms) }),
    householdId: DEV_HOUSEHOLD_ID,
    userId: DEV_USER_ID,
    newId,
    onChange: (t) => repo.notify(t),
  });
  const repo = new EngineRepository(engine, newId);
  await engine.create("grocery_lists", newId(), { name: "Groceries", kind: "MAIN" });
  await engine.create("emergency_profiles", DEV_HOUSEHOLD_ID, { region_code: "CA-BC", target_days: 7 });
  return repo;
}

/** Fill a repository with the sample household. `today` is YYYY-MM-DD. */
export async function seedDevHousehold(repo: PantryRepository, today: string): Promise<void> {
  const fridge = await repo.createZone({ name: "Fridge", tier: "DAILY_FRIDGE", sort_order: 0 });
  const pantry = await repo.createZone({ name: "Kitchen pantry", tier: "DAILY_PANTRY", sort_order: 1 });
  const freezer = await repo.createZone({ name: "Freezer", tier: "FREEZER", sort_order: 2 });
  const basement = await repo.createZone({ name: "Basement shelf", tier: "LONG_TERM", sort_order: 3 });
  const bin = await repo.createZone({ name: "Emergency bin", tier: "EMERGENCY_KIT", sort_order: 4 });

  const item = (name: string, category: string, extra: Record<string, unknown> = {}) =>
    repo.createCatalogItem({ name, category, package_unit: "count", default_zone_id: null, ...extra });
  const yogurt = await item("Greek yogurt", "dairy", { default_zone_id: fridge.id });
  const milk = await item("Milk", "dairy", { default_zone_id: fridge.id, par_level_packages: 1 });
  const spinach = await item("Spinach", "produce", { default_zone_id: fridge.id });
  const beans = await item("Black beans", "canned", { default_zone_id: pantry.id });
  const rice = await item("Rice", "dry_goods", { default_zone_id: pantry.id });
  const peas = await item("Frozen peas", "produce", { default_zone_id: freezer.id, shelf_life_days_default: 240 });
  const eggs = await item("Eggs", "protein", { default_zone_id: fridge.id, shelf_life_days_default: 28 });
  const chickpeas = await item("Chickpeas", "canned", { default_zone_id: bin.id });
  const jugs = await item("Water jugs (4 L)", "water", { default_zone_id: bin.id, package_size: 4000, package_unit: "ml" });
  await item("Bananas", "produce");
  await item("Bread", "dry_goods", { shelf_life_days_default: 6 });

  const lot = (catalog_item_id: string, zone_id: string, days: number | null, qty: number) =>
    repo.createLot({
      catalog_item_id,
      zone_id,
      date_value: days == null ? null : addDays(today, days),
      date_type: days == null ? "NONE" : "BEST_BEFORE",
      initial_qty: qty,
    });
  await lot(yogurt.id, fridge.id, 2, 4);
  await lot(milk.id, fridge.id, 1, 1);
  await lot(spinach.id, fridge.id, -1, 1);
  await lot(eggs.id, fridge.id, 12, 1);
  await lot(beans.id, pantry.id, 300, 1);
  await lot(beans.id, basement.id, 120, 2);
  await lot(rice.id, pantry.id, 9, 1);
  await lot(peas.id, freezer.id, 120, 2);
  // Emergency stock: some water, and cans close enough to their date to be rotated.
  await lot(jugs.id, bin.id, 300, 6);
  await lot(chickpeas.id, bin.id, 40, 4);

  await repo.createStaple({ catalog_item_id: milk.id, interval_days: null, add_when_below_par: true });
  await repo.createStaple({ catalog_item_id: eggs.id, interval_days: 7, add_when_below_par: false });

  const store = await repo.createStore({ name: "My grocery store", store_type: "GROCERY" });
  await repo.setStoreAisles(store.id, ["Produce", "Bakery", "Dairy", "Meat", "Pantry", "Frozen"]);

  const list = await repo.getMainList();
  await repo.addGroceryItem({ list_id: list.id, name: "Bananas", aisle: "Produce" });
  await repo.addGroceryItem({ list_id: list.id, name: "Bread", aisle: "Bakery" });
  await repo.addGroceryItem({ list_id: list.id, name: "Cheddar", aisle: "Dairy" });

  // What Claude would add through a connection (SPEC 3.5).
  const fromClaude = { list_id: list.id, reasons: ["API" as const], batch_id: "00000000-0000-4000-8000-00000000d0e2", source_note: assistantNote("Claude", "Chili on Saturday") };
  for (const name of ["Chili powder", "Kidney beans", "Ground beef"]) await repo.addGroceryItem({ ...fromClaude, name });
}
