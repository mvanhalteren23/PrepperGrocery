import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ChangeTopic } from "@pantry/contracts";
import { HlcClock } from "@pantry/core";
import { SyncEngine } from "./engine";
import { MemoryStore } from "./memoryStore";
import { EngineRepository, offlineTransport } from "./repository";

async function makeRepo() {
  let ms = 1_766_080_000_000;
  const store = new MemoryStore();
  const engine = new SyncEngine({
    store,
    transport: offlineTransport(),
    clock: new HlcClock({ deviceId: "test", now: () => (ms += 1000) }),
    householdId: randomUUID(),
    userId: randomUUID(),
    newId: randomUUID,
    onChange: (t) => repo.notify(t),
  });
  const repo = new EngineRepository(engine, randomUUID);
  // A device normally gets its main list from the first pull; seed one for offline tests.
  await engine.create("grocery_lists", randomUUID(), { name: "Groceries", kind: "MAIN" });
  return { repo, engine };
}

describe("EngineRepository (in-memory, offline)", () => {
  it("creates zones and catalog items and reads them back sorted", async () => {
    const { repo } = await makeRepo();
    await repo.createZone({ name: "Pantry", tier: "DAILY_PANTRY", sort_order: 2 });
    const fridge = await repo.createZone({ name: "Fridge", tier: "DAILY_FRIDGE", sort_order: 1 });
    expect((await repo.listZones()).map((z) => z.name)).toEqual(["Fridge", "Pantry"]);
    await repo.updateZone(fridge.id, { name: "Main fridge" });
    expect((await repo.listZones())[0]!.name).toBe("Main fridge");
    await repo.deleteZone(fridge.id);
    expect((await repo.listZones()).map((z) => z.name)).toEqual(["Pantry"]);

    const beans = await repo.createCatalogItem({ name: "Black beans", barcode: "0123", package_unit: "count" });
    expect(await repo.findCatalogItemByBarcode("0123")).toMatchObject({ id: beans.id, name: "Black beans", category: "other" });
  });

  it("quantities only change through events, and consume splits FIFO across lots", async () => {
    const { repo } = await makeRepo();
    const pantry = await repo.createZone({ name: "Pantry", tier: "DAILY_PANTRY" });
    const basement = await repo.createZone({ name: "Basement", tier: "LONG_TERM" });
    const beans = await repo.createCatalogItem({ name: "Beans" });
    const later = await repo.createLot({ catalog_item_id: beans.id, zone_id: basement.id, date_value: "2028-01-01", date_type: "BEST_BEFORE", initial_qty: 4 });
    const sooner = await repo.createLot({ catalog_item_id: beans.id, zone_id: pantry.id, date_value: "2027-03-01", date_type: "BEST_BEFORE", initial_qty: 1 });
    expect(later.qty_packages).toBe(4);

    const res = await repo.consume(beans.id, 2);
    expect(res).toEqual({ takes: [{ lot_id: sooner.id, qty: 1 }, { lot_id: later.id, qty: 1 }], shortfall: 0 });
    const lots = await repo.listLots({ catalog_item_id: beans.id });
    expect(lots.map((l) => [l.id, l.qty_packages])).toEqual([[later.id, 3]]); // empty lot hidden by default
    expect(await repo.listLots({ catalog_item_id: beans.id, include_empty: true })).toHaveLength(2);

    await repo.recordEvent({ event_type: "SET", lot_id: later.id, set_qty: 10 });
    await repo.recordEvent({ event_type: "TRANSFER", lot_id: later.id, to_lot_id: sooner.id, delta_qty: 2 });
    const byId = Object.fromEntries((await repo.listLots({ include_empty: true })).map((l) => [l.id, l.qty_packages]));
    expect(byId).toEqual({ [later.id]: 8, [sooner.id]: 2 });

    expect(await repo.consume(beans.id, 50, { zone_id: pantry.id })).toEqual({ takes: [{ lot_id: sooner.id, qty: 2 }], shortfall: 48 });
  });

  it("refuses a lot whose date and date type disagree", async () => {
    const { repo } = await makeRepo();
    const z = await repo.createZone({ name: "Z", tier: "FREEZER" });
    const c = await repo.createCatalogItem({ name: "Peas" });
    await expect(repo.createLot({ catalog_item_id: c.id, zone_id: z.id, date_value: null, date_type: "EXPIRY" })).rejects.toThrow(/date_value/);
  });

  it("adding an item already on the list raises its quantity instead of duplicating (SPEC 2.4)", async () => {
    const { repo } = await makeRepo();
    const list = await repo.getMainList();
    const first = await repo.addGroceryItem({ list_id: list.id, name: "Milk", target_qty: 1 });
    expect(first.merged).toBe(false);
    const second = await repo.addGroceryItem({ list_id: list.id, name: "  milk ", target_qty: 3, reasons: ["LOW_STOCK"] });
    expect(second).toMatchObject({ merged: true, item: { id: first.item.id, target_qty: 3, reasons: ["LOW_STOCK", "MANUAL"] } });
    expect(await repo.listGroceryItems(list.id)).toHaveLength(1);

    await repo.updateGroceryItem(first.item.id, { is_checked: true });
    expect(await repo.listGroceryItems(list.id)).toHaveLength(0);
    expect(await repo.listGroceryItems(list.id, { include_checked: true })).toHaveLength(1);
    // A checked item doesn't absorb a new add.
    expect((await repo.addGroceryItem({ list_id: list.id, name: "Milk" })).merged).toBe(false);
  });

  it("no-op edits are not queued for sync", async () => {
    const { repo, engine } = await makeRepo();
    const z = await repo.createZone({ name: "Fridge", tier: "DAILY_FRIDGE" });
    const before = await engine.pendingCount();
    await repo.updateZone(z.id, { name: "Fridge" });
    expect(await engine.pendingCount()).toBe(before);
  });

  it("keeps a store's aisle order exactly as given", async () => {
    const { repo } = await makeRepo();
    const store = await repo.createStore({ name: "Save-On", store_type: "GROCERY" });
    await repo.setStoreAisles(store.id, ["Produce", "Dairy", "Bakery"]);
    await repo.setStoreAisles(store.id, ["Dairy", "Produce", "Frozen"]);
    expect((await repo.listStoreAisles(store.id)).map((a) => a.aisle)).toEqual(["Dairy", "Produce", "Frozen"]);
  });

  it("notifies subscribers by topic", async () => {
    const { repo } = await makeRepo();
    const seen: ChangeTopic[][] = [];
    const off = repo.subscribe((t) => seen.push([...t]));
    const z = await repo.createZone({ name: "Fridge", tier: "DAILY_FRIDGE" });
    const c = await repo.createCatalogItem({ name: "Milk" });
    await repo.createLot({ catalog_item_id: c.id, zone_id: z.id, date_value: null, date_type: "NONE", initial_qty: 1 });
    off();
    await repo.createZone({ name: "Ignored", tier: "FREEZER" });
    expect(seen).toEqual([["zones"], ["catalog"], ["lots"], ["lots"]]);
  });

  it("staples round-trip", async () => {
    const { repo } = await makeRepo();
    const c = await repo.createCatalogItem({ name: "Eggs" });
    const s = await repo.createStaple({ catalog_item_id: c.id, interval_days: 7, add_when_below_par: true });
    await repo.updateStaple(s.id, { interval_days: 14 });
    expect(await repo.listStaples()).toEqual([{ id: s.id, catalog_item_id: c.id, interval_days: 14, last_added_at: null, add_when_below_par: true }]);
    await repo.deleteStaple(s.id);
    expect(await repo.listStaples()).toEqual([]);
  });
});
