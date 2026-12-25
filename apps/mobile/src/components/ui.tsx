/**
 * Small UI kit for the app. Plain React Native components so every screen looks
 * the same and stays accessible: 48 px minimum touch targets, labels on every
 * control, and light/dark colours from one token set.
 */
import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps, ReactNode } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";

export type IconName = ComponentProps<typeof Ionicons>["name"];

export function useTokens() {
  const dark = useColorScheme() === "dark";
  return {
    dark,
    bg: dark ? "#0f1412" : "#f5f6f2",
    surface: dark ? "#18201c" : "#ffffff",
    sunken: dark ? "#121916" : "#eceee8",
    text: dark ? "#eef2ef" : "#16201b",
    muted: dark ? "#9aa8a0" : "#5b6b62",
    faint: dark ? "#86958d" : "#637169",
    accent: dark ? "#5fb98f" : "#28704f",
    accentSoft: dark ? "#1d3a2d" : "#e2f1e8",
    onAccent: dark ? "#0b1a12" : "#ffffff",
    warn: dark ? "#e3b25b" : "#8a5a00",
    warnSoft: dark ? "#3a2f17" : "#fbf0d9",
    danger: dark ? "#ef8a76" : "#b3402e",
    dangerSoft: dark ? "#3d1f19" : "#fbe5e0",
    emergency: dark ? "#8fb4ff" : "#2c55a8",
    emergencySoft: dark ? "#1c2740" : "#e3ebfb",
    border: dark ? "#2a3530" : "#dfe3dc",
  };
}
export type Tokens = ReturnType<typeof useTokens>;

export function Screen({ children, scroll = true, padded = true }: { children: ReactNode; scroll?: boolean; padded?: boolean }) {
  const t = useTokens();
  const inner = <View style={[padded && styles.padded, { gap: 16 }]}>{children}</View>;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      {scroll ? (
        <ScrollView contentContainerStyle={{ paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
          {inner}
        </ScrollView>
      ) : (
        inner
      )}
    </View>
  );
}

export function Title({ children }: { children: ReactNode }) {
  const t = useTokens();
  return (
    <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
      {children}
    </Text>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const t = useTokens();
  return (
    <View style={styles.sectionTitleRow}>
      <Text accessibilityRole="header" style={[styles.sectionTitle, { color: t.muted }]}>
        {children}
      </Text>
      {right}
    </View>
  );
}

export function Body({ children, muted, small, style }: { children: ReactNode; muted?: boolean; small?: boolean; style?: object }) {
  const t = useTokens();
  return <Text style={[small ? styles.small : styles.body, { color: muted ? t.muted : t.text }, style]}>{children}</Text>;
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  return <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.border }, style]}>{children}</View>;
}

export function Button({
  label,
  onPress,
  busy,
  disabled,
  variant = "primary",
  icon,
  compact,
  hint,
}: {
  label: string;
  /** Read after the label when the same button repeats down a list, e.g. "Use 1, Milk". */
  hint?: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  icon?: IconName;
  compact?: boolean;
}) {
  const t = useTokens();
  const off = busy || disabled;
  const bg = variant === "primary" ? t.accent : variant === "danger" ? t.danger : "transparent";
  const fg = variant === "primary" ? t.onAccent : variant === "danger" ? "#fff" : t.accent;
  const border = variant === "secondary" ? t.accent : variant === "ghost" ? "transparent" : bg;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hint ? `${label}, ${hint}` : label}
      accessibilityState={{ busy: !!busy, disabled: !!off }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        compact && styles.buttonCompact,
        { backgroundColor: bg, borderColor: border, opacity: off ? 0.5 : pressed ? 0.75 : 1 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={styles.buttonInner}>
          {icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
          <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

export function IconButton({ icon, label, onPress, color, size = 22 }: { icon: IconName; label: string; onPress: () => void; color?: string; size?: number }) {
  const t = useTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [styles.iconButton, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Ionicons name={icon} size={size} color={color ?? t.muted} />
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string; hideLabel?: boolean }) {
  const t = useTokens();
  const { label, hideLabel, style, ...rest } = props;
  return (
    <View style={styles.field}>
      {hideLabel ? null : <Text style={[styles.label, { color: t.muted }]}>{label}</Text>}
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={t.faint}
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

type Tone = "neutral" | "accent" | "warn" | "danger" | "emergency";

function toneColors(t: Tokens, tone: Tone) {
  switch (tone) {
    case "accent":
      return { fg: t.accent, bg: t.accentSoft };
    case "warn":
      return { fg: t.warn, bg: t.warnSoft };
    case "danger":
      return { fg: t.danger, bg: t.dangerSoft };
    case "emergency":
      return { fg: t.emergency, bg: t.emergencySoft };
    default:
      return { fg: t.muted, bg: t.sunken };
  }
}

export function Badge({ label, tone = "neutral", icon }: { label: string; tone?: Tone; icon?: IconName }) {
  const t = useTokens();
  const c = toneColors(t, tone);
  return (
    <View style={[styles.badge, { backgroundColor: c.bg }]}>
      {icon ? <Ionicons name={icon} size={12} color={c.fg} /> : null}
      <Text style={[styles.badgeText, { color: c.fg }]}>{label}</Text>
    </View>
  );
}

/** Choice chips (single select). */
export function Chips<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
  label: string;
}) {
  const t = useTokens();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.chips}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            aria-checked={on}
            accessibilityLabel={o.label}
            onPress={() => onChange(o.value)}
            style={({ pressed }) => [
              styles.chip,
              { borderColor: on ? t.accent : t.border, backgroundColor: on ? t.accentSoft : t.surface, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text style={[styles.chipText, { color: on ? t.accent : t.text }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Stepper({ value, onChange, min = 0, step = 1, label, format }: { value: number; onChange: (n: number) => void; min?: number; step?: number; label: string; format?: (n: number) => string }) {
  const t = useTokens();
  return (
    <View style={styles.stepper} accessibilityLabel={label}>
      <IconButton icon="remove-circle-outline" label={`Decrease ${label}`} onPress={() => onChange(Math.max(min, round(value - step)))} color={t.accent} size={30} />
      <Text style={[styles.stepperValue, { color: t.text }]} accessibilityLiveRegion="polite">
        {format ? format(value) : fmtQty(value)}
      </Text>
      <IconButton icon="add-circle-outline" label={`Increase ${label}`} onPress={() => onChange(round(value + step))} color={t.accent} size={30} />
    </View>
  );
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export function fmtQty(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

export function Checkbox({ checked, onToggle, label }: { checked: boolean; onToggle: () => void; label: string }) {
  const t = useTokens();
  return (
    <Pressable
      accessibilityRole="checkbox"
      aria-checked={checked}
      accessibilityLabel={label}
      hitSlop={10}
      onPress={onToggle}
      style={styles.checkbox}
    >
      <Ionicons name={checked ? "checkmark-circle" : "ellipse-outline"} size={28} color={checked ? t.accent : t.faint} />
    </Pressable>
  );
}

export function Banner({ tone = "accent", icon, children, actions }: { tone?: Tone; icon?: IconName; children: ReactNode; actions?: ReactNode }) {
  const t = useTokens();
  const c = toneColors(t, tone);
  return (
    <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: c.bg }]}>
      <View style={styles.bannerRow}>
        {icon ? <Ionicons name={icon} size={20} color={c.fg} /> : null}
        <Text style={[styles.body, { color: t.text, flex: 1 }]}>{children}</Text>
      </View>
      {actions ? <View style={styles.bannerActions}>{actions}</View> : null}
    </View>
  );
}

export function EmptyState({ icon, title, body }: { icon: IconName; title: string; body?: string }) {
  const t = useTokens();
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={36} color={t.faint} />
      <Text style={[styles.body, { color: t.text, fontWeight: "600" }]}>{title}</Text>
      {body ? <Text style={[styles.small, { color: t.muted, textAlign: "center" }]}>{body}</Text> : null}
    </View>
  );
}

/** Bottom sheet built on Modal (no extra dependency). */
export function Sheet({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const t = useTokens();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.sheetBackdrop}>
        {/* A shortcut for sighted touch users; screen readers get the Close button and the back gesture. */}
        <Pressable accessible={false} focusable={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: t.bg }]}>
          <View style={styles.sheetHeader}>
            <Text accessibilityRole="header" style={[styles.sheetTitle, { color: t.text }]}>
              {title}
            </Text>
            <IconButton icon="close" label="Close" onPress={onClose} />
          </View>
          <ScrollView contentContainerStyle={{ gap: 16, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export function Row({ children, onPress, label, style }: { children: ReactNode; onPress?: () => void; label?: string; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  const content = <View style={[styles.row, style]}>{children}</View>;
  if (!onPress) return content;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ backgroundColor: pressed ? t.sunken : "transparent" })}>
      {content}
    </Pressable>
  );
}

export function Divider() {
  const t = useTokens();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginLeft: 16 }} />;
}

const styles = StyleSheet.create({
  padded: { padding: 16 },
  title: { fontSize: 26, fontWeight: "700" },
  sectionTitleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 4 },
  sectionTitle: { fontSize: 13, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 },
  body: { fontSize: 16, lineHeight: 22 },
  small: { fontSize: 14, lineHeight: 19 },
  card: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  button: { minHeight: 48, borderRadius: 12, borderWidth: 1.5, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  buttonCompact: { minHeight: 40, paddingHorizontal: 12 },
  buttonInner: { flexDirection: "row", alignItems: "center", gap: 6 },
  buttonText: { fontSize: 16, fontWeight: "600" },
  iconButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  field: { gap: 6 },
  label: { fontSize: 14 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 16 },
  badge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, alignSelf: "flex-start" },
  badgeText: { fontSize: 12, fontWeight: "600" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: 40, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, justifyContent: "center" },
  chipText: { fontSize: 15 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 8 },
  stepperValue: { fontSize: 20, fontWeight: "600", minWidth: 44, textAlign: "center" },
  checkbox: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  banner: { borderRadius: 12, padding: 12, gap: 10 },
  bannerRow: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  bannerActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  empty: { alignItems: "center", gap: 8, paddingVertical: 32, paddingHorizontal: 24 },
  sheetBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.35)" },
  sheet: { maxHeight: "88%", borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16, paddingTop: 8 },
  sheetHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 52 },
  sheetTitle: { fontSize: 20, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, minHeight: 56, paddingVertical: 6 },
});
