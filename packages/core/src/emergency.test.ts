import type { CatalogItem, ChecklistRow, EmergencyProfile, GroceryItemView, Lot, NotificationState, Zone } from "@pantry/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  WATER_PACKAGE, addDays, bottleneckLine, buildChecklist, buildDigest, computeGaps, computeReadiness, dailyNeeds, daysBetween, dueBundle, essentialsScore, evaluateDrift, foodSuggestionByName,
  gapDoneNote, gapKeyOf, gapNote, inQuietHours, isSilenced, isUsable, kitListHtml, kitListSignature, lowStockItems, packageLitres, planBundles, planDrip, planEverything, readinessHeadline,
  regionPath, replacementsToAdd, resolvePreset, rotationList, rotationWindowDays, uuidV5, type BuildLine, type StockInput,
} from "./index";

const TODAY = "2026-12-23";
const BC = resolvePreset("CA-BC");
const profile = (p: Partial<EmergencyProfile> = {}): EmergencyProfile => ({
  region_code: "CA-BC", target_days: 7, build_pace: "DRIP", drip_items_on_list: 2, target_completion_date: null, budget_per_bundle_cents: null,
  adults: 2, children: 1, infants: 0, pet_weights_kg: [20], heat_multiplier: 1, daily_kcal_target: null, include_daily_pantry: false, paused: false,
  onboarded_on: TODAY, bundle_interval_days: 7, last_bundle_on: null, ...p,
});
const ZONES: Zone[] = [
  { id: "bin", name: "Emergency bin", tier: "EMERGENCY_KIT", sort_order: 0 },
  { id: "shelf", name: "Basement <shelf>", tier: "LONG_TERM", sort_order: 1 },
  { id: "pantry", name: "Pantry", tier: "DAILY_PANTRY", sort_order: 2 },
  { id: "fridge", name: "Fridge", tier: "DAILY_FRIDGE", sort_order: 3 },
];
const item = (id: string, category: string, extra: Partial<CatalogItem> = {}): CatalogItem => ({
  id, name: id, brand: null, barcode: null, category, package_size: null, package_unit: "count", kcal_per_package: null, par_level_packages: null, default_zone_id: null, shelf_life_days_default: null, ...extra,
});
const lot = (id: string, catalog_item_id: string, zone_id: string, qty_packages: number, days: number | null = null, date_type: Lot["date_type"] = "BEST_BEFORE"): Lot => ({
  id, catalog_item_id, zone_id, qty_packages, date_value: days === null ? null : addDays(TODAY, days), date_type: days === null ? "NONE" : date_type, opened_at: null, created_at: "2026-01-01T00:00:00Z",
});
const stock = (items: CatalogItem[], lots: Lot[], extra: Partial<StockInput> = {}): StockInput => ({ items, lots, zones: ZONES, swaps: [], today: TODAY, ...extra });
const EMPTY = stock([], []);
const water = item("water", "water", { package_size: 4000, package_unit: "ml" });
const beans = item("beans", "canned", { kcal_per_package: 450 });
const row = (r: Partial<ChecklistRow> & { label: string }): ChecklistRow => ({
  id: r.label, preset_item_key: null, kit_type: "HOME", category: "POWER", item_type: "CONSUMABLE", catalog_item_id: null, required_qty: 1, is_confirmed: false, next_review_date: null, store_type: "HARDWARE", ...r,
});
const listRow = (name: string, r: Partial<GroceryItemView> = {}): GroceryItemView => ({
  id: name, list_id: "l", catalog_item_id: null, name, normalized_name: name.toLowerCase(), target_qty: 1, unit: null, reasons: ["EMERGENCY_BUILD"], store_type: "GROCERY", aisle: null,
  is_checked: false, checked_by: null, checked_at: null, snoozed_until: null, batch_id: null, source_note: null, ...r,
});

describe("uuidV5", () => {
  it("matches RFC 9562 and an independent implementation", () => {
    expect(uuidV5("www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
    // Expected values from Python's uuid.uuid5.
    expect(uuidV5("", "00000000-0000-4000-8000-00000000d0e0")).toBe("a746103b-4b8a-5db5-a7d5-947615568335");
    expect(uuidV5("checklist:HOME:whistle", "00000000-0000-4000-8000-00000000d0e0")).toBe("3e3198b2-e683-5cb7-95f7-f2e3389f60d7");
    expect(uuidV5("é漢字🥫", "00000000-0000-4000-8000-00000000d0e0")).toBe("a2fa7cf3-8f18-53b4-afe4-dcf3f56c1ee6");
    expect(uuidV5("x".repeat(200), "00000000-0000-4000-8000-00000000d0e0")).toBe("4d97030c-eaeb-57f5-90b1-bcfd1b381a51");
  });
});

describe("presets (SPEC 3.4.1)", () => {
  it("BC takes its own numbers and the union of BC and federal checklists", () => {
    expect(regionPath("CA-BC").map((r) => r.code)).toEqual(["CA-BC", "CA"]);
    expect([BC.water_l_per_person_per_day, BC.pet_water_ml_per_kg_per_day, BC.default_target_days, BC.food_days_min, BC.food_days_max]).toEqual([4, 30, 7, 3, 7]);
    const keys = BC.checklist.map((i) => i.preset_item_key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(["manual_can_opener", "gg_whistle", "water_purification_tablets"]));
  });
  it("federal only uses 3 days and has no grab-and-go bag", () => {
    const ca = resolvePreset("CA");
    expect(ca.default_target_days).toBe(3);
    expect(ca.checklist.some((i) => i.kit_type === "GRAB_AND_GO")).toBe(false);
  });
  it("a more specific pack overrides only what it defines, and the newest version wins", () => {
    const regions = [{ code: "CA", parent_code: null, name: "Canada" }, { code: "CA-BC", parent_code: "CA", name: "BC" }, { code: "CA-BC-NSH", parent_code: "CA-BC", name: "North Shore" }];
    const pack = (region_code: string, version: number, payload: object) => ({ code: region_code.replace(/-/g, "_"), region_code, version, source_url: "https://x.ca", checked_on: "2026-01-01", payload: { checklist: [], ...payload } });
    const r = resolvePreset("CA-BC-NSH", [pack("CA", 1, { water_l_per_person_per_day: 4 }), pack("CA-BC-NSH", 1, { default_target_days: 7 }), pack("CA-BC-NSH", 2, { default_target_days: 14 })], regions);
    expect([r.water_l_per_person_per_day, r.default_target_days]).toEqual([4, 14]);
    expect(() => resolvePreset("US-WA")).toThrow(/No emergency preset/);
  });
});

describe("readiness (SPEC 3.4.2)", () => {
  it("BC numbers worked by hand: 2 adults, 1 child, 20 kg dog, 7 days", () => {
    const r = computeReadiness(profile(), BC, EMPTY);
    expect(r.water_needed_l).toBeCloseTo(3 * 4 * 7 + 20 * 0.03 * 7); // 88.2 L
    expect(r.kcal_needed).toBe((2 * 2000 + 1400) * 7); // 37,800 kcal
    expect(r.days_ready).toBe(0);
  });
  it("hot weather doubles people's water, not pets'; infants count as people", () => {
    expect(dailyNeeds(profile({ heat_multiplier: 2 }), BC).water_l).toBeCloseTo(24.6);
    expect(dailyNeeds(profile({ infants: 1 }), BC).water_l).toBeCloseTo(16.6);
    expect(dailyNeeds(profile({ daily_kcal_target: 5000 }), BC).kcal).toBe(5000);
  });
  it("counts storage zones only, and daily pantry food when asked", () => {
    const s = stock([water, beans], [lot("a", "water", "bin", 6), lot("b", "water", "shelf", 6), lot("c", "water", "pantry", 100), lot("d", "beans", "shelf", 12), lot("e", "beans", "pantry", 12), lot("f", "beans", "fridge", 99)]);
    const r = computeReadiness(profile(), BC, s);
    expect([r.water_l, r.kcal]).toEqual([48, 5400]);
    expect([r.food_days, r.days_ready, r.bottleneck]).toEqual([1, 1, "FOOD"]);
    expect(computeReadiness(profile({ include_daily_pantry: true }), BC, s).kcal).toBe(10800);
    expect(computeReadiness(profile({ include_daily_pantry: true }), BC, s).water_l).toBe(48);
  });
  it("usable: strict on expiry, grace on best-before", () => {
    expect(isUsable(lot("x", "beans", "bin", 1, 0, "EXPIRY"), beans, TODAY)).toBe(true);
    expect(isUsable(lot("x", "beans", "bin", 1, -1, "EXPIRY"), beans, TODAY)).toBe(false);
    expect(isUsable(lot("x", "beans", "bin", 1, -365), beans, TODAY)).toBe(true);
    expect(isUsable(lot("x", "beans", "bin", 1, -366), beans, TODAY)).toBe(false);
    expect(isUsable(lot("x", "m", "bin", 1, -1), item("m", "medical"), TODAY)).toBe(false);
  });
  it("fresh or short-lived food doesn't count; long-lasting versions do", () => {
    const s = stock([item("bread", "dry_goods", { shelf_life_days_default: 6 }), item("cheese", "dairy"), item("milk powder", "dairy", { shelf_life_days_default: 365, kcal_per_package: 1000 })], [lot("a", "bread", "shelf", 1), lot("b", "cheese", "shelf", 1), lot("c", "milk powder", "shelf", 1)]);
    expect(computeReadiness(profile(), BC, s).kcal).toBe(1000);
  });
  it("guesses calories by suggestion then category, and flags them", () => {
    const s = stock([item("p", "dry_goods", { name: "Peanut butter (1 kg)" }), item("soup", "canned"), beans], [lot("a", "p", "bin", 1), lot("b", "soup", "bin", 1), lot("c", "beans", "bin", 1)]);
    const r = computeReadiness(profile(), BC, s);
    expect(r.kcal).toBe(5900 + 300 + 450);
    expect(r.estimated_items.map((i) => i.id)).toEqual(["p", "soup"]);
  });
  it("reads water size from the name, and never guesses an unknown size", () => {
    const l = (name: string) => packageLitres({ name, package_size: null, package_unit: "count" });
    expect([l("Water (4 L)"), l("24 x 500 mL bottles"), l("Eau 18,9 litres"), l("Water 1.5L"), l("Large water jug"), l("Pack of 6")]).toEqual([4, 12, 18.9, 1.5, null, null]);
    const r = computeReadiness(profile(), BC, stock([item("Large water jug", "water")], [lot("a", "Large water jug", "bin", 5)]));
    expect([r.water_l, r.unsized_water.length]).toEqual([0, 1]);
  });
  it("mid-swap: the old lot counts until the replacement is stocked", () => {
    const old = lot("old", "beans", "bin", 4, 20);
    const fresh = lot("new", "beans", "bin", 4, 700);
    const kcal = (lots: Lot[], state: "ON_LIST" | "BOUGHT", opts = {}) => computeReadiness(profile(), BC, stock([beans], lots, { swaps: [{ lot_id: "old", list_item_id: "g", state }] }), opts).kcal;
    expect(kcal([old], "ON_LIST")).toBe(1800);
    expect(kcal([old], "BOUGHT")).toBe(1800); // ticked off, not put away yet
    expect(kcal([old, fresh], "BOUGHT")).toBe(1800); // replacement takes over
    const expired = lot("old", "beans", "bin", 4, -1, "EXPIRY");
    expect(kcal([expired], "ON_LIST")).toBe(0);
    expect(kcal([expired], "ON_LIST", { ignoreSwaps: true })).toBe(1800); // drift ignores lots mid-swap
  });
  it("never overstates: headline rounds down", () => {
    const s = stock([water, beans], [lot("a", "water", "bin", 21), lot("b", "beans", "bin", 90)]);
    const r = computeReadiness(profile(), BC, s); // 84 L / 12.6 = 6.67 days; food 7.5
    expect(readinessHeadline(r)).toBe("Ready for 6 of 7 days · Water is the bottleneck");
    expect(readinessHeadline(computeReadiness(profile({ target_days: 3 }), BC, s))).toBe("Ready for 3 days");
  });
  it("adding usable stock never lowers readiness", () => {
    fc.assert(
      fc.property(fc.array(fc.record({ w: fc.boolean(), q: fc.integer({ min: 1, max: 30 }), d: fc.integer({ min: -400, max: 400 }) }), { maxLength: 12 }), fc.integer({ min: 1, max: 9 }), (xs, q) => {
        const lots = xs.map((x, i) => lot(`l${i}`, x.w ? "water" : "beans", "bin", x.q, x.d));
        const before = computeReadiness(profile(), BC, stock([water, beans], lots)).days_ready;
        expect(computeReadiness(profile(), BC, stock([water, beans], [...lots, lot("n", "water", "bin", q, 10), lot("m", "beans", "shelf", q, 10)])).days_ready).toBeGreaterThanOrEqual(before);
      }),
    );
  });
});

describe("checklist (SPEC 3.4.3)", () => {
  const build = (rows: ChecklistRow[] = [], s = EMPTY, p = profile()) => buildChecklist({ preset: BC, profile: p, rows, stock: s });
  it("shows preset items with no stored rows, per-person amounts, and items for infants and pets", () => {
    const c = build();
    expect(c.find((e) => e.key === "HOME:masks")!.required_qty).toBe(3);
    expect(c.some((e) => e.preset_item_key === "pet_supplies")).toBe(true);
    expect(c.some((e) => e.preset_item_key === "infant_supplies")).toBe(false);
    expect(build([], EMPTY, profile({ infants: 1, pet_weights_kg: [] })).map((e) => e.preset_item_key)).toEqual(expect.arrayContaining(["infant_supplies"]));
    expect(essentialsScore(c)).toMatchObject({ satisfied: 0, percent: 0 });
  });
  const batteries = item("AA", "tools");
  const link = (kit_type: ChecklistRow["kit_type"], key: string) => row({ label: key, preset_item_key: key, kit_type, catalog_item_id: "AA" });
  it("consumables read inventory in emergency zones only, and one pack doesn't satisfy two kits", () => {
    const rows = [link("HOME", "extra_batteries"), link("GRAB_AND_GO", "gg_extra_batteries")];
    const sat = (lots: Lot[]) => build(rows, stock([batteries], lots)).filter((e) => e.catalog_item_id).map((e) => e.satisfied);
    expect(sat([lot("a", "AA", "shelf", 5)])).toEqual([false, false]);
    expect(sat([lot("a", "AA", "bin", 1)])).toEqual([true, false]);
    expect(sat([lot("a", "AA", "bin", 2)])).toEqual([true, true]);
    expect(sat([lot("a", "AA", "bin", 2, -1, "EXPIRY")])).toEqual([false, false]);
  });
  it("durables: confirmed until skipped, with a yearly check that doesn't un-tick them", () => {
    const e = (r: Partial<ChecklistRow>) => build([row({ label: "Whistle", preset_item_key: "whistle", item_type: "DURABLE", ...r })]).find((x) => x.key === "HOME:whistle")!;
    expect(e({ is_confirmed: true, next_review_date: TODAY })).toMatchObject({ satisfied: true, review_due: true });
    expect(e({ is_confirmed: true, next_review_date: addDays(TODAY, 1) })).toMatchObject({ satisfied: true, review_due: false });
    expect(e({ required_qty: 0 })).toMatchObject({ needed: false });
  });
  it("household items appear too", () => {
    expect(build([row({ id: "c1", label: "Insulin cooler", item_type: "DURABLE", is_confirmed: true })]).find((e) => e.key === "custom:c1")).toMatchObject({ satisfied: true, kit_type: "HOME" });
  });
});

const plan = (p: EmergencyProfile, s: StockInput, rows: ChecklistRow[] = []) => {
  const readiness = computeReadiness(p, BC, s);
  const checklist = buildChecklist({ preset: BC, profile: p, rows, stock: s });
  return { readiness, checklist, gaps: computeGaps(readiness, checklist) };
};

describe("gaps (SPEC 3.4.0 priority)", () => {
  it("water → can opener → food → power → first aid → sanitation → documents → rest, cheapest first", () => {
    const { gaps, readiness } = plan(profile(), EMPTY);
    expect(gaps.slice(0, 3).map((g) => g.key)).toEqual(["water", "HOME:manual_can_opener", "food"]);
    for (let i = 1; i < gaps.length; i++) {
      const [a, b] = [gaps[i - 1]!, gaps[i]!];
      expect(a.priority < b.priority || (a.priority === b.priority && a.est_cost_cents <= b.est_cost_cents)).toBe(true);
    }
    expect(new Set(gaps.map((g) => g.name.toLowerCase())).size).toBe(gaps.length); // kits stay separate on a list
    expect(bottleneckLine(readiness, gaps)).toBe("Food 0 days · Water 0 days · Manual can opener missing");
  });
  it("skipped and satisfied items are not gaps", () => {
    const { gaps } = plan(profile(), EMPTY, [row({ label: "x", preset_item_key: "manual_can_opener", item_type: "DURABLE", is_confirmed: true }), row({ label: "y", preset_item_key: "radio", item_type: "DURABLE", required_qty: 0 })]);
    expect(gaps.some((g) => /can_opener|HOME:radio/.test(g.key))).toBe(false);
  });
  it("the full list covers every shortfall with varied food", () => {
    const { gaps, readiness } = plan(profile(), EMPTY);
    const lines = planEverything(gaps, readiness.kcal_by_name);
    expect(lines[0]).toMatchObject({ name: WATER_PACKAGE.name, qty: 23 }); // 88.2 L / 4
    const food = lines.filter((l) => l.gap_key === "food");
    expect(food.length).toBeGreaterThanOrEqual(6);
    expect(food.reduce((s, l) => s + foodSuggestionByName(l.name)!.kcal * l.qty, 0)).toBeGreaterThanOrEqual(37800);
  });
  it("matches list rows to gaps by note or name; put-away rows no longer match", () => {
    const { checklist } = plan(profile(), EMPTY);
    expect(gapKeyOf(listRow("Fox 40", { source_note: gapNote("HOME:whistle") }), checklist)).toBe("HOME:whistle");
    expect(gapKeyOf(listRow("whistle (grab-and-go bag)"), checklist)).toBe("GRAB_AND_GO:gg_whistle");
    expect(gapKeyOf(listRow(WATER_PACKAGE.name, { source_note: gapDoneNote("water") }), checklist)).toBeNull();
    expect(gapKeyOf(listRow("Bananas"), checklist)).toBeNull();
  });
});

describe("DRIP (SPEC 3.4.0)", () => {
  const drip = (rows: GroceryItemView[], p = profile(), s = EMPTY) => planDrip({ profile: p, ...plan(p, s), mainRows: rows, today: TODAY });
  const W = listRow(WATER_PACKAGE.name, { source_note: gapNote("water") });
  const O = listRow("Manual can opener", { source_note: gapNote("HOME:manual_can_opener") });
  it("keeps two items on the list, water in one-day steps", () => {
    expect(drip([]).map((l) => [l.gap_key, l.qty])).toEqual([["water", 4], ["HOME:manual_can_opener", 1]]);
    expect(drip([W, O])).toEqual([]);
    expect(drip([W]).map((l) => l.gap_key)).toEqual(["HOME:manual_can_opener"]);
  });
  it("they stay until bought, and keep the slot until checked in, so a shopping trip can end", () => {
    const bought = { ...W, is_checked: true };
    expect(drip([bought, O])).toEqual([]);
    expect(drip([{ ...bought, source_note: gapDoneNote("water") }, O]).map((l) => l.gap_key)).toEqual(["water"]); // put away, more still needed
    const ticked = (date: string) => ({ ...O, is_checked: true, source_note: gapDoneNote("HOME:manual_can_opener", date) });
    expect(drip([W, ticked(TODAY)])).toEqual([]);
    expect(drip([W, ticked(addDays(TODAY, -1))])).toHaveLength(1);
  });
  it("a snoozed item frees its slot but isn't offered again until the snooze ends", () => {
    expect(drip([{ ...W, snoozed_until: addDays(TODAY, 7) }, O]).map((l) => l.gap_key)).toEqual(["food"]);
    expect(drip([{ ...W, snoozed_until: TODAY }, O])).toEqual([]);
  });
  it("paused, not set up, or another pace adds nothing", () => {
    for (const p of [{ paused: true }, { onboarded_on: null }, { build_pace: "OVER_TIME" as const }]) expect(drip([], profile(p))).toEqual([]);
  });
  it("shopping week after week never exceeds the cap and finishes the kit", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 1, max: 10 }), fc.infiniteStream(fc.boolean()), (cap, days, buy) => {
        const p = profile({ drip_items_on_list: cap, target_days: days });
        const items: CatalogItem[] = [];
        const lots: Lot[] = [];
        const rows: ChecklistRow[] = [];
        let list: GroceryItemView[] = [];
        for (let trip = 0; trip < 2000; trip++) {
          const s = stock(items, lots);
          const state = plan(p, s, rows);
          for (const l of planDrip({ profile: p, ...state, mainRows: list, today: TODAY })) list.push(listRow(l.name, { target_qty: l.qty, source_note: gapNote(l.gap_key) }));
          expect(list.length).toBeLessThanOrEqual(cap);
          expect(new Set(list.map((r) => r.source_note)).size).toBe(list.length);
          if (state.gaps.length === 0) return;
          expect(list.length).toBeGreaterThan(0);
          const bought = list.filter((_, i) => i === 0 || buy.next().value);
          list = list.filter((r) => !bought.includes(r));
          for (const b of bought) {
            const key = gapKeyOf(b, state.checklist)!;
            const id = `i${items.length}`;
            const e = state.checklist.find((x) => x.key === key);
            if (e && e.item_type !== "CONSUMABLE") rows.push(row({ ...e, label: e.label, id: key, catalog_item_id: null, required_qty: 1, is_confirmed: true }));
            else {
              items.push(item(id, key === "water" ? "water" : e ? "tools" : foodSuggestionByName(b.name)!.category, { name: b.name }));
              lots.push(lot(`l${lots.length}`, id, "bin", b.target_qty));
              if (e) rows.push(row({ ...e, label: e.label, id: key, required_qty: 1, catalog_item_id: id }));
            }
          }
        }
        throw new Error("never finished");
      }),
      { numRuns: 25 },
    );
  });
});

describe("OVER_TIME bundles (SPEC 3.4.0)", () => {
  const bundles = (p: EmergencyProfile, rows: GroceryItemView[] = [], s = EMPTY) => planBundles({ profile: p, ...plan(p, s), rows, today: TODAY });
  const over = (p: Partial<EmergencyProfile> = {}) => profile({ build_pace: "OVER_TIME", ...p });
  const totals = (lines: BuildLine[]) => {
    const kcal = lines.reduce((n, l) => n + (l.gap_key === "food" ? foodSuggestionByName(l.name)!.kcal * l.qty : 0), 0);
    return { litres: lines.reduce((n, l) => n + (l.gap_key === "water" ? 4 * l.qty : 0), 0), kcal, keys: new Set(lines.map((l) => l.gap_key)) };
  };
  it("covers everything by the finish date, themed in priority order", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 200 }), fc.constantFrom(7 as const, 14 as const), fc.integer({ min: 1, max: 14 }), (days, every, target) => {
        const p = over({ target_completion_date: addDays(TODAY, days), bundle_interval_days: every, target_days: target });
        const b = bundles(p);
        const { gaps, readiness } = plan(p, EMPTY);
        const t = totals(b.flatMap((x) => x.lines));
        expect(t.litres).toBeGreaterThanOrEqual(readiness.water_needed_l - 1e-6);
        expect(t.kcal).toBeGreaterThanOrEqual(readiness.kcal_needed);
        expect(t.keys).toEqual(new Set(gaps.map((g) => g.key)));
        expect(b[0]!.date).toBe(TODAY);
        b.forEach((x, i) => i && expect(daysBetween(b[i - 1]!.date, x.date)).toBe(every));
        expect(b.at(-1)!.date <= p.target_completion_date!).toBe(true);
        const pr = b.flatMap((x) => x.lines.map((l) => l.priority));
        expect(pr).toEqual([...pr].sort((x, y) => x - y));
      }),
      { numRuns: 60 },
    );
    expect(bundles(over())[0]!.theme).toMatch(/^Water/);
  });
  it("respects a budget, except for a single item that costs more", () => {
    for (const b of bundles(over({ budget_per_bundle_cents: 3000 }))) expect(b.est_cost_cents <= 3000 || b.lines.length === 1).toBe(true);
  });
  it("waits an interval after the last bundle, and doesn't re-plan what's on the list", () => {
    const p = over({ last_bundle_on: addDays(TODAY, -3) });
    const b = bundles(p);
    expect(b[0]!.date).toBe(addDays(TODAY, 4));
    expect(dueBundle(p, b, TODAY)).toBeNull();
    expect(dueBundle(p, b, addDays(TODAY, 4))).toBe(b[0]);
    expect(dueBundle({ ...p, paused: true }, b, addDays(TODAY, 4))).toBeNull();
    const again = totals(bundles(over(), [listRow(WATER_PACKAGE.name, { target_qty: 20 }), listRow("Whistle")]).flatMap((x) => x.lines));
    expect(again.litres).toBe(12); // 88.2 - 80 = 8.2 L
    expect(again.keys.has("HOME:whistle")).toBe(false);
  });
});

describe("rotation (SPEC 3.3.2)", () => {
  it("60 days for food, 30 for water, batteries and medications; storage zones only", () => {
    expect(["canned", "dry_goods", "water", "tools", "medical"].map(rotationWindowDays)).toEqual([60, 60, 30, 30, 30]);
    const s = stock([beans, water], [lot("a", "beans", "bin", 1, 60), lot("b", "beans", "bin", 1, 61), lot("c", "water", "shelf", 1, 30), lot("d", "water", "shelf", 1, 31), lot("e", "beans", "pantry", 1, 5), lot("f", "beans", "bin", 1, -2, "EXPIRY")]);
    expect(rotationList(s).map((e) => [e.lot_id, e.expired])).toEqual([["f", true], ["c", false], ["a", false]]);
  });
  it("one replacement per item covering all its lots; not again once handled", () => {
    const s = stock([beans], [lot("a", "beans", "bin", 2, 10), lot("b", "beans", "shelf", 3, 20)]);
    expect(replacementsToAdd(rotationList(s))).toEqual([{ catalog_item_id: "beans", name: "beans", qty: 5, lot_ids: ["a", "b"] }]);
    for (const state of ["ON_LIST", "BOUGHT", "REMOVED"] as const) expect(replacementsToAdd(rotationList({ ...s, swaps: ["a", "b"].map((lot_id) => ({ lot_id, list_item_id: "g", state })) }))).toEqual([]);
    expect(replacementsToAdd(rotationList(s), new Set(["b"]))[0]).toMatchObject({ qty: 2 });
  });
});

describe("reminders (SPEC 3.3.3)", () => {
  const st = (rule_key: string, lot_key: string, status: NotificationState["status"], until: string | null = null): NotificationState => ({ rule_key, lot_key, status, snoozed_until: until });
  const r = (w: number, f: number) => ({ water_days: w, food_days: f, target_days: 10 });
  it("drift alerts once, only after the target was reached, and only past 10%", () => {
    expect(evaluateDrift(r(2, 2), [])).toEqual({ alerts: [], updates: [] }); // still building
    const watching = evaluateDrift(r(10, 12), []).updates;
    expect(watching.map((u) => u.status)).toEqual(["OPEN", "OPEN"]);
    expect(evaluateDrift(r(9, 12), watching)).toEqual({ alerts: [], updates: [] });
    const dropped = evaluateDrift(r(8.9, 12), watching);
    expect(dropped.alerts).toEqual(["water"]);
    const after = [...watching.filter((s) => s.lot_key !== "water"), ...dropped.updates];
    expect(evaluateDrift(r(8, 12), after).alerts).toEqual([]);
    expect(evaluateDrift(r(10, 12), after).updates).toMatchObject([{ lot_key: "water", status: "OPEN" }]);
    expect(evaluateDrift(r(5, 5), watching, { settingsChanged: true })).toMatchObject({ alerts: [], updates: [{ status: "SNOOZED" }, { status: "SNOOZED" }] });
  });
  it("snoozed or handled reminders stay quiet", () => {
    expect(isSilenced([st("rotate", "a", "SNOOZED", "2026-12-26")], "rotate", "a", "2026-12-25")).toBe(true);
    expect(isSilenced([st("rotate", "a", "SNOOZED", "2026-12-26")], "rotate", "a", "2026-12-26")).toBe(false);
    expect(isSilenced([st("rotate", "a", "ACTED")], "rotate", "a", TODAY)).toBe(true);
    expect(isSilenced([st("rotate", "b", "ACTED")], "rotate", "a", TODAY)).toBe(false);
  });
  it("one digest, or none when there's nothing to say", () => {
    const base = { date: TODAY, useFirst: [], lowStock: [], readiness: r(10, 10), states: [] };
    expect(buildDigest({ ...base, rotation: [] })).toBeNull();
    const rotation = rotationList(stock([beans], [lot("a", "beans", "bin", 1, 10)]));
    expect(buildDigest({ ...base, rotation, lowStock: [{ catalog_item_id: "e", name: "Eggs" }] })!.body).toBe("Rotate from storage: beans. Running low: Eggs.");
    expect(buildDigest({ ...base, rotation: rotation.map((e) => ({ ...e, swap: "ON_LIST" as const })) })).toBeNull();
    expect(buildDigest({ ...base, rotation: [], date: "2027-01-01" })!.body).toBe("Emergency supplies cover all 10 days.");
    expect(buildDigest({ ...base, rotation: [], readiness: r(5, 10), states: [st("readiness_drift", "water", "ACTED")] })!.body).toBe("Emergency water below target.");
  });
  it("low stock is at or below par and not already on the list", () => {
    const items = [{ id: "a", name: "A", par_level_packages: 1 }, { id: "b", name: "B", par_level_packages: 1 }, { id: "c", name: "C", par_level_packages: null }, { id: "d", name: "D", par_level_packages: 0 }];
    expect(lowStockItems({ items, lots: [{ catalog_item_id: "a", qty_packages: 1 }, { catalog_item_id: "b", qty_packages: 2 }], onList: new Set(["d"]) }).map((i) => i.name)).toEqual(["A"]);
  });
  it("quiet hours cross midnight", () => {
    const q = (h: number) => inQuietHours(h * 60, 21 * 60, 7 * 60);
    expect([q(20), q(21), q(2), q(7), q(12)]).toEqual([false, true, true, false, false]);
    expect(inQuietHours(600, 540, 660)).toBe(true);
    expect(inQuietHours(600, 0, 0)).toBe(false);
  });
});

describe("printable kit list (SPEC 3.4.4)", () => {
  const input = (lots: Lot[]) => {
    const s = stock([{ ...beans, name: "Beans & <rice>" }, water], lots);
    return { household: "Our <house>", today: TODAY, ...plan(profile(), s), lots, zones: ZONES, items: s.items as CatalogItem[] };
  };
  it("lists stock, locations and dates, escapes names, leaves the plan blank", () => {
    const html = kitListHtml(input([lot("a", "beans", "shelf", 2, 100), lot("b", "water", "pantry", 9)]));
    expect(html).toContain("Beans &amp; &lt;rice&gt;");
    expect(html).toContain("Basement &lt;shelf&gt;");
    expect(html).toContain(`best before ${addDays(TODAY, 100)}`);
    expect(html).toContain("Our &lt;house&gt;");
    expect(html).not.toContain("<h3>Pantry</h3>");
    expect(html).toContain("Out-of-area contact");
  });
  it("the signature changes with the kit, not with daily stock", () => {
    const sig = (lots: Lot[]) => kitListSignature(input(lots));
    const a = sig([lot("a", "beans", "bin", 2, 100)]);
    expect(sig([lot("a", "beans", "bin", 2, 100), lot("z", "beans", "pantry", 5)])).toBe(a);
    expect(sig([lot("a", "beans", "bin", 3, 100)])).not.toBe(a);
  });
});
