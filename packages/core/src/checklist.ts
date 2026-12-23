/**
 * The emergency checklist — SPEC 3.4.3.
 *
 * Items come from the region's presets plus a few that depend on the household
 * (infants, pets) and any the household added. Stored rows only hold what people
 * decided. Consumables have no count of their own: they read quantity and date from
 * the linked inventory item in EMERGENCY_KIT zones.
 */
import type { CatalogItem, ChecklistCategory, ChecklistItemType, ChecklistRow, EmergencyProfile, KitType, PresetChecklistItem, StoreType } from "@pantry/contracts";
import type { ResolvedPreset } from "./presets";
import { isUsable, type StockInput } from "./readiness";
import { effectiveDate } from "./shelfLife";

export const KIT_ORDER: readonly KitType[] = ["HOME", "GRAB_AND_GO", "VEHICLE", "WORKPLACE"];
export const KIT_LABEL: Record<KitType, string> = { HOME: "Home kit", GRAB_AND_GO: "Grab-and-go bag", VEHICLE: "Vehicle", WORKPLACE: "Workplace" };

export interface ChecklistEntry {
  /** Stable key: "HOME:whistle", or "custom:<row id>" for an item the household added. */
  key: string;
  row_id: string | null;
  preset_item_key: string | null;
  kit_type: KitType;
  category: ChecklistCategory;
  item_type: ChecklistItemType;
  store_type: StoreType;
  label: string;
  required_qty: number;
  /** False when the household decided it doesn't need this. */
  needed: boolean;
  satisfied: boolean;
  /** Consumables: usable packages set aside for this row. Null for durables and documents. */
  have_qty: number | null;
  catalog_item_id: string | null;
  linked_name: string | null;
  /** Consumables: earliest date among the usable stock. */
  earliest_date: string | null;
  next_review_date: string | null;
  /** A confirmed durable or document whose yearly check is due. */
  review_due: boolean;
}

/** Guidance items that only apply to some households. */
export function householdExtras(p: Pick<EmergencyProfile, "infants" | "pet_weights_kg">): PresetChecklistItem[] {
  const base = { kit_type: "HOME", item_type: "CONSUMABLE", store_type: "GROCERY", required_qty: 1, per_person: false } as const;
  return [
    ...(p.infants > 0 ? [{ ...base, preset_item_key: "infant_supplies", label: "Infant formula, bottles and diapers", category: "FOOD" } as const] : []),
    ...(p.pet_weights_kg.length > 0 ? [{ ...base, preset_item_key: "pet_supplies", label: "Pet food, leash and carrier", category: "PET" } as const] : []),
  ];
}

export function buildChecklist(args: { preset: Pick<ResolvedPreset, "checklist">; profile: EmergencyProfile; rows: readonly ChecklistRow[]; stock: StockInput }): ChecklistEntry[] {
  const { preset, profile, rows, stock } = args;
  const people = profile.adults + profile.children + profile.infants;
  const items = new Map<string, CatalogItem>(stock.items.map((i) => [i.id, i]));
  const kitZones = new Set(stock.zones.filter((z) => z.tier === "EMERGENCY_KIT").map((z) => z.id));

  // Usable stock in emergency zones, per catalog item.
  const available = new Map<string, { qty: number; date: string | null }>();
  for (const lot of stock.lots) {
    const item = items.get(lot.catalog_item_id);
    if (!item || !(lot.qty_packages > 0) || !kitZones.has(lot.zone_id) || !isUsable(lot, item, stock.today)) continue;
    const cur = available.get(item.id) ?? { qty: 0, date: null };
    const date = effectiveDate(lot, item)?.date ?? null;
    available.set(item.id, { qty: cur.qty + lot.qty_packages, date: date && (!cur.date || date < cur.date) ? date : cur.date });
  }

  const rowOf = new Map(rows.filter((r) => r.preset_item_key).map((r) => [`${r.kit_type}:${r.preset_item_key}`, r]));
  const entries: ChecklistEntry[] = [];
  const add = (key: string, def: Pick<ChecklistEntry, "preset_item_key" | "kit_type" | "category" | "item_type" | "store_type" | "label"> & { required: number }, row: ChecklistRow | undefined) => {
    const needed = !row || row.required_qty > 0;
    entries.push({
      key,
      row_id: row?.id ?? null,
      preset_item_key: def.preset_item_key,
      kit_type: def.kit_type,
      category: def.category,
      item_type: def.item_type,
      store_type: def.store_type,
      label: def.label,
      required_qty: def.required,
      needed,
      satisfied: def.item_type !== "CONSUMABLE" && !!row?.is_confirmed,
      have_qty: def.item_type === "CONSUMABLE" ? 0 : null,
      catalog_item_id: row?.catalog_item_id ?? null,
      linked_name: row?.catalog_item_id ? (items.get(row.catalog_item_id)?.name ?? null) : null,
      earliest_date: null,
      next_review_date: row?.next_review_date ?? null,
      review_due: def.item_type !== "CONSUMABLE" && !!row?.is_confirmed && !!row.next_review_date && row.next_review_date <= stock.today,
    });
  };
  for (const i of [...preset.checklist, ...householdExtras(profile)]) {
    const key = `${i.kit_type}:${i.preset_item_key}`;
    add(key, { ...i, required: i.required_qty * (i.per_person ? Math.max(1, people) : 1) }, rowOf.get(key));
  }
  for (const r of rows) if (!r.preset_item_key) add(`custom:${r.id}`, { ...r, preset_item_key: null, required: r.required_qty || 1 }, r);

  // One pack of batteries can't satisfy two kits: hand stock out in kit order.
  entries.sort((a, b) => KIT_ORDER.indexOf(a.kit_type) - KIT_ORDER.indexOf(b.kit_type));
  for (const e of entries) {
    if (e.item_type !== "CONSUMABLE" || !e.catalog_item_id || !e.needed) continue;
    const pool = available.get(e.catalog_item_id);
    if (!pool) continue;
    e.have_qty = Math.min(pool.qty, e.required_qty);
    pool.qty -= e.have_qty;
    e.earliest_date = e.have_qty > 0 ? pool.date : null;
    e.satisfied = e.have_qty >= e.required_qty;
  }
  return entries;
}

export interface EssentialsScore {
  satisfied: number;
  required: number;
  /** Rounded down, so 100 means everything. */
  percent: number;
}

export function essentialsScore(entries: readonly ChecklistEntry[]): EssentialsScore {
  const needed = entries.filter((e) => e.needed);
  const satisfied = needed.filter((e) => e.satisfied).length;
  return { satisfied, required: needed.length, percent: needed.length ? Math.floor((satisfied / needed.length) * 100) : 100 };
}
