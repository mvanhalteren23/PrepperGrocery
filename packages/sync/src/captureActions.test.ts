import { randomUUID } from "node:crypto";
import type { ProductInfo, ReceiptItem } from "@pantry/contracts";
import { WATER_PACKAGE, addDays } from "@pantry/core";
import { describe, expect, it } from "vitest";
import { applyReceipt, prepareReceipt, rememberProduct, stockItem } from "./captureActions";
import { createMemoryRepository, seedDevHousehold } from "./devSeed";
import { loadEmergency, saveEmergencyProfile } from "./emergencyActions";

const TODAY = "2026-12-23";
const CODE = "0036000291452";
const product = (p: Partial<ProductInfo> = {}): Omit<ProductInfo, "barcode"> => ({ name: "Lentils", brand: "Unico", category: "canned", package_size: 540, package_unit: "ml", kcal_per_package: 480, ...p });

async function home() {
  const repo = await createMemoryRepository(randomUUID);
  await seedDevHousehold(repo, TODAY);
  const zones = await repo.listZones();
  const zone = (n: string) => zones.find((z) => z.name === n)!.id;
  const items = async () => repo.listCatalogItems();
  const qty = async (name: string) => {
    const id = (await items()).find((i) => i.name === name)?.id;
    return id ? (await repo.listLots({ catalog_item_id: id })).reduce((n, l) => n + l.qty_packages, 0) : 0;
  };
  const row = async (name: string) => (await repo.listGroceryItems((await repo.getMainList()).id, { include_checked: true })).find((r) => r.name === name);
  return { repo, zone, items, qty, row };
}

describe("scanning (SPEC 3.2)", () => {
  it("a new product is created with its details and found by barcode next time", async () => {
    const h = await home();
    const made = await rememberProduct(h.repo, CODE, product());
    expect(await h.repo.findCatalogItemByBarcode(CODE)).toMatchObject({ id: made.id, name: "Lentils", brand: "Unico", kcal_per_package: 480, package_size: 540, package_unit: "ml" });
    expect((await rememberProduct(h.repo, CODE, product())).id).toBe(made.id);
  });
  it("an item we already have gets the barcode and only the details it's missing", async () => {
    const h = await home();
    const before = (await h.items()).length;
    const beans = await rememberProduct(h.repo, CODE, product({ name: "black beans" }));
    expect(beans).toMatchObject({ name: "Black beans", barcode: CODE, brand: "Unico", kcal_per_package: 480 });
    expect((await h.items()).length).toBe(before);
    const jugs = (await h.items()).find((i) => i.name === "Water jugs (4 L)")!;
    expect(await rememberProduct(h.repo, "4006381333931", product({ name: "Spring water" }), jugs)).toMatchObject({ id: jugs.id, barcode: "4006381333931", package_size: 4000, category: "water", kcal_per_package: null });
    // Same name, different product: a second barcode makes its own item.
    expect((await rememberProduct(h.repo, "73513537", product({ name: "Black beans", brand: "Other" }))).id).not.toBe(beans.id);
  });
  it("a store's price label isn't remembered", async () => {
    const h = await home();
    expect((await rememberProduct(h.repo, "0201234005990", product({ name: "Deli ham", category: "protein" }))).barcode).toBeNull();
  });
  it("stocking adds an event and ticks the item off the list", async () => {
    const h = await home();
    const bread = (await h.items()).find((i) => i.name === "Bread")!;
    const r = await stockItem(h.repo, bread, { zone_id: h.zone("Kitchen pantry"), qty: 2, date_value: addDays(TODAY, 6), date_type: "BEST_BEFORE", source: "BARCODE" }, TODAY);
    expect(r.row?.name).toBe("Bread");
    expect(await h.row("Bread")).toMatchObject({ is_checked: true, catalog_item_id: bread.id });
    expect(await h.qty("Bread")).toBe(2);
    const again = await stockItem(h.repo, bread, { zone_id: h.zone("Kitchen pantry"), qty: 1, date_value: addDays(TODAY, 6), date_type: "BEST_BEFORE", source: "BARCODE" }, TODAY);
    expect([again.row, again.lot.id === r.lot.id, await h.qty("Bread")]).toEqual([null, true, 3]);
  });
});

describe("receipts (SPEC 3.2)", () => {
  const line = (name: string, p: Partial<ReceiptItem> = {}): ReceiptItem => ({ raw_text: name.toUpperCase(), name, brand: null, category: "dry_goods", quantity: 1, package_size: null, package_unit: null, confidence: 0.9, ...p });

  it("fills in known items, zones and list matches for review", async () => {
    const h = await home();
    const r = await prepareReceipt(h.repo, [line("Organic bananas", { category: "produce", quantity: 2 }), line("Cheddar cheese", { category: "dairy" }), line("Black beans", { category: "canned" }), line("Mystery", { confidence: 0.3 })], TODAY);
    expect(r[0]).toMatchObject({ name: "Bananas", qty: 2, include: true, zone_id: h.zone("Fridge"), match: { name: "Bananas", sure: true } });
    expect(r[1]).toMatchObject({ zone_id: h.zone("Fridge"), match: { name: "Cheddar", sure: false } });
    expect(r[2]).toMatchObject({ name: "Black beans", match: null });
    expect(r[2]!.catalog_item_id).not.toBeNull();
    expect(r[3]).toMatchObject({ include: false });
  });
  it("stocks the chosen lines and ticks matching list items", async () => {
    const h = await home();
    const lines = await prepareReceipt(h.repo, [line("Bananas", { category: "produce", quantity: 6 }), line("Cheddar cheese", { category: "dairy" }), line("Lentils", { category: "canned", quantity: 3, package_size: 540, package_unit: "ml" }), line("Mystery", { confidence: 0.2 })], TODAY);
    const beansBefore = await h.qty("Black beans");
    expect(await applyReceipt(h.repo, lines, TODAY)).toEqual({ stocked: 3, ticked: 1 });
    expect(await h.row("Bananas")).toMatchObject({ is_checked: true });
    expect(await h.row("Cheddar")).toMatchObject({ is_checked: false }); // only suggested, so left alone
    expect([await h.qty("Bananas"), await h.qty("Lentils"), await h.qty("Mystery"), await h.qty("Black beans")]).toEqual([6, 3, 0, beansBefore]);
    expect((await h.items()).find((i) => i.name === "Lentils")).toMatchObject({ package_size: 540, package_unit: "ml", category: "canned" });
  });
  it("an accepted suggestion ticks the row and keeps the list's name", async () => {
    const h = await home();
    const [l] = await prepareReceipt(h.repo, [line("Cheddar cheese", { category: "dairy" })], TODAY);
    expect(await applyReceipt(h.repo, [{ ...l!, match: { ...l!.match!, sure: true } }], TODAY)).toEqual({ stocked: 1, ticked: 1 });
    expect(await h.row("Cheddar")).toMatchObject({ is_checked: true });
    expect(await h.qty("Cheddar")).toBe(1);
    expect((await h.items()).some((i) => i.name === "Cheddar cheese")).toBe(false);
  });
  it("emergency items on a receipt update the kit", async () => {
    const h = await home();
    await saveEmergencyProfile(h.repo, { adults: 2, children: 1, pet_weights_kg: [20] }, TODAY);
    const lines = await prepareReceipt(h.repo, [line(WATER_PACKAGE.name, { category: "water", quantity: 4 }), line("Manual can opener", { category: "tools" })], TODAY);
    expect(await applyReceipt(h.repo, lines.map((l) => ({ ...l, zone_id: h.zone("Emergency bin") })), TODAY)).toEqual({ stocked: 1, ticked: 2 });
    const s = await loadEmergency(h.repo, TODAY);
    expect(s.readiness.water_l).toBe(24 + 16);
    expect(s.checklist.find((e) => e.key === "HOME:manual_can_opener")).toMatchObject({ satisfied: true });
    expect(await h.qty("Manual can opener")).toBe(0);
  });
  it("won't guess where something goes", async () => {
    const h = await home();
    const [l] = await prepareReceipt(h.repo, [line("Lentils")], TODAY);
    await expect(applyReceipt(h.repo, [{ ...l!, zone_id: null }], TODAY)).rejects.toThrow(/where each item goes/);
  });
});
