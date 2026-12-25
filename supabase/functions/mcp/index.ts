// Thin wrapper: the logic and its tests live in packages/server (mcp.ts).
// Callers have a Pantry access token, not a Supabase session, so the platform's JWT check is
// off for this function (supabase/config.toml). The service role is used only to run the three
// mcp_* database functions, which check the token themselves, and to nudge the phones to sync.
import { withSupabase } from "npm:@supabase/server@1.10.0";
import { handleMcp } from "../_shared/pantry-mcp.js";

export default {
  fetch: withSupabase({ auth: "none" }, (req, ctx) =>
    handleMcp(req, {
      rpc: async (name: string, args: Record<string, unknown>) => {
        const { data, error } = await ctx.supabaseAdmin.rpc(name, args);
        if (error) throw new Error(error.message);
        return data;
      },
      changed: async (householdId: string) => {
        const channel = ctx.supabaseAdmin.channel(`household:${householdId}`);
        await channel.httpSend("changed", {}, { timeout: 3000 });
        await ctx.supabaseAdmin.removeChannel(channel);
      },
    }),
  ),
};
