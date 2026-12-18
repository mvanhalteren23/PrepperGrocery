import { useState } from "react";
import { ScrollView } from "react-native";
import { Body, Button, ErrorText, Screen, Title } from "@/components/ui";
import { signOut } from "@/lib/auth";
import { deviceId, localSchemaVersion } from "@/lib/localDb";
import { useSession } from "@/lib/session";
import { supabase } from "@/lib/supabase";

export default function SettingsScreen() {
  const { household, session } = useSession();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

        {household?.role === "OWNER" ? (
          <>
            <Button label="Create invite code" onPress={createInvite} busy={busy} />
            {code ? <Body>Invite code (valid 7 days, single use): {code}</Body> : null}
          </>
        ) : (
          <Body muted>Only the household owner can create invite codes.</Body>
        )}
        <ErrorText message={error} />

        <Body muted>
          Device {deviceId()} · local schema v{localSchemaVersion()}
        </Body>
        <Button label="Sign out" variant="secondary" onPress={() => void signOut()} />
      </Screen>
    </ScrollView>
  );
}
