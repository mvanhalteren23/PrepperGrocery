// Local SQLite database — the app's source of truth (SPEC 2.2).
// Phase 0 only proves the database opens and migrates on startup and keeps the device id
// and HLC state. Lane A adds the synced tables and the pending_ops outbox in Phase 1.
import { openDatabaseSync, type SQLiteDatabase } from "expo-sqlite";
import { drizzle } from "drizzle-orm/expo-sqlite";
import { randomUUID } from "expo-crypto";
import { HlcClock } from "@pantry/core";

/**
 * Ordered local migrations. Never edit a shipped entry — append a new one.
 * The index + 1 is stored in PRAGMA user_version.
 */
const MIGRATIONS: readonly string[] = [
  `create table if not exists kv (key text primary key not null, value text not null);`,
];

let db: SQLiteDatabase | null = null;

export function openLocalDb(): SQLiteDatabase {
  if (db) return db;
  const opened = openDatabaseSync("pantry.db");
  opened.execSync("pragma journal_mode = wal; pragma foreign_keys = on;");

  const row = opened.getFirstSync<{ user_version: number }>("pragma user_version");
  const current = row?.user_version ?? 0;
  for (let v = current; v < MIGRATIONS.length; v++) {
    opened.withTransactionSync(() => {
      opened.execSync(MIGRATIONS[v]!);
      opened.execSync(`pragma user_version = ${v + 1}`);
    });
  }
  db = opened;
  return opened;
}

/** Drizzle handle for typed queries (tables are added in Phase 1). */
export function localOrm() {
  return drizzle(openLocalDb());
}

export function localSchemaVersion(): number {
  return openLocalDb().getFirstSync<{ user_version: number }>("pragma user_version")?.user_version ?? 0;
}

export function kvGet(key: string): string | null {
  return openLocalDb().getFirstSync<{ value: string }>("select value from kv where key = ?", key)?.value ?? null;
}

export function kvSet(key: string, value: string): void {
  openLocalDb().runSync("insert into kv (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", key, value);
}

/** Stable per-install device id used in HLC timestamps. */
export function deviceId(): string {
  let id = kvGet("device_id");
  if (!id) {
    id = `dev-${randomUUID().slice(0, 8)}`;
    kvSet("device_id", id);
  }
  return id;
}

let clock: HlcClock | null = null;

/** The device's Hybrid Logical Clock, restored from its last issued stamp so time never goes backwards. */
export function hlc(): { now(): string; receive(remote: string): string } {
  if (!clock) clock = new HlcClock({ deviceId: deviceId(), last: kvGet("hlc_last") ?? undefined });
  const c = clock;
  return {
    now() {
      const s = c.now();
      kvSet("hlc_last", s);
      return s;
    },
    receive(remote: string) {
      const s = c.receive(remote);
      kvSet("hlc_last", s);
      return s;
    },
  };
}
