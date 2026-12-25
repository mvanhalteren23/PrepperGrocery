import { router } from "expo-router";
import { useState } from "react";
import { ScrollView } from "react-native";
import { ReminderSettings } from "@/components/ReminderSettings";
import { Body, Button, ErrorText, Screen, Title } from "@/components/ui";
import { signOut } from "@/lib/auth";
import { useDataError, useSyncStatus } from "@/lib/data/DataProvider";
import { DEV_DATA } from "@/lib/devMode";
import { deviceId, localSchemaVersion } from "@/lib/localDb";
import { useSession } from "@/lib/session";
import { supabase } from "@/lib/supabase";

export default function SettingsScreen() {
  const { household, session } = useSession();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { status, syncNow } = useSyncStatus();
  const dataError = useDataError();

  async function createInvite() {
    if (!household) return;
    setBusy(true);
    setError(null);
    const { data, error: rpcError } = await supabase.rpc("create_invite", { p_household_id: household.id, p_role: "EDITOR" });
    setBusy(false);
    if (rpcError) setError(rpcError.message);
    else setCode(String(data));
  }

  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
      <Screen>
        <Title>Settings</Title>
        <Body>Household: {household?.name}</Body>
        <Body muted>Signed in as {session?.user.email}</Body>

        {DEV_DATA ? null : household?.role === "OWNER" ? (
          <>
            <Button label="Create invite code" onPress={createInvite} busy={busy} />
            {code ? <Body>Invite code (valid 7 days, single use): {code}</Body> : null}
          </>
        ) : (
          <Body muted>Only the household owner can create invite codes.</Body>
        )}
        <ErrorText message={error} />

        <ReminderSettings />

        <Title>Claude</Title>
        <Body muted>Ask Claude what&apos;s at home, or have it add a recipe to the list.</Body>
        <Button label="Connect Claude" icon="link-outline" variant="secondary" onPress={() => router.push("/connections")} />

        <Title>Sync</Title>
        <ErrorText message={dataError} />
        {status ? (
          <>
            <Body>
              {status.state === "syncing" ? "Syncing…" : status.state === "error" ? "Offline or sync failed — will retry" : "Up to date"}
            </Body>
            <Body muted>
              {status.pending} change{status.pending === 1 ? "" : "s"} waiting to upload
              {status.lastSyncedAt ? ` · last synced ${new Date(status.lastSyncedAt).toLocaleTimeString()}` : ""}
            </Body>
            {status.rejected > 0 ? <ErrorText message={`${status.rejected} change(s) were refused by the server.`} /> : null}
            {status.lastError && status.state === "error" ? <Body muted>{status.lastError}</Body> : null}
            <Button label="Sync now" variant="secondary" onPress={syncNow} busy={status.state === "syncing"} />
          </>
        ) : DEV_DATA ? (
          <Body muted>Development mode: sample data in memory only. Nothing is saved or synced.</Body>
        ) : (
          <Body muted>Opening local data…</Body>
        )}

        <Body muted>
          Device {deviceId()} · local schema v{localSchemaVersion()}
        </Body>
        {DEV_DATA ? null : <Button label="Sign out" variant="secondary" onPress={() => void signOut()} />}
      </Screen>
    </ScrollView>
  );
}
