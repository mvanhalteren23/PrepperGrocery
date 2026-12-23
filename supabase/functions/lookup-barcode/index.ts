// Thin wrapper: the logic and its tests live in packages/server.
import { withSupabase } from "npm:@supabase/server@1.10.0";
import { handleLookupBarcode } from "../_shared/pantry-server.js";

const contact = Deno.env.get("OFF_CONTACT") ?? "https://github.com/mvanhalteren23/PrepperGrocery";

export default {
  fetch: withSupabase({ auth: "user" }, (req, ctx) =>
    handleLookupBarcode(req, {
      getCached: async (barcode: string) => (await ctx.supabase.from("barcode_cache").select("payload, fetched_at").eq("barcode", barcode).maybeSingle()).data,
      // The product cache is shared by every household, so only the service role writes it (SPEC 6).
      putCached: async (row: { barcode: string }) => {
        await ctx.supabaseAdmin.from("barcode_cache").upsert(row);
      },
      fetch,
      userAgent: `PrepperGrocery/1.0 (${contact})`,
      now: () => new Date(),
    }),
  ),
};
