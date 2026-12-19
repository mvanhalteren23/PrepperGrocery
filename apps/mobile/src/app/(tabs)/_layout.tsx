import { Tabs } from "expo-router";
import { useTokens } from "@/components/ui";
import { DataProvider } from "@/lib/data/DataProvider";
import { useSession } from "@/lib/session";

export default function TabsLayout() {
  const t = useTokens();
  const { household, session } = useSession();
  // The (tabs) group is only reachable with a household (see app/_layout.tsx guards).
  if (!household || !session) return null;
  return (
    <DataProvider householdId={household.id} userId={session.user.id}>
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: t.accent,
        headerStyle: { backgroundColor: t.surface },
        headerTintColor: t.text,
        tabBarStyle: { backgroundColor: t.surface },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "List" }} />
      <Tabs.Screen name="inventory" options={{ title: "Inventory" }} />
      <Tabs.Screen name="emergency" options={{ title: "Emergency" }} />
      <Tabs.Screen name="settings" options={{ title: "Settings" }} />
    </Tabs>
    </DataProvider>
  );
}
