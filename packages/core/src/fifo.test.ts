import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fifoOrder, planFifoTake, type FifoLot } from "./fifo";

const lot = (id: string, qty: number, date_value: string | null, created_at = "2026-12-01T00:00:00Z"): FifoLot => ({ id, qty, date_value, created_at });

describe("FIFO (SPEC 2.5)", () => {
  it("takes from the earliest date first", () => {
    const plan = planFifoTake([lot("late", 3, "2027-06-01"), lot("early", 1, "2027-01-01")], 2);
    expect(plan).toEqual({ takes: [{ lot_id: "early", qty: 1 }, { lot_id: "late", qty: 1 }], shortfall: 0 });
  });

  it("breaks date ties by oldest created_at, and puts undated lots last", () => {
    const lots = [
      lot("undated", 5, null, "2026-01-01T00:00:00Z"),
      lot("newer", 1, "2027-01-01", "2026-12-10T00:00:00Z"),
      lot("older", 1, "2027-01-01", "2026-12-01T00:00:00Z"),
    ];
    expect(fifoOrder(lots).map((l) => l.id)).toEqual(["older", "newer", "undated"]);
  });

  it("reports a shortfall instead of over-taking", () => {
    expect(planFifoTake([lot("a", 1, "2027-01-01")], 3)).toEqual({ takes: [{ lot_id: "a", qty: 1 }], shortfall: 2 });
  });

  it("skips empty lots and handles half packages exactly", () => {
    const plan = planFifoTake([lot("empty", 0, "2026-12-20"), lot("open", 0.5, "2026-12-21"), lot("full", 1, "2026-12-22")], 0.75);
    expect(plan).toEqual({ takes: [{ lot_id: "open", qty: 0.5 }, { lot_id: "full", qty: 0.25 }], shortfall: 0 });
  });

  it("rejects non-positive amounts", () => {
    expect(() => planFifoTake([], 0)).toThrow(RangeError);
  });

  it("takes exactly the amount (or everything), never more than a lot holds, in FIFO order", () => {
    const lotArb = fc.record({
      qty: fc.integer({ min: 0, max: 40 }).map((n) => n / 4),
      date: fc.option(fc.integer({ min: 0, max: 60 }).map((d) => `2027-01-${String((d % 28) + 1).padStart(2, "0")}`), { nil: null }),
      created: fc.integer({ min: 0, max: 9 }).map((d) => `2026-12-0${d}T00:00:00Z`),
    });
    fc.assert(
      fc.property(fc.array(lotArb, { maxLength: 8 }), fc.integer({ min: 1, max: 80 }).map((n) => n / 4), (specs, amount) => {
        const lots = specs.map((s, i) => lot(`l${i}`, s.qty, s.date, s.created));
        const plan = planFifoTake(lots, amount);
        const total = lots.reduce((s, l) => s + l.qty, 0);
        const taken = plan.takes.reduce((s, t) => s + t.qty, 0);
        expect(taken).toBeCloseTo(Math.min(amount, total), 9);
        expect(plan.shortfall).toBeCloseTo(Math.max(0, amount - total), 9);
        for (const t of plan.takes) expect(t.qty).toBeLessThanOrEqual(lots.find((l) => l.id === t.lot_id)!.qty);
        // Every lot except possibly the last one taken is emptied completely.
        for (const t of plan.takes.slice(0, -1)) expect(t.qty).toBe(lots.find((l) => l.id === t.lot_id)!.qty);
        // Takes follow FIFO order.
        const order = fifoOrder(lots).map((l) => l.id);
        const idx = plan.takes.map((t) => order.indexOf(t.lot_id));
        expect(idx).toEqual([...idx].sort((a, b) => a - b));
      }),
      { numRuns: 1000 },
    );
  });
});
