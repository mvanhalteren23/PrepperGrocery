import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HlcString } from "@pantry/contracts";
import { ClockDriftError, HlcClock, compareHlc, decodeHlc, encodeHlc } from "./hlc";

const RUNS = { numRuns: 1000 };

describe("HLC encoding", () => {
  it("round-trips and matches the contract format", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 999_999_999_999_999 }),
        fc.integer({ min: 0, max: 0xffff }),
        fc.stringMatching(/^[A-Za-z0-9_.-]{1,64}$/),
        (wallMs, counter, deviceId) => {
          const s = encodeHlc({ wallMs, counter, deviceId });
          expect(HlcString.safeParse(s).success).toBe(true);
          expect(decodeHlc(s)).toEqual({ wallMs, counter, deviceId });
        },
      ),
      RUNS,
    );
  });

  it("string order equals (wall, counter, device) order", () => {
    const arb = fc.record({
      wallMs: fc.integer({ min: 0, max: 999_999_999_999_999 }),
      counter: fc.integer({ min: 0, max: 0xffff }),
      deviceId: fc.stringMatching(/^[a-z]{1,8}$/),
    });
    fc.assert(
      fc.property(arb, arb, (a, b) => {
        const tuple =
          Math.sign(a.wallMs - b.wallMs) ||
          Math.sign(a.counter - b.counter) ||
          (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0);
        expect(compareHlc(encodeHlc(a), encodeHlc(b))).toBe(tuple);
      }),
      RUNS,
    );
  });
});

describe("HlcClock", () => {
  it("never goes backwards, even if the phone's clock jumps back", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }), { minLength: 2, maxLength: 200 }), (times) => {
        let i = 0;
        const clock = new HlcClock({ deviceId: "a", now: () => times[Math.min(i++, times.length - 1)]! });
        let prev = clock.now();
        for (let k = 1; k < times.length; k++) {
          const next = clock.now();
          expect(compareHlc(next, prev)).toBe(1);
          prev = next;
        }
      }),
      RUNS,
    );
  });

  it("receive() returns a stamp after both the local and remote clock", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }),
        fc.integer({ min: -3_600_000, max: 3_600_000 }),
        fc.integer({ min: 0, max: 0xfffe }),
        (local, offset, counter) => {
          const clock = new HlcClock({ deviceId: "a", now: () => local });
          const before = clock.now();
          const remote = encodeHlc({ wallMs: local + offset, counter, deviceId: "b" });
          const after = clock.receive(remote);
          expect(compareHlc(after, before)).toBe(1);
          expect(compareHlc(after, remote)).toBe(1);
          // And the next local stamp is later still.
          expect(compareHlc(clock.now(), after)).toBe(1);
        },
      ),
      RUNS,
    );
  });

  it("rejects remote clocks far in the future", () => {
    const clock = new HlcClock({ deviceId: "a", now: () => 1_766_080_000_000 });
    const farFuture = encodeHlc({ wallMs: 1_766_080_000_000 + 25 * 3600_000, counter: 0, deviceId: "b" });
    expect(() => clock.receive(farFuture)).toThrow(ClockDriftError);
  });

  it("borrows the next millisecond when the counter is exhausted", () => {
    const clock = new HlcClock({ deviceId: "a", now: () => 1000, last: encodeHlc({ wallMs: 1000, counter: 0xffff, deviceId: "a" }) });
    expect(decodeHlc(clock.now())).toEqual({ wallMs: 1001, counter: 0, deviceId: "a" });
  });

  it("resumes from a persisted stamp without going backwards", () => {
    const last = encodeHlc({ wallMs: 5000, counter: 3, deviceId: "a" });
    const clock = new HlcClock({ deviceId: "a", now: () => 4000, last });
    expect(compareHlc(clock.now(), last)).toBe(1);
  });
});
