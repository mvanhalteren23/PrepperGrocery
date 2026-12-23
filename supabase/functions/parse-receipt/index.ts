// Thin wrapper: the logic and its tests live in packages/server.
import { withSupabase } from "npm:@supabase/server@1.10.0";
import { claudeModel, handleParseReceipt } from "../_shared/pantry-server.js";

const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
const model = apiKey ? claudeModel({ apiKey, model: Deno.env.get("RECEIPT_MODEL"), fetch }) : null;

export default {
  fetch: withSupabase({ auth: "user" }, (req, ctx) =>
    handleParseReceipt(req, {
      model,
      begin: async (p_household: string, p_kind: string, p_model: string) => {
        const { data, error } = await ctx.supabase.rpc("begin_model_run", { p_household, p_kind, p_model });
        return error ? { error: error.message } : { id: data as string };
      },
      finish: async (r: { id: string; input_tokens: number; output_tokens: number; cost_cents: number; latency_ms: number; validated: boolean }) => {
        await ctx.supabase.rpc("finish_model_run", {
          p_run: r.id,
          p_input_tokens: r.input_tokens,
          p_output_tokens: r.output_tokens,
          p_cost_cents: r.cost_cents,
          p_latency_ms: r.latency_ms,
          p_validated: r.validated,
        });
      },
      now: () => performance.now(),
    }),
  ),
};
