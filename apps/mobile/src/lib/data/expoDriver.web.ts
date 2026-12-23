import type { SqlDriver } from "@pantry/sync";

// The web build is a development preview that runs in development mode only.
export async function openExpoSyncDriver(_householdId: string): Promise<SqlDriver> {
  throw new Error("Local storage isn't available in the web preview. Run it with EXPO_PUBLIC_DEV_DATA=memory.");
}
