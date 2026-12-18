import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, useColorScheme, type TextInputProps } from "react-native";

/** Minimal design tokens for Phase 0. Lane B replaces these with the real design system. */
export function useTokens() {
  const dark = useColorScheme() === "dark";
  return {
    bg: dark ? "#0f1412" : "#f7f8f6",
    surface: dark ? "#18201c" : "#ffffff",
    text: dark ? "#eef2ef" : "#16201b",
    muted: dark ? "#9aa8a0" : "#5b6b62",
    accent: "#2f7d5b",
    danger: "#b3402e",
    border: dark ? "#2a3530" : "#dfe5e1",
  };
}

export function Screen({ children }: { children: ReactNode }) {
  const t = useTokens();
  return <View style={[styles.screen, { backgroundColor: t.bg }]}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  const t = useTokens();
  return (
    <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
      {children}
    </Text>
  );
}

export function Body({ children, muted }: { children: ReactNode; muted?: boolean }) {
  const t = useTokens();
  return <Text style={[styles.body, { color: muted ? t.muted : t.text }]}>{children}</Text>;
}

export function Button({
  label,
  onPress,
  busy,
  variant = "primary",
}: {
  label: string;
  onPress: () => void;
  busy?: boolean;
  variant?: "primary" | "secondary";
}) {
  const t = useTokens();
  const primary = variant === "primary";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: !!busy, disabled: !!busy }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: primary ? t.accent : "transparent", borderColor: t.accent, opacity: pressed || busy ? 0.7 : 1 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={primary ? "#fff" : t.accent} />
      ) : (
        <Text style={[styles.buttonText, { color: primary ? "#fff" : t.accent }]}>{label}</Text>
      )}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string }) {
  const t = useTokens();
  const { label, style, ...rest } = props;
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: t.muted }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={t.muted}
        style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.surface }, style]}
        {...rest}
      />
    </View>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  const t = useTokens();
  if (!message) return null;
  return (
    <Text accessibilityRole="alert" style={[styles.body, { color: t.danger }]}>
      {message}
    </Text>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 20, gap: 16 },
  title: { fontSize: 26, fontWeight: "700" },
  body: { fontSize: 16, lineHeight: 22 },
  button: { minHeight: 48, borderRadius: 12, borderWidth: 1.5, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  buttonText: { fontSize: 16, fontWeight: "600" },
  field: { gap: 6 },
  label: { fontSize: 14 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 16 },
});
