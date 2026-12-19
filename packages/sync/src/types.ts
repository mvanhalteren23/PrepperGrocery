import type { InventoryEvent, SyncOp, SyncPullResponse, SyncPushResponse, SyncedTable } from "@pantry/contracts";

/** Tables the device keeps as last-write-wins rows. */
export type LwwTable = SyncedTable;
/** Server-only tables the device mirrors read-only. */
export type MirrorTable = "households" | "household_members";

/** The last copy of a row received from the server, before this device's pending edits. */
export interface ServerBase {
  values: Record<string, unknown>;
  fieldHlc: Record<string, string>;
  deletedHlc: string | null;
}

/** A row as the device stores it: column values plus the HLC bookkeeping that decides merges. */
export interface LocalRow {
  id: string;
  values: Record<string, unknown>;
  fieldHlc: Record<string, string>;
  deletedHlc: string | null;
  /** Server copy the local values were built on (absent for rows never pulled). */
  base?: ServerBase | null;
}

/** An event as stored locally (same shape as the server row). */
export type StoredEvent = InventoryEvent;

export interface RejectedOp {
  op: SyncOp;
  reason: string;
}

/**
 * Where the device keeps its data. The phone implements this on SQLite; tests and
 * the in-memory repository use MemoryStore. Implementations must make each method
 * atomic; `transaction` groups several calls.
 */
export interface LocalStore {
  getRow(table: LwwTable | MirrorTable, id: string): Promise<LocalRow | undefined>;
  putRow(table: LwwTable | MirrorTable, row: LocalRow): Promise<void>;
  listRows(table: LwwTable | MirrorTable): Promise<LocalRow[]>;
  deleteRow(table: LwwTable | MirrorTable, id: string): Promise<void>;

  /** Returns false if an event with the same client_op_id is already stored. */
  addEvent(event: StoredEvent): Promise<boolean>;
  listEvents(filter?: { lot_id?: string }): Promise<StoredEvent[]>;
  /** Only used to undo an event the server rejected. */
  deleteEvent(clientOpId: string): Promise<void>;

  enqueue(op: SyncOp): Promise<void>;
  /** Oldest pending ops first. */
  peekOps(limit: number): Promise<SyncOp[]>;
  removeOps(clientOpIds: readonly string[]): Promise<void>;
  pendingCount(): Promise<number>;

  addRejected(rejected: RejectedOp): Promise<void>;
  listRejected(): Promise<RejectedOp[]>;

  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;

  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** How the device talks to the server (Supabase RPCs on the phone, pg in tests). */
export interface SyncTransport {
  push(ops: SyncOp[]): Promise<SyncPushResponse>;
  pull(sinceSeq: number, limit: number): Promise<SyncPullResponse>;
}

/** The device clock (packages/core HlcClock or a test double). */
export interface DeviceClock {
  now(): string;
  receive(remote: string): string;
}
