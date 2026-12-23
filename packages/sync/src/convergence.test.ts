/**
 * Two-device offline convergence against the real database (SPEC 8, issue #9).
 * Needs DATABASE_URL pointing at a database with the migrations applied
 * (`pnpm test:db` provides one); skipped otherwise.
 */
import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HlcClock } from "@pantry/core";
import { SyncEngine, isVisible } from "./engine";
import { MemoryStore } from "./memoryStore";
import { nodeSqliteDriver } from "./nodeSqlite";
import { SqliteStore } from "./sqliteStore";
import { EngineRepository } from "./repository";
import { loadEmergency, runEmergencyPlan, saveEmergencyProfile, confirmEntry, setEntryNeeded, snoozeReminder } from "./emergencyActions";
import { rememberProduct, stockItem } from "./captureActions";
import { makeHousehold, makePool, pgTransport } from "./pgHarness";
import type { LocalRow, LocalStore } from "./types";

type StoreFactory = () => Promise<LocalStore>;
const STORES: [string, StoreFactory, number][] = [
  ["MemoryStore", async () => new MemoryStore(), 60],
  ["SqliteStore", async () => SqliteStore.open(nodeSqliteDriver()), 25],
];

const URL = process.env.DATABASE_URL;
const pool = URL ? makePool(URL) : null;
afterAll(async () => {
  await pool?.end();
});

/** Shared virtual wall clock so tests control "time" on both phones. */
class VirtualTime {
  ms = 1_766_080_000_000;
  advance(min = 1) {
    this.ms += min * 60_000;
  }
}

async function makeDevices(makeStore: StoreFactory) {
  const { household, owner, editor } = await makeHousehold(pool!);
  const time = new VirtualTime();
  const mk = async (userId: string, deviceId: string) => {
    const transport = pgTransport(pool!, userId);
    const engine = new SyncEngine({
      store: await makeStore(),
      transport,
      clock: new HlcClock({ deviceId, now: () => time.ms }),
      householdId: household,
      userId,
      newId: randomUUID,
    });
    return { engine, transport };
  };
  return { household, time, matt: await mk(owner, "matt-pixel"), naomi: await mk(editor, "naomi-phone") };
}

const PROJECT: Record<string, string[]> = {
  storage_zones: ["name", "tier", "sort_order"],
  catalog_items: ["name"],
  inventory_lots: ["catalog_item_id", "zone_id", "date_value", "date_type"],
  grocery_list_items: ["list_id", "name", "target_qty", "reasons", "is_checked", "catalog_item_id"],
};

/** What a person would see on a device: visible rows, chosen fields, plus derived lot quantities. */
async function deviceView(engine: SyncEngine) {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [table, fields] of Object.entries(PROJECT)) {
    const rows = await engine.listVisible(table as keyof typeof PROJECT & never);
    out[table] = Object.fromEntries(rows.map((r: LocalRow) => [r.id, Object.fromEntries(fields.map((f) => [f, normalize(r.values[f])]))]));
  }
  const qty: Record<string, number> = {};
  for (const lot of await engine.listVisible("inventory_lots")) qty[lot.id] = (await engine.lotQuantity(lot.id)).qty;
  out.qty = qty;
  return out;
}

/** The same view computed from the server's tables. */
async function serverView(household: string) {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [table, fields] of Object.entries(PROJECT)) {
    const { rows } = await pool!.query(`select * from public.${table} where household_id = $1 and deleted_at is null`, [household]);
    out[table] = Object.fromEntries(rows.map((r) => [r.id, Object.fromEntries(fields.map((f) => [f, normalize(r[f])]))]));
  }
  const { rows } = await pool!.query("select id, cached_qty_packages from public.inventory_lots where household_id = $1 and deleted_at is null", [household]);
  out.qty = Object.fromEntries(rows.map((r) => [r.id, Number(r.cached_qty_packages)]));
  return out;
}

function normalize(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (typeof v === "string" && v.startsWith("{") && v.endsWith("}")) return v.slice(1, -1).split(",").filter(Boolean); // pg enum arrays
  return v;
}

async function settle(...engines: SyncEngine[]) {
  for (let i = 0; i < 3; i++) for (const e of engines) await e.sync();
}

async function mainListId(engine: SyncEngine) {
  const lists = await engine.listVisible("grocery_lists");
  return lists.find((l) => l.values.kind === "MAIN")!.id;
}

describe.skipIf(!URL).each(STORES)("two devices converge against Postgres — %s", (_store, makeStore, randomRuns) => {
  beforeAll(async () => {
    await pool!.query("select 1");
  });

  it("the spec's scenarios converge in both reconnect orders", async () => {
    for (const order of ["matt-first", "naomi-first"] as const) {
      const { household, time, matt, naomi } = await makeDevices(makeStore);
      await settle(matt.engine, naomi.engine);
      const list = await mainListId(matt.engine);

      // Shared setup while online.
      const zone = randomUUID();
      const item = randomUUID();
      const lot = randomUUID();
      await matt.engine.create("storage_zones", zone, { name: "Fridge", tier: "DAILY_FRIDGE" });
      await matt.engine.create("catalog_items", item, { name: "Greek yogurt" });
      await matt.engine.create("inventory_lots", lot, { catalog_item_id: item, zone_id: zone, date_value: "2026-12-28", date_type: "BEST_BEFORE" });
      time.advance();
      await matt.engine.recordEvent({ event_type: "ADD", lot_id: lot, delta_qty: 6, source: "MANUAL" });
      await settle(matt.engine, naomi.engine);

      // Both go offline.
      matt.transport.online = false;
      naomi.transport.online = false;

      time.advance(60); // 9:00 — Naomi eats a yogurt and adds milk
      await naomi.engine.recordEvent({ event_type: "CONSUME", lot_id: lot, delta_qty: -1, source: "MANUAL" });
      await naomi.engine.create("grocery_list_items", randomUUID(), { list_id: list, name: "milk", target_qty: 2, reasons: ["LOW_STOCK"] });
      time.advance(60); // 10:00 — Matt counts 5 yogurts from a photo, adds Milk, renames the zone
      await matt.engine.recordEvent({ event_type: "SET", lot_id: lot, set_qty: 5, source: "PHOTO_DIFF" });
      await matt.engine.create("grocery_list_items", randomUUID(), { list_id: list, name: "Milk", target_qty: 1, reasons: ["MANUAL"] });
      await matt.engine.patch("storage_zones", zone, "name", "Main fridge");
      time.advance(30); // 10:30 — Naomi eats another and renames the zone (later edit wins)
      await naomi.engine.recordEvent({ event_type: "CONSUME", lot_id: lot, delta_qty: -1, source: "MANUAL" });
      await naomi.engine.patch("storage_zones", zone, "name", "Kitchen fridge");

      matt.transport.online = true;
      naomi.transport.online = true;
      if (order === "matt-first") await settle(matt.engine, naomi.engine);
      else await settle(naomi.engine, matt.engine);

      const m = await deviceView(matt.engine);
      const n = await deviceView(naomi.engine);
      const s = await serverView(household);
      expect(m, order).toEqual(s);
      expect(n, order).toEqual(s);
      expect(s.qty![lot], `yogurt case (${order})`).toBe(4);
      expect((s.storage_zones![zone] as { name: string }).name).toBe("Kitchen fridge");
      const milk = Object.values(s.grocery_list_items!) as { name: string; target_qty: number; reasons: string[] }[];
      expect(milk, `one milk row (${order})`).toHaveLength(1);
      expect(milk[0]).toMatchObject({ name: "milk", target_qty: 2, reasons: ["LOW_STOCK", "MANUAL"] });
      expect(await matt.engine.pendingCount()).toBe(0);
      expect(await naomi.engine.pendingCount()).toBe(0);
    }
  }, 60_000);

  it("a write made offline survives a pull that happens before it is pushed", async () => {
    const { time, matt, naomi } = await makeDevices(makeStore);
    await settle(matt.engine, naomi.engine);
    const zone = randomUUID();
    await matt.engine.create("storage_zones", zone, { name: "Pantry", tier: "DAILY_PANTRY" });
    await settle(matt.engine, naomi.engine);

    time.advance();
    await naomi.engine.patch("storage_zones", zone, "sort_order", 7); // pending on Naomi's phone
    time.advance();
    await matt.engine.patch("storage_zones", zone, "name", "Pantry shelf");
    await matt.engine.sync();
    await naomi.engine.pull(); // pull only: Naomi's edit is still pending and must not be lost
    const row = await naomi.engine.getRow("storage_zones", zone);
    expect(row!.values).toMatchObject({ name: "Pantry shelf", sort_order: 7 });
    await settle(naomi.engine, matt.engine);
    expect((await matt.engine.getRow("storage_zones", zone))!.values.sort_order).toBe(7);
  }, 30_000);

  it("a rejected op is dropped locally and reported", async () => {
    const { time, matt } = await makeDevices(makeStore);
    await settle(matt.engine);
    time.advance();
    // Server-owned field: the server refuses; the local copy must not keep the bad value.
    const zone = randomUUID();
    await matt.engine.create("storage_zones", zone, { name: "Freezer", tier: "FREEZER" });
    await matt.engine.sync();
    await matt.engine.patch("storage_zones", zone, "server_seq", 1);
    const res = await matt.engine.sync();
    expect(res.rejected).toBe(1);
    expect((await matt.engine.rejectedOps())[0]!.reason).toMatch(/not writable/);
    expect((await matt.engine.getRow("storage_zones", zone))!.values.server_seq).toBeUndefined();
  }, 30_000);

  it("emergency setup, checklist, drip items and swaps made offline on both phones converge", async () => {
    const TODAY = "2026-12-23";
    for (const order of ["matt-first", "naomi-first"] as const) {
      const { household, time, matt, naomi } = await makeDevices(makeStore);
      await settle(matt.engine, naomi.engine);
      const m = new EngineRepository(matt.engine, randomUUID);
      const n = new EngineRepository(naomi.engine, randomUUID);
      expect((await m.getEmergencyProfile()).onboarded_on).toBeNull(); // the server's default row isn't "set up"
      await saveEmergencyProfile(m, { adults: 2, children: 1, pet_weights_kg: [20, 4.5], build_pace: "ONE_BIG_BUY" }, TODAY);
      const bin = await m.createZone({ name: "Bin", tier: "EMERGENCY_KIT" });
      const beans = await m.createCatalogItem({ name: "Beans", category: "canned" });
      const lot = await m.createLot({ catalog_item_id: beans.id, zone_id: bin.id, date_value: "2027-01-10", date_type: "BEST_BEFORE", initial_qty: 3 });
      await settle(matt.engine, naomi.engine);
      expect(await n.getEmergencyProfile()).toEqual(await m.getEmergencyProfile());

      matt.transport.online = naomi.transport.online = false;
      const entry = async (r: EngineRepository, key: string) => (await loadEmergency(r, TODAY)).checklist.find((e) => e.key === key)!;
      time.advance();
      await setEntryNeeded(n, await entry(n, "HOME:radio"), false, TODAY); // Naomi: we don't need a radio
      await confirmEntry(n, await entry(n, "HOME:whistle"), true, TODAY);
      time.advance();
      await confirmEntry(m, await entry(m, "HOME:whistle"), true, TODAY); // same item, same row
      await confirmEntry(m, await entry(m, "HOME:radio"), true, TODAY); // Matt ticks the radio, not knowing
      await snoozeReminder(m, "rotate", "x", 7, TODAY);
      await snoozeReminder(n, "rotate", "x", 30, TODAY);
      await m.updateEmergencyProfile({ build_pace: "DRIP" });
      await n.updateEmergencyProfile({ build_pace: "DRIP", target_days: 14 });
      await runEmergencyPlan(m, TODAY); // both phones fill the drip slots and add the beans replacement
      await runEmergencyPlan(n, TODAY);
      await m.ensureBuildList();
      await n.ensureBuildList();
      matt.transport.online = naomi.transport.online = true;
      if (order === "matt-first") await settle(matt.engine, naomi.engine);
      else await settle(naomi.engine, matt.engine);

      expect(await matt.engine.rejectedOps(), order).toEqual([]);
      expect(await naomi.engine.rejectedOps(), order).toEqual([]);
      const view = async (r: EngineRepository) => {
        const s = await loadEmergency(r, TODAY);
        return { profile: s.profile, checklist: s.checklist, readiness: s.readiness, swaps: s.swaps, states: s.states, build: s.buildList, list: s.mainRows.map((x) => [x.id, x.name, x.target_qty, x.reasons]).sort() };
      };
      const [vm, vn] = [await view(m), await view(n)];
      expect(vm, order).toEqual(vn);
      expect(vm.profile).toMatchObject({ target_days: 14, build_pace: "DRIP", pet_weights_kg: [20, 4.5] });
      expect(vm.checklist.find((e) => e.key === "HOME:radio")).toMatchObject({ needed: false });
      expect(vm.checklist.find((e) => e.key === "HOME:whistle")).toMatchObject({ satisfied: true });
      expect(vm.list.map((x) => x[1]).sort(), "no doubled drip items").toEqual(["Beans", "Drinking water (4 L jug)", "Manual can opener"]);
      expect(vm.swaps).toEqual([{ lot_id: lot.id, list_item_id: vm.list.find((x) => x[1] === "Beans")![0], state: "ON_LIST" }]);
      expect(vm.states).toHaveLength(1);
      const { rows } = await pool!.query("select count(*)::int as c from public.emergency_checklist_items where household_id = $1", [household]);
      expect(rows[0].c).toBe(2);
    }
  }, 60_000);

  it("both phones scanning the same new product offline make one item and keep all the stock", async () => {
    const { time, matt, naomi } = await makeDevices(makeStore);
    await settle(matt.engine, naomi.engine);
    const repos = [new EngineRepository(matt.engine, randomUUID), new EngineRepository(naomi.engine, randomUUID)];
    const zone = await repos[0]!.createZone({ name: "Pantry", tier: "DAILY_PANTRY" });
    await settle(matt.engine, naomi.engine);
    for (const [i, r] of repos.entries()) {
      time.advance();
      const item = await rememberProduct(r, "0036000291452", { name: i ? "Lentils (Unico)" : "Lentils", brand: null, category: "canned", package_size: 540, package_unit: "ml", kcal_per_package: null });
      await stockItem(r, item, { zone_id: zone.id, qty: i + 2, date_value: "2028-01-01", date_type: "BEST_BEFORE", source: "BARCODE" }, "2026-12-23");
    }
    await settle(naomi.engine, matt.engine);
    for (const e of [matt.engine, naomi.engine]) expect(await e.rejectedOps()).toEqual([]);
    for (const r of repos) {
      expect((await r.listCatalogItems()).map((c) => c.name)).toEqual(["Lentils (Unico)"]);
      expect((await r.listLots()).reduce((n, l) => n + l.qty_packages, 0)).toBe(5);
    }
  }, 30_000);

  it("random offline histories converge on both devices and the server", async () => {
    type Action =
      | { who: 0 | 1; kind: "rename"; zone: 0 | 1; name: string }
      | { who: 0 | 1; kind: "add"; name: string; qty: number }
      | { who: 0 | 1; kind: "check" | "remove"; pick: number }
      | { who: 0 | 1; kind: "consume" | "stock"; lot: 0 | 1; qty: number }
      | { who: 0 | 1; kind: "transfer"; qty: number }
      | { who: 0 | 1; kind: "sync" | "pull" }
      | { kind: "tick"; min: number };
    const who = fc.constantFrom<0 | 1>(0, 1);
    const action: fc.Arbitrary<Action> = fc.oneof(
      fc.record({ who, kind: fc.constant("rename" as const), zone: fc.constantFrom<0 | 1>(0, 1), name: fc.constantFrom("A", "b", "Z", "fridge") }),
      fc.record({ who, kind: fc.constant("add" as const), name: fc.constantFrom("Milk", "milk", "Bread", "Beans"), qty: fc.integer({ min: 1, max: 4 }) }),
      fc.record({ who, kind: fc.constantFrom("check" as const, "remove" as const), pick: fc.nat(10) }),
      fc.record({ who, kind: fc.constantFrom("consume" as const, "stock" as const), lot: fc.constantFrom<0 | 1>(0, 1), qty: fc.integer({ min: 1, max: 6 }) }),
      fc.record({ who, kind: fc.constant("transfer" as const), qty: fc.integer({ min: 1, max: 3 }) }),
      fc.record({ who, kind: fc.constantFrom("sync" as const, "pull" as const) }),
      fc.record({ kind: fc.constant("tick" as const), min: fc.integer({ min: 0, max: 30 }) }),
    );

    await fc.assert(
      fc.asyncProperty(fc.array(action, { minLength: 5, maxLength: 30 }), async (actions) => {
        const { household, time, matt, naomi } = await makeDevices(makeStore);
        const devs = [matt.engine, naomi.engine];
        await settle(...devs);
        const list = await mainListId(matt.engine);
        const zones = [randomUUID(), randomUUID()];
        const item = randomUUID();
        const lots = [randomUUID(), randomUUID()];
        await matt.engine.create("storage_zones", zones[0]!, { name: "Fridge", tier: "DAILY_FRIDGE" });
        await matt.engine.create("storage_zones", zones[1]!, { name: "Basement", tier: "LONG_TERM" });
        await matt.engine.create("catalog_items", item, { name: "Beans" });
        await matt.engine.create("inventory_lots", lots[0]!, { catalog_item_id: item, zone_id: zones[0], date_value: "2027-01-01", date_type: "BEST_BEFORE" });
        await matt.engine.create("inventory_lots", lots[1]!, { catalog_item_id: item, zone_id: zones[1], date_type: "NONE" });
        await matt.engine.recordEvent({ event_type: "ADD", lot_id: lots[1]!, delta_qty: 5, source: "MANUAL" });
        await settle(...devs);

        for (const a of actions) {
          if (a.kind === "tick") {
            time.advance(a.min);
            continue;
          }
          const e = devs[a.who]!;
          switch (a.kind) {
            case "rename":
              await e.patch("storage_zones", zones[a.zone]!, "name", a.name);
              break;
            case "add":
              await e.create("grocery_list_items", randomUUID(), { list_id: list, name: a.name, target_qty: a.qty, reasons: ["MANUAL"] });
              break;
            case "check":
            case "remove": {
              const visible = (await e.listVisible("grocery_list_items")).sort((x, y) => (x.id < y.id ? -1 : 1));
              const target = visible[a.pick % Math.max(visible.length, 1)];
              if (!target) break;
              if (a.kind === "check") await e.patch("grocery_list_items", target.id, "is_checked", true);
              else await e.remove("grocery_list_items", target.id);
              break;
            }
            case "consume":
              await e.recordEvent({ event_type: "CONSUME", lot_id: lots[a.lot]!, delta_qty: -a.qty, source: "MANUAL" });
              break;
            case "stock":
              await e.recordEvent({ event_type: "SET", lot_id: lots[a.lot]!, set_qty: a.qty, source: "PHOTO_DIFF" });
              break;
            case "transfer":
              await e.recordEvent({ event_type: "TRANSFER", lot_id: lots[1]!, to_lot_id: lots[0]!, delta_qty: a.qty, source: "MANUAL" });
              break;
            case "sync":
              await e.sync();
              break;
            case "pull": // pull without pushing: this device's pending edits must survive
              await e.pull();
              break;
          }
          time.advance(0.01); // keep wall time moving a little between actions
        }

        await settle(...devs);
        const s = await serverView(household);
        expect(await deviceView(matt.engine)).toEqual(s);
        expect(await deviceView(naomi.engine)).toEqual(s);
        expect((await matt.engine.rejectedOps()).length + (await naomi.engine.rejectedOps()).length).toBe(0);
        // Parity: the TypeScript rule and the SQL rule give the same quantity for every lot.
        for (const lot of lots) expect((await matt.engine.lotQuantity(lot)).qty).toBe(s.qty![lot]);
      }),
      { numRuns: randomRuns },
    );
  }, 300_000);
});

describe("isVisible", () => {
  it("hides merged rows even if not deleted by HLC", () => {
    expect(isVisible({ id: "x", values: { merged_into_id: "y" }, fieldHlc: {}, deletedHlc: null })).toBe(false);
    expect(isVisible({ id: "x", values: {}, fieldHlc: {}, deletedHlc: null })).toBe(true);
  });
});
