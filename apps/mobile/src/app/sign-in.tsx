import { useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import { Body, Button, ErrorText, Screen, Title } from "@/components/ui";
import { signInWithGoogle } from "@/lib/auth";

export default function SignIn() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onGoogle() {
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1 }}>
      <Screen>
        <Title>Pantry</Title>
        <Body muted>Groceries, pantry and emergency supplies for your household.</Body>
        <Button label="Continue with Google" onPress={onGoogle} busy={busy} />
        <ErrorText message={error} />
      </Screen>
    </SafeAreaView>
  );
}
