import { z } from "zod";
import { EventSource } from "./enums";
import { HlcString } from "./hlc";

/**
 * Inventory events — SPEC 2.3. Quantities only ever change through these.
 * All quantities are in packages (decimals allowed for an open package).
 */
const base = {
  id: z.uuid(),
  household_id: z.uuid(),
  lot_id: z.uuid(),
  actor_user_id: z.uuid(),
  source: EventSource,
  snapshot_id: z.uuid().nullable().optional(),
  /** Idempotency key: retries with the same key are applied once. */
  client_op_id: z.uuid(),
  occurred_at_hlc: HlcString,
};

const positive = z.number().finite().positive();
const negative = z.number().finite().negative();

export const AddEvent = z.object({ ...base, event_type: z.literal("ADD"), delta_qty: positive });
export const ConsumeEvent = z.object({
  ...base,
  event_type: z.literal("CONSUME"),
  delta_qty: negative,
});
export const AdjustEvent = z.object({
  ...base,
  event_type: z.literal("ADJUST"),
  delta_qty: z
    .number()
    .finite()
    .refine((n) => n !== 0, "ADJUST must change the quantity"),
});
export const ExpireEvent = z.object({ ...base, event_type: z.literal("EXPIRE"), delta_qty: negative });
/** Absolute count observed (photo review, stock-take). */
export const SetEvent = z.object({
  ...base,
  event_type: z.literal("SET"),
  set_qty: z.number().finite().nonnegative(),
});
/**
 * Move `delta_qty` packages (positive) from `lot_id` to `to_lot_id`.
 * Applied atomically to both lots with the same occurred_at_hlc.
 */
export const TransferEvent = z
  .object({
    ...base,
    event_type: z.literal("TRANSFER"),
    to_lot_id: z.uuid(),
    delta_qty: positive,
  })
  .refine((e) => e.to_lot_id !== e.lot_id, {
    message: "TRANSFER must move between two different lots",
    path: ["to_lot_id"],
  });

export const InventoryEvent = z.discriminatedUnion("event_type", [
  AddEvent,
  ConsumeEvent,
  AdjustEvent,
  ExpireEvent,
  SetEvent,
  TransferEvent,
]);
export type InventoryEvent = z.infer<typeof InventoryEvent>;
