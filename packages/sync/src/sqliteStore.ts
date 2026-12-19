/**
 * LocalStore on SQLite (SPEC 2.2: the local database is the source of truth).
 *
 * Driver-agnostic: the phone passes an expo-sqlite driver, tests pass node:sqlite,
 * so the exact SQL that runs on the phone is exercised by the convergence tests.
 *
 * Layout: one `sync_rows` table keyed by (table_name, id) holding each synced row's
 * values and HLC bookkeeping as JSON, plus events, the outbox (pending_ops) and
 * rejected ops. Screens never query these tables directly — they go through the
 * Repository — so a generic layout keeps the local schema stable as server tables grow.
 */
import type { SyncOp } from "@pantry/contracts";
import type { LocalRow, LocalStore, LwwTable, MirrorTable, RejectedOp, StoredEvent } from "./types";

export interface SqlDriver {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: readonly unknown[]): Promise<void>;
  all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
}

const SCHEMA_VERSION = "1";

const SCHEMA = `
create table if not exists sync_rows (
  table_name text not null,
  id text not null,
  data text not null,
  field_hlc text not null,
  deleted_hlc text,
  base text,
  primary key (table_name, id)
);
create table if not exists sync_events (
  client_op_id text primary key not null,
  lot_id text not null,
  to_lot_id text,
  data text not null
);
create index if not exists sync_events_lot on sync_events (lot_id);
create index if not exists sync_events_to_lot on sync_events (to_lot_id);
create table if not exists pending_ops (
  seq integer primary key autoincrement,
  client_op_id text not null unique,
  data text not null
);
create table if not exists rejected_ops (
  seq integer primary key autoincrement,
  data text not null
);
create table if not exists sync_meta (
  key text primary key not null,
  value text not null
);
`;

type RowRecord = { id: string; data: string; field_hlc: string; deleted_hlc: string | null; base: string | null };

function toLocal(r: RowRecord): LocalRow {
  return {
    id: r.id,
    values: JSON.parse(r.data),
    fieldHlc: JSON.parse(r.field_hlc),
    deletedHlc: r.deleted_hlc,
    base: r.base ? JSON.parse(r.base) : null,
  };
}

export class SqliteStore implements LocalStore {
  private tail: Promise<unknown> = Promise.resolve();
  private inTransaction = false;

  private constructor(private readonly db: SqlDriver) {}

  static async open(db: SqlDriver): Promise<SqliteStore> {
    await db.exec(SCHEMA);
    await db.run("insert into sync_meta (key, value) values ('schema_version', ?) on conflict(key) do nothing", [SCHEMA_VERSION]);
    return new SqliteStore(db);
  }

  async getRow(table: LwwTable | MirrorTable, id: string) {
    const [r] = await this.db.all<RowRecord>("select id, data, field_hlc, deleted_hlc, base from sync_rows where table_name = ? and id = ?", [table, id]);
    return r ? toLocal(r) : undefined;
  }

  async putRow(table: LwwTable | MirrorTable, row: LocalRow) {
    await this.db.run(
      `insert into sync_rows (table_name, id, data, field_hlc, deleted_hlc, base) values (?, ?, ?, ?, ?, ?)
       on conflict(table_name, id) do update set data = excluded.data, field_hlc = excluded.field_hlc,
         deleted_hlc = excluded.deleted_hlc, base = excluded.base`,
      [table, row.id, JSON.stringify(row.values), JSON.stringify(row.fieldHlc), row.deletedHlc, row.base ? JSON.stringify(row.base) : null],
    );
  }

  async listRows(table: LwwTable | MirrorTable) {
    return (await this.db.all<RowRecord>("select id, data, field_hlc, deleted_hlc, base from sync_rows where table_name = ? order by id", [table])).map(toLocal);
  }

  async deleteRow(table: LwwTable | MirrorTable, id: string) {
    await this.db.run("delete from sync_rows where table_name = ? and id = ?", [table, id]);
  }

  async addEvent(event: StoredEvent) {
    const exists = await this.db.all("select 1 from sync_events where client_op_id = ?", [event.client_op_id]);
    if (exists.length) return false;
    await this.db.run("insert into sync_events (client_op_id, lot_id, to_lot_id, data) values (?, ?, ?, ?)", [
      event.client_op_id,
      event.lot_id,
      "to_lot_id" in event ? event.to_lot_id : null,
      JSON.stringify(event),
    ]);
    return true;
  }

  async listEvents(filter?: { lot_id?: string }) {
    const rows = filter?.lot_id
      ? await this.db.all<{ data: string }>("select data from sync_events where lot_id = ? or to_lot_id = ?", [filter.lot_id, filter.lot_id])
      : await this.db.all<{ data: string }>("select data from sync_events");
    return rows.map((r) => JSON.parse(r.data) as StoredEvent);
  }

  async deleteEvent(clientOpId: string) {
    await this.db.run("delete from sync_events where client_op_id = ?", [clientOpId]);
  }

  async enqueue(op: SyncOp) {
    await this.db.run("insert into pending_ops (client_op_id, data) values (?, ?)", [op.client_op_id, JSON.stringify(op)]);
  }

  async peekOps(limit: number) {
    const n = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : -1; // -1 = no limit in SQLite
    return (await this.db.all<{ data: string }>("select data from pending_ops order by seq limit ?", [n])).map((r) => JSON.parse(r.data) as SyncOp);
  }

  async removeOps(ids: readonly string[]) {
    for (const id of ids) await this.db.run("delete from pending_ops where client_op_id = ?", [id]);
  }

  async pendingCount() {
    const [r] = await this.db.all<{ n: number }>("select count(*) as n from pending_ops");
    return Number(r?.n ?? 0);
  }

  async addRejected(r: RejectedOp) {
    await this.db.run("insert into rejected_ops (data) values (?)", [JSON.stringify(r)]);
  }

  async listRejected() {
    return (await this.db.all<{ data: string }>("select data from rejected_ops order by seq")).map((r) => JSON.parse(r.data) as RejectedOp);
  }

  async getMeta(key: string) {
    const [r] = await this.db.all<{ value: string }>("select value from sync_meta where key = ?", [key]);
    return r?.value ?? null;
  }

  async setMeta(key: string, value: string) {
    await this.db.run("insert into sync_meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
  }

  /** Serialized: one transaction at a time; nested calls join the outer transaction. */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inTransaction) return fn();
    const run = async () => {
      await this.db.exec("begin immediate");
      this.inTransaction = true;
      try {
        const out = await fn();
        await this.db.exec("commit");
        return out;
      } catch (e) {
        await this.db.exec("rollback");
        throw e;
      } finally {
        this.inTransaction = false;
      }
    };
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
