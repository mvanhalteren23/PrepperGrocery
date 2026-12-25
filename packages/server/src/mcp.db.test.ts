/** Phone → database → MCP server → phone, against the real migrations. Runs with DATABASE_URL (pnpm test:db). */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { HlcClock, assistantBatches } from "@pantry/core";
import { EngineRepository, MemoryStore, SyncEngine, addToList, keepAssistantBatch, undoAssistantBatch } from "@pantry/sync";
import { afterAll, describe, expect, it } from "vitest";
import { asUser, makeHousehold, makePool, pgTransport } from "../../sync/src/pgHarness";
import { handleMcp } from "./mcp";

const url = process.env.DATABASE_URL;

describe.skipIf(!url)("mcp server with the real database", () => {
  const pool = makePool(url ?? "");
  afterAll(() => pool.end());

  async function phone(userId: string, householdId: string) {
    const engine = new SyncEngine({ store: new MemoryStore(), transport: pgTransport(pool, userId), clock: new HlcClock({ deviceId: randomUUID() }), householdId, userId, newId: randomUUID });
    await engine.sync();
    return { engine, repo: new EngineRepository(engine, randomUUID) };
  }

  async function claude(userId: string, householdId: string) {
    const token = `pantry_${randomBytes(32).toString("hex")}`;
    const hash = createHash("sha256").update(token).digest("hex");
    await asUser(pool, userId, (c) => c.query("insert into public.api_tokens (household_id, user_id, label, token_hash, scopes) values ($1, $2, 'Claude', decode($3, 'hex'), '{inventory:read,grocery:write,emergency:read}')", [householdId, userId, hash]));
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL("http://pantry.test/mcp"), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: (u, i) => handleMcp(new Request(u, i), {
        changed: async () => undefined,
        rpc: async (name, args) => {
          const c = await pool.connect();
          try {
            await c.query("begin; set local role service_role");
            const keys = Object.keys(args);
            const r = await c.query(`select public.${name}(${keys.map((k, n) => `${k} => $${n + 1}`).join(", ")}) as r`, keys.map((k) => (typeof args[k] === "string" ? args[k] : JSON.stringify(args[k]))));
            await c.query("commit");
            return r.rows[0].r;
          } catch (e) {
            await c.query("rollback");
            throw e;
          } finally {
            c.release();
          }
        },
      }),
    }));
    return async (name: string, args: Record<string, unknown> = {}) => JSON.parse(((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text);
  }

  it("reads what a phone synced, adds items, and a phone can undo them", async () => {
    const { household, owner, editor } = await makeHousehold(pool);
    const a = await phone(owner, household);
    const zone = await a.repo.createZone({ name: "Pantry", tier: "DAILY_PANTRY" });
    const beans = await a.repo.createCatalogItem({ name: "Black beans", category: "canned", package_unit: "count" });
    const lot = await a.repo.createLot({ catalog_item_id: beans.id, zone_id: zone.id, date_value: "2030-01-01", date_type: "BEST_BEFORE", initial_qty: 5 });
    await a.repo.recordEvent({ event_type: "CONSUME", lot_id: lot.id, delta_qty: -2 });
    await addToList(a.repo, { name: "Milk" }, "2026-12-24");
    await a.engine.sync();

    const call = await claude(editor, household);
    expect((await call("inventory_search", { query: "beans" })).items[0]).toMatchObject({ total_packages: 3, stock: [{ zone: "Pantry", date: "2030-01-01" }] });
    const res = await call("grocery_add_items", { items: [{ name: "Milk" }, { name: "Black beans" }, { name: "Cumin" }, { name: "Onions", quantity: 1.5, unit: "kg" }], source_note: "Chili" });
    expect(res.added.map((i: { name: string }) => i.name)).toEqual(["Black beans", "Cumin", "Onions"]);
    expect(res.already_on_list).toEqual([{ name: "Milk", quantity: 1 }]);
    expect((await call("grocery_list_items")).items).toHaveLength(4);
    expect((await call("emergency_get_readiness")).target_days).toBe(7);

    // Someone asks for cumin themselves before the undo: that one stays.
    await a.engine.sync();
    await addToList(a.repo, { name: "Cumin" }, "2026-12-24");
    const list = await a.repo.getMainList();
    const [batch] = assistantBatches(await a.repo.listGroceryItems(list.id));
    expect(batch).toMatchObject({ label: "Claude", note: "Chili", names: expect.arrayContaining(["Black beans", "Cumin", "Onions"]) });
    expect(await undoAssistantBatch(a.repo, batch!.batch_id)).toEqual({ removed: 2, stayed: 1 });
    await a.engine.sync();
    const b = await phone(editor, household);
    const left = await b.repo.listGroceryItems(list.id);
    expect(left.map((g) => [g.name, g.reasons.join()]).sort()).toEqual([["Cumin", "MANUAL"], ["Milk", "MANUAL"]]);
    expect(assistantBatches(left)).toEqual([]);
  });

  it("keeping a batch clears the prompt on every phone", async () => {
    const { household, owner, editor } = await makeHousehold(pool);
    await (await claude(owner, household))("grocery_add_items", { items: [{ name: "Tea" }] });
    const a = await phone(owner, household);
    const list = await a.repo.getMainList();
    await keepAssistantBatch(a.repo, assistantBatches(await a.repo.listGroceryItems(list.id))[0]!.batch_id);
    await a.engine.sync();
    const rows = await (await phone(editor, household)).repo.listGroceryItems(list.id);
    expect(rows.map((r) => r.name)).toEqual(["Tea"]);
    expect(assistantBatches(rows)).toEqual([]);
  });
});
