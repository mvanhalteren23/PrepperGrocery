/**
 * One zone's stock (SPEC 3.0, 3.1; issue #14): add stock, use some, correct the
 * count, move it to another zone, or mark it wasted. Every change is an event.
 */
import type { CatalogItem, DateType, Lot, HouseholdRepository, Zone } from "@pantry/contracts";
import { defaultDateFor, todayIn } from "@pantry/core";
import { findCatalogItemByName, moveStock } from "@pantry/sync";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { CATEGORY_OPTIONS, DateBadge, DateField, TIER_LABEL, ZonePicker } from "@/components/pantry";
import { Body, Button, Card, Chips, Divider, EmptyState, ErrorText, Field, IconButton, Row, Screen, SectionTitle, Sheet, Stepper, fmtQty, useTokens } from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";
import { ZoneSheet } from "@/components/ZoneSheet";

async function loadZone(repo: HouseholdRepository, id: string) {
  const [zones, lots, items] = await Promise.all([repo.listZones(), repo.listLots({ zone_id: id }), repo.listCatalogItems()]);
  const byId = new Map(items.map((i) => [i.id, i]));
  return {
    zone: zones.find((z) => z.id === id) ?? null,
    zones,
    items,
    lots: lots
      .map((l) => ({ lot: l, item: byId.get(l.catalog_item_id) }))
      .filter((x): x is { lot: Lot; item: CatalogItem } => !!x.item)
      .sort((a, b) => a.item.name.localeCompare(b.item.name) || (a.lot.date_value ?? "9").localeCompare(b.lot.date_value ?? "9")),
  };
}

export default function ZoneScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTokens();
  const today = todayIn();
  const { data, error } = useRepoQuery(["zones", "lots", "catalog"], (repo) => loadZone(repo, id), [id]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<{ lot: Lot; item: CatalogItem } | null>(null);
  const action = useAction();

  if (!data) return <Screen>{error ? <ErrorText message={error} /> : <Body muted>Loading…</Body>}</Screen>;
  if (!data.zone) return <Screen><EmptyState icon="alert-circle-outline" title="This zone was removed" /></Screen>;
  const zone = data.zone;

  return (
    <Screen>
      <Stack.Screen options={{ title: zone.name, headerRight: () => <IconButton icon="create-outline" label="Edit zone" onPress={() => setEditing(true)} color={t.accent} /> }} />
      {TIER_LABEL[zone.tier].toLowerCase() === zone.name.toLowerCase() ? null : <Body muted>{TIER_LABEL[zone.tier]}</Body>}
      {data.lots.length === 0 ? (
        <EmptyState icon="cube-outline" title="Nothing here yet" body="Add what's in this spot, or put groceries away here after shopping." />
      ) : (
        <Card>
          {data.lots.map(({ lot, item }, i) => (
            <View key={lot.id}>
              {i > 0 ? <Divider /> : null}
              <Row style={{ paddingHorizontal: 16 }}>
                {/* "Use 1" sits beside the row's button, not inside it, or a screen reader couldn't reach it. */}
                <Pressable accessibilityRole="button" accessibilityLabel={`${item.name}, ${fmtQty(lot.qty_packages)}`} onPress={() => setSelected({ lot, item })} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 48 }}>
                  <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ fontSize: 17, color: t.text }}>{item.name}</Text>
                  <DateBadge date_value={lot.date_value} date_type={lot.date_type} today={today} />
                  </View>
                <Text style={{ fontSize: 18, fontWeight: "600", color: t.text, minWidth: 32, textAlign: "right" }}>{fmtQty(lot.qty_packages)}</Text>
                </Pressable>
                <Button compact variant="secondary" label="Use 1" hint={item.name} onPress={() => void action.run((repo) => repo.recordEvent({ event_type: "CONSUME", lot_id: lot.id, delta_qty: -Math.min(1, lot.qty_packages) }))} />
              </Row>
            </View>
          ))}
        </Card>
      )}
      <ErrorText message={action.error} />
      <Button label="Add stock" icon="add" onPress={() => setAdding(true)} />
      <Button label="Scan items into here" icon="barcode-outline" variant="secondary" onPress={() => router.push({ pathname: "/scan", params: { zone: zone.id } })} />
      <AddStockSheet visible={adding} onClose={() => setAdding(false)} zoneId={zone.id} items={data.items} />
      {selected ? <LotSheet entry={selected} zones={data.zones} onClose={() => setSelected(null)} /> : null}
      {editing ? (
        <ZoneSheet
          visible
          zone={zone}
          hasStock={data.lots.length > 0}
          onClose={() => setEditing(false)}
          onDeleted={() => {
            setEditing(false);
            router.back();
          }}
        />
      ) : null}
    </Screen>
  );
}

function AddStockSheet({ visible, onClose, zoneId, items }: { visible: boolean; onClose: () => void; zoneId: string; items: readonly CatalogItem[] }) {
  const today = todayIn();
  const action = useAction();
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<CatalogItem | null>(null);
  const [category, setCategory] = useState("other");
  const [qty, setQty] = useState(1);
  const [date, setDate] = useState<{ date_value: string | null; date_type: DateType } | null>(null);
  const q = name.trim().toLowerCase();
  const matches = !picked && q.length >= 1 ? items.filter((i) => i.name.toLowerCase().includes(q)).slice(0, 6) : [];
  const exact = items.find((i) => i.name.toLowerCase() === q) ?? null;
  const item = picked ?? exact;
  const when = date ?? defaultDateFor(item ?? { category }, today);

  const reset = () => {
    setName("");
    setPicked(null);
    setQty(1);
    setDate(null);
    setCategory("other");
  };

  return (
    <Sheet visible={visible} onClose={onClose} title="Add stock">
      <Field label="Item" placeholder="e.g. Black beans" value={picked?.name ?? name} onChangeText={(v) => { setPicked(null); setName(v); setDate(null); }} autoCapitalize="sentences" />
      {matches.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {matches.map((m) => (
            <Button key={m.id} compact variant="secondary" label={m.name} onPress={() => { setPicked(m); setDate(null); }} />
          ))}
        </View>
      ) : null}
      {!item && q ? (
        <>
          <SectionTitle>What kind of item</SectionTitle>
          <Chips label="Category" value={category} onChange={(c) => { setCategory(c); setDate(null); }} options={CATEGORY_OPTIONS} />
        </>
      ) : null}
      <SectionTitle>How many</SectionTitle>
      <Stepper label="quantity" value={qty} onChange={setQty} min={0.25} />
      <SectionTitle>Date</SectionTitle>
      <DateField value={when.date_value} type={when.date_type} today={today} onChange={setDate} />
      <ErrorText message={action.error} />
      <Button
        label="Add"
        icon="checkmark"
        busy={action.busy}
        disabled={!(item || q) || qty <= 0}
        onPress={() =>
          void action
            .run(async (repo) => {
              const catalog = item ?? (await findCatalogItemByName(repo, name)) ?? (await repo.createCatalogItem({ name: name.trim(), category, default_zone_id: zoneId }));
              await repo.createLot({ catalog_item_id: catalog.id, zone_id: zoneId, date_value: when.date_value, date_type: when.date_type, initial_qty: qty });
              return true;
            })
            .then((ok) => {
              if (!ok) return;
              reset();
              onClose();
            })
        }
      />
    </Sheet>
  );
}

function LotSheet({ entry, zones, onClose }: { entry: { lot: Lot; item: CatalogItem }; zones: readonly Zone[]; onClose: () => void }) {
  const { lot, item } = entry;
  const today = todayIn();
  const action = useAction();
  const [count, setCount] = useState(lot.qty_packages);
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [moveQty, setMoveQty] = useState(Math.min(1, lot.qty_packages));
  const [wasted, setWasted] = useState(false);
  const done = (p: Promise<unknown>) => void p.then((r) => r !== undefined && onClose());
  const par = item.par_level_packages;

  // SPEC 3.3.3 wasted follow-up: maybe we're keeping too many.
  if (wasted && par) {
    const lower = Math.max(0, par - 1);
    return (
      <Sheet visible onClose={onClose} title="Keep fewer?">
        <Body>
          {item.name} goes back on the list when you have {fmtQty(par)} or fewer. Lower that to {fmtQty(lower)}?
        </Body>
        <ErrorText message={action.error} />
        <Button label={`Lower to ${fmtQty(lower)}`} onPress={() => done(action.run((repo) => repo.updateCatalogItem(item.id, { par_level_packages: lower }).then(() => true)))} />
        <Button label={`Keep it at ${fmtQty(par)}`} variant="ghost" onPress={onClose} />
      </Sheet>
    );
  }

  return (
    <Sheet visible onClose={onClose} title={item.name}>
      <DateBadge date_value={lot.date_value} date_type={lot.date_type} today={today} />
      <SectionTitle>Count now</SectionTitle>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Stepper label="count" value={count} onChange={setCount} />
        <Button
          compact
          label="Save count"
          disabled={count === lot.qty_packages}
          onPress={() => done(action.run((repo) => repo.recordEvent({ event_type: "SET", lot_id: lot.id, set_qty: count }).then(() => true)))}
        />
      </View>
      <Body small muted>
        Saving a count replaces the number. Use it after checking the shelf.
      </Body>

      <SectionTitle>Move to</SectionTitle>
      <ZonePicker zones={zones} value={moveTo} onChange={setMoveTo} exclude={lot.zone_id} />
      {moveTo ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Stepper label="amount to move" value={moveQty} onChange={(n) => setMoveQty(Math.min(n, lot.qty_packages))} min={0.25} />
          <Button compact label="Move" onPress={() => done(action.run(async (repo) => moveStock(repo, lot, moveTo, moveQty)))} />
        </View>
      ) : null}

      <SectionTitle>Used up or thrown out</SectionTitle>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Button compact variant="secondary" label="All used" icon="checkmark-done" onPress={() => done(action.run((repo) => repo.recordEvent({ event_type: "CONSUME", lot_id: lot.id, delta_qty: -lot.qty_packages }).then(() => true)))} />
        <Button compact variant="danger" label="Wasted" icon="trash-outline" onPress={() => void action.run((repo) => repo.recordEvent({ event_type: "EXPIRE", lot_id: lot.id, delta_qty: -lot.qty_packages }).then(() => true)).then((ok) => ok && (par ? setWasted(true) : onClose()))} />
      </View>
      <ErrorText message={action.error} />
    </Sheet>
  );
}
