import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { GroceryReason } from "@pantry/contracts";
import { encodeHlc } from "./hlc";
import { applyGroceryAdds, planGroceryAdd, unionReasons, type GroceryCandidate } from "./grocery";

const RUNS = { numRuns: 500 };
const h = (t: number, d = "matt") => encodeHlc({ wallMs: 1_766_000_000_000 + t, counter: 0, deviceId: d });
const LIST = "list-main";

const item = (over: Partial<GroceryCandidate> & { id: string }): GroceryCandidate => ({
  list_id: LIST,
  catalog_item_id: null,
  name: "Milk",
  target_qty: 1,
  reasons: ["MANUAL"],
  is_checked: false,
  deleted: false,
  created_hlc: h(0),
  ...over,
});

describe("planGroceryAdd (SPEC 2.4)", () => {
  it("inserts when nothing matches", () => {
    expect(planGroceryAdd([item({ id: "a", name: "Bread" })], item({ id: "b" }))).toEqual({ kind: "insert" });
  });

  it("merges two offline adds of the same item: earliest kept, larger qty, reasons unioned", () => {
    const matt = item({ id: "m", name: "milk", target_qty: 1, reasons: ["MANUAL"], created_hlc: h(10, "matt") });
    const naomi = item({ id: "n", name: "  MILK ", target_qty: 2, reasons: ["LOW_STOCK"], created_hlc: h(5, "naomi") });
    expect(planGroceryAdd([matt], naomi)).toEqual({
      kind: "merge",
      keeper_id: "n",
      merged_ids: ["m"],
      target_qty: 2,
      reasons: ["LOW_STOCK", "MANUAL"],
    });
  });

  it("matches on catalog item before name", () => {
    const a = item({ id: "a", catalog_item_id: "cat-1", name: "Milk 2%" });
    const b = item({ id: "b", catalog_item_id: "cat-1", name: "Milk" });
    const c = item({ id: "c", catalog_item_id: "cat-2", name: "Milk" });
    expect(planGroceryAdd([a], b).kind).toBe("merge");
    expect(planGroceryAdd([a], c).kind).toBe("insert");
  });

  it("never merges with checked, deleted, or other-list rows", () => {
    const incoming = item({ id: "new" });
    expect(planGroceryAdd([item({ id: "x", is_checked: true })], incoming).kind).toBe("insert");
    expect(planGroceryAdd([item({ id: "x", deleted: true })], incoming).kind).toBe("insert");
    expect(planGroceryAdd([item({ id: "x", list_id: "other" })], incoming).kind).toBe("insert");
  });

  it("keeps reasons in a stable order", () => {
    expect(unionReasons(["MANUAL", "EMERGENCY_BUILD"], ["LOW_STOCK", "MANUAL"])).toEqual(["LOW_STOCK", "EMERGENCY_BUILD", "MANUAL"]);
  });
});

describe("applyGroceryAdds", () => {
  const visible = (rows: ReturnType<typeof applyGroceryAdds>) =>
    rows
      .filter((r) => !r.deleted)
      .map((r) => ({ id: r.id, qty: r.target_qty, reasons: r.reasons }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));

  it("re-points earlier merges when an even earlier duplicate arrives late", () => {
    const a = item({ id: "a", created_hlc: h(1) });
    const b = item({ id: "b", created_hlc: h(2) });
    const c = item({ id: "c", created_hlc: h(3) });
    const rows = applyGroceryAdds([], [b, c, a]);
    expect(rows.find((r) => r.id === "c")!.merged_into_id).toBe("a");
    expect(rows.find((r) => r.id === "b")!.merged_into_id).toBe("a");
    expect(visible(rows)).toEqual([{ id: "a", qty: 1, reasons: ["MANUAL"] }]);
  });

  it("a checked keeper does not bring the duplicate back", () => {
    const a = item({ id: "a", created_hlc: h(1) });
    const b = item({ id: "b", created_hlc: h(2) });
    const rows = applyGroceryAdds([], [a, b]).map((r) => (r.id === "a" ? { ...r, is_checked: true } : r));
    expect(rows.filter((r) => !r.deleted && !r.is_checked)).toEqual([]);
  });

  it("converges to the same list whatever order adds arrive in", () => {
    const reason = fc.constantFrom<GroceryReason>("MANUAL", "LOW_STOCK", "EMERGENCY_BUILD", "RECIPE");
    const addArb = fc.record({
      t: fc.integer({ min: 0, max: 30 }),
      d: fc.constantFrom("matt", "naomi"),
      name: fc.constantFrom("Milk", "milk ", "Bread", "Beans"),
      cat: fc.constantFrom(null, "cat-beans"),
      qty: fc.integer({ min: 1, max: 6 }),
      reasons: fc.uniqueArray(reason, { minLength: 1, maxLength: 2 }),
    });
    const addsArb = fc.uniqueArray(addArb, { maxLength: 12, selector: (a) => `${a.t}-${a.d}` }).map((list) =>
      list.map((a, i) =>
        item({ id: `i${String(i).padStart(2, "0")}`, name: a.name, catalog_item_id: a.cat, target_qty: a.qty, reasons: a.reasons, created_hlc: h(a.t, a.d) }),
      ),
    );
    const snapshot = (rows: ReturnType<typeof applyGroceryAdds>) =>
      rows
        .map((r) => ({ id: r.id, deleted: r.deleted, merged_into_id: r.merged_into_id, qty: r.target_qty, reasons: r.reasons }))
        .filter((r) => !r.deleted || r.merged_into_id)
        .sort((x, y) => (x.id < y.id ? -1 : 1))
        .map((r) => (r.deleted ? { id: r.id, merged_into_id: r.merged_into_id } : r));
    fc.assert(
      fc.property(addsArb, fc.integer(), (adds, seed) => {
        const shuffled = fc.sample(fc.shuffledSubarray(adds, { minLength: adds.length, maxLength: adds.length }), { numRuns: 1, seed })[0]!;
        expect(snapshot(applyGroceryAdds([], shuffled))).toEqual(snapshot(applyGroceryAdds([], adds)));
      }),
      RUNS,
    );
  });
});
