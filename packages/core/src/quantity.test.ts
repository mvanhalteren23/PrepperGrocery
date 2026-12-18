import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { encodeHlc } from "./hlc";
import { deriveQuantity, type QuantityEvent } from "./quantity";

const RUNS = { numRuns: 1000 };
const LOT = "lot-yogurt";
const OTHER = "lot-pantry";

/** Wall-clock helper: minutes after 09:00 on 2026-12-18 (Vancouver, UTC-8). */
const at = (hhmm: string, device = "pixel") => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const ms = Date.UTC(2026, 11, 18, h + 8, m);
  return encodeHlc({ wallMs: ms, counter: 0, deviceId: device });
};

let opSeq = 0;
const ev = (e: Omit<QuantityEvent, "client_op_id"> & { client_op_id?: string }): QuantityEvent => ({
  client_op_id: e.client_op_id ?? `op-${++opSeq}`,
  ...e,
});

describe("deriveQuantity — SPEC 2.3 worked example", () => {
  // Start with 6 yogurts bought at 8:00.
  const bought = ev({ event_type: "ADD", lot_id: LOT, occurred_at_hlc: at("08:00"), delta_qty: 6 });
  // Naomi eats one at 9:00 while offline (synced late).
  const eaten0900 = ev({ event_type: "CONSUME", lot_id: LOT, occurred_at_hlc: at("09:00", "naomi"), delta_qty: -1 });
  // Matt photographs the fridge at 10:00 and confirms 5 (the photo already reflects 9:00).
  const photo1000 = ev({ event_type: "SET", lot_id: LOT, occurred_at_hlc: at("10:00", "matt"), set_qty: 5 });
  // Someone eats another at 10:30.
  const eaten1030 = ev({ event_type: "CONSUME", lot_id: LOT, occurred_at_hlc: at("10:30", "naomi"), delta_qty: -1 });

  it("absorbs the 9:00 consume into the 10:00 SET and applies the 10:30 consume", () => {
    // Arrival order at the server: the 9:00 event arrives LAST.
    const result = deriveQuantity(LOT, [bought, photo1000, eaten1030, eaten0900]);
    expect(result.qty).toBe(4);
    expect(result.baseSetHlc).toBe(photo1000.occurred_at_hlc);
  });

  it("gives the same answer whatever order events arrive in", () => {
    fc.assert(
      fc.property(fc.shuffledSubarray([bought, eaten0900, photo1000, eaten1030], { minLength: 4, maxLength: 4 }), (order) => {
        expect(deriveQuantity(LOT, order).qty).toBe(4);
      }),
    );
  });

  it("without the SET, every delta counts", () => {
    expect(deriveQuantity(LOT, [bought, eaten0900, eaten1030]).qty).toBe(4);
  });
});

describe("deriveQuantity — basics", () => {
  it("is 0 with no events", () => {
    expect(deriveQuantity(LOT, [])).toEqual({ qty: 0, raw: 0, clamped: false, baseSetHlc: null });
  });

  it("ignores events for other lots", () => {
    const e = ev({ event_type: "ADD", lot_id: OTHER, occurred_at_hlc: at("08:00"), delta_qty: 3 });
    expect(deriveQuantity(LOT, [e]).qty).toBe(0);
  });

  it("clamps at zero and flags it", () => {
    const r = deriveQuantity(LOT, [
      ev({ event_type: "ADD", lot_id: LOT, occurred_at_hlc: at("08:00"), delta_qty: 1 }),
      ev({ event_type: "CONSUME", lot_id: LOT, occurred_at_hlc: at("09:00"), delta_qty: -2 }),
    ]);
    expect(r).toMatchObject({ qty: 0, raw: -1, clamped: true });
  });

  it("applies a retried op only once", () => {
    const add = ev({ event_type: "ADD", lot_id: LOT, occurred_at_hlc: at("08:00"), delta_qty: 2, client_op_id: "same" });
    expect(deriveQuantity(LOT, [add, { ...add }, { ...add }]).qty).toBe(2);
  });

  it("keeps decimals exact for open packages", () => {
    const events = [
      ev({ event_type: "ADD", lot_id: LOT, occurred_at_hlc: at("08:00"), delta_qty: 1 }),
      ...Array.from({ length: 10 }, (_, i) =>
        ev({ event_type: "CONSUME", lot_id: LOT, occurred_at_hlc: at(`09:${String(i).padStart(2, "0")}`), delta_qty: -0.1 }),
      ),
    ];
    expect(deriveQuantity(LOT, events).qty).toBe(0);
  });
});

describe("deriveQuantity — TRANSFER", () => {
  it("moves stock between lots with the same timestamp", () => {
    const events = [
      ev({ event_type: "ADD", lot_id: OTHER, occurred_at_hlc: at("08:00"), delta_qty: 4 }),
      ev({ event_type: "TRANSFER", lot_id: OTHER, to_lot_id: LOT, occurred_at_hlc: at("09:00"), delta_qty: 1 }),
    ];
    expect(deriveQuantity(OTHER, events).qty).toBe(3);
    expect(deriveQuantity(LOT, events).qty).toBe(1);
  });
});

describe("deriveQuantity — properties", () => {
  // Random event histories over two lots, with integer and half-package amounts.
  const amount = fc.integer({ min: 1, max: 20 }).map((n) => n / 2);
  const minute = fc.integer({ min: 0, max: 600 });
  const device = fc.constantFrom("matt", "naomi");
  const lot = fc.constantFrom(LOT, OTHER);
  const eventArb = fc.oneof(
    fc.record({ t: minute, d: device, lot, a: amount }).map(({ t, d, lot, a }) => ({ event_type: "ADD", lot_id: lot, t, d, delta_qty: a })),
    fc.record({ t: minute, d: device, lot, a: amount }).map(({ t, d, lot, a }) => ({ event_type: "CONSUME", lot_id: lot, t, d, delta_qty: -a })),
    fc.record({ t: minute, d: device, lot, a: amount }).map(({ t, d, lot, a }) => ({ event_type: "SET", lot_id: lot, t, d, set_qty: a })),
    fc.record({ t: minute, d: device, a: amount }).map(({ t, d, a }) => ({ event_type: "TRANSFER", lot_id: OTHER, to_lot_id: LOT, t, d, delta_qty: a })),
  );
  const historyArb = fc.uniqueArray(eventArb, { minLength: 1, maxLength: 40, selector: (e) => `${e.t}-${e.d}` }).map((list) =>
    list.map((e, i): QuantityEvent => {
      const { t, d, ...rest } = e;
      return { ...(rest as Omit<QuantityEvent, "occurred_at_hlc" | "client_op_id">), occurred_at_hlc: encodeHlc({ wallMs: 1_766_000_000_000 + t * 60_000, counter: 0, deviceId: d }), client_op_id: `p-${i}` };
    }),
  );

  it("result is independent of arrival order", () => {
    fc.assert(
      fc.property(historyArb, fc.integer(), (history, seed) => {
        const shuffled = fc.sample(fc.shuffledSubarray(history, { minLength: history.length, maxLength: history.length }), { numRuns: 1, seed })[0]!;
        for (const l of [LOT, OTHER]) expect(deriveQuantity(l, shuffled)).toEqual(deriveQuantity(l, history));
      }),
      RUNS,
    );
  });

  it("with no SETs and no clamping, transfers conserve the total across both lots", () => {
    fc.assert(
      fc.property(historyArb, (history) => {
        const noSets = history.filter((e) => e.event_type !== "SET");
        const a = deriveQuantity(LOT, noSets);
        const b = deriveQuantity(OTHER, noSets);
        fc.pre(!a.clamped && !b.clamped);
        const external = noSets
          .filter((e) => e.event_type !== "TRANSFER")
          .reduce((s, e) => s + Math.round((e.delta_qty ?? 0) * 1000), 0);
        expect(Math.round((a.qty + b.qty) * 1000)).toBe(external);
      }),
      RUNS,
    );
  });

  it("an event appended after the latest SET changes the result by exactly its delta", () => {
    fc.assert(
      fc.property(historyArb, amount, (history, a) => {
        const before = deriveQuantity(LOT, history);
        fc.pre(!before.clamped);
        const later = ev({ event_type: "ADD", lot_id: LOT, occurred_at_hlc: encodeHlc({ wallMs: 1_766_100_000_000, counter: 0, deviceId: "z" }), delta_qty: a });
        expect(deriveQuantity(LOT, [...history, later]).qty).toBeCloseTo(before.qty + a, 9);
      }),
      RUNS,
    );
  });
});
