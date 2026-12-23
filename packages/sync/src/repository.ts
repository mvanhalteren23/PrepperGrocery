/**
 * PantryRepository on top of the SyncEngine (SPEC 10.3, contracts/repository.ts).
 *
 * The same class serves both data layers:
 *  - real:      SyncEngine(SqliteStore, SupabaseTransport)   — Lane A, issue #7
 *  - in-memory: SyncEngine(MemoryStore, offlineTransport())  — Lane B, issue #10
 * so screens see identical merge, FIFO and quantity behaviour in both.
 */
import {
  normalizeItemName,
  type AddGroceryResult,
  type CatalogItem,
  type ChangeTopic,
  type ConsumeResult,
  type EventSource,
  type GroceryItemPatch,
  type GroceryItemView,
  type GroceryList,
  type GroceryReason,
  type Lot,
  type NewCatalogItem,
  type NewEvent,
  type NewGroceryItem,
  type NewLot,
  type NewZone,
  type PantryRepository,
  type Staple,
  type Store,
  type StoreAisle,
  type Zone,
} from "@pantry/contracts";
import { decodeHlc, planFifoTake, planGroceryAdd, unionReasons, type GroceryCandidate } from "@pantry/core";
import type { SyncEngine } from "./engine";
import type { LocalRow, SyncTransport } from "./types";

const TOPIC_OF: Record<string, ChangeTopic | undefined> = {
  storage_zones: "zones",
  catalog_items: "catalog",
  inventory_lots: "lots",
  inventory_events: "lots",
  grocery_lists: "grocery",
  grocery_list_items: "grocery",
  staples: "staples",
  stores: "stores",
  store_aisles: "stores",
};

export function topicsFor(tables: ReadonlySet<string>): Set<ChangeTopic> {
  const out = new Set<ChangeTopic>();
  for (const t of tables) {
    const topic = TOPIC_OF[t];
    if (topic) out.add(topic);
  }
  return out;
}

/** A transport for devices with no server (in-memory development): every push "fails" as offline. */
export function offlineTransport(): SyncTransport {
  return {
    async push() {
      throw new Error("offline");
    },
    async pull() {
      throw new Error("offline");
    },
  };
}

const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v));

/** Best available creation time: the server's created_at, else the time in the creating op's HLC. */
function createdAt(row: LocalRow): string {
  const server = row.values.created_at;
  if (typeof server === "string") return server;
  const hlcs = Object.values(row.fieldHlc).sort();
  return hlcs[0] ? new Date(decodeHlc(hlcs[0]).wallMs).toISOString() : new Date(0).toISOString();
}

function toZone(r: LocalRow): Zone {
  return { id: r.id, name: String(r.values.name), tier: r.values.tier as Zone["tier"], sort_order: num(r.values.sort_order) ?? 0 };
}

function toCatalog(r: LocalRow): CatalogItem {
  const v = r.values;
  return {
    id: r.id,
    name: String(v.name),
    brand: str(v.brand),
    barcode: str(v.barcode),
    category: str(v.category) ?? "other",
    package_size: num(v.package_size),
    package_unit: (v.package_unit as CatalogItem["package_unit"]) ?? "count",
    kcal_per_package: num(v.kcal_per_package),
    par_level_packages: num(v.par_level_packages),
    default_zone_id: str(v.default_zone_id),
    shelf_life_days_default: num(v.shelf_life_days_default),
  };
}

function toGroceryView(r: LocalRow): GroceryItemView {
  const v = r.values;
  return {
    id: r.id,
    list_id: String(v.list_id),
    catalog_item_id: str(v.catalog_item_id),
    name: String(v.name),
    normalized_name: normalizeItemName(String(v.name)),
    target_qty: num(v.target_qty) ?? 1,
    unit: str(v.unit),
    reasons: (Array.isArray(v.reasons) && v.reasons.length ? v.reasons : ["MANUAL"]) as GroceryReason[],
    store_type: (v.store_type as GroceryItemView["store_type"]) ?? "GROCERY",
    aisle: str(v.aisle),
    is_checked: v.is_checked === true,
    checked_by: str(v.checked_by),
    checked_at: str(v.checked_at),
    snoozed_until: str(v.snoozed_until),
    batch_id: str(v.batch_id),
    source_note: str(v.source_note),
  };
}

export class EngineRepository implements PantryRepository {
  private listeners = new Set<(topics: ReadonlySet<ChangeTopic>) => void>();

  constructor(
    private readonly engine: SyncEngine,
    private readonly newId: () => string,
  ) {}

  /** Wire this to SyncEngine's onChange option. */
  notify(tables: ReadonlySet<string>): void {
    const topics = topicsFor(tables);
    if (topics.size === 0) return;
    for (const l of this.listeners) l(topics);
  }

  subscribe(listener: (topics: ReadonlySet<ChangeTopic>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ------------------------------------------------------------------ reads

  async listZones(): Promise<Zone[]> {
    return (await this.engine.listVisible("storage_zones")).map(toZone).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  }

  async listCatalogItems(): Promise<CatalogItem[]> {
    return (await this.engine.listVisible("catalog_items")).map(toCatalog).sort((a, b) => a.name.localeCompare(b.name));
  }

  async findCatalogItemByBarcode(barcode: string): Promise<CatalogItem | null> {
    return (await this.listCatalogItems()).find((c) => c.barcode === barcode) ?? null;
  }

  async listLots(filter: { zone_id?: string; catalog_item_id?: string; include_empty?: boolean } = {}): Promise<Lot[]> {
    const rows = (await this.engine.listVisible("inventory_lots")).filter(
      (r) => (!filter.zone_id || r.values.zone_id === filter.zone_id) && (!filter.catalog_item_id || r.values.catalog_item_id === filter.catalog_item_id),
    );
    const out: Lot[] = [];
    for (const r of rows) {
      const qty = (await this.engine.lotQuantity(r.id)).qty;
      if (qty <= 0 && !filter.include_empty) continue;
      const dateValue = str(r.values.date_value);
      out.push({
        id: r.id,
        catalog_item_id: String(r.values.catalog_item_id),
        zone_id: String(r.values.zone_id),
        date_value: dateValue ? dateValue.slice(0, 10) : null,
        date_type: (r.values.date_type as Lot["date_type"]) ?? "NONE",
        opened_at: str(r.values.opened_at),
        qty_packages: qty,
        created_at: createdAt(r),
      });
    }
    return out;
  }

  async getMainList(): Promise<GroceryList> {
    const lists = await this.engine.listVisible("grocery_lists");
    const main = lists.find((l) => l.values.kind === "MAIN");
    if (!main) throw new Error("The household's main grocery list hasn't synced to this device yet.");
    return { id: main.id, name: String(main.values.name), kind: "MAIN" };
  }

  async listGroceryItems(list_id: string, opts: { include_checked?: boolean } = {}): Promise<GroceryItemView[]> {
    return (await this.engine.listVisible("grocery_list_items"))
      .filter((r) => r.values.list_id === list_id && (opts.include_checked || r.values.is_checked !== true))
      .map(toGroceryView);
  }

  async listStaples(): Promise<Staple[]> {
    return (await this.engine.listVisible("staples")).map((r) => ({
      id: r.id,
      catalog_item_id: String(r.values.catalog_item_id),
      interval_days: num(r.values.interval_days),
      last_added_at: str(r.values.last_added_at),
      add_when_below_par: r.values.add_when_below_par !== false,
    }));
  }

  async listStores(): Promise<Store[]> {
    return (await this.engine.listVisible("stores")).map((r) => ({ id: r.id, name: String(r.values.name), store_type: (r.values.store_type as Store["store_type"]) ?? "GROCERY" }));
  }

  async listStoreAisles(store_id: string): Promise<StoreAisle[]> {
    return (await this.engine.listVisible("store_aisles"))
      .filter((r) => r.values.store_id === store_id)
      .map((r) => ({ id: r.id, store_id, aisle: String(r.values.aisle), sort_order: num(r.values.sort_order) ?? 0 }))
      .sort((a, b) => a.sort_order - b.sort_order);
  }

  // ------------------------------------------------------------------ zones & catalog

  async createZone(input: NewZone): Promise<Zone> {
    const id = this.newId();
    const values = { name: input.name, tier: input.tier, sort_order: input.sort_order ?? 0 };
    await this.engine.create("storage_zones", id, values);
    return { id, ...values };
  }

  async updateZone(id: string, patch: Partial<Omit<Zone, "id">>): Promise<void> {
    await this.patchFields("storage_zones", id, patch);
  }

  async deleteZone(id: string): Promise<void> {
    await this.engine.remove("storage_zones", id);
  }

  async createCatalogItem(input: NewCatalogItem): Promise<CatalogItem> {
    const id = this.newId();
    const values: Record<string, unknown> = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    await this.engine.create("catalog_items", id, values);
    return toCatalog({ id, values, fieldHlc: {}, deletedHlc: null });
  }

  async updateCatalogItem(id: string, patch: Partial<Omit<CatalogItem, "id">>): Promise<void> {
    await this.patchFields("catalog_items", id, patch);
  }

  // ------------------------------------------------------------------ inventory

  async createLot(input: NewLot): Promise<Lot> {
    if ((input.date_type === "NONE") !== (input.date_value === null)) {
      throw new Error("date_value must be set exactly when date_type is not NONE");
    }
    const id = this.newId();
    await this.engine.create("inventory_lots", id, {
      catalog_item_id: input.catalog_item_id,
      zone_id: input.zone_id,
      date_value: input.date_value,
      date_type: input.date_type,
    });
    if (input.initial_qty && input.initial_qty > 0) {
      await this.engine.recordEvent({ event_type: "ADD", lot_id: id, delta_qty: input.initial_qty, source: input.source ?? "MANUAL" });
    }
    const [lot] = await this.listLots({ include_empty: true }).then((l) => l.filter((x) => x.id === id));
    return lot!;
  }

  async updateLot(id: string, patch: Partial<Pick<Lot, "zone_id" | "date_value" | "date_type" | "opened_at">>): Promise<void> {
    await this.patchFields("inventory_lots", id, patch);
  }

  async recordEvent(event: NewEvent): Promise<void> {
    const source: EventSource = event.source ?? "MANUAL";
    switch (event.event_type) {
      case "SET":
        await this.engine.recordEvent({ event_type: "SET", lot_id: event.lot_id, set_qty: event.set_qty, source, snapshot_id: event.snapshot_id ?? null });
        return;
      case "TRANSFER":
        await this.engine.recordEvent({ event_type: "TRANSFER", lot_id: event.lot_id, to_lot_id: event.to_lot_id, delta_qty: event.delta_qty, source });
        return;
      default:
        await this.engine.recordEvent({ event_type: event.event_type, lot_id: event.lot_id, delta_qty: event.delta_qty, source, snapshot_id: event.snapshot_id ?? null } as Parameters<SyncEngine["recordEvent"]>[0]);
    }
  }

  async consume(catalog_item_id: string, qty: number, opts: { zone_id?: string; source?: EventSource } = {}): Promise<ConsumeResult> {
    const lots = await this.listLots({ catalog_item_id, ...(opts.zone_id ? { zone_id: opts.zone_id } : {}) });
    const plan = planFifoTake(
      lots.map((l) => ({ id: l.id, qty: l.qty_packages, date_value: l.date_value, created_at: l.created_at })),
      qty,
    );
    for (const take of plan.takes) {
      await this.engine.recordEvent({ event_type: "CONSUME", lot_id: take.lot_id, delta_qty: -take.qty, source: opts.source ?? "MANUAL" });
    }
    return plan;
  }

  // ------------------------------------------------------------------ grocery

  async addGroceryItem(input: NewGroceryItem): Promise<AddGroceryResult> {
    const id = this.newId();
    // Same stable order the merge uses, so every device stores identical arrays.
    const reasons = unionReasons([], input.reasons?.length ? input.reasons : ["MANUAL"]);
    const target_qty = input.target_qty ?? 1;
    const existing = (await this.engine.listVisible("grocery_list_items")).map(
      (r): GroceryCandidate => ({
        id: r.id,
        list_id: String(r.values.list_id),
        catalog_item_id: str(r.values.catalog_item_id),
        name: String(r.values.name),
        target_qty: num(r.values.target_qty) ?? 1,
        reasons: (r.values.reasons as GroceryReason[]) ?? ["MANUAL"],
        is_checked: r.values.is_checked === true,
        deleted: false,
        created_hlc: Object.values(r.fieldHlc).sort()[0] ?? "",
      }),
    );
    const incoming: GroceryCandidate = {
      id,
      list_id: input.list_id,
      catalog_item_id: input.catalog_item_id ?? null,
      name: input.name,
      target_qty,
      reasons,
      is_checked: false,
      deleted: false,
      // Newer than anything already on this device, so an existing duplicate is kept.
      created_hlc: "\uffff",
    };
    const plan = planGroceryAdd(existing, incoming);
    if (plan.kind === "merge" && plan.keeper_id !== id) {
      // The item is already on the list: raise its quantity and add the new reason instead of a duplicate.
      const keeper = existing.find((e) => e.id === plan.keeper_id)!;
      if (plan.target_qty !== keeper.target_qty) await this.engine.patch("grocery_list_items", keeper.id, "target_qty", plan.target_qty);
      if (plan.reasons.join() !== [...keeper.reasons].join()) await this.engine.patch("grocery_list_items", keeper.id, "reasons", plan.reasons);
      const row = await this.engine.getRow("grocery_list_items", keeper.id);
      return { item: toGroceryView(row!), merged: true };
    }
    const values: Record<string, unknown> = {
      list_id: input.list_id,
      name: input.name,
      target_qty,
      reasons,
      store_type: input.store_type ?? "GROCERY",
    };
    for (const k of ["catalog_item_id", "unit", "aisle", "source_note", "batch_id"] as const) if (input[k] != null) values[k] = input[k];
    await this.engine.create("grocery_list_items", id, values);
    return { item: toGroceryView((await this.engine.getRow("grocery_list_items", id))!), merged: false };
  }

  async updateGroceryItem(id: string, patch: GroceryItemPatch): Promise<void> {
    await this.patchFields("grocery_list_items", id, patch);
  }

  async deleteGroceryItem(id: string): Promise<void> {
    await this.engine.remove("grocery_list_items", id);
  }

  // ------------------------------------------------------------------ staples & stores

  async createStaple(input: Omit<Staple, "id" | "last_added_at">): Promise<Staple> {
    const id = this.newId();
    await this.engine.create("staples", id, { ...input });
    return { id, ...input, last_added_at: null };
  }

  async updateStaple(id: string, patch: Partial<Omit<Staple, "id">>): Promise<void> {
    await this.patchFields("staples", id, patch);
  }

  async deleteStaple(id: string): Promise<void> {
    await this.engine.remove("staples", id);
  }

  async createStore(input: Omit<Store, "id">): Promise<Store> {
    const id = this.newId();
    await this.engine.create("stores", id, { ...input });
    return { id, ...input };
  }

  /** Make the store's aisle order exactly `aisles` (adds, removes and reorders). */
  async setStoreAisles(store_id: string, aisles: string[]): Promise<void> {
    const current = await this.listStoreAisles(store_id);
    const byName = new Map(current.map((a) => [a.aisle, a]));
    for (const a of current) if (!aisles.includes(a.aisle)) await this.engine.remove("store_aisles", a.id);
    for (const [i, name] of aisles.entries()) {
      const found = byName.get(name);
      if (!found) await this.engine.create("store_aisles", this.newId(), { store_id, aisle: name, sort_order: i });
      else if (found.sort_order !== i) await this.engine.patch("store_aisles", found.id, "sort_order", i);
    }
  }

  // ------------------------------------------------------------------ helpers

  private async patchFields(table: Parameters<SyncEngine["patch"]>[0], id: string, patch: Record<string, unknown>): Promise<void> {
    const row = await this.engine.getRow(table, id);
    if (!row) throw new Error(`${table} ${id} not found`);
    for (const [field, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (JSON.stringify(row.values[field] ?? null) === JSON.stringify(value)) continue; // no-op edits don't sync
      await this.engine.patch(table, id, field, value);
    }
  }
}
