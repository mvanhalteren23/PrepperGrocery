/** Scan barcodes to put things away, use one, or add to the list (SPEC 3.2). */
import type { CatalogItem, DateType, Lot, ProductInfo } from "@pantry/contracts";
import { defaultDateFor, isStoreCode, matchNames, normalizeBarcode, todayIn } from "@pantry/core";
import { addToList, defaultZoneFor, rememberProduct, stockItem } from "@pantry/sync";
import { useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { View } from "react-native";
import { CameraBox } from "@/components/CameraBox";
import { OldStockSheet } from "@/components/OldStockSheet";
import { CATEGORY_OPTIONS, DateField, ZonePicker } from "@/components/pantry";
import { Banner, Body, Button, Chips, ErrorText, Field, Screen, SectionTitle, Sheet, Stepper, fmtQty } from "@/components/ui";
import { lookupBarcode } from "@/lib/capture/api";
import { useRepository } from "@/lib/data/DataProvider";
import { useAction, useRepoQuery } from "@/lib/data/hooks";

interface Scanned {
  barcode: string;
  item: CatalogItem | null;
  product: ProductInfo | null;
  /** Why we know nothing about it, if we don't. */
  note: string | null;
}

/** Ignore the same code for a moment after it's been dealt with, while it's still in view. */
const REPEAT_MS = 3000;

export default function ScanScreen() {
  const { zone } = useLocalSearchParams<{ zone?: string }>();
  const repo = useRepository();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [scanned, setScanned] = useState<Scanned | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [old, setOld] = useState<{ name: string; lots: Lot[] } | null>(null);
  // Scanning a shelf means the same zone again and again.
  const [lastZone, setLastZone] = useState<string | null>(zone ?? null);
  const busy = useRef(false);
  const last = useRef({ code: "", at: 0 });

  const open = async (raw: string, type?: string) => {
    if (!repo || busy.current) return;
    const barcode = normalizeBarcode(raw, type);
    if (!barcode) {
      // The camera simply tries again on a misread; a typed number needs an answer.
      if (type === undefined) setError("That isn't a complete product number. Check it against the package.");
      return;
    }
    if (type !== undefined && barcode === last.current.code && Date.now() - last.current.at < REPEAT_MS) return;
    busy.current = true;
    setError(null);
    setDone(null);
    setLooking(true);
    try {
      const item = isStoreCode(barcode) ? null : await repo.findCatalogItemByBarcode(barcode);
      if (item) setScanned({ barcode, item, product: null, note: null });
      else if (isStoreCode(barcode)) setScanned({ barcode, item: null, product: null, note: "This is the store's own price label, so it can't be looked up." });
      else {
        const r = await lookupBarcode(barcode);
        setScanned({
          barcode,
          item: null,
          product: r.ok ? r.value : null,
          note: r.ok ? (r.value ? null : "This product isn't in the database. Name it once and it's remembered.") : r.error === "OFFLINE" ? "You're offline, so it can't be looked up. Name it once and it's remembered." : "The lookup isn't working right now. Name it once and it's remembered.",
        });
      }
      setTyped("");
    } catch (e) {
      busy.current = false;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLooking(false);
    }
  };

  const close = (message?: string, oldLots?: Lot[], name?: string) => {
    last.current = { code: scanned?.barcode ?? "", at: Date.now() };
    setScanned(null);
    if (message) setDone(message);
    if (oldLots?.length) setOld({ name: name ?? "stock", lots: oldLots });
    else busy.current = false;
  };

  return (
    <Screen>
      <CameraBox mode="barcode" paused={!!scanned || looking || !!old} onBarcode={(data, type) => void open(data, type)} />
      {looking ? <Body muted>Looking it up…</Body> : done ? <Banner icon="checkmark-circle">{done}</Banner> : <Body muted>Point the camera at a barcode.</Body>}
      <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
        <View style={{ flex: 1 }}>
          <Field label="Or type the number" value={typed} onChangeText={setTyped} keyboardType="number-pad" maxLength={20} onSubmitEditing={() => void open(typed)} />
        </View>
        <Button label="Find" disabled={!typed.trim() || looking} onPress={() => void open(typed)} />
      </View>
      <ErrorText message={error} />
      <Body small muted>
        Product details come from Open Food Facts, a free public database.
      </Body>
      {scanned ? <ProductSheet key={scanned.barcode} scanned={scanned} zone={lastZone} onZone={setLastZone} onClose={close} /> : null}
      {old ? (
        <OldStockSheet
          {...old}
          onClose={() => {
            setOld(null);
            busy.current = false;
          }}
        />
      ) : null}
    </Screen>
  );
}

function ProductSheet({ scanned, zone, onZone, onClose }: { scanned: Scanned; zone: string | null; onZone: (id: string) => void; onClose: (message?: string, oldLots?: Lot[], name?: string) => void }) {
  const today = todayIn();
  const action = useAction();
  const { data } = useRepoQuery(["zones", "catalog"], async (repo) => ({ zones: await repo.listZones(), items: await repo.listCatalogItems() }));
  const [item, setItem] = useState(scanned.item);
  const [name, setName] = useState(scanned.product?.name ?? "");
  const [category, setCategory] = useState<string>(scanned.product?.category ?? "other");
  const [pickedZone, setPickedZone] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [date, setDate] = useState<{ date_value: string | null; date_type: DateType } | null>(null);
  if (!data) return null;

  const about = item ?? { category, default_zone_id: null, shelf_life_days_default: null };
  const zoneId = pickedZone ?? zone ?? defaultZoneFor(about, data.zones)?.id ?? null;
  const when = date ?? defaultDateFor(about, today);
  // Offer the household's own names for it, so "Unico Lentils 540ml" doesn't sit beside "Lentils".
  const q = name.trim();
  const similar = item || q.length < 2 ? [] : data.items.filter((i) => i.name.toLowerCase().includes(q.toLowerCase()) || !!matchNames([{ name: q }], [i])[0]).slice(0, 5);
  const ready = !!item || !!q;

  /** The catalog item for this barcode, remembered for next time. */
  const resolve = (repo: Parameters<Parameters<typeof action.run>[0]>[0]) => {
    if (item && item.barcode) return Promise.resolve(item);
    const p = scanned.product;
    return rememberProduct(
      repo,
      scanned.barcode,
      { name: q || item!.name, brand: p?.brand ?? null, category: category as ProductInfo["category"], package_size: p?.package_size ?? null, package_unit: p?.package_unit ?? null, kcal_per_package: p?.kcal_per_package ?? null },
      item,
    );
  };

  const stock = () =>
    action
      .run(async (repo) => {
        const it = await resolve(repo);
        const r = await stockItem(repo, it, { zone_id: zoneId!, qty, ...when, source: "BARCODE" }, today);
        return { it, r };
      })
      .then((x) => {
        if (!x) return;
        onZone(zoneId!);
        const where = data.zones.find((z) => z.id === zoneId)?.name;
        onClose(`${x.it.name} × ${fmtQty(qty)} added to ${where}${x.r.row ? " and ticked off your list" : ""}.`, x.r.oldLots, x.it.name);
      });
  const use = () =>
    action.run(async (repo) => (await repo.consume(item!.id, 1, { source: "BARCODE" })).shortfall).then((short) => {
      if (short === undefined) return;
      onClose(short > 0 ? `There was no ${item!.name} in stock to use.` : `Used 1 ${item!.name}.`);
    });
  const list = () => action.run(async (repo) => addToList(repo, { name: (await resolve(repo)).name }, today)).then((r) => r && onClose(`${r.item.name} is on your list.`));

  return (
    <Sheet visible onClose={() => onClose()} title={item?.name ?? (scanned.product ? "Is this right?" : "What is this?")}>
      {scanned.note && !item ? <Body muted>{scanned.note}</Body> : null}
      {item ? (
        scanned.item ? null : (
          <Button compact variant="ghost" label="Not this item" onPress={() => setItem(null)} />
        )
      ) : (
        <>
          <Field label="Name" value={name} onChangeText={setName} maxLength={200} autoCapitalize="sentences" />
          {similar.length ? (
            <View style={{ gap: 8 }}>
              <Body small muted>
                Same as something you already have?
              </Body>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {similar.map((i) => (
                  <Button key={i.id} compact variant="secondary" label={i.name} onPress={() => { setItem(i); setDate(null); }} />
                ))}
              </View>
            </View>
          ) : null}
          <SectionTitle>What kind of item</SectionTitle>
          <Chips label="Category" value={category} onChange={(c) => { setCategory(c); setDate(null); }} options={CATEGORY_OPTIONS} />
        </>
      )}
      {data.zones.length ? (
        <>
          <SectionTitle>Where</SectionTitle>
          <ZonePicker zones={data.zones} value={zoneId} onChange={setPickedZone} />
          <SectionTitle>How many</SectionTitle>
          <Stepper label="quantity" value={qty} onChange={setQty} min={1} />
          <SectionTitle>Date</SectionTitle>
          <DateField value={when.date_value} type={when.date_type} today={today} onChange={setDate} />
        </>
      ) : (
        <Body muted>Add a zone on the Inventory tab to track where things go.</Body>
      )}
      <ErrorText message={action.error} />
      <Button label="Put away" icon="checkmark" busy={action.busy} disabled={!ready || !zoneId} onPress={() => void stock()} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        {item ? <Button compact variant="secondary" label="Use 1" disabled={action.busy} onPress={() => void use()} /> : null}
        <Button compact variant="secondary" label="Add to list" disabled={!ready || action.busy} onPress={() => void list()} />
      </View>
    </Sheet>
  );
}
