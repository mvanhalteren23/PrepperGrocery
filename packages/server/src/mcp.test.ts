/** The MCP server through the real client, in both protocol versions, against a stand-in database. */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { assistantBatches } from "@pantry/core";
import { describe, expect, it, vi } from "vitest";
import { handleMcp, hashToken, type McpDeps } from "./mcp";

const TOKEN = `pantry_${"ab".repeat(32)}`;
const HOUSE = "00000000-0000-4000-8000-0000000000a1";
const USER = "00000000-0000-4000-8000-0000000000a2";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hlc = "001700000000000-0000-phone";
const row = (table: string, n: number, values: Record<string, unknown>) => ({ table, row: { id: id(n), household_id: HOUSE, field_hlc: Object.fromEntries(Object.keys(values).map((k) => [k, hlc])), deleted_at: null, ...values } });
const lot = (n: number, item: number, zone: number, qty: number, date: string | null) =>
  row("inventory_lots", n, { catalog_item_id: id(item), zone_id: id(zone), date_value: date, date_type: date ? "BEST_BEFORE" : "NONE", cached_qty_packages: qty });

const ROWS = [
  row("storage_zones", 1, { name: "Pantry", tier: "DAILY_PANTRY", sort_order: 0 }),
  row("storage_zones", 2, { name: "Basement", tier: "LONG_TERM", sort_order: 1 }),
  row("catalog_items", 10, { name: "Black beans", brand: "Unico", category: "canned", package_size: 540, package_unit: "ml" }),
  row("catalog_items", 11, { name: "Rice", category: "dry_goods", package_unit: "count" }),
  lot(20, 10, 1, 2, "2026-12-30"),
  lot(21, 10, 2, 6.5, "2028-01-01"),
  lot(22, 11, 1, 1, "2026-12-20"),
  row("grocery_lists", 30, { name: "Groceries", kind: "MAIN" }),
  row("grocery_list_items", 40, { list_id: id(30), name: "Milk", target_qty: 2, reasons: ["MANUAL"], store_type: "GROCERY", is_checked: false }),
];

function setup(scopes = ["inventory:read", "grocery:write", "emergency:read"], failAdd?: string) {
  const ops: { row_id: string; values: Record<string, unknown> }[] = [];
  const changed = vi.fn(async () => undefined);
  const deps: McpDeps = {
    rpc: async (name, args) => {
      if (args.p_token_hash !== (await hashToken(TOKEN))) return null;
      if (name === "mcp_authenticate") return { household_id: HOUSE, user_id: USER, label: "Claude", scopes, timezone: "America/Vancouver" };
      if (name === "mcp_read") return ROWS;
      if (failAdd) throw new Error(failAdd);
      ops.push(...(args.p_ops as typeof ops));
      return { accepted: (args.p_ops as { client_op_id: string }[]).map((o) => o.client_op_id), duplicates: [], rejected: [] };
    },
    changed,
    now: () => new Date("2026-12-24T20:00:00Z"),
  };
  return { deps, ops, changed };
}

async function connect(deps: McpDeps, mode: "legacy" | "auto" = "auto", token = TOKEN) {
  const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode } });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://pantry.test/mcp"), { fetch: (u, i) => handleMcp(new Request(u, i), deps), requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]!.text;
    return r.isError ? { failed: text } : JSON.parse(text);
  };
  return { client, call };
}

describe("mcp server", () => {
  it("refuses a missing, malformed or unknown token", async () => {
    const { deps } = setup();
    const post = (auth?: string) => handleMcp(new Request("http://x/", { method: "POST", body: "{}", headers: auth ? { Authorization: auth } : {} }), deps);
    for (const a of [undefined, "Bearer nope", `Bearer pantry_${"0".repeat(64)}`, TOKEN]) {
      const r = await post(a);
      expect([r.status, r.headers.get("www-authenticate")]).toEqual([401, "Bearer"]);
    }
  });

  it.each(["legacy", "auto"] as const)("works with %s clients", async (mode) => {
    const { client, call } = await connect(setup().deps, mode);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["inventory_search", "inventory_get_expiring", "grocery_list_items", "grocery_add_items", "emergency_get_readiness"]);
    expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name)).toEqual(["grocery_add_items"]);
    expect((await call("inventory_search", { query: "beans" })).found).toBe(1);
  });

  it("offers only the tools the token allows", async () => {
    const { client } = await connect(setup(["emergency:read"]).deps);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["emergency_get_readiness"]);
  });

  it("searches by words, place and date", async () => {
    const { call } = await connect(setup().deps);
    expect(await call("inventory_search", { query: "unico BEANS" })).toEqual({
      found: 1,
      items: [{ name: "Black beans", brand: "Unico", category: "canned", package: "540 ml", total_packages: 8.5, stock: [
        { zone: "Pantry", packages: 2, date: "2026-12-30", date_note: "Best before in 6 days" },
        { zone: "Basement", packages: 6.5, date: "2028-01-01", date_note: "Best before in 373 days" },
      ] }],
    });
    expect((await call("inventory_search", { zones: ["basement"] })).items.map((i: { total_packages: number }) => i.total_packages)).toEqual([6.5]);
    expect((await call("inventory_get_expiring", { days_ahead: 7 })).items.map((i: { name: string; days_left: number }) => [i.name, i.days_left])).toEqual([["Rice", -4], ["Black beans", 6]]);
    expect((await call("inventory_get_expiring", { days_ahead: 7, tiers: ["LONG_TERM"] })).found).toBe(0);
  });

  it("adds what's missing, leaves what's there, and warns about stock at home", async () => {
    const { deps, ops, changed } = setup();
    const { call } = await connect(deps);
    const r = await call("grocery_add_items", { items: [{ name: "Black Beans", quantity: 2 }, { name: " milk " }, { name: "Cumin" }, { name: "cumin" }], source_note: "Chili on Saturday" });
    expect(r.added).toEqual([{ name: "Black Beans", quantity: 2, unit: null, at_home: "You already have 8.5 across 2 places, earliest dated in 6 days." }, { name: "Cumin", quantity: 1, unit: null }]);
    expect(r.already_on_list.map((i: { name: string }) => i.name)).toEqual(["Milk", "Cumin"]);
    expect(changed).toHaveBeenCalledWith(HOUSE);
    expect(ops).toHaveLength(2);
    expect(ops[0]!.values).toMatchObject({ list_id: id(30), catalog_item_id: id(10), reasons: ["API"] });
    const rows = ops.map((o) => ({ ...o.values, id: o.row_id, is_checked: false }) as unknown as Parameters<typeof assistantBatches>[0][number]);
    expect(assistantBatches(rows)).toMatchObject([{ label: "Claude", note: "Chili on Saturday", names: ["Black Beans", "Cumin"] }]);
  });

  it("explains limits and hides internal errors", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const add = async (fail: string) => (await (await connect(setup(undefined, fail).deps)).call("grocery_add_items", { items: [{ name: "Cumin" }] })).failed;
    expect(await add("RATE_LIMIT")).toMatch(/60 items an hour/);
    expect(await add("relation secret_table")).toBe("Something went wrong reading the pantry. Nothing was changed.");
    quiet.mockRestore();
  });

  it("refuses more than 25 items, control characters and silly quantities", async () => {
    const { deps, ops } = setup();
    const { client } = await connect(deps);
    for (const items of [Array.from({ length: 26 }, (_, i) => ({ name: `Item ${i}` })), [{ name: "a\nb" }], [{ name: "x", quantity: 0 }], [{ name: "x", quantity: 5000 }], [{ name: "  " }]]) {
      const r = await client.callTool({ name: "grocery_add_items", arguments: { items } }).catch(() => ({ isError: true }));
      expect(r.isError).toBe(true);
    }
    expect(ops).toHaveLength(0);
  });

  it("reports readiness from the app's own calculation", async () => {
    const { deps } = setup();
    const base = deps.rpc;
    const profile = { region_code: "CA-BC", target_days: 7, adults: 2, children: 0, infants: 0, pet_weights_kg: [], heat_multiplier: 1, onboarded_on: "2026-12-01", build_pace: "STEADY" };
    deps.rpc = async (n, a) => (n === "mcp_read" ? [...ROWS, { table: "emergency_profiles", row: { household_id: HOUSE, field_hlc: {}, ...profile } }] : base(n, a));
    const r = await (await connect(deps)).call("emergency_get_readiness");
    expect(r).toMatchObject({ set_up: true, target_days: 7, water: { days: 0, litres: 0 } });
    expect(r.food.kcal).toBeGreaterThan(0);
    expect(r.checklist.missing.length).toBe(r.checklist.needed);
  });
});
