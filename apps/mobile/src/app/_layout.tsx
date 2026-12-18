import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ErrorText, Screen, useTokens } from "@/components/ui";
import { openLocalDb } from "@/lib/localDb";
import { SessionProvider, useSession } from "@/lib/session";

function Navigator() {
  const { loading, session, household } = useSession();
  const t = useTokens();

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: t.bg }}>
        <ActivityIndicator accessibilityLabel="Loading" color={t.accent} />
      </View>
    );
  }

  const signedIn = !!session;
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={signedIn && !household}>
        <Stack.Screen name="household" />
      </Stack.Protected>
      <Stack.Protected guard={signedIn && !!household}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
      <Stack.Screen name="auth/callback" />
    </Stack>
  );
}

export default function RootLayout() {
  const [dbError, setDbError] = useState<string | null>(null);

  useEffect(() => {
    // The local database must open and migrate before anything reads from it (SPEC 2.2).
    try {
      openLocalDb();
    } catch (e) {
      setDbError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  if (dbError) {
    return (
      <Screen>
        <ErrorText message={`Local database failed to open: ${dbError}`} />
      </Screen>
    );
  }

  return (
    <SafeAreaProvider>
      <SessionProvider>
        <StatusBar style="auto" />
        <Navigator />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
