// Web build (development preview): the browser's own localStorage holds the session.
import { createClient } from "@supabase/supabase-js";
import { DEV_DATA } from "./devMode";

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? (DEV_DATA ? "http://localhost:54321" : undefined);
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? (DEV_DATA ? "dev-mode" : undefined);
if (!url || !key) throw new Error("Missing Supabase settings for the web preview.");

export const supabase = createClient(url, key, { auth: { persistSession: true, detectSessionInUrl: false, flowType: "pkce" } });
