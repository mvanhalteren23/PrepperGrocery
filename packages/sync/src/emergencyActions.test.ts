import { randomUUID } from "node:crypto";
import { FOOD_SUGGESTIONS, WATER_PACKAGE, addDays, gapKeyOf, gapNote, isSnoozed, kitListSignature } from "@pantry/core";
import { describe, expect, it } from "vitest";
import { addToList } from "./actions";
import { createMemoryRepository, seedDevHousehold } from "./devSeed";
import {
  addAllMissing, addChecklistItemToList, checkDrift, confirmEntry, confirmPurchase, linkEntry, loadEmergency, moveToDaily, planDigests, putAway, putAwayDefaults, replaceLot, runEmergencyPlan,
  saveEmergencyProfile, setEntryNeeded, snoozeListItem, snoozeReminder, swapFood, undoPurchase,
} from "./emergencyActions";

const TODAY = "2026-12-23";

/** Two adults, a child and a 20 kg dog, 7 days; the sample home has 24 L of water and 4 cans in the bin. */
async function household(patch: Parameters<typeof saveEmergencyProfile>[1] = {}) {
  const repo = await createMemoryRepository(randomUUID);
  await seedDevHousehold(repo, TODAY);
  await saveEmergencyProfile(repo, { adults: 2, children: 1, pet_weights_kg: [20], ...patch }, TODAY);
  const state = () => loadEmergency(repo, TODAY);
  const open = async () => (await state()).mainRows.filter((r) => !r.is_checked && !isSnoozed(r, TODAY));
  const row = async (name: string) => (await state()).mainRows.find((r) => r.name === name)!;
  const entry = async (key: string) => (await state()).checklist.find((e) => e.key === key)!;
  const buildNames = async () => (await open()).filter((r) => r.reasons.includes("EMERGENCY_BUILD")).map((r) => r.name).sort();
  const buy = async (name: string) => {
    await repo.updateGroceryItem((await row(name)).id, { is_checked: true });
    return row(name);
  };
  return { repo, state, open, row, entry, buildNames, buy };
}

describe("setup and DRIP", () => {
  it("nothing is added before setup; setup fills two slots", async () => {
    const repo = await createMemoryRepository(randomUUID);
    await seedDevHousehold(repo, TODAY);
    expect((await runEmergencyPlan(repo, TODAY)).added).toBe(0);
    const h = await household();
    expect(await h.buildNames()).toEqual([WATER_PACKAGE.name, "Manual can opener"]);
    expect((await h.row(WATER_PACKAGE.name)).target_qty).toBe(4); // a day's water, 12.6 L
    const s = await h.state();
    expect([s.readiness.water_l, s.readiness.kcal]).toEqual([24, 4 * 300 + 2 * 300]); // chickpeas in the bin, black beans in the basement
  });

  it("running again, even at the same time, adds nothing more", async () => {
    const h = await household();
    await Promise.all([runEmergencyPlan(h.repo, TODAY), runEmergencyPlan(h.repo, TODAY)]);
    await runEmergencyPlan(h.repo, addDays(TODAY, 3));
    expect(await h.buildNames()).toHaveLength(2);
    expect((await h.row(WATER_PACKAGE.name)).target_qty).toBe(4);
  });

  it("buying the can opener ticks the checklist; the next item comes the next day", async () => {
    const h = await household();
    await confirmPurchase(h.repo, await h.buy("Manual can opener"), TODAY);
    expect(await h.entry("HOME:manual_can_opener")).toMatchObject({ satisfied: true, next_review_date: addDays(TODAY, 365) });
    expect(await h.buildNames()).toEqual([WATER_PACKAGE.name]);
    await runEmergencyPlan(h.repo, addDays(TODAY, 1));
    expect(await h.buildNames()).toEqual([FOOD_SUGGESTIONS[0]!.name, WATER_PACKAGE.name]);
    // Unticked by mistake: the checklist goes back too.
    await undoPurchase(h.repo, await h.row("Manual can opener"), TODAY);
    expect(await h.entry("HOME:manual_can_opener")).toMatchObject({ satisfied: false });
  });

  it("putting water away counts it, sizes the new item and asks for more", async () => {
    const h = await household();
    const row = await h.buy(WATER_PACKAGE.name);
    const d = await putAwayDefaults(h.repo, row, TODAY);
    expect(d).toMatchObject({ gapKey: "water", confirmOnly: false, newItem: { category: "water", package_size: 4000 }, zone: { name: "Emergency bin" }, qty: 4 });
    await putAway(h.repo, row, { zone_id: d.zone!.id, qty: 4, date_value: null, date_type: "NONE" }, TODAY);
    expect((await h.state()).readiness.water_l).toBe(40);
    expect((await h.open()).filter((r) => r.name === WATER_PACKAGE.name)).toHaveLength(1);
  });

  it("a row put away and then unticked doesn't snowball", async () => {
    const h = await household();
    const row = await h.buy(WATER_PACKAGE.name);
    await putAway(h.repo, row, { zone_id: (await h.repo.listZones()).find((z) => z.name === "Emergency bin")!.id, qty: 4, date_value: null, date_type: "NONE" }, TODAY);
    await h.repo.updateGroceryItem(row.id, { is_checked: false });
    await undoPurchase(h.repo, (await h.state()).mainRows.find((r) => r.id === row.id)!, TODAY);
    for (let i = 0; i < 4; i++) await runEmergencyPlan(h.repo, TODAY);
    for (const r of await h.open()) expect(r.target_qty).toBeLessThanOrEqual(8);
  });

  it("a consumable links itself to the checklist once it's in the emergency zone", async () => {
    const h = await household();
    const e = await h.entry("HOME:garbage_bags");
    await addChecklistItemToList(h.repo, e, TODAY);
    await addChecklistItemToList(h.repo, e, TODAY);
    expect(await h.row("Garbage bags")).toMatchObject({ target_qty: 1, reasons: ["EMERGENCY_GAP"] });
    const row = await h.buy("Garbage bags");
    const d = await putAwayDefaults(h.repo, row, TODAY);
    await putAway(h.repo, row, { zone_id: d.zone!.id, qty: 1, date_value: null, date_type: "NONE" }, TODAY);
    expect(await h.entry("HOME:garbage_bags")).toMatchObject({ satisfied: true, linked_name: "Garbage bags" });
  });

  it("snoozing hides an item and lets the next one in; adding it by hand brings it back", async () => {
    const h = await household();
    await snoozeListItem(h.repo, (await h.row("Manual can opener")).id, 7, TODAY);
    expect(await h.buildNames()).toEqual([FOOD_SUGGESTIONS[0]!.name, WATER_PACKAGE.name]);
    await addToList(h.repo, { name: "manual can opener" }, TODAY);
    expect((await h.open()).map((r) => r.name)).toContain("Manual can opener");
  });

  it("pausing keeps what's listed and adds nothing new", async () => {
    const h = await household();
    await saveEmergencyProfile(h.repo, { paused: true }, TODAY);
    expect(await h.buildNames()).toHaveLength(2);
    await confirmPurchase(h.repo, await h.buy("Manual can opener"), TODAY);
    expect(await h.buildNames()).toEqual([WATER_PACKAGE.name]);
  });

  it("swapping a food keeps roughly the same calories and still fills the gap", async () => {
    const h = await household();
    await confirmPurchase(h.repo, await h.buy("Manual can opener"), addDays(TODAY, -1));
    await runEmergencyPlan(h.repo, TODAY);
    const row = await h.row(FOOD_SUGGESTIONS[0]!.name);
    const pb = FOOD_SUGGESTIONS.find((f) => f.slug === "peanut_butter")!;
    await swapFood(h.repo, row, pb);
    expect(await h.row(pb.name)).toMatchObject({ target_qty: 1, source_note: gapNote("food") });
    await runEmergencyPlan(h.repo, TODAY);
    expect(await h.buildNames()).toEqual([WATER_PACKAGE.name, pb.name].sort());
  });

  it("refuses impossible households", async () => {
    const h = await household();
    await expect(saveEmergencyProfile(h.repo, { adults: 0, children: 0 }, TODAY)).rejects.toThrow(/at least one person/);
    await expect(saveEmergencyProfile(h.repo, { target_days: 0 }, TODAY)).rejects.toThrow(/365/);
    await expect(saveEmergencyProfile(h.repo, { pet_weights_kg: [0] }, TODAY)).rejects.toThrow(/weight/);
  });
});

describe("other paces", () => {
  it("ONE_BIG_BUY puts everything on its own list, once", async () => {
    const h = await household({ build_pace: "ONE_BIG_BUY" });
    expect(await h.buildNames()).toEqual([]);
    expect(await addAllMissing(h.repo, TODAY, "BUILD_LIST")).toBeGreaterThan(30);
    expect(await addAllMissing(h.repo, TODAY, "BUILD_LIST")).toBe(0);
    const s = await h.state();
    expect(s.buildRows.find((r) => r.name === WATER_PACKAGE.name)!.target_qty).toBe(17); // (88.2 - 24) / 4
    const covered = new Set(s.buildRows.map((r) => gapKeyOf(r, s.checklist)));
    expect(s.gaps.filter((g) => !covered.has(g.key))).toEqual([]);
  });

  it("OVER_TIME adds one bundle per interval and spreads the rest to the finish date", async () => {
    const h = await household({ build_pace: "OVER_TIME", target_completion_date: addDays(TODAY, 28) });
    const first = await h.buildNames();
    expect(first.length).toBeGreaterThan(0);
    expect((await h.state()).profile.last_bundle_on).toBe(TODAY);
    await runEmergencyPlan(h.repo, TODAY);
    await runEmergencyPlan(h.repo, addDays(TODAY, 6));
    expect(await h.buildNames()).toEqual(first);
    const before = (await h.row(WATER_PACKAGE.name)).target_qty;
    for (const d of [7, 14, 21, 28]) await runEmergencyPlan(h.repo, addDays(TODAY, d));
    const s = await loadEmergency(h.repo, addDays(TODAY, 28));
    expect(before).toBeLessThanOrEqual(17);
    expect((await h.row(WATER_PACKAGE.name)).target_qty).toBe(17); // unbought water adds up, never doubles
    expect(s.bundles).toEqual([]); // everything is on the list by the finish date
  });
});

describe("rotation (SPEC 3.3.2)", () => {
  it("adds a replacement, keeps counting the old cans, then offers them to the pantry", async () => {
    const h = await household();
    const row = await h.row("Chickpeas"); // 40 days left
    expect(row).toMatchObject({ target_qty: 4, reasons: ["EXPIRY_REPLACEMENT"] });
    const kcal = (await h.state()).readiness.kcal;
    const bought = await h.buy("Chickpeas");
    const d = await putAwayDefaults(h.repo, bought, TODAY);
    expect([d.zone!.name, d.gapKey]).toEqual(["Emergency bin", null]);
    const { oldLots } = await putAway(h.repo, bought, { zone_id: d.zone!.id, qty: 4, date_value: "2028-12-01", date_type: "BEST_BEFORE" }, TODAY);
    expect(oldLots).toHaveLength(1);
    expect((await h.state()).readiness.kcal).toBe(kcal); // swapped, not doubled
    expect(await moveToDaily(h.repo, oldLots)).toBe("Kitchen pantry");
    const after = await h.state();
    expect(after.readiness.kcal).toBe(kcal);
    expect(after.rotation).toEqual([]);
  });

  it("a replacement taken off the list isn't added again unless asked; snoozing holds it back", async () => {
    const h = await household();
    await h.repo.deleteGroceryItem((await h.row("Chickpeas")).id);
    await runEmergencyPlan(h.repo, TODAY);
    expect(await h.row("Chickpeas")).toBeUndefined();
    const [r] = (await h.state()).rotation;
    expect(r!.swap).toBe("REMOVED");
    await replaceLot(h.repo, r!.lot_id);
    expect(await h.row("Chickpeas")).toBeDefined();

    const repo = await createMemoryRepository(randomUUID);
    await seedDevHousehold(repo, TODAY);
    await snoozeReminder(repo, "rotate", (await loadEmergency(repo, TODAY)).rotation[0]!.lot_id, 7, TODAY);
    expect((await runEmergencyPlan(repo, TODAY)).replacements).toBe(0);
    expect((await runEmergencyPlan(repo, addDays(TODAY, 7))).replacements).toBe(1);
  });
});

describe("checklist and drift", () => {
  it("already owning something, or not needing it, takes it off the list", async () => {
    const h = await household();
    await confirmEntry(h.repo, await h.entry("HOME:manual_can_opener"), true, TODAY);
    expect(await h.row("Manual can opener")).toBeUndefined();
    await addChecklistItemToList(h.repo, await h.entry("HOME:radio"), TODAY);
    await setEntryNeeded(h.repo, await h.entry("HOME:radio"), false, TODAY);
    expect(await h.row("Wind-up or battery radio")).toBeUndefined();
    await setEntryNeeded(h.repo, await h.entry("HOME:radio"), true, TODAY);
    expect(await h.entry("HOME:radio")).toMatchObject({ needed: true, satisfied: false });
    await expect(linkEntry(h.repo, await h.entry("HOME:radio"), randomUUID())).rejects.toThrow(/consumable/);
    await expect(confirmEntry(h.repo, await h.entry("HOME:garbage_bags"), true, TODAY)).rejects.toThrow(/inventory/);
  });

  it("plans a week of morning digests that follow the dates", async () => {
    const h = await household();
    const plan = (over = {}) => planDigests(h.repo, { today: TODAY, includeToday: false, days: 7, printed: null, ...over });
    const week = await plan();
    expect(week.map((d) => d.date)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => addDays(TODAY, n)));
    expect(week[0]!.body).toMatch(/^Use first: .*Spinach/);
    expect(week[0]!.body).not.toMatch(/Chickpeas/); // the replacement is already on the list
    expect((await plan({ includeToday: true }))[0]!.date).toBe(TODAY);
    const signature = kitListSignature(await h.state());
    const mentions = async (printed: object) => (await plan({ printed })).filter((d) => /kit list is out of date/.test(d.body)).map((d) => d.date);
    expect(await mentions({ signature, date: addDays(TODAY, -27) })).toEqual([]);
    expect(await mentions({ signature: "old", date: addDays(TODAY, -27) })).toEqual([addDays(TODAY, 3)]);
  });

  it("alerts once when water drops below target, and not when settings change", async () => {
    const h = await household({ target_days: 1 }); // 24 L covers a day
    const lot = (await h.state()).lots.find((l) => l.qty_packages === 6)!;
    expect(await checkDrift(h.repo, TODAY)).toBeNull();
    await h.repo.recordEvent({ event_type: "CONSUME", lot_id: lot.id, delta_qty: -4 }); // 8 L left
    expect((await checkDrift(h.repo, TODAY))!.body).toBe("Water covers 0 of 1 days. Tap to review what's missing.");
    expect(await checkDrift(h.repo, TODAY)).toBeNull();
    await h.repo.recordEvent({ event_type: "ADD", lot_id: lot.id, delta_qty: 10 });
    expect(await checkDrift(h.repo, TODAY)).toBeNull();
    await saveEmergencyProfile(h.repo, { target_days: 30 }, TODAY);
    expect(await checkDrift(h.repo, TODAY)).toBeNull();
  });
});
