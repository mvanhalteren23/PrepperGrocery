/** Pantry-specific UI pieces shared by several screens. */
import type { DateType, GroceryReason, Zone, ZoneTier } from "@pantry/contracts";
import { addDays, daysBetween } from "@pantry/core";
import { View } from "react-native";
import { Badge, Body, Chips, IconButton, useTokens, type IconName } from "./ui";

export const TIER_LABEL: Record<ZoneTier, string> = {
  DAILY_FRIDGE: "Fridge",
  FREEZER: "Freezer",
  DAILY_PANTRY: "Pantry",
  LONG_TERM: "Long-term storage",
  EMERGENCY_KIT: "Emergency kit",
};

export const TIER_ICON: Record<ZoneTier, IconName> = {
  DAILY_FRIDGE: "snow-outline",
  FREEZER: "cube-outline",
  DAILY_PANTRY: "basket-outline",
  LONG_TERM: "archive-outline",
  EMERGENCY_KIT: "medkit-outline",
};

export const CATEGORY_OPTIONS = [
  { value: "produce", label: "Produce" },
  { value: "dairy", label: "Dairy" },
  { value: "protein", label: "Meat & eggs" },
  { value: "canned", label: "Canned" },
  { value: "dry_goods", label: "Dry goods" },
  { value: "beverage", label: "Drinks" },
  { value: "water", label: "Water" },
  { value: "medical", label: "Medical" },
  { value: "hygiene", label: "Hygiene" },
  { value: "tools", label: "Tools" },
  { value: "other", label: "Other" },
] as const;

/** "Dec 30" (or "Dec 30, 2028" when not this year). Plain dates, no time-zone shift. */
export function formatDate(iso: string, today: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const sameYear = iso.slice(0, 4) === today.slice(0, 4);
  return d.toLocaleDateString("en-CA", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" });
}

const REASON: Record<GroceryReason, { label: string; tone: "neutral" | "accent" | "warn" | "danger" | "emergency"; icon?: IconName } | null> = {
  MANUAL: null,
  LOW_STOCK: { label: "Low stock", tone: "warn", icon: "trending-down" },
  STAPLE: { label: "Staple", tone: "accent", icon: "repeat" },
  EXPIRY_REPLACEMENT: { label: "Replace", tone: "warn", icon: "swap-horizontal" },
  EMERGENCY_BUILD: { label: "Emergency", tone: "emergency", icon: "shield-checkmark" },
  EMERGENCY_GAP: { label: "Emergency gap", tone: "emergency", icon: "shield-half" },
  RECIPE: { label: "Recipe", tone: "neutral", icon: "restaurant" },
  API: { label: "Added by assistant", tone: "neutral", icon: "sparkles" },
};

export function ReasonBadges({ reasons }: { reasons: readonly GroceryReason[] }) {
  const shown = reasons.map((r) => REASON[r]).filter((x): x is NonNullable<typeof x> => !!x);
  if (shown.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {shown.map((b) => (
        <Badge key={b.label} label={b.label} tone={b.tone} icon={b.icon} />
      ))}
    </View>
  );
}

/** A lot's date as a badge, coloured by how close it is. */
export function DateBadge({ date_value, date_type, today }: { date_value: string | null; date_type: DateType; today: string }) {
  if (!date_value || date_type === "NONE") return null;
  const days = daysBetween(today, date_value);
  const kind = date_type === "EXPIRY" ? "Expires" : date_type === "PACKED_ON" ? "Packed" : "Best before";
  if (date_type === "PACKED_ON") return <Badge label={`${kind} ${formatDate(date_value, today)}`} />;
  const tone = days < 0 ? (date_type === "EXPIRY" ? "danger" : "warn") : days <= 3 ? "warn" : "neutral";
  const label = days < 0 ? (date_type === "EXPIRY" ? `Expired ${formatDate(date_value, today)}` : `Past best-before ${formatDate(date_value, today)}`) : `${kind} ${formatDate(date_value, today)}`;
  return <Badge label={label} tone={tone} icon={days < 0 ? "alert-circle" : "calendar-outline"} />;
}

/** Pick a zone. */
export function ZonePicker({ zones, value, onChange, exclude }: { zones: readonly Zone[]; value: string | null; onChange: (id: string) => void; exclude?: string }) {
  return <Chips label="Zone" value={value} onChange={onChange} options={zones.filter((z) => z.id !== exclude).map((z) => ({ value: z.id, label: z.name }))} />;
}

/** Date with its type: best-before / expiry / no date, nudged a day or a week at a time. */
export function DateField({
  value,
  type,
  onChange,
  today,
}: {
  value: string | null;
  type: DateType;
  onChange: (v: { date_value: string | null; date_type: DateType }) => void;
  today: string;
}) {
  const t = useTokens();
  const kind = type === "NONE" ? "NONE" : type === "EXPIRY" ? "EXPIRY" : "BEST_BEFORE";
  const date = value ?? addDays(today, 7);
  const days = daysBetween(today, date);
  const shift = (n: number) => onChange({ date_value: addDays(date, n), date_type: kind === "NONE" ? "BEST_BEFORE" : kind });
  return (
    <View style={{ gap: 10 }}>
      <Chips
        label="Date type"
        value={kind}
        onChange={(k) => onChange(k === "NONE" ? { date_value: null, date_type: "NONE" } : { date_value: date, date_type: k })}
        options={[
          { value: "BEST_BEFORE", label: "Best before" },
          { value: "EXPIRY", label: "Expiry" },
          { value: "NONE", label: "No date" },
        ]}
      />
      {kind === "NONE" ? null : (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: t.surface, borderRadius: 12, borderWidth: 1, borderColor: t.border, paddingHorizontal: 4 }}>
          <IconButton icon="play-back-outline" label="One week earlier" onPress={() => shift(-7)} color={t.accent} />
          <IconButton icon="chevron-back" label="One day earlier" onPress={() => shift(-1)} color={t.accent} />
          <View style={{ alignItems: "center", flex: 1 }}>
            <Body style={{ fontWeight: "600" }}>{formatDate(date, today)}</Body>
            <Body small muted>
              {days === 0 ? "today" : days > 0 ? `in ${days} day${days === 1 ? "" : "s"}` : `${-days} day${days === -1 ? "" : "s"} ago`}
            </Body>
          </View>
          <IconButton icon="chevron-forward" label="One day later" onPress={() => shift(1)} color={t.accent} />
          <IconButton icon="play-forward-outline" label="One week later" onPress={() => shift(7)} color={t.accent} />
        </View>
      )}
    </View>
  );
}
