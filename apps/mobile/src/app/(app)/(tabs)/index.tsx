/**
 * Home: the shared grocery list (SPEC 3.0) with
 * - "Use first" (stock nearing its date)            — issue #16
 * - quick add + duplicate-purchase warning           — issues #11, #15
 * - grouped by store type and the store's aisle order — issue #11
 * - put-away after an item is ticked off (check-in)   — issue #13
 * - due staples added when the list opens            — issue #12
 * - "Added by Claude · Undo" and sharing the list       — SPEC 3.5
 * - readiness line, snoozed items and the separate kit-build list (SPEC 3.0, 3.4.0)
 */
import type { DateType, GroceryItemView, HouseholdRepository, Lot } from "@pantry/contracts";
import { STORE_TYPE_LABEL, assistantBatches, dateLabel, defaultDateFor, exportGroceryList, groupGroceryItems, isSnoozed, readinessHeadline, stockBannerText, todayIn, useFirstList, type AssistantBatch, type ListFormat, type StockMatch } from "@pantry/core";
import { addDueStaples, addToList, confirmPurchase, keepAssistantBatch, loadEmergency, moveStock, putAway, putAwayDefaults, undoAssistantBatch, undoPurchase } from "@pantry/sync";
import { router, useFocusEffect, useNavigation } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Pressable, Text, View } from "react-native";
import { OldStockSheet } from "@/components/OldStockSheet";
import { CATEGORY_OPTIONS, DateField, ReasonBadges, formatDate, ZonePicker } from "@/components/pantry";
import {
  Badge,
  Banner,
  Body,
  Button,
  Card,
  Checkbox,
  Chips,
  Divider,
  EmptyState,
  ErrorText,
  Field,
  Row,
  Screen,
  SectionTitle,
  Sheet,
  Stepper,
  fmtQty,
  useTokens,
} from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";
import { shareCsv, shareText } from "@/lib/share";

async function loadHome(repo: HouseholdRepository, today: string) {
  const [e, stores] = await Promise.all([loadEmergency(repo, today), repo.listStores()]);
  const aisles = Object.fromEntries(await Promise.all(stores.map(async (s) => [s.id, (await repo.listStoreAisles(s.id)).map((a) => a.aisle)] as const)));
  return { emergency: e, zones: e.zones, catalog: e.items, lots: e.lots, stores, aisles };
}

export default function GroceryListScreen() {
  const t = useTokens();
  const today = todayIn();
  const navigation = useNavigation();
  const { data, error } = useRepoQuery(["grocery", "zones", "catalog", "lots", "stores", "emergency"], (repo) => loadHome(repo, today), [today]);
  const action = useAction();
  const [storeId, setStoreId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ name: string; itemId: string; merged: boolean; stock: StockMatch[] } | null>(null);
  const [checkingIn, setCheckingIn] = useState<GroceryItemView | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [which, setWhich] = useState<"MAIN" | "BUILD">("MAIN");
  const [message, setMessage] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const staplesChecked = useRef<string | null>(null);

  useEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <View style={{ marginRight: 8, flexDirection: "row" }}>
          <Button compact variant="ghost" icon="share-social-outline" label="Share" onPress={() => setSharing(true)} />
          <Button compact variant="ghost" icon="repeat" label="Staples" onPress={() => router.push("/staples")} />
        </View>
      ),
    });
  }, [navigation, t.accent]);

  // Add due staples once per day when the list is opened (SPEC 3.0).
  useFocusEffect(
    useCallback(() => {
      if (!data || staplesChecked.current === today) return;
      staplesChecked.current = today;
      void action.run((repo) => addDueStaples(repo, today, new Date().toISOString()));
    }, [data, today, action]),
  );

  const stores = data?.stores ?? [];
  const activeStore = stores.find((s) => s.id === storeId) ?? stores[0] ?? null;
  const hasBuildList = !!data && data.emergency.buildRows.length > 0;
  const onBuildList = which === "BUILD" && hasBuildList;
  const items = useMemo(() => (!data ? [] : onBuildList ? data.emergency.buildRows : data.emergency.mainRows), [data, onBuildList]);
  const open = useMemo(() => items.filter((i) => !i.is_checked && !isSnoozed(i, today)), [items, today]);
  const snoozed = useMemo(() => items.filter((i) => !i.is_checked && isSnoozed(i, today)), [items, today]);
  const done = useMemo(() => items.filter((i) => i.is_checked), [items]);
  const groups = useMemo(() => groupGroceryItems(open, activeStore ? data?.aisles[activeStore.id] : []), [open, activeStore, data]);
  const batches = useMemo(() => (onBuildList ? [] : assistantBatches(items)), [items, onBuildList]);
  const useFirst = useMemo(() => (data ? useFirstList({ lots: data.lots, zones: data.zones, items: data.catalog, today }) : []), [data, today]);

  if (!data) return <Screen>{error ? <ErrorText message={error} /> : <Body muted>Loading…</Body>}</Screen>;

  const toggle = async (item: GroceryItemView) => {
    const checking = !item.is_checked;
    setMessage(null);
    await action.run(async (repo) => {
      await repo.updateGroceryItem(item.id, { is_checked: checking });
      if (!checking) return undoPurchase(repo, item, today);
      // Something owned once, like a flashlight, goes on the checklist rather than into stock.
      const { confirmOnly } = await putAwayDefaults(repo, item, today);
      if (!confirmOnly) return setCheckingIn(item);
      await confirmPurchase(repo, item, today);
      setMessage(`${item.name} is ticked on your emergency checklist.`);
    });
  };

  return (
    <Screen>
      {data.emergency.profile.onboarded_on ? <ReadinessLine text={readinessHeadline(data.emergency.readiness)} /> : null}
      {hasBuildList ? (
        <Chips
          label="Which list"
          value={onBuildList ? "BUILD" : "MAIN"}
          onChange={setWhich}
          options={[
            { value: "MAIN", label: "Groceries" },
            { value: "BUILD", label: data.emergency.buildList!.name },
          ]}
        />
      ) : null}
      {useFirst.length > 0 && !onBuildList ? <UseFirstCard entries={useFirst} /> : null}

      {onBuildList ? null : (
        <QuickAdd
        suggestions={data.catalog.map((c) => c.name)}
        onAdd={async (name) => {
          const res = await action.run((repo) => addToList(repo, { name }, today));
          if (res) setNotice({ name, itemId: res.item.id, merged: res.merged, stock: res.stock });
          }}
        />
      )}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button compact variant="secondary" icon="barcode-outline" label="Scan items" onPress={() => router.push("/scan")} />
        <Button compact variant="secondary" icon="receipt-outline" label="Read a receipt" onPress={() => router.push("/receipt")} />
      </View>

      {notice ? <DuplicateNotice notice={notice} zones={data.zones} onDone={() => setNotice(null)} /> : null}
      {batches.map((b) => (
        <AssistantBanner key={b.batch_id} batch={b} onStayed={setMessage} />
      ))}
      {message ? <Banner icon="checkmark-circle" actions={<Button compact variant="ghost" label="OK" onPress={() => setMessage(null)} />}>{message}</Banner> : null}
      <ErrorText message={action.error} />

      {stores.length > 1 ? (
        <Chips label="Aisle order" value={activeStore?.id ?? null} onChange={setStoreId} options={stores.map((s) => ({ value: s.id, label: s.name }))} />
      ) : activeStore ? (
        <Body small muted>
          Aisle order: {activeStore.name}
        </Body>
      ) : null}

      {open.length === 0 ? (
        <EmptyState icon="cart-outline" title="Nothing on the list" body="Add something above. Staples and emergency items will appear here on their own." />
      ) : (
        groups.map((g) => (
          <View key={g.store_type} style={{ gap: 8 }}>
            <SectionTitle>{STORE_TYPE_LABEL[g.store_type]}</SectionTitle>
            <Card>
              {g.aisles.map((a, ai) => (
                <View key={a.aisle ?? "none"}>
                  {g.aisles.length > 1 || a.aisle ? (
                    <Text style={{ color: t.faint, fontSize: 13, fontWeight: "600", paddingHorizontal: 16, paddingTop: ai === 0 ? 10 : 14 }}>{a.aisle ?? "No aisle"}</Text>
                  ) : null}
                  {a.items.map((item, ii) => (
                    <View key={item.id}>
                      {ii > 0 ? <Divider /> : null}
                      <GroceryRow item={item} onToggle={() => void toggle(item)} />
                    </View>
                  ))}
                </View>
              ))}
            </Card>
          </View>
        ))
      )}

      {snoozed.length > 0 ? (
        <View style={{ gap: 8 }}>
          <SectionTitle right={<Button compact variant="ghost" label={showSnoozed ? "Hide" : "Show"} onPress={() => setShowSnoozed(!showSnoozed)} />}>Snoozed · {snoozed.length}</SectionTitle>
          {showSnoozed ? (
            <Card>
              {snoozed.map((item, i) => (
                <View key={item.id}>
                  {i > 0 ? <Divider /> : null}
                  <Row style={{ paddingLeft: 16 }}>
                    <View style={{ flex: 1 }}>
                      <Body>{item.name}</Body>
                      <Body small muted>
                        Back on {formatDate(item.snoozed_until!.slice(0, 10), today)}
                      </Body>
                    </View>
                    <Button compact variant="ghost" label="Bring back" hint={item.name} onPress={() => void action.run((repo) => repo.updateGroceryItem(item.id, { snoozed_until: null }))} />
                  </Row>
                </View>
              ))}
            </Card>
          ) : null}
        </View>
      ) : null}

      {done.length > 0 ? (
        <View style={{ gap: 8 }}>
          <SectionTitle
            right={
              <View style={{ flexDirection: "row", gap: 4 }}>
                <Button compact variant="ghost" label={showDone ? "Hide" : "Show"} onPress={() => setShowDone(!showDone)} />
                <Button compact variant="ghost" label="Clear" icon="trash-outline" onPress={() => void action.run(async (repo) => { for (const d of done) await repo.deleteGroceryItem(d.id); })} />
              </View>
            }
          >
            In the cart · {done.length}
          </SectionTitle>
          {showDone ? (
            <Card>
              {done.map((item, i) => (
                <View key={item.id}>
                  {i > 0 ? <Divider /> : null}
                  <GroceryRow item={item} onToggle={() => void toggle(item)} />
                </View>
              ))}
            </Card>
          ) : null}
        </View>
      ) : null}

      {checkingIn ? <CheckInSheet item={checkingIn} onClose={() => setCheckingIn(null)} /> : null}
      <ShareSheet
        visible={sharing}
        onClose={() => setSharing(false)}
        empty={open.length === 0}
        write={(format) => exportGroceryList(open, { title: onBuildList ? data.emergency.buildList!.name : "Groceries", format, aisles: activeStore ? data.aisles[activeStore.id] : [] })}
      />
    </Screen>
  );
}

/** What a connection added in one go, with one tap to take it all back (SPEC 3.5). */
function AssistantBanner({ batch, onStayed }: { batch: AssistantBatch; onStayed: (message: string) => void }) {
  const action = useAction();
  const n = batch.names.length;
  const shown = batch.names.slice(0, 3).join(", ");
  const undo = () =>
    action
      .run((repo) => undoAssistantBatch(repo, batch.batch_id))
      .then((r) => r?.stayed && onStayed(`${r.stayed === 1 ? "One item stays" : `${r.stayed} items stay`} because someone here added ${r.stayed === 1 ? "it" : "them"} too.`));
  return (
    <Banner
      icon="sparkles"
      actions={
        <>
          <Button compact variant="secondary" label="Undo" icon="arrow-undo" busy={action.busy} onPress={() => void undo()} />
          <Button compact variant="ghost" label="Keep" disabled={action.busy} onPress={() => void action.run((repo) => keepAssistantBatch(repo, batch.batch_id))} />
        </>
      }
    >
      Added by {batch.label}
      {batch.note ? ` for “${batch.note}”` : ""}: {shown}
      {n > 3 ? ` and ${n - 3} more` : ""}
      {action.error ? `\n${action.error}` : ""}
    </Banner>
  );
}

const SHARE_AS: { format: ListFormat; label: string; icon: "chatbubble-outline" | "checkbox-outline" | "grid-outline" }[] = [
  { format: "TEXT", label: "Text message", icon: "chatbubble-outline" },
  { format: "MARKDOWN", label: "Checklist for a notes app (Markdown)", icon: "checkbox-outline" },
  { format: "CSV", label: "Spreadsheet (CSV)", icon: "grid-outline" },
];

function ShareSheet({ visible, onClose, empty, write }: { visible: boolean; onClose: () => void; empty: boolean; write: (f: ListFormat) => string }) {
  const [error, setError] = useState<string | null>(null);
  const send = async (format: ListFormat) => {
    setError(null);
    try {
      if (format === "CSV") await shareCsv(`grocery-list-${todayIn()}.csv`, write(format));
      else await shareText(write(format));
      onClose();
    } catch {
      setError("The list couldn't be shared. Try again.");
    }
  };
  return (
    <Sheet visible={visible} onClose={onClose} title="Share the list">
      {empty ? <Body muted>There&apos;s nothing left to buy.</Body> : SHARE_AS.map((s) => <Button key={s.format} variant="secondary" icon={s.icon} label={s.label} onPress={() => void send(s.format)} />)}
      <ErrorText message={error} />
    </Sheet>
  );
}

/** SPEC 3.0 readiness banner. */
function ReadinessLine({ text }: { text: string }) {
  const t = useTokens();
  return (
    <Card style={{ backgroundColor: t.emergencySoft, borderColor: t.emergencySoft }}>
      <Row onPress={() => router.navigate("/emergency")} label={`${text}. Open Emergency`}>
        <Ionicons name="shield-checkmark" size={20} color={t.emergency} />
        <Text style={{ flex: 1, fontSize: 15, fontWeight: "600", color: t.text }}>{text}</Text>
        <Ionicons name="chevron-forward" size={18} color={t.muted} />
      </Row>
    </Card>
  );
}

function GroceryRow({ item, onToggle }: { item: GroceryItemView; onToggle: () => void }) {
  const t = useTokens();
  const qty = item.target_qty !== 1 || item.unit ? `${fmtQty(item.target_qty)}${item.unit ? ` ${item.unit}` : ""}` : null;
  return (
    <Row>
      <Checkbox checked={item.is_checked} onToggle={onToggle} label={`${item.is_checked ? "Uncheck" : "Check off"} ${item.name}`} />
      <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${item.name}`} onPress={() => router.push(`/item/${item.id}`)} style={{ flex: 1, gap: 4, paddingVertical: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text style={{ fontSize: 17, color: item.is_checked ? t.faint : t.text, textDecorationLine: item.is_checked ? "line-through" : "none", flexShrink: 1 }}>{item.name}</Text>
          {qty ? <Text style={{ fontSize: 15, color: t.muted, flexShrink: 0 }}>× {qty}</Text> : null}
        </View>
        {item.is_checked ? null : <ReasonBadges reasons={item.reasons} />}
      </Pressable>
    </Row>
  );
}

function QuickAdd({ suggestions, onAdd }: { suggestions: readonly string[]; onAdd: (name: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const q = text.trim().toLowerCase();
  const matches = q.length >= 2 ? suggestions.filter((s) => s.toLowerCase().includes(q) && s.toLowerCase() !== q).slice(0, 4) : [];
  const submit = async (name: string) => {
    if (!name.trim()) return;
    setText("");
    await onAdd(name.trim());
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
        <View style={{ flex: 1 }}>
          <Field label="Add to list" hideLabel placeholder="Add an item…" value={text} onChangeText={setText} onSubmitEditing={() => void submit(text)} returnKeyType="done" autoCapitalize="sentences" />
        </View>
        <Button label="Add" icon="add" onPress={() => void submit(text)} disabled={!text.trim()} />
      </View>
      {matches.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {matches.map((m) => (
            <Button key={m} compact variant="secondary" label={m} onPress={() => void submit(m)} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** SPEC 3.0 duplicate-purchase warning: non-blocking, offers to use stock instead of buying. */
function DuplicateNotice({
  notice,
  zones,
  onDone,
}: {
  notice: { name: string; itemId: string; merged: boolean; stock: StockMatch[] };
  zones: readonly { id: string; name: string; tier: string }[];
  onDone: () => void;
}) {
  const action = useAction();
  const [moved, setMoved] = useState<string | null>(null);
  const movable = notice.stock.find((m) => m.can_move_to_daily);
  const daily = zones.find((z) => z.tier === "DAILY_PANTRY") ?? zones.find((z) => z.tier === "DAILY_FRIDGE");
  const text = stockBannerText(notice.stock);

  if (moved) return <Banner icon="checkmark-circle" actions={<Button compact variant="ghost" label="OK" onPress={onDone} />}>{moved}</Banner>;
  if (!text) {
    return notice.merged ? <Banner icon="information-circle" actions={<Button compact variant="ghost" label="OK" onPress={onDone} />}>{notice.name} was already on the list — quantity updated.</Banner> : null;
  }
  return (
    <Banner
      tone="warn"
      icon="home-outline"
      actions={
        <>
          {movable && daily ? (
            <Button
              compact
              label={`Use 1 from ${movable.zone_name}`}
              busy={action.busy}
              onPress={() =>
                void action
                  .run(async (repo) => {
                    const lot = (await repo.listLots({ include_empty: true })).find((l) => l.id === movable.lot_id)!;
                    await moveStock(repo, lot, daily.id, 1);
                    if (!notice.merged) await repo.deleteGroceryItem(notice.itemId);
                  })
                  .then(() => setMoved(`Moved 1 ${notice.name} to ${daily.name}${notice.merged ? "" : " and took it off the list"}.`))
              }
            />
          ) : null}
          <Button compact variant="ghost" label="Buy anyway" onPress={onDone} />
        </>
      }
    >
      {text}
      {movable && daily ? ` Move one to ${daily.name} instead of buying?` : ""}
    </Banner>
  );
}

function UseFirstCard({ entries }: { entries: ReturnType<typeof useFirstList> }) {
  const t = useTokens();
  const action = useAction();
  return (
    <View style={{ gap: 8 }}>
      <SectionTitle right={entries.length > 3 ? <Button compact variant="ghost" label={`All ${entries.length}`} onPress={() => router.push("/use-first")} /> : null}>Use first</SectionTitle>
      <Card>
        {entries.slice(0, 3).map((e, i) => (
          <View key={e.lot_id}>
            {i > 0 ? <Divider /> : null}
            <Row style={{ paddingLeft: 16 }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 16, color: t.text, fontWeight: "600" }}>
                  {e.item_name} <Text style={{ color: t.muted, fontWeight: "400" }}>· {e.zone_name}</Text>
                </Text>
                <Text style={{ fontSize: 14, color: e.status === "EXPIRED" ? t.danger : e.status === "PAST_BEST_BEFORE" ? t.warn : t.muted }}>{dateLabel(e)}</Text>
              </View>
              {e.status === "EXPIRED" ? <Badge label="Replace" tone="danger" /> : null}
              <Button compact variant="secondary" label="Used 1" hint={e.item_name} onPress={() => void action.run((repo) => repo.recordEvent({ event_type: "CONSUME", lot_id: e.lot_id, delta_qty: -Math.min(1, e.qty_packages) }))} />
            </Row>
          </View>
        ))}
      </Card>
    </View>
  );
}

/** One-tap check-in after ticking an item (SPEC 3.0): zone, quantity and an estimated date are pre-filled. */
function CheckInSheet({ item, onClose }: { item: GroceryItemView; onClose: () => void }) {
  const today = todayIn();
  const action = useAction();
  const { data } = useRepoQuery(["zones", "catalog"], (repo) => putAwayDefaults(repo, item, today), [item.id]);
  const [oldLots, setOldLots] = useState<Lot[] | null>(null);
  const [zoneId, setZoneId] = useState<string | null>(null);
  const [qty, setQty] = useState<number | null>(null);
  const [pickedCategory, setCategory] = useState<string | null>(null);
  const category = pickedCategory ?? data?.newItem?.category ?? "other";
  const [date, setDate] = useState<{ date_value: string | null; date_type: DateType } | null>(null);
  const [dateTouched, setDateTouched] = useState(false);

  const zone = zoneId ?? data?.zone?.id ?? null;
  const amount = qty ?? data?.qty ?? 1;
  const isNew = data && !data.catalog;
  const when = date ?? (data ? (isNew ? defaultDateFor({ category }, today) : { date_value: data.date_value, date_type: data.date_type }) : null);
  const pickedTier = data?.zones.find((z) => z.id === zone)?.tier;

  if (oldLots) return <OldStockSheet name={item.name} lots={oldLots} onClose={onClose} />;

  return (
    <Sheet visible onClose={onClose} title={`Put away ${item.name}?`}>
      {!data ? (
        <Body muted>Loading…</Body>
      ) : data.zones.length === 0 ? (
        <Body muted>Add a zone on the Inventory tab to track where things go.</Body>
      ) : (
        <>
          <SectionTitle>Where</SectionTitle>
          <ZonePicker zones={data.zones} value={zone} onChange={setZoneId} />
          {data.gapKey && pickedTier && pickedTier !== "EMERGENCY_KIT" && !(pickedTier === "LONG_TERM" && !data.entry) ? (
            <Body small muted>
              It only counts toward your emergency supplies in {data.entry ? "an emergency zone" : "a storage or emergency zone"}.
            </Body>
          ) : null}
          {isNew && !data.newItem ? (
            <>
              <SectionTitle>What kind of item</SectionTitle>
              <Chips
                label="Category"
                value={category}
                onChange={(c) => {
                  setCategory(c);
                  // Re-estimate the date for the chosen category until the person sets one.
                  if (!dateTouched) setDate(defaultDateFor({ category: c }, today));
                }}
                options={CATEGORY_OPTIONS}
              />
            </>
          ) : null}
          <SectionTitle>How many</SectionTitle>
          <Stepper label="quantity" value={amount} onChange={setQty} min={0.25} />
          <SectionTitle>Date</SectionTitle>
          {when ? (
            <DateField
              value={when.date_value}
              type={when.date_type}
              today={today}
              onChange={(d) => {
                setDateTouched(true);
                setDate(d);
              }}
            />
          ) : null}
          <ErrorText message={action.error} />
          <Button
            label="Put away"
            icon="checkmark"
            busy={action.busy}
            disabled={!zone || !when}
            onPress={() =>
              void action
                .run((repo) => putAway(repo, item, { zone_id: zone!, qty: amount, date_value: when!.date_value, date_type: when!.date_type, category }, today))
                .then((r) => r && (r.oldLots.length ? setOldLots(r.oldLots) : onClose()))
            }
          />
          <Button label="Not now" variant="ghost" onPress={onClose} />
        </>
      )}
    </Sheet>
  );
}
