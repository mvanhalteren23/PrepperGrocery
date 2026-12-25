import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dueStaples, findUsableStock, useFirstList } from "@pantry/core";
import { createMemoryRepository, seedDevHousehold } from "./devSeed";

const TODAY = "2026-12-23";

describe("development seed (#10)", () => {
  it("produces a household that exercises every screen", async () => {
    const repo = await createMemoryRepository(randomUUID);
    await seedDevHousehold(repo, TODAY);
    const [zones, items, lots, list] = await Promise.all([repo.listZones(), repo.listCatalogItems(), repo.listLots(), repo.getMainList()]);
    expect(zones.map((z) => z.tier)).toEqual(["DAILY_FRIDGE", "DAILY_PANTRY", "FREEZER", "LONG_TERM", "EMERGENCY_KIT"]);

    // Use First shows the near-dated fridge items and the past-best-before spinach.
    const useFirst = useFirstList({ lots, zones, items, today: TODAY });
    expect(useFirst.map((e) => [e.item_name, e.status])).toEqual([
      ["Spinach", "PAST_BEST_BEFORE"],
      ["Milk", "DUE_SOON"],
      ["Greek yogurt", "DUE_SOON"],
      ["Rice", "DUE_SOON"],
    ]);

    // Adding beans would trigger the duplicate banner with stock to move from the basement.
    const beans = findUsableStock({ query: { name: "Black beans" }, lots, zones, items, today: TODAY });
    expect(beans.filter((m) => m.can_move_to_daily).map((m) => m.zone_name)).toEqual(["Basement shelf"]);

    // Both staples are due: milk is at par, eggs have never been added.
    const stock = new Map<string, number>();
    for (const l of lots) stock.set(l.catalog_item_id, (stock.get(l.catalog_item_id) ?? 0) + l.qty_packages);
    const due = dueStaples({
      staples: await repo.listStaples(),
      today: TODAY,
      stock,
      par: new Map(items.map((i) => [i.id, i.par_level_packages])),
      onList: new Set(),
    });
    expect(due.map((d) => d.why).sort()).toEqual(["BELOW_PAR", "INTERVAL"]);

    const groceries = await repo.listGroceryItems(list.id);
    expect(groceries.map((g) => g.name).sort()).toEqual(["Bananas", "Bread", "Cheddar", "Chili powder", "Ground beef", "Tomato paste"]);
    expect((await repo.getEmergencyProfile()).onboarded_on).toBeNull(); // emergency setup is still to do
  });
});
