/**
 * Device-side sync — SPEC 2.2.
 *
 * Writes apply to the local store immediately and append an op to the outbox.
 * push() sends the outbox in batches (idempotent on client_op_id); pull() fetches
 * server changes after the cursor and merges them. A pulled row replaces the local
 * copy, then any of this device's still-pending ops for that row are replayed on
 * top, using the same per-field last-write-wins rules as the server
 * (packages/core rowMerge), so local edits are never lost and every device converges.
 */
import type { InventoryEvent, SyncOp, SyncedTable } from "@pantry/contracts";
import { applyRowOp, deriveQuantity, isDeleted, type DerivedQuantity, type RowOp } from "@pantry/core";
import type { DeviceClock, LocalRow, LocalStore, LwwTable, MirrorTable, ServerBase, StoredEvent, SyncTransport } from "./types";

const LWW_TABLES = new Set<string>([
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
const MIRROR_TABLES = new Set<string>(["households", "household_members"]);

/** Columns that are sync bookkeeping, not data. */
const BOOKKEEPING = new Set(["field_hlc", "deleted_hlc", "deleted_at", "server_seq", "hlc"]);

const CURSOR_KEY = "sync.cursor";
const BATCH = 500;

export interface SyncEngineOptions {
  store: LocalStore;
  transport: SyncTransport;
  clock: DeviceClock;
  householdId: string;
  userId: string;
  newId: () => string;
  /** Called with the tables that changed, after local writes and after a pull applies changes. */
  onChange?: (tables: ReadonlySet<string>) => void;
}

export interface SyncResult {
  pushed: number;
  rejected: number;
  pulled: number;
}

/** Row is shown to the user (not deleted, not merged into another row). */
export function isVisible(row: LocalRow): boolean {
  return !isDeleted({ id: row.id, values: row.values, fieldHlc: row.fieldHlc, deletedHlc: row.deletedHlc }) && !row.values.merged_into_id;
}

function keyOf(table: string, row: Record<string, unknown>): string {
  return String(table === "emergency_profiles" ? row.household_id : table === "household_members" ? `${row.household_id}:${row.user_id}` : row.id);
}

function rowOpFrom(op: SyncOp): RowOp | null {
  if (op.op === "create") return { op: "create", row_id: op.row_id, hlc: op.hlc, values: op.values };
  if (op.op === "patch") return { op: "patch", row_id: op.row_id, hlc: op.hlc, field: op.field, value: op.value };
  if (op.op === "delete") return { op: "delete", row_id: op.row_id, hlc: op.hlc };
  return null;
}

function applyLocal(row: LocalRow | undefined, op: RowOp): LocalRow {
  const merged = applyRowOp(row ? { id: row.id, values: row.values, fieldHlc: row.fieldHlc, deletedHlc: row.deletedHlc } : undefined, op);
  return { id: merged.id, values: merged.values, fieldHlc: merged.fieldHlc, deletedHlc: merged.deletedHlc, base: row?.base ?? null };
}

/** Rebuild a row from its server copy plus the given pending ops. */
function rebuild(id: string, base: ServerBase | null | undefined, ops: readonly SyncOp[]): LocalRow | undefined {
  let row: LocalRow | undefined = base
    ? { id, values: { ...base.values }, fieldHlc: { ...base.fieldHlc }, deletedHlc: base.deletedHlc, base }
    : undefined;
  for (const p of ops) row = applyLocal(row, rowOpFrom(p)!);
  return row;
}

/** Event fields the caller provides; the engine fills in ids, actor, household and HLC. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type EventInput = DistributiveOmit<InventoryEvent, "id" | "household_id" | "actor_user_id" | "client_op_id" | "occurred_at_hlc">;

export class SyncEngine {
  private readonly o: SyncEngineOptions;
  private running: Promise<SyncResult> | null = null;

  constructor(options: SyncEngineOptions) {
    this.o = options;
  }

  get householdId() {
    return this.o.householdId;
  }

  // ------------------------------------------------------------------ local writes

  async create(table: SyncedTable, rowId: string, values: Record<string, unknown>): Promise<void> {
    const op: SyncOp = { op: "create", client_op_id: this.o.newId(), household_id: this.o.householdId, hlc: this.o.clock.now(), table, row_id: rowId, values };
    await this.applyAndQueue(table, op);
  }

  async patch(table: SyncedTable, rowId: string, field: string, value: unknown): Promise<void> {
    const op: SyncOp = { op: "patch", client_op_id: this.o.newId(), household_id: this.o.householdId, hlc: this.o.clock.now(), table, row_id: rowId, field, value };
    await this.applyAndQueue(table, op);
  }

  async remove(table: SyncedTable, rowId: string): Promise<void> {
    const op: SyncOp = { op: "delete", client_op_id: this.o.newId(), household_id: this.o.householdId, hlc: this.o.clock.now(), table, row_id: rowId };
    await this.applyAndQueue(table, op);
  }

  /** Record an inventory event; quantities only ever change this way. */
  async recordEvent(event: EventInput): Promise<InventoryEvent> {
    const client_op_id = this.o.newId();
    const full = {
      ...event,
      id: this.o.newId(),
      household_id: this.o.householdId,
      actor_user_id: this.o.userId,
      client_op_id,
      occurred_at_hlc: this.o.clock.now(),
    } as InventoryEvent;
    await this.o.store.transaction(async () => {
      await this.o.store.addEvent(full);
      await this.o.store.enqueue({ op: "event", client_op_id, household_id: this.o.householdId, event: full });
    });
    this.o.onChange?.(new Set(["inventory_events"]));
    return full;
  }

  private async applyAndQueue(table: LwwTable, op: SyncOp) {
    const rowOp = rowOpFrom(op)!;
    await this.o.store.transaction(async () => {
      const current = await this.o.store.getRow(table, rowOp.row_id);
      await this.o.store.putRow(table, applyLocal(current, rowOp));
      await this.o.store.enqueue(op);
    });
    this.o.onChange?.(new Set([table]));
  }

  // ------------------------------------------------------------------ reads

  async getRow(table: LwwTable | MirrorTable, id: string) {
    return this.o.store.getRow(table, id);
  }

  async listVisible(table: LwwTable): Promise<LocalRow[]> {
    return (await this.o.store.listRows(table)).filter(isVisible);
  }

  /** Quantity derived from local events with the same rule as the server (SPEC 2.3). */
  async lotQuantity(lotId: string): Promise<DerivedQuantity> {
    return deriveQuantity(lotId, (await this.o.store.listEvents({ lot_id: lotId })) as Parameters<typeof deriveQuantity>[1]);
  }

  async pendingCount() {
    return this.o.store.pendingCount();
  }

  async rejectedOps() {
    return this.o.store.listRejected();
  }

  // ------------------------------------------------------------------ sync

  /** Push the outbox, then pull. Concurrent calls share one run. */
  sync(): Promise<SyncResult> {
    if (!this.running) {
      this.running = (async () => {
        try {
          const { pushed, rejected } = await this.push();
          const pulled = await this.pull();
          return { pushed, rejected, pulled };
        } finally {
          this.running = null;
        }
      })();
    }
    return this.running;
  }

  async push(): Promise<{ pushed: number; rejected: number }> {
    let pushed = 0;
    let rejectedCount = 0;
    for (;;) {
      const batch = await this.o.store.peekOps(BATCH);
      if (batch.length === 0) break;
      const res = await this.o.transport.push(batch); // a network error throws: ops stay queued
      const byId = new Map(batch.map((op) => [op.client_op_id, op]));
      await this.o.store.transaction(async () => {
        for (const r of res.rejected) {
          const op = byId.get(r.client_op_id);
          if (!op) continue;
          await this.o.store.addRejected({ op, reason: r.reason });
          await this.undoRejected(op);
        }
        await this.o.store.removeOps([...res.accepted, ...res.duplicates, ...res.rejected.map((r) => r.client_op_id)]);
      });
      pushed += res.accepted.length + res.duplicates.length;
      rejectedCount += res.rejected.length;
      if (res.rejected.length) {
        const tables = new Set<string>();
        for (const r of res.rejected) {
          const op = byId.get(r.client_op_id);
          if (op) tables.add(op.op === "event" ? "inventory_events" : op.table);
        }
        this.o.onChange?.(tables);
      }
      const handled = res.accepted.length + res.duplicates.length + res.rejected.length;
      if (handled === 0) throw new Error("Server handled none of the pushed ops");
    }
    return { pushed, rejected: rejectedCount };
  }

  /** A rejected op must not linger locally: drop the event or rebuild the row without it. */
  private async undoRejected(op: SyncOp) {
    if (op.op === "event") {
      await this.o.store.deleteEvent(op.event.client_op_id);
      return;
    }
    // Rebuild the row from the last server copy plus the remaining pending ops for it.
    const table = op.table as LwwTable;
    const current = await this.o.store.getRow(table, op.row_id);
    const remaining = (await this.o.store.peekOps(Number.MAX_SAFE_INTEGER)).filter(
      (p) => p.client_op_id !== op.client_op_id && p.op !== "event" && p.table === table && p.row_id === op.row_id,
    );
    const row = rebuild(op.row_id, current?.base, remaining);
    if (row) await this.o.store.putRow(table, row);
    else await this.o.store.deleteRow(table, op.row_id);
  }

  async pull(): Promise<number> {
    let cursor = Number((await this.o.store.getMeta(CURSOR_KEY)) ?? "0");
    let count = 0;
    const touched = new Set<string>();
    for (;;) {
      const page = await this.o.transport.pull(cursor, BATCH);
      for (const c of page.changes) touched.add(c.table);
      await this.o.store.transaction(async () => {
        const pending = await this.o.store.peekOps(Number.MAX_SAFE_INTEGER);
        for (const change of page.changes) await this.applyServerChange(change.table, change.row, pending);
        await this.o.store.setMeta(CURSOR_KEY, String(page.next_seq));
      });
      count += page.changes.length;
      cursor = page.next_seq;
      if (!page.has_more) break;
    }
    if (touched.size) this.o.onChange?.(touched);
    return count;
  }

  private async applyServerChange(table: string, row: Record<string, unknown>, pending: readonly SyncOp[]) {
    if (table === "inventory_events") {
      const e = row as unknown as StoredEvent;
      this.o.clock.receive(e.occurred_at_hlc);
      await this.o.store.addEvent(normalizeEvent(e));
      return;
    }
    const id = keyOf(table, row);
    if (MIRROR_TABLES.has(table)) {
      await this.o.store.putRow(table as MirrorTable, { id, values: stripBookkeeping(row), fieldHlc: {}, deletedHlc: null });
      return;
    }
    if (!LWW_TABLES.has(table)) return; // unknown table from a newer server: ignore

    const fieldHlc = (row.field_hlc ?? {}) as Record<string, string>;
    const deletedHlc = (row.deleted_hlc as string | null) ?? null;
    for (const h of Object.values(fieldHlc)) this.o.clock.receive(h);
    if (deletedHlc) this.o.clock.receive(deletedHlc);

    // Server copy, then this device's not-yet-acknowledged ops for the row on top.
    const base: ServerBase = { values: stripBookkeeping(row), fieldHlc: { ...fieldHlc }, deletedHlc };
    const mine = pending.filter((p) => p.op !== "event" && p.table === table && p.row_id === id);
    await this.o.store.putRow(table as LwwTable, rebuild(id, base, mine)!);
  }
}

function stripBookkeeping(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!BOOKKEEPING.has(k)) out[k] = typeof v === "string" && /^-?\d+\.\d+$/.test(v) ? Number(v) : v;
  return out;
}

/** Server numerics arrive as JSON numbers or strings; store events in the contract's shape. */
function normalizeEvent(e: StoredEvent): StoredEvent {
  const raw = e as unknown as Record<string, unknown>;
  const num = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
  const out: Record<string, unknown> = {
    id: raw.id,
    household_id: raw.household_id,
    lot_id: raw.lot_id,
    actor_user_id: raw.actor_user_id,
    source: raw.source,
    snapshot_id: raw.snapshot_id ?? null,
    client_op_id: raw.client_op_id,
    occurred_at_hlc: raw.occurred_at_hlc,
    event_type: raw.event_type,
  };
  if (raw.event_type === "SET") out.set_qty = num(raw.set_qty);
  else out.delta_qty = num(raw.delta_qty);
  if (raw.event_type === "TRANSFER") out.to_lot_id = raw.to_lot_id;
  return out as unknown as StoredEvent;
}
