import { Tabs } from "expo-router";
import { useTokens } from "@/components/ui";

export default function TabsLayout() {
  const t = useTokens();
  return (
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
  );
}
