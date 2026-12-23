import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addDueStaples, addToList, checkIn, checkInDefaults, defaultZoneFor, moveStock } from "./actions";
import { createMemoryRepository, seedDevHousehold } from "./devSeed";

const TODAY = "2026-12-23";

async function seeded() {
  const repo = await createMemoryRepository(randomUUID);
  await seedDevHousehold(repo, TODAY);
  const zones = await repo.listZones();
  const z = (name: string) => zones.find((x) => x.name === name)!;
  return { repo, zones, z };
}

describe("household actions", () => {
  it("adding something already at home reports where it is (duplicate banner)", async () => {
    const { repo } = await seeded();
    const res = await addToList(repo, { name: "black BEANS" }, TODAY);
    expect(res.merged).toBe(false);
    expect(res.item.catalog_item_id).not.toBeNull(); // linked to the known item by name
    expect(res.stock.map((s) => [s.zone_name, s.qty_packages, s.can_move_to_daily])).toEqual([
      ["Basement shelf", 2, true],
      ["Kitchen pantry", 1, false],
    ]);
  });

  it("adding an item twice raises the quantity instead of duplicating", async () => {
    const { repo } = await seeded();
    const again = await addToList(repo, { name: "bananas", target_qty: 3 }, TODAY);
    expect(again.merged).toBe(true);
    expect(again.item.target_qty).toBe(3);
  });

  it("moving stock to daily use transfers into a matching lot and keeps the date", async () => {
    const { repo, z } = await seeded();
    const basementBeans = (await repo.listLots({ zone_id: z("Basement shelf").id }))[0]!;
    const dest = await moveStock(repo, basementBeans, z("Kitchen pantry").id, 1);
    expect(dest.date_value).toBe(basementBeans.date_value);
    const after = await repo.listLots({ include_empty: true });
    expect(after.find((l) => l.id === basementBeans.id)!.qty_packages).toBe(1);
    expect(after.find((l) => l.id === dest.id)!.qty_packages).toBe(1);
    // Moving the same dated stock again lands in the same lot, not a new one.
    expect((await moveStock(repo, { ...basementBeans, qty_packages: 1 }, z("Kitchen pantry").id, 5)).id).toBe(dest.id);
    expect((await repo.listLots({ include_empty: true })).find((l) => l.id === dest.id)!.qty_packages).toBe(2);
    await expect(moveStock(repo, basementBeans, z("Basement shelf").id, 1)).rejects.toThrow(/already/);
  });

  it("check-in of a new item creates it in the catalog, links the list row and adds stock with an ADD event", async () => {
    const { repo, z } = await seeded();
    const { item } = await addToList(repo, { name: "Cottage cheese" }, TODAY);
    const defaults = await checkInDefaults(repo, item, TODAY);
    expect(defaults.catalog).toBeNull();
    const lot = await checkIn(repo, item, { zone_id: z("Fridge").id, qty: 2, date_value: "2026-12-30", date_type: "BEST_BEFORE", category: "dairy" });
    expect(lot.qty_packages).toBe(0); // returned before the event; read back below
    const stocked = (await repo.listLots({ catalog_item_id: lot.catalog_item_id }))[0]!;
    expect(stocked).toMatchObject({ zone_id: z("Fridge").id, qty_packages: 2, date_value: "2026-12-30", date_type: "BEST_BEFORE" });
    const linked = (await repo.listGroceryItems((await repo.getMainList()).id, { include_checked: true })).find((g) => g.id === item.id)!;
    expect(linked.catalog_item_id).toBe(lot.catalog_item_id);
    const catalog = (await repo.listCatalogItems()).find((c) => c.id === lot.catalog_item_id)!;
    expect(catalog).toMatchObject({ name: "Cottage cheese", category: "dairy", default_zone_id: z("Fridge").id });
  });

  it("check-in defaults use the item's zone and shelf life", async () => {
    const { repo, z } = await seeded();
    const { item } = await addToList(repo, { name: "Greek yogurt", target_qty: 2 }, TODAY);
    const d = await checkInDefaults(repo, item, TODAY);
    expect(d).toMatchObject({ qty: 2, date_value: "2026-12-30", date_type: "BEST_BEFORE" });
    expect(d.zone?.id).toBe(z("Fridge").id);
    // Checking in the same dated stock again tops up the same lot.
    const a = await checkIn(repo, item, { zone_id: d.zone!.id, qty: 1, date_value: d.date_value, date_type: d.date_type });
    const b = await checkIn(repo, item, { zone_id: d.zone!.id, qty: 1, date_value: d.date_value, date_type: d.date_type });
    expect(a.id).toBe(b.id);
  });

  it("refuses a zero-quantity check-in", async () => {
    const { repo, z } = await seeded();
    const { item } = await addToList(repo, { name: "Bread" }, TODAY);
    await expect(checkIn(repo, item, { zone_id: z("Kitchen pantry").id, qty: 0, date_value: null, date_type: "NONE" })).rejects.toThrow(/more than zero/);
  });

  it("adds due staples once, with the right reasons, and not again the same day", async () => {
    const { repo } = await seeded();
    expect(await addDueStaples(repo, TODAY, `${TODAY}T16:00:00Z`)).toBe(2);
    const list = await repo.listGroceryItems((await repo.getMainList()).id);
    expect(list.find((g) => g.name === "Milk")!.reasons).toEqual(["LOW_STOCK", "STAPLE"]);
    expect(list.find((g) => g.name === "Eggs")!.reasons).toEqual(["STAPLE"]);
    expect(await addDueStaples(repo, TODAY, `${TODAY}T17:00:00Z`)).toBe(0);
  });

  it("picks a sensible default zone", () => {
    const zones = [
      { id: "p", name: "Pantry", tier: "DAILY_PANTRY" as const, sort_order: 0 },
      { id: "f", name: "Fridge", tier: "DAILY_FRIDGE" as const, sort_order: 1 },
    ];
    expect(defaultZoneFor({ default_zone_id: null, category: "dairy" }, zones)?.id).toBe("f");
    expect(defaultZoneFor({ default_zone_id: null, category: "canned" }, zones)?.id).toBe("p");
    expect(defaultZoneFor({ default_zone_id: "p", category: "dairy" }, zones)?.id).toBe("p");
    expect(defaultZoneFor(null, [])).toBeNull();
  });
});
