import { Stack } from "expo-router";
import { useTokens } from "@/components/ui";
import { DataProvider } from "@/lib/data/DataProvider";
import { HouseholdUpkeep } from "@/lib/reminders/HouseholdUpkeep";
import { useSession } from "@/lib/session";

/** Everything a signed-in household member sees. The data layer opens once here. */
export default function AppLayout() {
  const t = useTokens();
  const { household, session } = useSession();
  // Reachable only with a household (see app/_layout.tsx guards).
  if (!household || !session) return null;
  return (
    <DataProvider householdId={household.id} userId={session.user.id}>
      <HouseholdUpkeep />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: t.surface },
          headerTintColor: t.text,
          headerTitleStyle: { fontWeight: "700" },
          contentStyle: { backgroundColor: t.bg },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="zone/[id]" options={{ title: "Zone" }} />
        <Stack.Screen name="item/[id]" options={{ title: "Edit item", presentation: "modal" }} />
        <Stack.Screen name="staples" options={{ title: "Staples" }} />
        <Stack.Screen name="use-first" options={{ title: "Use first" }} />
        <Stack.Screen name="emergency-setup" options={{ title: "Emergency setup" }} />
        <Stack.Screen name="scan" options={{ title: "Scan items" }} />
        <Stack.Screen name="receipt" options={{ title: "Read a receipt" }} />
        <Stack.Screen name="connections" options={{ title: "Connect Claude" }} />
        <Stack.Screen name="checklist" options={{ title: "Emergency checklist" }} />
      </Stack>
    </DataProvider>
  );
}
