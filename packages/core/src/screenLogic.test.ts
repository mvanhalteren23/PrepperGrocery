import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { addDays, daysBetween, todayIn } from "./dates";
import { groupGroceryItems } from "./groceryView";
import { defaultDateFor, effectiveDate } from "./shelfLife";
import { dueStaples } from "./staples";
import { findMatchingLot, findUsableStock, stockBannerText } from "./stockCheck";
import { dateLabel, useFirstList } from "./useFirst";

const TODAY = "2026-12-23";

describe("dates", () => {
  it("adds days across month, year and DST boundaries", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2027-03-13", 1)).toBe("2027-03-14"); // spring forward in Vancouver
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(daysBetween("2026-12-23", "2026-12-20")).toBe(-3);
  });
  it("addDays and daysBetween are inverses", () => {
    fc.assert(
      fc.property(fc.integer({ min: -5000, max: 5000 }), (n) => {
        expect(daysBetween(TODAY, addDays(TODAY, n))).toBe(n);
      }),
    );
  });
  it("rejects malformed dates", () => {
    expect(() => addDays("2026-13-01", 1)).toThrow(RangeError);
    expect(() => daysBetween("12/23/2026", TODAY)).toThrow(RangeError);
  });
  it("gives today's date in a time zone", () => {
    const lateEvening = new Date("2026-12-24T06:30:00Z"); // 22:30 on the 23rd in Vancouver
    expect(todayIn("America/Vancouver", lateEvening)).toBe("2026-12-23");
    expect(todayIn("UTC", lateEvening)).toBe("2026-12-24");
  });
});

describe("shelf life (SPEC 3.2, 3.3.1)", () => {
  it("uses the spec's examples: milk +7 days, canned beans +24 months", () => {
    expect(defaultDateFor({ category: "dairy" }, TODAY)).toEqual({ date_value: "2026-12-30", date_type: "BEST_BEFORE" });
    expect(defaultDateFor({ category: "canned" }, TODAY)).toEqual({ date_value: "2028-12-22", date_type: "BEST_BEFORE" });
  });
  it("prefers the item's own shelf life, and gives no date for tools", () => {
    expect(defaultDateFor({ category: "dairy", shelf_life_days_default: 21 }, TODAY).date_value).toBe("2027-01-13");
    expect(defaultDateFor({ category: "tools" }, TODAY)).toEqual({ date_value: null, date_type: "NONE" });
    expect(defaultDateFor({ category: "made-up" }, TODAY)).toEqual({ date_value: null, date_type: "NONE" });
  });
  it("converts PACKED_ON to an estimated best-before", () => {
    expect(effectiveDate({ date_value: "2026-12-20", date_type: "PACKED_ON" }, { category: "protein" })).toEqual({ date: "2026-12-24", kind: "BEST_BEFORE" });
    expect(effectiveDate({ date_value: null, date_type: "NONE" }, { category: "dairy" })).toBeNull();
  });
});

describe("Use First (SPEC 3.0, 3.3)", () => {
  const zones = [
    { id: "fridge", name: "Fridge", tier: "DAILY_FRIDGE" as const },
    { id: "pantry", name: "Pantry", tier: "DAILY_PANTRY" as const },
    { id: "basement", name: "Basement", tier: "LONG_TERM" as const },
  ];
  const items = [
    { id: "milk", name: "Milk", category: "dairy" },
    { id: "beans", name: "Beans", category: "canned" },
    { id: "formula", name: "Infant formula", category: "other" },
  ];
  const lot = (id: string, item: string, zone: string, date: string | null, type: "BEST_BEFORE" | "EXPIRY" | "NONE" = "BEST_BEFORE", qty = 1) => ({
    id,
    catalog_item_id: item,
    zone_id: zone,
    date_value: date,
    date_type: type,
    qty_packages: qty,
  });

  it("fresh items appear within 3 days: day 3 in, day 4 out", () => {
    const list = useFirstList({ lots: [lot("a", "milk", "fridge", addDays(TODAY, 3)), lot("b", "milk", "fridge", addDays(TODAY, 4))], zones, items, today: TODAY });
    expect(list.map((e) => e.lot_id)).toEqual(["a"]);
  });

  it("packaged items appear within 14 days: day 14 in, day 15 out", () => {
    const list = useFirstList({ lots: [lot("a", "beans", "pantry", addDays(TODAY, 14)), lot("b", "beans", "pantry", addDays(TODAY, 15))], zones, items, today: TODAY });
    expect(list.map((e) => e.lot_id)).toEqual(["a"]);
  });

  it("only daily zones, only stock on hand, never undated", () => {
    const list = useFirstList({
      lots: [lot("a", "beans", "basement", addDays(TODAY, 1)), lot("b", "milk", "fridge", TODAY, "BEST_BEFORE", 0), lot("c", "milk", "fridge", null, "NONE")],
      zones,
      items,
      today: TODAY,
    });
    expect(list).toEqual([]);
  });

  it("past best-before is 'check before use'; past expiry is 'expired' and listed first", () => {
    const list = useFirstList({
      lots: [lot("bb", "milk", "fridge", addDays(TODAY, -2)), lot("ex", "formula", "pantry", addDays(TODAY, -1), "EXPIRY"), lot("today", "milk", "fridge", TODAY)],
      zones,
      items,
      today: TODAY,
    });
    expect(list.map((e) => [e.lot_id, e.status])).toEqual([
      ["ex", "EXPIRED"],
      ["bb", "PAST_BEST_BEFORE"],
      ["today", "DUE_SOON"],
    ]);
    expect(list.map(dateLabel)).toEqual(["Expired 1 day ago", "Past best-before by 2 days — check before use", "Best before today"]);
  });
});

describe("grocery grouping (SPEC 3.0)", () => {
  const item = (id: string, store_type: "GROCERY" | "PHARMACY" | "HARDWARE" | "OTHER", aisle: string | null, name = id) => ({ id, name, store_type, aisle });

  it("groups by store type in a fixed order, then by the store's aisle order", () => {
    const groups = groupGroceryItems(
      [item("batteries", "HARDWARE", null), item("bread", "GROCERY", "Bakery"), item("milk", "GROCERY", "dairy"), item("bananas", "GROCERY", "Produce"), item("chips", "GROCERY", "Snacks"), item("misc", "GROCERY", null), item("pills", "PHARMACY", null)],
      ["Produce", "Dairy", "Bakery"],
    );
    expect(groups.map((g) => g.store_type)).toEqual(["GROCERY", "PHARMACY", "HARDWARE"]);
    expect(groups[0]!.aisles.map((a) => a.aisle)).toEqual(["Produce", "dairy", "Bakery", "Snacks", null]);
  });

  it("merges aisle names that differ only in case or spaces, and sorts items by name", () => {
    const groups = groupGroceryItems([item("2", "GROCERY", "Dairy ", "Yogurt"), item("1", "GROCERY", "dairy", "Butter")]);
    expect(groups[0]!.aisles).toHaveLength(1);
    expect(groups[0]!.aisles[0]!.items.map((i) => i.name)).toEqual(["Butter", "Yogurt"]);
  });

  it("never loses or duplicates an item", () => {
    const arb = fc.array(
      fc.record({
        id: fc.uuid(),
        name: fc.string({ maxLength: 5 }),
        store_type: fc.constantFrom("GROCERY" as const, "PHARMACY" as const, "HARDWARE" as const, "OTHER" as const),
        aisle: fc.option(fc.constantFrom("Produce", "produce", " Dairy", "Frozen", ""), { nil: null }),
      }),
      { maxLength: 30 },
    );
    fc.assert(
      fc.property(arb, fc.array(fc.constantFrom("Produce", "Dairy", "Frozen")), (items, order) => {
        const ids = groupGroceryItems(items, order).flatMap((g) => g.aisles.flatMap((a) => a.items.map((i) => i.id)));
        expect(ids.sort()).toEqual(items.map((i) => i.id).sort());
      }),
    );
  });
});

describe("staples", () => {
  const base = { stock: new Map<string, number>(), par: new Map<string, number | null>(), onList: new Set<string>(), today: TODAY };

  it("adds on the interval day, not the day before", () => {
    const staple = { id: "s", catalog_item_id: "eggs", interval_days: 7, last_added_at: "2026-12-16T18:00:00Z", add_when_below_par: false };
    expect(dueStaples({ ...base, staples: [staple] })).toEqual([{ staple_id: "s", catalog_item_id: "eggs", why: "INTERVAL" }]);
    expect(dueStaples({ ...base, staples: [{ ...staple, last_added_at: "2026-12-17" }] })).toEqual([]);
    expect(dueStaples({ ...base, staples: [{ ...staple, last_added_at: null }] })).toHaveLength(1);
  });

  it("adds when stock is at or below par", () => {
    const staple = { id: "s", catalog_item_id: "milk", interval_days: null, last_added_at: null, add_when_below_par: true };
    const par = new Map([["milk", 1]]);
    expect(dueStaples({ ...base, par, stock: new Map([["milk", 1]]), staples: [staple] })).toEqual([{ staple_id: "s", catalog_item_id: "milk", why: "BELOW_PAR" }]);
    expect(dueStaples({ ...base, par, stock: new Map([["milk", 1.5]]), staples: [staple] })).toEqual([]);
    expect(dueStaples({ ...base, stock: new Map([["milk", 0]]), staples: [staple] })).toEqual([]); // no par set
  });

  it("never duplicates an item already on the list", () => {
    const staple = { id: "s", catalog_item_id: "eggs", interval_days: 7, last_added_at: null, add_when_below_par: false };
    expect(dueStaples({ ...base, onList: new Set(["eggs"]), staples: [staple] })).toEqual([]);
  });
});

describe("duplicate-purchase check (SPEC 3.0)", () => {
  const zones = [
    { id: "pantry", name: "Pantry", tier: "DAILY_PANTRY" as const },
    { id: "basement", name: "Long-term pantry", tier: "LONG_TERM" as const },
  ];
  const items = [
    { id: "beans", name: "Black beans", category: "canned" },
    { id: "pills", name: "Ibuprofen", category: "medical" },
  ];
  const lots = [
    { id: "l1", catalog_item_id: "beans", zone_id: "basement", date_value: addDays(TODAY, 45), date_type: "BEST_BEFORE" as const, qty_packages: 2 },
    { id: "l2", catalog_item_id: "beans", zone_id: "pantry", date_value: null, date_type: "NONE" as const, qty_packages: 0 },
    { id: "l3", catalog_item_id: "pills", zone_id: "pantry", date_value: addDays(TODAY, -1), date_type: "EXPIRY" as const, qty_packages: 1 },
  ];

  it("finds stock by catalog item, or by name when the item isn't linked", () => {
    const byId = findUsableStock({ query: { catalog_item_id: "beans", name: "anything" }, lots, zones, items, today: TODAY });
    const byName = findUsableStock({ query: { name: "  BLACK beans" }, lots, zones, items, today: TODAY });
    expect(byId).toEqual(byName);
    expect(byId).toEqual([
      { lot_id: "l1", catalog_item_id: "beans", zone_id: "basement", zone_name: "Long-term pantry", zone_tier: "LONG_TERM", qty_packages: 2, date: addDays(TODAY, 45), days_left: 45, can_move_to_daily: true },
    ]);
    expect(stockBannerText(byId)).toBe("You already have 2 in Long-term pantry, earliest dated in 45 days.");
  });

  it("ignores expired and empty stock", () => {
    expect(findUsableStock({ query: { name: "Ibuprofen" }, lots, zones, items, today: TODAY })).toEqual([]);
    expect(stockBannerText([])).toBeNull();
  });

  it("finds the lot to move stock into", () => {
    const target = { catalog_item_id: "beans", zone_id: "pantry", date_value: null, date_type: "NONE" as const };
    expect(findMatchingLot(lots, target)?.id).toBe("l2");
    expect(findMatchingLot(lots, { ...target, date_value: TODAY, date_type: "BEST_BEFORE" })).toBeNull();
  });
});
