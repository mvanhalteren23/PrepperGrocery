import type { InventoryEvent } from "@pantry/contracts";
import { compareHlc } from "./hlc";

/**
 * Quantity derivation — SPEC 2.3. Deterministic on every device and on the server:
 *
 * 1. Sort the lot's events by occurred_at HLC.
 * 2. Find the latest SET.
 * 3. Quantity = that SET value + sum of deltas whose occurred_at is after it
 *    (no SET: sum of all deltas).
 * 4. Clamp at 0 and flag `clamped` for review if the raw value is negative.
 *
 * TRANSFER subtracts from `lot_id` and adds to `to_lot_id` with the same HLC.
 * Quantities are in packages, kept to 3 decimals (NUMERIC(10,3) in Postgres).
 */

export type QuantityEvent = Pick<InventoryEvent, "event_type" | "lot_id" | "occurred_at_hlc" | "client_op_id"> & {
  delta_qty?: number;
  set_qty?: number;
  to_lot_id?: string;
};

export interface DerivedQuantity {
  qty: number;
  /** Value before clamping (may be negative). */
  raw: number;
  clamped: boolean;
  /** HLC of the SET the value is based on, if any. */
  baseSetHlc: string | null;
}

/** Work in thousandths of a package so sums never drift with float rounding. */
const toMilli = (n: number) => Math.round(n * 1000);
const fromMilli = (m: number) => m / 1000;

/** Effect of one event on `lotId`, or null if the event does not touch that lot. */
function effectOn(lotId: string, e: QuantityEvent): { kind: "set" | "delta"; milli: number } | null {
  if (e.event_type === "TRANSFER") {
    const amount = toMilli(e.delta_qty ?? 0);
    if (e.lot_id === lotId) return { kind: "delta", milli: -amount };
    if (e.to_lot_id === lotId) return { kind: "delta", milli: amount };
    return null;
  }
  if (e.lot_id !== lotId) return null;
  if (e.event_type === "SET") return { kind: "set", milli: toMilli(e.set_qty ?? 0) };
  return { kind: "delta", milli: toMilli(e.delta_qty ?? 0) };
}

/** Stable order: HLC, then client_op_id as a final tie-break (HLCs are unique per device anyway). */
export function compareEvents(a: QuantityEvent, b: QuantityEvent): number {
  return compareHlc(a.occurred_at_hlc, b.occurred_at_hlc) || (a.client_op_id < b.client_op_id ? -1 : a.client_op_id > b.client_op_id ? 1 : 0);
}

export function deriveQuantity(lotId: string, events: readonly QuantityEvent[]): DerivedQuantity {
  // De-duplicate retried ops (same client_op_id) before anything else.
  const unique = new Map<string, QuantityEvent>();
  for (const e of events) if (!unique.has(e.client_op_id)) unique.set(e.client_op_id, e);

  const relevant = [...unique.values()]
    .map((e) => ({ e, eff: effectOn(lotId, e) }))
    .filter((x): x is { e: QuantityEvent; eff: NonNullable<ReturnType<typeof effectOn>> } => x.eff !== null)
    .sort((a, b) => compareEvents(a.e, b.e));

  let lastSetIndex = -1;
  relevant.forEach((x, i) => {
    if (x.eff.kind === "set") lastSetIndex = i;
  });

  let milli = lastSetIndex >= 0 ? relevant[lastSetIndex]!.eff.milli : 0;
  for (let i = lastSetIndex + 1; i < relevant.length; i++) milli += relevant[i]!.eff.milli;

  const raw = fromMilli(milli);
  return {
    qty: raw < 0 ? 0 : raw,
    raw,
    clamped: raw < 0,
    baseSetHlc: lastSetIndex >= 0 ? relevant[lastSetIndex]!.e.occurred_at_hlc : null,
  };
}
