import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { encodeHlc } from "./hlc";
import { applyRowOp, foldRowOps, isDeleted, type RowOp } from "./rowMerge";

const RUNS = { numRuns: 1000 };
const h = (t: number, d = "matt") => encodeHlc({ wallMs: 1_766_000_000_000 + t, counter: 0, deviceId: d });
const ROW = "row-1";

describe("per-field last-write-wins (SPEC 2.4)", () => {
  it("a later edit wins regardless of arrival order", () => {
    const early: RowOp = { op: "patch", row_id: ROW, hlc: h(1), field: "target_qty", value: 1 };
    const late: RowOp = { op: "patch", row_id: ROW, hlc: h(2, "naomi"), field: "target_qty", value: 3 };
    expect(foldRowOps([early, late]).get(ROW)!.values.target_qty).toBe(3);
    expect(foldRowOps([late, early]).get(ROW)!.values.target_qty).toBe(3);
  });

  it("edits to different fields both survive", () => {
    const rows = foldRowOps([
      { op: "patch", row_id: ROW, hlc: h(5), field: "is_checked", value: true },
      { op: "patch", row_id: ROW, hlc: h(1, "naomi"), field: "target_qty", value: 2 },
    ]);
    expect(rows.get(ROW)!.values).toEqual({ is_checked: true, target_qty: 2 });
  });

  it("a create commutes with later patches", () => {
    const create: RowOp = { op: "create", row_id: ROW, hlc: h(1), values: { name: "Milk", target_qty: 1 } };
    const patch: RowOp = { op: "patch", row_id: ROW, hlc: h(2), field: "target_qty", value: 2 };
    expect(foldRowOps([patch, create]).get(ROW)!.values).toEqual({ name: "Milk", target_qty: 2 });
  });

  it("delete wins when it is later than every edit", () => {
    const row = foldRowOps([
      { op: "create", row_id: ROW, hlc: h(1), values: { name: "Milk" } },
      { op: "delete", row_id: ROW, hlc: h(2, "naomi") },
    ]).get(ROW)!;
    expect(isDeleted(row)).toBe(true);
  });

  it("an edit made after the delete revives the row", () => {
    const row = foldRowOps([
      { op: "create", row_id: ROW, hlc: h(1), values: { name: "Milk" } },
      { op: "delete", row_id: ROW, hlc: h(2, "naomi") },
      { op: "patch", row_id: ROW, hlc: h(3), field: "target_qty", value: 2 },
    ]).get(ROW)!;
    expect(isDeleted(row)).toBe(false);
  });

  it("never mutates its input", () => {
    const before = { id: ROW, values: { a: 1 }, fieldHlc: { a: h(1) }, deletedHlc: null };
    const frozen = JSON.stringify(before);
    applyRowOp(before, { op: "patch", row_id: ROW, hlc: h(2), field: "a", value: 2 });
    expect(JSON.stringify(before)).toBe(frozen);
  });

  it("any arrival order of the same ops gives the same rows", () => {
    const opArb: fc.Arbitrary<RowOp> = fc.oneof(
      fc.record({ t: fc.integer({ min: 0, max: 50 }), d: fc.constantFrom("a", "b"), row: fc.constantFrom("r1", "r2"), f: fc.constantFrom("x", "y", "z"), v: fc.integer() })
        .map(({ t, d, row, f, v }) => ({ op: "patch" as const, row_id: row, hlc: h(t, d), field: f, value: v })),
      fc.record({ t: fc.integer({ min: 0, max: 50 }), d: fc.constantFrom("a", "b"), row: fc.constantFrom("r1", "r2") })
        .map(({ t, d, row }) => ({ op: "delete" as const, row_id: row, hlc: h(t, d) })),
      fc.record({ t: fc.integer({ min: 0, max: 50 }), d: fc.constantFrom("a", "b"), row: fc.constantFrom("r1", "r2"), v: fc.integer() })
        .map(({ t, d, row, v }) => ({ op: "create" as const, row_id: row, hlc: h(t, d), values: { x: v, y: v } })),
    );
    // A given HLC identifies one op (it is unique per device), so generate unique HLCs.
    const opsArb = fc.uniqueArray(opArb, { maxLength: 40, selector: (o) => o.hlc });
    fc.assert(
      fc.property(opsArb, fc.integer(), (ops, seed) => {
        const shuffled = fc.sample(fc.shuffledSubarray(ops, { minLength: ops.length, maxLength: ops.length }), { numRuns: 1, seed })[0]!;
        const a = foldRowOps(ops);
        const b = foldRowOps(shuffled);
        for (const id of ["r1", "r2"]) {
          expect(b.get(id)).toEqual(a.get(id));
          if (a.get(id)) expect(isDeleted(b.get(id)!)).toBe(isDeleted(a.get(id)!));
        }
      }),
      RUNS,
    );
  });

  it("replaying ops (retries) changes nothing", () => {
    const ops: RowOp[] = [
      { op: "create", row_id: ROW, hlc: h(1), values: { name: "Milk" } },
      { op: "patch", row_id: ROW, hlc: h(2), field: "name", value: "Oat milk" },
    ];
    expect(foldRowOps([...ops, ...ops, ...ops])).toEqual(foldRowOps(ops));
  });
});
