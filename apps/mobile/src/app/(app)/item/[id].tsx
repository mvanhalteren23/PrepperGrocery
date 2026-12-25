/** Edit a grocery list item: name, amount, where to find it, and whether it repeats (issues #11, #12). */
import type { GroceryItemView, HouseholdRepository, StoreType } from "@pantry/contracts";
import { FOOD_SUGGESTIONS, STORE_TYPE_LABEL, STORE_TYPE_ORDER, foodSuggestionByName, gapKeyOf, parseAssistantNote, todayIn, type ChecklistEntry } from "@pantry/core";
import { confirmEntry, findCatalogItemByName, loadEmergency, setEntryNeeded, snoozeListItem, swapFood } from "@pantry/sync";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { ReasonBadges } from "@/components/pantry";
import { Body, Button, Chips, EmptyState, ErrorText, Field, Screen, SectionTitle, Stepper } from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";

async function loadItem(repo: HouseholdRepository, id: string) {
  const [e, staples, stores] = await Promise.all([loadEmergency(repo, todayIn()), repo.listStaples(), repo.listStores()]);
  const catalog = e.items;
  const rows = [...e.mainRows, ...e.buildRows];
  const item = rows.find((i) => i.id === id) ?? null;
  // Items the app added for emergencies have their own ways off the list.
  const gapKey = item && item.reasons.every((r) => r === "EMERGENCY_BUILD" || r === "EMERGENCY_GAP") ? gapKeyOf(item, e.checklist) : null;
  const emergency = gapKey ? { gapKey, entry: e.checklist.find((c) => c.key === gapKey) ?? null, listed: new Set(rows.filter((r) => !r.is_checked).map((r) => foodSuggestionByName(r.name)?.slug)) } : null;
  const catalogItem = item?.catalog_item_id ? catalog.find((c) => c.id === item.catalog_item_id) ?? null : null;
  const aisles = stores[0] ? (await repo.listStoreAisles(stores[0].id)).map((a) => a.aisle) : [];
  return { item, staple: catalogItem ? staples.find((s) => s.catalog_item_id === catalogItem.id) ?? null : null, catalogItem, aisles, emergency };
}

const REPEAT = [
  { value: "off", label: "Off" },
  { value: "7", label: "Weekly" },
  { value: "14", label: "Every 2 weeks" },
  { value: "30", label: "Monthly" },
] as const;
type Repeat = (typeof REPEAT)[number]["value"];

export default function EditGroceryItem() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error } = useRepoQuery(["grocery", "staples", "stores", "catalog"], (repo) => loadItem(repo, id), [id]);
  if (!data) return <Screen>{error ? <ErrorText message={error} /> : <Body muted>Loading…</Body>}</Screen>;
  if (!data.item) return <Screen><EmptyState icon="alert-circle-outline" title="This item is no longer on the list" /></Screen>;
  return <Editor key={data.item.id} {...data} item={data.item} />;
}

function Editor({ item, staple, catalogItem, aisles, emergency }: { item: GroceryItemView; staple: Awaited<ReturnType<typeof loadItem>>["staple"]; catalogItem: Awaited<ReturnType<typeof loadItem>>["catalogItem"]; aisles: string[]; emergency: Awaited<ReturnType<typeof loadItem>>["emergency"] }) {
  const action = useAction();
  const by = parseAssistantNote(item.source_note);
  const [name, setName] = useState(item.name);
  const [qty, setQty] = useState(item.target_qty);
  const [unit, setUnit] = useState(item.unit ?? "");
  const [storeType, setStoreType] = useState<StoreType>(item.store_type);
  const [aisle, setAisle] = useState(item.aisle ?? "");
  const [repeat, setRepeat] = useState<Repeat>(staple?.interval_days ? (String(staple.interval_days) as Repeat) : "off");
  const [whenLow, setWhenLow] = useState(staple?.add_when_below_par ?? false);
  const [par, setPar] = useState(catalogItem?.par_level_packages ?? 1);

  useEffect(() => {
    if (!REPEAT.some((r) => r.value === repeat)) setRepeat("7");
  }, [repeat]);

  const save = () =>
    action
      .run(async (repo) => {
        await repo.updateGroceryItem(item.id, { name: name.trim() || item.name, target_qty: qty, unit: unit.trim() || null, store_type: storeType, aisle: aisle.trim() || null });
        const wantsStaple = repeat !== "off" || whenLow;
        if (wantsStaple || staple) {
          // Staples belong to a catalog item; link one if the list row isn't linked yet.
          let cat = catalogItem ?? (await findCatalogItemByName(repo, name));
          if (!cat && wantsStaple) cat = await repo.createCatalogItem({ name: name.trim() || item.name });
          if (cat && cat.id !== item.catalog_item_id) await repo.updateGroceryItem(item.id, { catalog_item_id: cat.id });
          const interval = repeat === "off" ? null : Number(repeat);
          if (staple && !wantsStaple) await repo.deleteStaple(staple.id);
          else if (staple) await repo.updateStaple(staple.id, { interval_days: interval, add_when_below_par: whenLow });
          else if (cat && wantsStaple) await repo.createStaple({ catalog_item_id: cat.id, interval_days: interval, add_when_below_par: whenLow });
          if (cat && whenLow && cat.par_level_packages !== par) await repo.updateCatalogItem(cat.id, { par_level_packages: par });
        }
        return true;
      })
      .then((ok) => ok && router.back());

  return (
    <Screen>
      <ReasonBadges reasons={item.reasons} />
      {by ? (
        <Body small muted>
          Added by {by.label}
          {by.note ? `: ${by.note}` : ""}
        </Body>
      ) : null}
      {emergency ? <EmergencyOptions item={item} {...emergency} /> : null}
      <Field label="Name" value={name} onChangeText={setName} maxLength={200} />
      <SectionTitle>Amount</SectionTitle>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 12 }}>
        <Stepper label="amount" value={qty} onChange={setQty} min={0.25} />
        <View style={{ flex: 1 }}>
          <Field label="Unit (optional)" placeholder="pack, kg, L…" value={unit} onChangeText={setUnit} maxLength={20} />
        </View>
      </View>
      <SectionTitle>Where to buy it</SectionTitle>
      <Chips label="Store type" value={storeType} onChange={setStoreType} options={STORE_TYPE_ORDER.map((s) => ({ value: s, label: STORE_TYPE_LABEL[s] }))} />
      <Field label="Aisle" placeholder="e.g. Dairy" value={aisle} onChangeText={setAisle} maxLength={60} />
      {aisles.length ? <Chips label="Aisles" value={aisles.find((a) => a.toLowerCase() === aisle.trim().toLowerCase()) ?? null} onChange={setAisle} options={aisles.map((a) => ({ value: a, label: a }))} /> : null}

      {emergency ? null : (
        <>
          <SectionTitle>Keep it stocked</SectionTitle>
      <Body small muted>
        A staple comes back on the list by itself.
      </Body>
      <Chips label="Add again" value={repeat} onChange={setRepeat} options={REPEAT} />
      <Chips
        label="When running low"
        value={whenLow ? "on" : "off"}
        onChange={(v) => setWhenLow(v === "on")}
        options={[
          { value: "off", label: "Not when low" },
          { value: "on", label: "Also when low" },
        ]}
      />
      {whenLow ? (
        <View style={{ gap: 6 }}>
          <Body small muted>
            Add it when we have this many or fewer at home:
          </Body>
          <Stepper label="low-stock level" value={par} onChange={setPar} />
        </View>
      ) : null}
        </>
      )}

      <ErrorText message={action.error} />
      <Button label="Save" icon="checkmark" busy={action.busy} onPress={() => void save()} />
      {emergency ? null : <Button label="Remove from list" variant="ghost" icon="trash-outline" onPress={() => void action.run((repo) => repo.deleteGroceryItem(item.id).then(() => true)).then((ok) => ok && router.back())} />}
    </Screen>
  );
}

/** An emergency item would come straight back if it were just removed, so offer what the person probably means. */
function EmergencyOptions({ item, gapKey, entry, listed }: { item: GroceryItemView; gapKey: string; entry: ChecklistEntry | null; listed: ReadonlySet<string | undefined> }) {
  const today = todayIn();
  const action = useAction();
  const leave = (p: Promise<unknown>) => void p.then((ok) => ok && router.back());
  const swaps = gapKey === "food" ? FOOD_SUGGESTIONS.filter((f) => !listed.has(f.slug)).slice(0, 6) : [];
  return (
    <>
      <SectionTitle>Not now</SectionTitle>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {[
          [7, "Snooze a week"],
          [14, "2 weeks"],
          [30, "A month"],
        ].map(([days, label]) => (
          <Button key={days} compact variant="secondary" label={String(label)} onPress={() => leave(action.run((repo) => snoozeListItem(repo, item.id, Number(days), today).then(() => true)))} />
        ))}
      </View>
      {entry ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {entry.item_type !== "CONSUMABLE" ? <Button compact variant="ghost" label="We already have this" onPress={() => leave(action.run((repo) => confirmEntry(repo, entry, true, today).then(() => true)))} /> : null}
          <Button compact variant="ghost" label="We don't need this" onPress={() => leave(action.run((repo) => setEntryNeeded(repo, entry, false, today).then(() => true)))} />
        </View>
      ) : null}
      {swaps.length ? (
        <>
          <SectionTitle>Swap for another food</SectionTitle>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {swaps.map((f) => (
              <Button key={f.slug} compact variant="secondary" label={f.name} onPress={() => leave(action.run((repo) => swapFood(repo, item, f).then(() => true)))} />
            ))}
          </View>
        </>
      ) : null}
      <ErrorText message={action.error} />
    </>
  );
}
