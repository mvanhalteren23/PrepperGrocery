import { z } from "zod";
import { HlcString } from "./hlc";
import { InventoryEvent } from "./events";

/**
 * Tables whose rows are edited with per-field last-write-wins (SPEC 2.4).
 * Inventory quantities are NOT in this list: they only change via events.
 */
export const SyncedTable = z.enum([
  "storage_zones",
  "catalog_items",
  "inventory_lots",
  "grocery_lists",
  "grocery_list_items",
  "stores",
  "store_aisles",
  "staples",
  "emergency_profiles",
  "emergency_checklist_items",
  "notification_states",
]);
export type SyncedTable = z.infer<typeof SyncedTable>;

/** Fields a client may never write directly. */
export const SERVER_OWNED_FIELDS = [
  "household_id",
  "server_seq",
  "cached_qty_packages",
  "created_at",
] as const;

const opBase = {
  client_op_id: z.uuid(),
  household_id: z.uuid(),
  hlc: HlcString,
};

/** Create a new row (all fields the client knows). */
export const CreateRowOp = z.object({
  ...opBase,
  op: z.literal("create"),
  table: SyncedTable,
  row_id: z.uuid(),
  values: z.record(z.string(), z.unknown()),
});

/** Change one field of an existing row; wins if its HLC is later (SPEC 2.4). */
export const PatchFieldOp = z
  .object({
    ...opBase,
    op: z.literal("patch"),
    table: SyncedTable,
    row_id: z.uuid(),
    field: z.string().min(1),
    value: z.unknown(),
  })
  .refine((o) => !(SERVER_OWNED_FIELDS as readonly string[]).includes(o.field), {
    message: "This field is server-owned and cannot be patched",
    path: ["field"],
  });

/** Soft delete; wins against edits with an earlier HLC (SPEC 2.4). */
export const DeleteRowOp = z.object({
  ...opBase,
  op: z.literal("delete"),
  table: SyncedTable,
  row_id: z.uuid(),
});

export const EventOp = z.object({
  op: z.literal("event"),
  client_op_id: z.uuid(),
  household_id: z.uuid(),
  event: InventoryEvent,
});

export const SyncOp = z.union([CreateRowOp, PatchFieldOp, DeleteRowOp, EventOp]);
export type SyncOp = z.infer<typeof SyncOp>;

export const SyncPushRequest = z.object({
  ops: z.array(SyncOp).min(1).max(500),
});
export type SyncPushRequest = z.infer<typeof SyncPushRequest>;

export const SyncPushResponse = z.object({
  accepted: z.array(z.uuid()),
  /** Ops already applied earlier (idempotent retry). */
  duplicates: z.array(z.uuid()),
  rejected: z.array(z.object({ client_op_id: z.uuid(), reason: z.string() })),
  server_seq: z.number().int().nonnegative(),
});
export type SyncPushResponse = z.infer<typeof SyncPushResponse>;

export const SyncPullRequest = z.object({
  since_seq: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(500).default(500),
});

export const SyncChange = z.object({
  table: z.union([SyncedTable, z.literal("inventory_events")]),
  server_seq: z.number().int().nonnegative(),
  row: z.record(z.string(), z.unknown()),
});

export const SyncPullResponse = z.object({
  changes: z.array(SyncChange),
  next_seq: z.number().int().nonnegative(),
  has_more: z.boolean(),
});
export type SyncPullResponse = z.infer<typeof SyncPullResponse>;
