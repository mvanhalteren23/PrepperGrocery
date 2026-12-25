/**
 * The data layer the app's screens talk to — SPEC 10.3.
 *
 * Lane B builds screens against an in-memory implementation; Lane A's real one
 * (local SQLite + outbox + sync) implements the same interface, and the swap
 * happens at the end of Phase 1.
 *
 * Rules every implementation must follow:
 * - Quantities change only through events (recordEvent / consume). There is no way
 *   to set a lot's quantity directly (CLAUDE.md hard rule 1).
 * - Every write is applied locally at once and stamped with the device's HLC.
 * - Grocery adds merge duplicates per SPEC 2.4 (packages/core planGroceryAdd).
 * - Consuming by item splits across lots FIFO per SPEC 2.5 (packages/core planFifoTake).
 * - Reads never include soft-deleted or merged rows.
 */
import type { CatalogItem, GroceryList, Lot, Staple, Store, StoreAisle, Zone } from "./entities";
import type { DateType, EventSource, GroceryReason, StoreType, ZoneTier } from "./enums";
import type { GroceryListItem } from "./grocery";

/** Grocery item as screens see it (no sync bookkeeping). */
export type GroceryItemView = Omit<GroceryListItem, "household_id" | "hlc" | "deleted_at" | "merged_into_id">;

export interface NewZone {
  name: string;
  tier: ZoneTier;
  sort_order?: number;
}

export type NewCatalogItem = Pick<CatalogItem, "name"> & Partial<Omit<CatalogItem, "id" | "name">>;

export interface NewLot {
  catalog_item_id: string;
  zone_id: string;
  date_value: string | null;
  date_type: DateType;
  /** Packages to add with an ADD event in the same write (optional). */
  initial_qty?: number;
  source?: EventSource;
}

/** Events the app can record. Ids, actor, HLC and household are filled in by the repository. */
export type NewEvent =
  | { event_type: "ADD" | "CONSUME" | "ADJUST" | "EXPIRE"; lot_id: string; delta_qty: number; source?: EventSource; snapshot_id?: string }
  | { event_type: "SET"; lot_id: string; set_qty: number; source?: EventSource; snapshot_id?: string }
  | { event_type: "TRANSFER"; lot_id: string; to_lot_id: string; delta_qty: number; source?: EventSource };

export interface NewGroceryItem {
  list_id: string;
  name: string;
  catalog_item_id?: string | null;
  target_qty?: number;
  unit?: string | null;
  reasons?: GroceryReason[];
  store_type?: StoreType;
  aisle?: string | null;
  source_note?: string | null;
  batch_id?: string | null;
}

export type GroceryItemPatch = Partial<
  Pick<GroceryItemView, "name" | "target_qty" | "unit" | "is_checked" | "store_type" | "aisle" | "snoozed_until" | "catalog_item_id" | "source_note" | "reasons">
>;

export interface AddGroceryResult {
  /** The row now on the list: the new row, or the existing row it merged into. */
  item: GroceryItemView;
  merged: boolean;
}

export interface ConsumeResult {
  /** One CONSUME event per lot touched, earliest date first. */
  takes: { lot_id: string; qty: number }[];
  /** Amount that could not be taken because stock ran out. */
  shortfall: number;
}

/** Which kind of data changed, so screens can refresh only what they show. */
export type ChangeTopic = "zones" | "catalog" | "lots" | "grocery" | "staples" | "stores" | "emergency" | "notifications";

export interface PantryRepository {
  // ----- reads
  listZones(): Promise<Zone[]>;
  listCatalogItems(): Promise<CatalogItem[]>;
  findCatalogItemByBarcode(barcode: string): Promise<CatalogItem | null>;
  listLots(filter?: { zone_id?: string; catalog_item_id?: string; include_empty?: boolean }): Promise<Lot[]>;
  getMainList(): Promise<GroceryList>;
  listGroceryItems(list_id: string, opts?: { include_checked?: boolean }): Promise<GroceryItemView[]>;
  listStaples(): Promise<Staple[]>;
  listStores(): Promise<Store[]>;
  listStoreAisles(store_id: string): Promise<StoreAisle[]>;

  // ----- zones & catalog (per-field last-write-wins edits)
  createZone(input: NewZone): Promise<Zone>;
  updateZone(id: string, patch: Partial<Omit<Zone, "id">>): Promise<void>;
  deleteZone(id: string): Promise<void>;
  createCatalogItem(input: NewCatalogItem): Promise<CatalogItem>;
  updateCatalogItem(id: string, patch: Partial<Omit<CatalogItem, "id">>): Promise<void>;

  // ----- inventory (quantities only through events)
  createLot(input: NewLot): Promise<Lot>;
  updateLot(id: string, patch: Partial<Pick<Lot, "zone_id" | "date_value" | "date_type" | "opened_at">>): Promise<void>;
  recordEvent(event: NewEvent): Promise<void>;
  /** Consume `qty` packages of an item, FIFO across its lots (optionally only in one zone). */
  consume(catalog_item_id: string, qty: number, opts?: { zone_id?: string; source?: EventSource }): Promise<ConsumeResult>;

  // ----- grocery
  addGroceryItem(input: NewGroceryItem): Promise<AddGroceryResult>;
  updateGroceryItem(id: string, patch: GroceryItemPatch): Promise<void>;
  deleteGroceryItem(id: string): Promise<void>;

  // ----- staples & stores
  createStaple(input: Omit<Staple, "id" | "last_added_at">): Promise<Staple>;
  updateStaple(id: string, patch: Partial<Omit<Staple, "id">>): Promise<void>;
  deleteStaple(id: string): Promise<void>;
  createStore(input: Omit<Store, "id">): Promise<Store>;
  setStoreAisles(store_id: string, aisles: string[]): Promise<void>;

  // ----- change notifications (local writes and synced changes alike)
  subscribe(listener: (topics: ReadonlySet<ChangeTopic>) => void): () => void;
}
