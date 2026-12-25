/** Inventory: storage zones with what's in them (SPEC 3.0, 3.1; issue #14). */
import type { PantryRepository } from "@pantry/contracts";
import { daysBetween, exportInventory, todayIn } from "@pantry/core";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { TIER_ICON, TIER_LABEL, formatDate } from "@/components/pantry";
import { ZoneSheet } from "@/components/ZoneSheet";
import { Body, Button, Card, Divider, EmptyState, ErrorText, Row, Screen, useTokens } from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";
import { shareCsv } from "@/lib/share";

async function loadZones(repo: PantryRepository) {
  const [zones, lots] = await Promise.all([repo.listZones(), repo.listLots()]);
  return zones.map((z) => {
    const inZone = lots.filter((l) => l.zone_id === z.id);
    const dated = inZone.map((l) => l.date_value).filter((d): d is string => !!d).sort();
    return { zone: z, items: new Set(inZone.map((l) => l.catalog_item_id)).size, soonest: dated[0] ?? null };
  });
}

export default function InventoryScreen() {
  const t = useTokens();
  const today = todayIn();
  const { data, error } = useRepoQuery(["zones", "lots"], loadZones);
  const [adding, setAdding] = useState(false);
  const action = useAction();
  const share = () =>
    action.run(async (repo) => {
      const [lots, zones, items] = await Promise.all([repo.listLots(), repo.listZones(), repo.listCatalogItems()]);
      await shareCsv(`pantry-${today}.csv`, exportInventory({ lots, zones, items }));
    });

  return (
    <Screen>
      <ErrorText message={error} />
      {data && data.length === 0 ? <EmptyState icon="file-tray-stacked-outline" title="No zones yet" body="A zone is a place you keep things: the fridge, a pantry shelf, an emergency bin." /> : null}
      {data && data.length > 0 ? (
        <Card>
          {data.map(({ zone, items, soonest }, i) => {
            const days = soonest ? daysBetween(today, soonest) : null;
            return (
              <View key={zone.id}>
                {i > 0 ? <Divider /> : null}
                <Row onPress={() => router.push(`/zone/${zone.id}`)} label={`${zone.name}, ${items} items`} style={{ paddingHorizontal: 16, minHeight: 64 }}>
                  <Ionicons name={TIER_ICON[zone.tier]} size={24} color={t.accent} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 17, fontWeight: "600", color: t.text }}>{zone.name}</Text>
                    <Text style={{ fontSize: 14, color: t.muted }}>
                      {TIER_LABEL[zone.tier]} · {items} item{items === 1 ? "" : "s"}
                      {soonest ? (
                        <Text style={{ color: days! < 0 ? t.warn : t.muted }}>
                          {" "}
                          · soonest {formatDate(soonest, today)}
                        </Text>
                      ) : null}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={20} color={t.faint} />
                </Row>
              </View>
            );
          })}
        </Card>
      ) : null}
      {!data && !error ? <Body muted>Loading…</Body> : null}
      <Button label="Add a zone" icon="add" variant="secondary" onPress={() => setAdding(true)} />
      {data?.some((z) => z.items > 0) ? <Button label="Export as a spreadsheet" icon="share-social-outline" variant="ghost" busy={action.busy} onPress={() => void share()} /> : null}
      <ErrorText message={action.error} />
      <ZoneSheet visible={adding} onClose={() => setAdding(false)} />
    </Screen>
  );
}
