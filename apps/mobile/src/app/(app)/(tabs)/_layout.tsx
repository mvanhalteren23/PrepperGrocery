import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import type { ColorValue } from "react-native";
import { useTokens, type IconName } from "@/components/ui";

const icon = (name: IconName, focused: IconName) =>
  function TabIcon({ color, size, focused: on }: { color: ColorValue; size: number; focused: boolean }) {
    return <Ionicons name={on ? focused : name} size={size} color={color as string} />;
  };

export default function TabsLayout() {
  const t = useTokens();
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: t.accent,
        tabBarInactiveTintColor: t.muted,
        headerStyle: { backgroundColor: t.surface },
        headerTintColor: t.text,
        headerTitleStyle: { fontWeight: "700" },
        tabBarStyle: { backgroundColor: t.surface, borderTopColor: t.border },
        sceneStyle: { backgroundColor: t.bg },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Groceries", tabBarLabel: "List", tabBarIcon: icon("cart-outline", "cart") }} />
      <Tabs.Screen name="inventory" options={{ title: "Inventory", tabBarIcon: icon("file-tray-stacked-outline", "file-tray-stacked") }} />
      <Tabs.Screen name="emergency" options={{ title: "Emergency", tabBarIcon: icon("shield-checkmark-outline", "shield-checkmark") }} />
      <Tabs.Screen name="settings" options={{ title: "Settings", tabBarIcon: icon("settings-outline", "settings") }} />
    </Tabs>
  );
}
