import { describe, expect, it } from "vitest";
import type { SyncOp } from "@pantry/contracts";
import { MemoryStore } from "./memoryStore";
import { nodeSqliteDriver } from "./nodeSqlite";
import { SqliteStore } from "./sqliteStore";
import type { LocalStore, StoredEvent } from "./types";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const H = "001766080000000-0000-dev";

const event = (n: number, lot: string, extra: Partial<StoredEvent> = {}): StoredEvent =>
  ({
    id: U(100 + n),
    household_id: U(1),
    lot_id: lot,
    actor_user_id: U(2),
    source: "MANUAL",
    client_op_id: U(200 + n),
    occurred_at_hlc: H,
    event_type: "ADD",
    delta_qty: 1,
    ...extra,
  }) as StoredEvent;

const op = (n: number): SyncOp => ({ op: "delete", client_op_id: U(300 + n), household_id: U(1), hlc: H, table: "staples", row_id: U(400 + n) });

const stores: [string, () => Promise<LocalStore>][] = [
  ["MemoryStore", async () => new MemoryStore()],
  ["SqliteStore", async () => SqliteStore.open(nodeSqliteDriver())],
];

describe.each(stores)("%s conforms to LocalStore", (_name, make) => {
  it("stores, lists and deletes rows per table, with copies not references", async () => {
    const s = await make();
    const row = { id: U(10), values: { name: "Fridge", n: 1.5, tags: ["a"] }, fieldHlc: { name: H }, deletedHlc: null, base: null };
    await s.putRow("storage_zones", row);
    row.values.name = "mutated";
    expect((await s.getRow("storage_zones", U(10)))!.values).toEqual({ name: "Fridge", n: 1.5, tags: ["a"] });
    expect(await s.getRow("catalog_items", U(10))).toBeUndefined();
    await s.putRow("storage_zones", { ...row, values: { name: "Pantry" } });
    expect((await s.listRows("storage_zones")).map((r) => r.values.name)).toEqual(["Pantry"]);
    await s.deleteRow("storage_zones", U(10));
    expect(await s.listRows("storage_zones")).toEqual([]);
  });

  it("de-duplicates events by client_op_id and filters by either lot of a transfer", async () => {
    const s = await make();
    expect(await s.addEvent(event(1, U(50)))).toBe(true);
    expect(await s.addEvent(event(1, U(50)))).toBe(false);
    await s.addEvent(event(2, U(51), { event_type: "TRANSFER", to_lot_id: U(50), delta_qty: 1 } as Partial<StoredEvent>));
    await s.addEvent(event(3, U(52)));
    expect((await s.listEvents({ lot_id: U(50) })).map((e) => e.client_op_id).sort()).toEqual([U(201), U(202)]);
    expect(await s.listEvents()).toHaveLength(3);
    await s.deleteEvent(U(201));
    expect(await s.listEvents({ lot_id: U(50) })).toHaveLength(1);
  });

  it("keeps the outbox in order and removes acknowledged ops", async () => {
    const s = await make();
    for (const n of [1, 2, 3]) await s.enqueue(op(n));
    expect((await s.peekOps(2)).map((o) => o.client_op_id)).toEqual([U(301), U(302)]);
    expect((await s.peekOps(Number.MAX_SAFE_INTEGER)).length).toBe(3);
    await s.removeOps([U(302)]);
    expect((await s.peekOps(10)).map((o) => o.client_op_id)).toEqual([U(301), U(303)]);
    expect(await s.pendingCount()).toBe(2);
  });

  it("records rejected ops and metadata", async () => {
    const s = await make();
    await s.addRejected({ op: op(9), reason: "nope" });
    expect(await s.listRejected()).toEqual([{ op: op(9), reason: "nope" }]);
    expect(await s.getMeta("cursor")).toBeNull();
    await s.setMeta("cursor", "41");
    await s.setMeta("cursor", "42");
    expect(await s.getMeta("cursor")).toBe("42");
  });
});

describe("SqliteStore transactions", () => {
  it("rolls back everything when the body throws", async () => {
    const s = await SqliteStore.open(nodeSqliteDriver());
    await expect(
      s.transaction(async () => {
        await s.enqueue(op(1));
        await s.setMeta("cursor", "7");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await s.pendingCount()).toBe(0);
    expect(await s.getMeta("cursor")).toBeNull();
  });

  it("runs concurrent transactions one after another and allows nesting", async () => {
    const s = await SqliteStore.open(nodeSqliteDriver());
    await Promise.all(
      [1, 2, 3, 4].map((n) =>
        s.transaction(async () => {
          await s.enqueue(op(n));
          await s.transaction(async () => s.setMeta(`k${n}`, "v"));
        }),
      ),
    );
    expect(await s.pendingCount()).toBe(4);
    expect(await s.getMeta("k3")).toBe("v");
  });

  it("re-opening an existing database keeps its data", async () => {
    const driver = nodeSqliteDriver();
    const a = await SqliteStore.open(driver);
    await a.enqueue(op(1));
    const b = await SqliteStore.open(driver);
    expect(await b.pendingCount()).toBe(1);
  });
});
