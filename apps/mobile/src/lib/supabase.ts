// Supabase client, following Expo's guide for SDK 58 (docs.expo.dev/guides/using-supabase).
// The session is persisted with expo-sqlite's localStorage (see docs/DECISIONS.md).
import "expo-sqlite/localStorage/install";
import { AppState } from "react-native";
import { createClient } from "@supabase/supabase-js";

import { DEV_DATA } from "./devMode";

// In development mode the client is never called, so placeholders are fine.
const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? (DEV_DATA ? "http://localhost:54321" : undefined);
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? (DEV_DATA ? "dev-mode" : undefined);

if (!url || !key) {
  throw new Error(
    "Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY. Copy apps/mobile/.env.example to apps/mobile/.env.",
  );
}

export const supabase = createClient(url, key, {
  auth: {
    storage: localStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
    flowType: "pkce",
  },
});

// Refresh tokens only while the app is in the foreground.
AppState.addEventListener("change", (state) => {
  if (state === "active") supabase.auth.startAutoRefresh();
  else supabase.auth.stopAutoRefresh();
});
