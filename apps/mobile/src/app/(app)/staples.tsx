/** Recurring staples (issue #12): what comes back on the list by itself, and when. */
import type { PantryRepository } from "@pantry/contracts";
import { useState } from "react";
import { Text, View } from "react-native";
import { Body, Button, Card, Chips, Divider, EmptyState, ErrorText, IconButton, Row, Screen, SectionTitle, useTokens } from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";

async function loadStaples(repo: PantryRepository) {
  const [staples, items] = await Promise.all([repo.listStaples(), repo.listCatalogItems()]);
  const byId = new Map(items.map((i) => [i.id, i]));
  return {
    staples: staples
      .map((s) => ({ staple: s, item: byId.get(s.catalog_item_id) }))
      .filter((x) => !!x.item)
      .sort((a, b) => a.item!.name.localeCompare(b.item!.name)),
    candidates: items.filter((i) => !staples.some((s) => s.catalog_item_id === i.id)),
  };
}

function rule(interval: number | null, whenLow: boolean, par: number | null): string {
  const parts: string[] = [];
  if (interval) parts.push(interval === 7 ? "every week" : interval === 14 ? "every 2 weeks" : interval === 30 ? "every month" : `every ${interval} days`);
  if (whenLow) parts.push(par != null ? `when ${par} or fewer left` : "when low (set a level on the item)");
  return parts.length ? `Added ${parts.join(" and ")}` : "Not set to repeat";
}

export default function StaplesScreen() {
  const t = useTokens();
  const { data, error } = useRepoQuery(["staples", "catalog"], loadStaples);
  const action = useAction();
  const [pick, setPick] = useState<string | null>(null);

  return (
    <Screen>
      <Body muted>Staples come back on the grocery list by themselves: on a schedule, when you're running low, or both. To change one, tap it on the grocery list.</Body>
      <ErrorText message={error ?? action.error} />
      {data && data.staples.length === 0 ? <EmptyState icon="repeat" title="No staples yet" body="Pick an item below, or open any item on the grocery list and choose how often to add it." /> : null}
      {data && data.staples.length > 0 ? (
        <Card>
          {data.staples.map(({ staple, item }, i) => (
            <View key={staple.id}>
              {i > 0 ? <Divider /> : null}
              <Row style={{ paddingLeft: 16 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: 17, color: t.text }}>{item!.name}</Text>
                  <Text style={{ fontSize: 14, color: t.muted }}>{rule(staple.interval_days, staple.add_when_below_par, item!.par_level_packages)}</Text>
                </View>
                <IconButton icon="trash-outline" label={`Stop repeating ${item!.name}`} onPress={() => void action.run((repo) => repo.deleteStaple(staple.id))} />
              </Row>
            </View>
          ))}
        </Card>
      ) : null}
      {data && data.candidates.length > 0 ? (
        <>
          <SectionTitle>Add a weekly staple</SectionTitle>
          <Chips label="Item" value={pick} onChange={setPick} options={data.candidates.map((c) => ({ value: c.id, label: c.name }))} />
          <Button
            label="Add weekly"
            icon="add"
            disabled={!pick}
            onPress={() => void action.run((repo) => repo.createStaple({ catalog_item_id: pick!, interval_days: 7, add_when_below_par: false })).then(() => setPick(null))}
          />
        </>
      ) : null}
    </Screen>
  );
}
