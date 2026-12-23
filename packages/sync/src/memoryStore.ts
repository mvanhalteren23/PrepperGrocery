import type { SyncOp } from "@pantry/contracts";
import type { LocalRow, LocalStore, LwwTable, MirrorTable, RejectedOp, StoredEvent } from "./types";

const clone = <T>(v: T): T => structuredClone(v);

/**
 * In-memory LocalStore: used by tests and by the in-memory repository Lane B builds
 * screens against. Behaves like the SQLite store, including copy-on-read so callers
 * can't mutate stored rows by accident.
 */
export class MemoryStore implements LocalStore {
  private rows = new Map<string, Map<string, LocalRow>>();
  private events = new Map<string, StoredEvent>();
  private queue: SyncOp[] = [];
  private rejected: RejectedOp[] = [];
  private meta = new Map<string, string>();

  private table(t: string): Map<string, LocalRow> {
    let m = this.rows.get(t);
    if (!m) this.rows.set(t, (m = new Map()));
    return m;
  }

  async getRow(table: LwwTable | MirrorTable, id: string) {
    const r = this.table(table).get(id);
    return r ? clone(r) : undefined;
  }
  async putRow(table: LwwTable | MirrorTable, row: LocalRow) {
    this.table(table).set(row.id, clone(row));
  }
  async listRows(table: LwwTable | MirrorTable) {
    return [...this.table(table).values()].map(clone);
  }
  async deleteRow(table: LwwTable | MirrorTable, id: string) {
    this.table(table).delete(id);
  }

  async addEvent(event: StoredEvent) {
    if (this.events.has(event.client_op_id)) return false;
    this.events.set(event.client_op_id, clone(event));
    return true;
  }
  async listEvents(filter?: { lot_id?: string }) {
    const all = [...this.events.values()];
    const lot = filter?.lot_id;
    return (lot ? all.filter((e) => e.lot_id === lot || ("to_lot_id" in e && e.to_lot_id === lot)) : all).map(clone);
  }

  async deleteEvent(clientOpId: string) {
    this.events.delete(clientOpId);
  }

  async enqueue(op: SyncOp) {
    this.queue.push(clone(op));
  }
  async peekOps(limit: number) {
    return this.queue.slice(0, limit).map(clone);
  }
  async removeOps(ids: readonly string[]) {
    const set = new Set(ids);
    this.queue = this.queue.filter((o) => !set.has(o.client_op_id));
  }
  async pendingCount() {
    return this.queue.length;
  }

  async addRejected(r: RejectedOp) {
    this.rejected.push(clone(r));
  }
  async listRejected() {
    return this.rejected.map(clone);
  }

  async getMeta(key: string) {
    return this.meta.get(key) ?? null;
  }
  async setMeta(key: string, value: string) {
    this.meta.set(key, value);
  }

  async transaction<T>(fn: () => Promise<T>) {
    return fn();
  }
}
