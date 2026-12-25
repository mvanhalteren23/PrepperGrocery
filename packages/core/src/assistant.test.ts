import type { CatalogItem, GroceryItemView, Lot } from "@pantry/contracts";
import { describe, expect, it } from "vitest";
import { assistantBatches, assistantNote, exportGroceryList, exportInventory, gapNote, keptNote, parseAssistantNote } from "./index";

const row = (name: string, r: Partial<GroceryItemView> = {}) =>
  ({ id: name, name, target_qty: 1, unit: null, store_type: "GROCERY", aisle: null, is_checked: false, reasons: ["API"], batch_id: "b1", source_note: assistantNote("Claude", "Chili"), ...r }) as GroceryItemView;

describe("assistant notes", () => {
  it("round-trips, and a connection can't pass its note off as an emergency one", () => {
    expect(parseAssistantNote(assistantNote("Claude", "Chili"))).toEqual({ label: "Claude", note: "Chili", kept: false });
    expect(parseAssistantNote(keptNote(assistantNote("Claude", "Chili")))).toEqual({ label: "Claude", note: "Chili", kept: true });
    expect(assistantNote("gap:water", "gap:food").startsWith("gap:")).toBe(false);
    expect(parseAssistantNote(gapNote("water"))).toBeNull();
    expect(parseAssistantNote(null)).toBeNull();
  });
  it("groups open items by call and skips bought, kept and undone ones", () => {
    const rows = [row("Beans"), row("Cumin"), row("Tea", { batch_id: "b2" }), row("Bought", { is_checked: true }), row("Kept", { source_note: keptNote(assistantNote("Claude", "")) }), row("Undone", { reasons: ["MANUAL"] })];
    expect(assistantBatches(rows).map((b) => [b.batch_id, b.names])).toEqual([["b1", ["Beans", "Cumin"]], ["b2", ["Tea"]]]);
  });
});

describe("exports", () => {
  const items = [row("Milk", { target_qty: 2, unit: "L" }), row("Bandages", { store_type: "PHARMACY" }), row("*Odd* [name]")];
  it("writes text and Markdown", () => {
    expect(exportGroceryList(items, { title: "Groceries", format: "TEXT" })).toBe("Groceries\n\nGrocery:\n• *Odd* [name]\n• Milk × 2 L\n\nPharmacy:\n• Bandages\n");
    expect(exportGroceryList([items[2]!], { title: "Groceries", format: "MARKDOWN" })).toBe("# Groceries\n\n- [ ] \\*Odd\\* \\[name\\]\n");
  });
  it("quotes CSV cells and defuses formulas", () => {
    const text = exportGroceryList([row('=HYPERLINK("x"),y'), row("Crème, brûlée")], { title: "", format: "CSV" });
    expect(text).toBe('\uFEFFItem,Quantity,Unit,Store,Aisle\r\n"\'=HYPERLINK(""x""),y",1,,Grocery,\r\n"Crème, brûlée",1,,Grocery,\r\n');
  });
  it("lists stock by zone with its date", () => {
    const item = { id: "i", name: "Beans", brand: null, barcode: "0036000291452", category: "dry_goods", package_size: 540, package_unit: "ml", shelf_life_days_default: null } as CatalogItem;
    const lot = (q: number) => ({ id: "l", catalog_item_id: "i", zone_id: "z", date_value: "2027-01-02", date_type: "BEST_BEFORE", opened_at: null, qty_packages: q, created_at: "2026-12-01T00:00:00Z" }) as Lot;
    expect(exportInventory({ lots: [lot(2.5), lot(0)], zones: [{ id: "z", name: "Pantry" }], items: [item] }).split("\r\n").slice(1, -1)).toEqual(["Pantry,Beans,,dry goods,2.5,540 ml,2027-01-02,Best before,0036000291452"]);
  });
});
