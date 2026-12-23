/**
 * Test-only harness: a SyncTransport that calls the real sync_push / sync_pull in
 * Postgres as a given user, plus helpers to set up households. Not used by the app.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { SyncOp, SyncPullResponse, SyncPushResponse } from "@pantry/contracts";
import type { SyncTransport } from "./types";

export function makePool(url: string) {
  return new pg.Pool({ connectionString: url, max: 6 });
}

export async function asUser<T>(pool: pg.Pool, userId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    await c.query("set local role authenticated");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

export function pgTransport(pool: pg.Pool, userId: string): SyncTransport & { online: boolean } {
  return {
    online: true,
    async push(ops: SyncOp[]): Promise<SyncPushResponse> {
      if (!this.online) throw new Error("offline");
      return asUser(pool, userId, async (c) => (await c.query("select public.sync_push($1::jsonb) as r", [JSON.stringify(ops)])).rows[0].r);
    },
    async pull(since: number, limit: number): Promise<SyncPullResponse> {
      if (!this.online) throw new Error("offline");
      return asUser(pool, userId, async (c) => (await c.query("select public.sync_pull($1, $2) as r", [since, limit])).rows[0].r);
    },
  };
}

/** Two members of a fresh household: owner and editor. */
export async function makeHousehold(pool: pg.Pool) {
  const owner = randomUUID();
  const editor = randomUUID();
  await pool.query("insert into auth.users (id, email) values ($1, $2), ($3, $4)", [owner, `${owner}@test`, editor, `${editor}@test`]);
  const household = await asUser(pool, owner, async (c) => (await c.query("select public.create_household('Test house') as h")).rows[0].h as string);
  const code = await asUser(pool, owner, async (c) => (await c.query("select public.create_invite($1) as code", [household])).rows[0].code as string);
  await asUser(pool, editor, (c) => c.query("select public.accept_invite($1)", [code]));
  return { household, owner, editor };
}
