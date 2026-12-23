import { openDatabaseAsync, type SQLiteBindValue } from "expo-sqlite";
import type { SqlDriver } from "@pantry/sync";

/**
 * SqlDriver for packages/sync's SqliteStore on expo-sqlite. One database file per
 * household, so signing into a different household never mixes local data.
 */
export async function openExpoSyncDriver(householdId: string): Promise<SqlDriver> {
  const db = await openDatabaseAsync(`sync-${householdId}.db`);
  await db.execAsync("pragma journal_mode = wal;");
  const bind = (params: readonly unknown[]) => params.map((p) => (p === undefined ? null : p)) as SQLiteBindValue[];
  return {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => {
      await db.runAsync(sql, bind(params));
    },
    all: <T,>(sql: string, params: readonly unknown[] = []) => db.getAllAsync<T>(sql, bind(params)),
  };
}
