import { SyncPullResponse, SyncPushResponse, type SyncOp } from "@pantry/contracts";
import type { SyncTransport } from "@pantry/sync";
import { supabase } from "../supabase";

/** SyncTransport over the sync_push / sync_pull RPCs (supabase/migrations/…_sync.sql). */
export const supabaseTransport: SyncTransport = {
  async push(ops: SyncOp[]) {
    const { data, error } = await supabase.rpc("sync_push", { p_ops: ops });
    if (error) throw new Error(`sync_push failed: ${error.message}`);
    return SyncPushResponse.parse(data);
  },
  async pull(sinceSeq: number, limit: number) {
    const { data, error } = await supabase.rpc("sync_pull", { p_since: sinceSeq, p_limit: limit });
    if (error) throw new Error(`sync_pull failed: ${error.message}`);
    return SyncPullResponse.parse(data);
  },
};
