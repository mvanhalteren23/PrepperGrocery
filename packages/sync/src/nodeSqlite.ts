/** Test-only SqlDriver on Node's built-in SQLite, so the phone's SQL runs in tests. */
import { DatabaseSync } from "node:sqlite";
import type { SqlDriver } from "./sqliteStore";

export function nodeSqliteDriver(path = ":memory:"): SqlDriver {
  const db = new DatabaseSync(path);
  return {
    async exec(sql) {
      db.exec(sql);
    },
    async run(sql, params = []) {
      db.prepare(sql).run(...(params as never[]));
    },
    async all<T>(sql: string, params: readonly unknown[] = []) {
      return db.prepare(sql).all(...(params as never[])) as T[];
    },
  };
}
