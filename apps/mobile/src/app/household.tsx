import { useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import { Body, Button, ErrorText, Field, Screen, Title } from "@/components/ui";
import { signOut } from "@/lib/auth";
import { useSession } from "@/lib/session";
import { supabase } from "@/lib/supabase";

/** Create a household, or join one with an invite code (SPEC 4: household_invites). */
export default function HouseholdSetup() {
  const { refreshHousehold } = useSession();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"create" | "join" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(kind: "create" | "join", fn: () => PromiseLike<{ error: { message: string } | null }>) {
    setBusy(kind);
    setError(null);
    try {
      const { error: rpcError } = await fn();
      if (rpcError) throw new Error(rpcError.message);
      await refreshHousehold();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1 }}>
      <Screen>
        <Title>Set up your household</Title>

        <Body muted>Start a new household. You can invite others from Settings.</Body>
        <Field label="Household name" value={name} onChangeText={setName} placeholder="e.g. Our house" maxLength={100} />
        <Button
          label="Create household"
          busy={busy === "create"}
          onPress={() => {
            if (!name.trim()) return setError("Enter a household name.");
            void run("create", () => supabase.rpc("create_household", { p_name: name.trim(), p_region_code: "CA-BC" }));
          }}
        />

        <Body muted>Or join with an invite code from someone in your household.</Body>
        <Field label="Invite code" value={code} onChangeText={setCode} placeholder="XXXXX-XXXXX" autoCapitalize="characters" autoCorrect={false} />
        <Button
          label="Join household"
          variant="secondary"
          busy={busy === "join"}
          onPress={() => {
            if (!code.trim()) return setError("Enter the invite code.");
            void run("join", () => supabase.rpc("accept_invite", { p_code: code.trim() }));
          }}
        />

        <ErrorText message={error} />
        <Button label="Sign out" variant="secondary" onPress={() => void signOut()} />
      </Screen>
    </SafeAreaView>
  );
}
