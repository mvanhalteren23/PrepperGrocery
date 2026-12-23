/** Everything nearing or past its date in the fridge and pantry (issue #16, SPEC 3.3). */
import type { PantryRepository } from "@pantry/contracts";
import { dateLabel, todayIn, useFirstList } from "@pantry/core";
import { Text, View } from "react-native";
import { Badge, Body, Button, Card, Divider, EmptyState, ErrorText, Row, Screen, fmtQty, useTokens } from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";

async function load(repo: PantryRepository, today: string) {
  const [lots, zones, items] = await Promise.all([repo.listLots(), repo.listZones(), repo.listCatalogItems()]);
  return useFirstList({ lots, zones, items, today });
}

export default function UseFirstScreen() {
  const t = useTokens();
  const today = todayIn();
  const { data, error } = useRepoQuery(["lots", "zones", "catalog"], (repo) => load(repo, today), [today]);
  const action = useAction();
  return (
    <Screen>
      <Body muted>Fresh food within 3 days of its date and packaged food within 2 weeks. A best-before date is about quality: check it and use it if it's fine.</Body>
      <ErrorText message={error ?? action.error} />
      {data && data.length === 0 ? <EmptyState icon="leaf-outline" title="Nothing needs using up" /> : null}
      {data && data.length > 0 ? (
        <Card>
          {data.map((e, i) => (
            <View key={e.lot_id}>
              {i > 0 ? <Divider /> : null}
              <Row style={{ paddingLeft: 16, alignItems: "flex-start", paddingVertical: 10 }}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ fontSize: 17, color: t.text, fontWeight: "600" }}>
                    {e.item_name} <Text style={{ color: t.muted, fontWeight: "400" }}>× {fmtQty(e.qty_packages)}</Text>
                  </Text>
                  <Text style={{ fontSize: 14, color: t.muted }}>{e.zone_name}</Text>
                  <Badge
                    label={dateLabel(e)}
                    tone={e.status === "EXPIRED" ? "danger" : e.status === "PAST_BEST_BEFORE" ? "warn" : e.days_left <= 1 ? "warn" : "accent"}
                    icon={e.status === "DUE_SOON" ? "time-outline" : "alert-circle"}
                  />
                </View>
                <View style={{ gap: 6 }}>
                  {e.status === "EXPIRED" ? null : (
                    <Button compact variant="secondary" label="Used 1" onPress={() => void action.run((repo) => repo.recordEvent({ event_type: "CONSUME", lot_id: e.lot_id, delta_qty: -Math.min(1, e.qty_packages) }))} />
                  )}
                  <Button compact variant="ghost" label="Wasted" onPress={() => void action.run((repo) => repo.recordEvent({ event_type: "EXPIRE", lot_id: e.lot_id, delta_qty: -e.qty_packages }))} />
                </View>
              </Row>
            </View>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
