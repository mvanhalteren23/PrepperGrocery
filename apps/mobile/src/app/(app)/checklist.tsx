/** Kit checklist (SPEC 3.4.3). Consumables read inventory; everything else is ticked by hand. */
import type { ChecklistCategory, ChecklistItemType, KitType } from "@pantry/contracts";
import { KIT_LABEL, KIT_ORDER, gapKeyOf, isSnoozed, todayIn, type ChecklistEntry } from "@pantry/core";
import { addChecklistItemToList, confirmEntry, linkEntry, loadEmergency, setEntryNeeded, type EmergencyState } from "@pantry/sync";
import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Text, View } from "react-native";
import { formatDate } from "@/components/pantry";
import { Badge, Body, Button, Card, Checkbox, Chips, Divider, EmptyState, ErrorText, Field, Row, Screen, SectionTitle, Sheet, fmtQty, useTokens } from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";

const CATEGORY: Record<ChecklistCategory, string> = {
  WATER: "Water",
  FOOD: "Food",
  MEDICAL: "First aid",
  POWER: "Light & power",
  COMMS: "Radio",
  SANITATION: "Hygiene",
  DOCUMENTS: "Documents & cash",
  TOOLS: "Tools & warmth",
  PET: "Pets",
};
const CATEGORY_ORDER = Object.keys(CATEGORY) as ChecklistCategory[];

export default function ChecklistScreen() {
  const today = todayIn();
  const { data, error } = useRepoQuery(["emergency", "lots", "zones", "catalog", "grocery"], (repo) => loadEmergency(repo, today), [today]);
  const [kit, setKit] = useState<KitType>("HOME");
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);
  const action = useAction();
  if (!data) return <Screen>{error ? <ErrorText message={error} /> : <Body muted>Loading…</Body>}</Screen>;

  const inKit = data.checklist.filter((e) => e.kit_type === kit);
  const needed = inKit.filter((e) => e.needed);
  const skipped = inKit.filter((e) => !e.needed);
  const groups = CATEGORY_ORDER.map((c) => ({ c, rows: needed.filter((e) => e.category === c) })).filter((g) => g.rows.length);
  const open = data.checklist.find((e) => e.key === selected) ?? null;
  const listed = new Set([...data.mainRows, ...data.buildRows].filter((r) => !r.is_checked && !isSnoozed(r, today)).map((r) => gapKeyOf(r, data.checklist)));

  return (
    <Screen>
      <Chips
        label="Kit"
        value={kit}
        onChange={setKit}
        options={KIT_ORDER.map((k) => {
          const rows = data.checklist.filter((e) => e.kit_type === k && e.needed);
          return { value: k, label: rows.length ? `${KIT_LABEL[k]} ${rows.filter((e) => e.satisfied).length}/${rows.length}` : KIT_LABEL[k] };
        })}
      />
      {needed.length === 0 ? <EmptyState icon="briefcase-outline" title="Nothing on this list yet" body="Add the things you want to keep in this kit." /> : null}
      {groups.map((g) => (
        <View key={g.c} style={{ gap: 8 }}>
          <SectionTitle>{CATEGORY[g.c]}</SectionTitle>
          <Card>
            {g.rows.map((e, i) => (
              <View key={e.key}>
                {i ? <Divider /> : null}
                <ChecklistRow entry={e} today={today} onList={listed.has(e.key)} onOpen={() => setSelected(e.key)} onToggle={() => void action.run((repo) => confirmEntry(repo, e, !e.satisfied, today))} />
              </View>
            ))}
          </Card>
        </View>
      ))}
      <ErrorText message={action.error} />
      <Button label="Add your own item" icon="add" variant="secondary" onPress={() => setAdding(true)} />
      {skipped.length ? (
        <View style={{ gap: 8 }}>
          <SectionTitle right={<Button compact variant="ghost" label={showSkipped ? "Hide" : "Show"} onPress={() => setShowSkipped(!showSkipped)} />}>Not needed · {skipped.length}</SectionTitle>
          {showSkipped ? (
            <Card>
              {skipped.map((e, i) => (
                <View key={e.key}>
                  {i ? <Divider /> : null}
                  <Row style={{ paddingLeft: 16 }}>
                    <View style={{ flex: 1 }}>
                      <Body muted>{e.label}</Body>
                    </View>
                    <Button compact variant="ghost" label="Add back" onPress={() => void action.run((repo) => setEntryNeeded(repo, e, true, today))} />
                  </Row>
                </View>
              ))}
            </Card>
          ) : null}
        </View>
      ) : null}
      {open ? <EntrySheet key={open.key} entry={open} s={data} onList={listed.has(open.key)} onClose={() => setSelected(null)} /> : null}
      {adding ? <AddItemSheet kit={kit} onClose={() => setAdding(false)} /> : null}
    </Screen>
  );
}

function ChecklistRow({ entry: e, today, onList, onOpen, onToggle }: { entry: ChecklistEntry; today: string; onList: boolean; onOpen: () => void; onToggle: () => void }) {
  const t = useTokens();
  const consumable = e.item_type === "CONSUMABLE";
  const detail = consumable
    ? e.linked_name
      ? `${fmtQty(e.have_qty ?? 0)} of ${fmtQty(e.required_qty)} · ${e.linked_name}${e.earliest_date ? ` · ${formatDate(e.earliest_date, today)}` : ""}`
      : e.required_qty > 1
        ? `Need ${fmtQty(e.required_qty)}`
        : null
    : e.required_qty > 1
      ? `${fmtQty(e.required_qty)}, one per person`
      : null;
  return (
    <Row>
      {consumable ? (
        // Counted from inventory, so it can't be ticked here.
        <View style={{ minWidth: 44, alignItems: "center" }} accessibilityLabel={e.satisfied ? "In stock" : "Not in stock"}>
          <Ionicons name={e.satisfied ? "checkmark-circle" : "cube-outline"} size={e.satisfied ? 28 : 24} color={e.satisfied ? t.accent : t.faint} />
        </View>
      ) : (
        <Checkbox checked={e.satisfied} onToggle={onToggle} label={e.label} />
      )}
      <View style={{ flex: 1 }}>
        <Row onPress={onOpen} label={`Details for ${e.label}`} style={{ paddingHorizontal: 0, minHeight: 52 }}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ fontSize: 16, color: t.text }}>{e.label}</Text>
            {detail ? (
              <Body small muted>
                {detail}
              </Body>
            ) : null}
            {e.review_due ? <Badge label="Yearly check due" tone="warn" icon="time-outline" /> : onList && !e.satisfied ? <Badge label="On your list" tone="accent" icon="cart-outline" /> : null}
          </View>
          <Ionicons name="chevron-forward" size={18} color={t.faint} />
        </Row>
      </View>
    </Row>
  );
}

function EntrySheet({ entry: e, s, onList, onClose }: { entry: ChecklistEntry; s: EmergencyState; onList: boolean; onClose: () => void }) {
  const action = useAction();
  const { today } = s;
  const [query, setQuery] = useState("");
  const consumable = e.item_type === "CONSUMABLE";
  const kitZones = new Set(s.zones.filter((z) => z.tier === "EMERGENCY_KIT").map((z) => z.id));
  const inKit = new Set(s.lots.filter((l) => kitZones.has(l.zone_id)).map((l) => l.catalog_item_id));
  const q = query.trim().toLowerCase();
  const choices = s.items.filter((i) => i.id !== e.catalog_item_id && (q ? i.name.toLowerCase().includes(q) : inKit.has(i.id))).slice(0, 8);
  const done = (p: Promise<unknown>) => void p.then((r) => r !== undefined && onClose());

  return (
    <Sheet visible onClose={onClose} title={e.label}>
      {consumable ? (
        <>
          <Body muted>
            {e.linked_name
              ? `Tracked as ${e.linked_name}: ${fmtQty(e.have_qty ?? 0)} of ${fmtQty(e.required_qty)} in your emergency zones.`
              : `Choose the item in your inventory that covers this. It counts once ${e.required_qty > 1 ? fmtQty(e.required_qty) : "it"} ${e.required_qty > 1 ? "are" : "is"} in an emergency zone.`}
          </Body>
          <Field label={e.linked_name ? "Use a different item" : "Find an item"} placeholder="Search your items" value={query} onChangeText={setQuery} />
          {choices.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {choices.map((i) => (
                <Button key={i.id} compact variant="secondary" label={i.name} onPress={() => done(action.run((repo) => linkEntry(repo, e, i.id).then(() => true)))} />
              ))}
            </View>
          ) : (
            <Body small muted>
              {q ? "Nothing matches. Buy it from your list, or add it to an emergency zone on the Inventory tab." : "Nothing is stored in an emergency zone yet."}
            </Body>
          )}
          {e.linked_name ? <Button variant="ghost" label={`Stop tracking ${e.linked_name}`} onPress={() => done(action.run((repo) => linkEntry(repo, e, null).then(() => true)))} /> : null}
        </>
      ) : (
        <>
          {e.item_type === "DOCUMENT" ? <Body muted>Just a yes or no. The app never stores documents, scans or numbers.</Body> : null}
          {e.satisfied && e.next_review_date ? <Body muted>{e.review_due ? "It's been a year. Is it still there and working?" : `Next check: ${formatDate(e.next_review_date, today)}`}</Body> : null}
          {e.satisfied ? (
            <Button label="Checked, still good" icon="checkmark" variant={e.review_due ? "primary" : "secondary"} onPress={() => done(action.run((repo) => confirmEntry(repo, e, true, today).then(() => true)))} />
          ) : (
            <Button label="We have this" icon="checkmark" onPress={() => done(action.run((repo) => confirmEntry(repo, e, true, today).then(() => true)))} />
          )}
        </>
      )}
      <ErrorText message={action.error} />
      {e.satisfied ? null : <Button label={onList ? "Already on your list" : "Add to list"} icon="cart-outline" variant="secondary" disabled={onList} busy={action.busy} onPress={() => done(action.run((repo) => addChecklistItemToList(repo, e, today).then(() => true)))} />}
      {e.preset_item_key ? (
        <Button label="We don't need this" variant="ghost" onPress={() => done(action.run((repo) => setEntryNeeded(repo, e, false, today).then(() => true)))} />
      ) : (
        <Button label="Remove from checklist" variant="ghost" icon="trash-outline" onPress={() => done(action.run((repo) => repo.deleteChecklistItem(e.row_id!).then(() => true)))} />
      )}
    </Sheet>
  );
}

function AddItemSheet({ kit, onClose }: { kit: KitType; onClose: () => void }) {
  const action = useAction();
  const [label, setLabel] = useState("");
  const [category, setCategory] = useState<ChecklistCategory>("MEDICAL");
  const [type, setType] = useState<ChecklistItemType>("DURABLE");
  return (
    <Sheet visible onClose={onClose} title={`Add to ${KIT_LABEL[kit]}`}>
      <Field label="Item" placeholder="e.g. Spare inhaler" value={label} onChangeText={setLabel} maxLength={200} autoFocus />
      <SectionTitle>Group</SectionTitle>
      <Chips label="Group" value={category} onChange={setCategory} options={CATEGORY_ORDER.filter((c) => c !== "DOCUMENTS").map((c) => ({ value: c, label: CATEGORY[c] }))} />
      <SectionTitle>What kind of thing is it</SectionTitle>
      <Chips
        label="Kind"
        value={type}
        onChange={setType}
        options={[
          { value: "DURABLE", label: "Lasts for years" },
          { value: "CONSUMABLE", label: "Gets used up or expires" },
        ]}
      />
      <ErrorText message={action.error} />
      <Button
        label="Add"
        icon="add"
        disabled={!label.trim()}
        busy={action.busy}
        onPress={() =>
          void action
            .run((repo) =>
              repo.createChecklistItem({ kit_type: kit, category, item_type: type, catalog_item_id: null, required_qty: 1, is_confirmed: false, next_review_date: null, store_type: category === "MEDICAL" || category === "SANITATION" ? "PHARMACY" : category === "FOOD" || category === "WATER" || category === "PET" ? "GROCERY" : "HARDWARE", label: label.trim() }),
            )
            .then((r) => r && onClose())
        }
      />
    </Sheet>
  );
}
