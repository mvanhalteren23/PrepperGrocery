/** Household actions for emergency supplies (SPEC 3.3.2, 3.3.3, 3.4). Tested here, not in screens. */
import type { ChecklistPatch, EmergencyProfile, GroceryItemView, GroceryReason, HouseholdRepository, Lot } from "@pantry/contracts";
import {
  addDays,
  daysBetween,
  buildChecklist,
  buildDigest,
  computeGaps,
  computeReadiness,
  driftMessage,
  dueBundle,
  essentialsScore,
  evaluateDrift,
  foodSuggestionByName,
  gapDoneNote,
  gapKeyOf,
  gapNote,
  isSilenced,
  isSnoozed,
  kitListSignature,
  lowStockItems,
  newItemDefaults,
  parseDoneNote,
  planBundles,
  planDrip,
  replacementsToAdd,
  resolvePreset,
  rotationList,
  useFirstList,
  type BuildLine,
  type ChecklistEntry,
  type FoodSuggestion,
  type RuleKey,
  type StockInput,
} from "@pantry/core";
import { addLinked, checkIn, checkInDefaults, moveStock, type CheckInOptions } from "./actions";

/** Everything the Emergency screens and the pacing engine work from, read once. */
export async function loadEmergency(repo: HouseholdRepository, today: string) {
  const [profile, rows, lots, zones, items, swaps, states, mainList, buildList] = await Promise.all([
    repo.getEmergencyProfile(),
    repo.listChecklistRows(),
    repo.listLots(),
    repo.listZones(),
    repo.listCatalogItems(),
    repo.listLotSwaps(),
    repo.listNotificationStates(),
    repo.getMainList(),
    repo.getBuildList(),
  ]);
  const [mainRows, buildRows] = await Promise.all([
    repo.listGroceryItems(mainList.id, { include_checked: true }),
    buildList ? repo.listGroceryItems(buildList.id, { include_checked: true }) : Promise.resolve<GroceryItemView[]>([]),
  ]);
  const preset = resolvePreset(profile.region_code);
  const stock: StockInput = { lots, zones, items, swaps, today };
  const readiness = computeReadiness(profile, preset, stock);
  const checklist = buildChecklist({ preset, profile, rows, stock });
  const gaps = computeGaps(readiness, checklist);
  return {
    today,
    profile,
    preset,
    lots,
    zones,
    items,
    swaps,
    states,
    stock,
    readiness,
    checklist,
    score: essentialsScore(checklist),
    gaps,
    rotation: rotationList(stock),
    mainList,
    buildList,
    mainRows,
    buildRows,
    bundles: planBundles({ profile, gaps, readiness, checklist, rows: [...mainRows, ...buildRows], today }),
  };
}
export type EmergencyState = Awaited<ReturnType<typeof loadEmergency>>;

// One plan at a time per repository, or two triggers close together would both fill the same slot.
const queues = new WeakMap<object, Promise<unknown>>();
function oneAtATime<T>(repo: object, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(repo) ?? Promise.resolve()).then(fn, fn);
  queues.set(repo, next.catch(() => undefined));
  return next;
}

/** Put lines on a list. A line that's already there grows by the amount still needed. */
async function addLines(repo: HouseholdRepository, listId: string, lines: readonly BuildLine[], reason: GroceryReason): Promise<number> {
  for (const l of lines) {
    const same = (await repo.listGroceryItems(listId)).find((r) => r.name === l.name);
    const input = {
      list_id: listId,
      name: l.name,
      target_qty: (same?.target_qty ?? 0) + l.qty,
      store_type: l.store_type,
      reasons: [reason],
      source_note: gapNote(l.gap_key),
    };
    // Checklist rows stay unlinked: two kits can share an inventory item but are separate purchases.
    const { item } = l.gap_key === "water" || l.gap_key === "food" ? await addLinked(repo, input) : await repo.addGroceryItem(input);
    if (item.source_note !== gapNote(l.gap_key)) await repo.updateGroceryItem(item.id, { source_note: gapNote(l.gap_key) });
  }
  return lines.length;
}

/**
 * Keep the shopping list in step with emergency needs: rotation replacements, then
 * whatever the household's build pace calls for. Safe to run any time.
 */
export function runEmergencyPlan(repo: HouseholdRepository, today: string): Promise<{ replacements: number; added: number }> {
  return oneAtATime(repo, async () => {
    let s = await loadEmergency(repo, today);
    const quiet = new Set(s.rotation.filter((e) => isSilenced(s.states, "rotate", e.lot_id, today)).map((e) => e.lot_id));
    const replace = replacementsToAdd(s.rotation, quiet);
    for (const r of replace) await addReplacement(repo, s.mainList.id, r);
    if (replace.length) s = await loadEmergency(repo, today);

    const drip = planDrip({ profile: s.profile, gaps: s.gaps, readiness: s.readiness, checklist: s.checklist, mainRows: s.mainRows, otherRows: s.buildRows, today });
    let added = await addLines(repo, s.mainList.id, drip, "EMERGENCY_BUILD");
    const bundle = dueBundle(s.profile, s.bundles, today);
    if (bundle) {
      added += await addLines(repo, s.mainList.id, bundle.lines, "EMERGENCY_BUILD");
      await repo.updateEmergencyProfile({ last_bundle_on: today });
    }
    return { replacements: replace.length, added };
  });
}

async function addReplacement(repo: HouseholdRepository, listId: string, r: { catalog_item_id: string; name: string; qty: number; lot_ids: string[] }) {
  const { item } = await addLinked(repo, { list_id: listId, name: r.name, catalog_item_id: r.catalog_item_id, target_qty: r.qty, reasons: ["EXPIRY_REPLACEMENT"] });
  for (const id of r.lot_ids) await repo.setLotSwap(id, item.id);
}

/** "Add replacement to list" for one stored lot, even if it was taken off the list before. */
export async function replaceLot(repo: HouseholdRepository, lotId: string): Promise<void> {
  const lot = (await repo.listLots()).find((l) => l.id === lotId);
  const item = lot && (await repo.listCatalogItems()).find((c) => c.id === lot.catalog_item_id);
  if (!lot || !item) throw new Error("That stock is no longer there.");
  await addReplacement(repo, (await repo.getMainList()).id, { catalog_item_id: item.id, name: item.name, qty: lot.qty_packages, lot_ids: [lot.id] });
}

/** Everything still missing, on one list (SPEC 3.4.0 ONE_BIG_BUY, 3.4.2 "Add all missing to list"). */
export function addAllMissing(repo: HouseholdRepository, today: string, where: "BUILD_LIST" | "MAIN_LIST"): Promise<number> {
  return oneAtATime(repo, async () => {
    const s = await loadEmergency(repo, today);
    const [all] = planBundles({
      profile: { target_completion_date: today, budget_per_bundle_cents: null, bundle_interval_days: 7, last_bundle_on: null },
      gaps: s.gaps,
      readiness: s.readiness,
      checklist: s.checklist,
      rows: [...s.mainRows, ...s.buildRows],
      today,
    });
    if (!all) return 0;
    const list = where === "BUILD_LIST" ? await repo.ensureBuildList() : s.mainList;
    return addLines(repo, list.id, all.lines, where === "BUILD_LIST" ? "EMERGENCY_BUILD" : "EMERGENCY_GAP");
  });
}

/** "Add to list" on one checklist item. */
export async function addChecklistItemToList(repo: HouseholdRepository, entry: ChecklistEntry, today: string): Promise<void> {
  const s = await loadEmergency(repo, today);
  const gap = s.gaps.find((g) => g.key === entry.key);
  if (!gap) return;
  if ([...s.mainRows, ...s.buildRows].some((r) => !r.is_checked && !isSnoozed(r, today) && gapKeyOf(r, s.checklist) === gap.key)) return;
  await addLines(repo, s.mainList.id, [{ gap_key: gap.key, priority: gap.priority, name: gap.name, qty: gap.missing, store_type: gap.store_type, est_cost_cents: gap.est_cost_cents }], "EMERGENCY_GAP");
}

/** Save setup answers or settings, then bring the list up to date. */
export async function saveEmergencyProfile(repo: HouseholdRepository, patch: Partial<EmergencyProfile>, today: string): Promise<void> {
  const next = { ...(await repo.getEmergencyProfile()), ...patch };
  if (next.adults + next.children + next.infants < 1) throw new Error("Add at least one person.");
  if (next.pet_weights_kg.some((kg) => !(kg > 0))) throw new Error("Enter each pet's weight.");
  if (!Number.isInteger(next.target_days) || next.target_days < 1 || next.target_days > 365) throw new Error("Choose between 1 and 365 days.");
  await repo.updateEmergencyProfile({ ...patch, onboarded_on: next.onboarded_on ?? today });
  await checkDrift(repo, today, { settingsChanged: true });
  await runEmergencyPlan(repo, today);
}

// ------------------------------------------------------------------ checklist

async function saveEntry(repo: HouseholdRepository, e: ChecklistEntry, patch: ChecklistPatch): Promise<void> {
  if (e.preset_item_key) await repo.savePresetItem({ ...e, preset_item_key: e.preset_item_key }, patch);
  else await repo.updateChecklistItem(e.row_id!, patch);
}

/** Tick or untick a durable item or document. Ticking starts its yearly check. */
export async function confirmEntry(repo: HouseholdRepository, e: ChecklistEntry, confirmed: boolean, today: string): Promise<void> {
  if (e.item_type === "CONSUMABLE") throw new Error("This item is tracked through inventory.");
  await saveEntry(repo, e, { is_confirmed: confirmed, next_review_date: confirmed ? addDays(today, 365) : null });
  if (confirmed) await closeListRows(repo, e, today);
}

/** The household already has it: take the matching unbought rows off the lists. */
async function closeListRows(repo: HouseholdRepository, e: ChecklistEntry, today: string) {
  const s = await loadEmergency(repo, today);
  for (const r of [...s.mainRows, ...s.buildRows]) if (!r.is_checked && r.reasons.every((x) => x === "EMERGENCY_BUILD" || x === "EMERGENCY_GAP") && gapKeyOf(r, s.checklist) === e.key) await repo.deleteGroceryItem(r.id);
}

/** Which inventory item a consumable row reads its quantity and date from. */
export async function linkEntry(repo: HouseholdRepository, e: ChecklistEntry, catalogItemId: string | null): Promise<void> {
  if (e.item_type !== "CONSUMABLE") throw new Error("Only consumable items are tracked through inventory.");
  await saveEntry(repo, e, { catalog_item_id: catalogItemId });
}

/** "We don't need this" and its undo. */
export async function setEntryNeeded(repo: HouseholdRepository, e: ChecklistEntry, needed: boolean, today: string): Promise<void> {
  await saveEntry(repo, e, { required_qty: needed ? Math.max(1, e.required_qty) : 0 });
  if (!needed) await closeListRows(repo, e, today);
}

// ------------------------------------------------------------------ putting purchases away

/** Put-away defaults, aware of emergency purchases and rotation replacements. */
export async function putAwayDefaults(repo: HouseholdRepository, row: GroceryItemView, today: string) {
  const [base, s] = await Promise.all([checkInDefaults(repo, row, today), loadEmergency(repo, today)]);
  const gapKey = gapKeyOf(row, s.checklist);
  const entry = s.checklist.find((e) => e.key === gapKey) ?? null;
  const swapped = s.swaps.filter((x) => x.list_item_id === row.id).map((x) => s.lots.find((l) => l.id === x.lot_id)).filter((l): l is Lot => !!l);
  const kitZone = s.zones.find((z) => z.tier === "EMERGENCY_KIT") ?? s.zones.find((z) => z.tier === "LONG_TERM");
  const catalog = (entry?.catalog_item_id && s.items.find((i) => i.id === entry.catalog_item_id)) || base.catalog;
  const zone = (swapped[0] && s.zones.find((z) => z.id === swapped[0]!.zone_id)) ?? (gapKey && kitZone ? kitZone : base.zone);
  return {
    ...base,
    catalog,
    zone,
    gapKey,
    entry,
    /** Owned once, not stocked: ticking the list row ticks the checklist, with nothing to put away. */
    confirmOnly: !!entry && entry.item_type !== "CONSUMABLE",
    newItem: gapKey ? newItemDefaults(row.name, gapKey, entry ?? undefined) : null,
    oldLots: swapped,
  };
}

/** Put a purchase away, updating the checklist and reporting older stock it replaces. */
export async function putAway(repo: HouseholdRepository, row: GroceryItemView, opts: CheckInOptions, today: string): Promise<{ lot: Lot; oldLots: Lot[] }> {
  const done = await stockPurchase(repo, row, opts, today);
  await runEmergencyPlan(repo, today);
  return done;
}

/** putAway without topping up the list afterwards, for doing several in a row. */
export async function stockPurchase(repo: HouseholdRepository, row: GroceryItemView, opts: CheckInOptions, today: string): Promise<{ lot: Lot; oldLots: Lot[] }> {
  const d = await putAwayDefaults(repo, row, today);
  const { category, ...size } = d.newItem ?? { category: opts.category };
  const lot = await checkIn(repo, row, { ...opts, category: opts.category ?? category, newItem: { ...size, ...opts.newItem }, catalog_item_id: d.entry?.catalog_item_id ?? opts.catalog_item_id });
  if (d.entry && !d.entry.catalog_item_id) await linkEntry(repo, d.entry, lot.catalog_item_id);
  if (d.gapKey) await repo.updateGroceryItem(row.id, { source_note: gapDoneNote(d.gapKey) });
  return { lot, oldLots: d.oldLots.filter((l) => l.id !== lot.id) };
}

/** A ticked-off durable or document: tick it on the checklist too. */
export async function confirmPurchase(repo: HouseholdRepository, row: GroceryItemView, today: string): Promise<void> {
  if (await tickPurchase(repo, row, today)) await runEmergencyPlan(repo, today);
}

/** confirmPurchase without topping up the list afterwards. False if the row isn't that kind of item. */
export async function tickPurchase(repo: HouseholdRepository, row: GroceryItemView, today: string): Promise<boolean> {
  const d = await putAwayDefaults(repo, row, today);
  if (!d.entry || !d.confirmOnly) return false;
  await confirmEntry(repo, d.entry, true, today);
  await repo.updateGroceryItem(row.id, { source_note: gapDoneNote(d.entry.key, today) });
  return true;
}

/** Unticking a list row: it's wanted again, so the gap it fills (and the checklist tick) reopens. */
export async function undoPurchase(repo: HouseholdRepository, row: GroceryItemView, today: string): Promise<void> {
  const s = await loadEmergency(repo, today);
  const key = parseDoneNote(row.source_note)?.key;
  if (!key) return;
  const entry = s.checklist.find((e) => e.key === key);
  if (entry && entry.item_type !== "CONSUMABLE") await saveEntry(repo, entry, { is_confirmed: false, next_review_date: null });
  await repo.updateGroceryItem(row.id, { source_note: gapNote(key) });
}

/** Rotation: the old stock goes to the daily pantry to be used up. */
export async function moveToDaily(repo: HouseholdRepository, lots: readonly Lot[]): Promise<string> {
  const zones = await repo.listZones();
  const daily = zones.find((z) => z.tier === "DAILY_PANTRY") ?? zones.find((z) => z.tier === "DAILY_FRIDGE");
  if (!daily) throw new Error("Add a pantry zone first.");
  for (const l of lots) await moveStock(repo, l, daily.id, l.qty_packages);
  return daily.name;
}

// ------------------------------------------------------------------ list rows

export async function snoozeListItem(repo: HouseholdRepository, id: string, days: number, today: string): Promise<void> {
  await repo.updateGroceryItem(id, { snoozed_until: addDays(today, days) });
  await runEmergencyPlan(repo, today);
}

/** Swap a suggested food for another one with about the same calories. */
export async function swapFood(repo: HouseholdRepository, row: GroceryItemView, to: FoodSuggestion): Promise<void> {
  const from = foodSuggestionByName(row.name);
  const kcal = (from?.kcal ?? to.kcal) * row.target_qty;
  const known = (await repo.listCatalogItems()).find((c) => foodSuggestionByName(c.name)?.slug === to.slug);
  await repo.updateGroceryItem(row.id, { name: to.name, target_qty: Math.max(1, Math.ceil(kcal / to.kcal)), catalog_item_id: known?.id ?? null, source_note: gapNote("food") });
}

// ------------------------------------------------------------------ reminders

export async function snoozeReminder(repo: HouseholdRepository, rule: RuleKey, lotKey: string, days: number, today: string): Promise<void> {
  await repo.setNotificationState({ rule_key: rule, lot_key: lotKey, status: "SNOOZED", snoozed_until: addDays(today, days) });
}

/** Notice water or food dropping below target. Returns the alert to show now, if any. */
export function checkDrift(repo: HouseholdRepository, today: string, opts: { settingsChanged?: boolean } = {}): Promise<{ title: string; body: string } | null> {
  return oneAtATime(repo, async () => {
    const s = await loadEmergency(repo, today);
    if (!s.profile.onboarded_on) return null;
    const r = computeReadiness(s.profile, s.preset, s.stock, { ignoreSwaps: true });
    const { alerts, updates } = evaluateDrift(r, s.states, opts);
    for (const u of updates) await repo.setNotificationState(u);
    return alerts.length ? driftMessage(alerts, r) : null;
  });
}


/**
 * The morning digests for the coming days, worked out now from local data so the phone
 * can schedule them and still deliver them if the app isn't opened (SPEC 3.3.3).
 */
export async function planDigests(
  repo: HouseholdRepository,
  args: { today: string; /** False when this morning's time has already passed. */ includeToday: boolean; days: number; /** When this phone last printed the kit list. */ printed: { signature: string; date: string } | null },
): Promise<{ date: string; title: string; body: string }[]> {
  const s = await loadEmergency(repo, args.today);
  const onList = new Set(s.mainRows.filter((r) => !r.is_checked && r.catalog_item_id).map((r) => r.catalog_item_id!));
  const lowStock = lowStockItems({ items: s.items, lots: s.lots, onList });
  const changed = !!args.printed && args.printed.signature !== kitListSignature(s);
  const out: { date: string; title: string; body: string }[] = [];
  for (let i = args.includeToday ? 0 : 1; out.length < args.days && i <= args.days; i++) {
    const date = addDays(args.today, i);
    const stock = { ...s.stock, today: date };
    const sincePrint = args.printed ? daysBetween(args.printed.date, date) : 0;
    const digest = buildDigest({
      date,
      useFirst: useFirstList({ lots: s.lots, zones: s.zones, items: s.items, today: date }),
      rotation: rotationList(stock),
      lowStock,
      readiness: s.profile.onboarded_on ? computeReadiness(s.profile, s.preset, stock, { ignoreSwaps: true }) : null,
      states: s.states,
      reprintKitList: changed && sincePrint > 0 && sincePrint % 30 === 0, // at most monthly
    });
    if (digest) out.push({ date, ...digest });
  }
  return out;
}
