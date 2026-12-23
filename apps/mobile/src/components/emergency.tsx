/** Pieces shared by the emergency screens. */
import type { CatalogItem } from "@pantry/contracts";
import { packageKcal, type RotationEntry } from "@pantry/core";
import { useState } from "react";
import { Text, View } from "react-native";
import { useAction } from "@/lib/data/hooks";
import { Body, Button, ErrorText, Field, Sheet, useTokens } from "./ui";

/** A labelled progress bar. The numbers are always written out too. */
export function Meter({ label, value, fraction, detail }: { label: string; value: string; fraction: number; detail?: string }) {
  const t = useTokens();
  const pct = Math.max(0, Math.min(1, fraction));
  return (
    <View accessible accessibilityLabel={`${label}: ${value}${detail ? `, ${detail}` : ""}`} style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" }}>
        <Text style={{ fontSize: 16, fontWeight: "600", color: t.text }}>{label}</Text>
        <Text style={{ fontSize: 16, color: t.text }}>{value}</Text>
      </View>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: t.sunken, overflow: "hidden" }}>
        <View style={{ height: 8, borderRadius: 4, width: `${pct * 100}%`, backgroundColor: pct >= 1 ? t.accent : t.emergency }} />
      </View>
      {detail ? (
        <Body small muted>
          {detail}
        </Body>
      ) : null}
    </View>
  );
}

/** Fill in what readiness needs to know about an item: litres for water, calories for food. */
export function ItemFactsSheet({ item, onClose }: { item: CatalogItem; onClose: () => void }) {
  const action = useAction();
  const water = item.category === "water";
  const [text, setText] = useState(water ? (item.package_unit === "ml" && item.package_size ? String(item.package_size / 1000) : "") : item.kcal_per_package != null ? String(item.kcal_per_package) : "");
  const n = Number(text.replace(",", "."));
  const valid = text.trim() !== "" && Number.isFinite(n) && n > 0 && n <= (water ? 1000 : 100000);
  const guess = water ? null : packageKcal({ ...item, kcal_per_package: null })?.kcal;
  return (
    <Sheet visible onClose={onClose} title={item.name}>
      <Body muted>
        {water
          ? "How many litres are in one package? For a case, enter the total: 24 bottles of 500 mL is 12."
          : `How many calories are in one whole package? Multiply the label's calories per serving by the number of servings.${guess ? ` Until you enter it, we count about ${guess}.` : ""}`}
      </Body>
      <Field label={water ? "Litres per package" : "Calories per package"} value={text} onChangeText={setText} keyboardType="decimal-pad" autoFocus />
      <ErrorText message={action.error} />
      <Button
        label="Save"
        icon="checkmark"
        disabled={!valid}
        busy={action.busy}
        onPress={() =>
          void action
            .run((repo) => repo.updateCatalogItem(item.id, water ? { package_size: Math.round(n * 1000), package_unit: "ml" } : { kcal_per_package: Math.round(n) }).then(() => true))
            .then((ok) => ok && onClose())
        }
      />
    </Sheet>
  );
}

export function rotationLabel(e: RotationEntry): string {
  const n = Math.abs(e.days_left);
  const days = `${n} day${n === 1 ? "" : "s"}`;
  if (e.expired) return `Expired ${days} ago`;
  return e.days_left >= 0 ? `Dated in ${days}` : `Past its date by ${days}`;
}
