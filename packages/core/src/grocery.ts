/**
 * Grocery list duplicate merging — SPEC 2.4.
 *
 * "Two people add the same item offline": unchecked items with the same
 * catalog_item_id (or the same normalized name when there is no catalog item) on
 * the same list are merged. The earliest row is kept, target_qty becomes the
 * larger value, reason badges are unioned, and the other row is tombstoned with
 * merged_into_id.
 *
 * The merge is decided when a new row arrives (on the server in sync_push, and
 * locally when a person adds an item they can already see), then persisted, so
 * checking the kept row later doesn't make the duplicate reappear.
 */
import { normalizeItemName, type GroceryReason } from "@pantry/contracts";
import { compareHlc } from "./hlc";

export interface GroceryCandidate {
  id: string;
  list_id: string;
  catalog_item_id: string | null;
  name: string;
  target_qty: number;
  reasons: readonly GroceryReason[];
  is_checked: boolean;
  deleted: boolean;
  /** HLC of the op that created the row. */
  created_hlc: string;
}

export type GroceryAddPlan =
  | { kind: "insert" }
  | {
      kind: "merge";
      /** The earliest row among the duplicates (may be the incoming row). */
      keeper_id: string;
      /** Rows to tombstone with merged_into_id = keeper_id (may include the incoming row). */
      merged_ids: string[];
      target_qty: number;
      reasons: GroceryReason[];
    };

export function duplicateKey(item: Pick<GroceryCandidate, "list_id" | "catalog_item_id" | "name">): string {
  return item.catalog_item_id
    ? `${item.list_id}|cat:${item.catalog_item_id}`
    : `${item.list_id}|name:${normalizeItemName(item.name)}`;
}

const REASON_ORDER: readonly GroceryReason[] = [
  "LOW_STOCK",
  "STAPLE",
  "EXPIRY_REPLACEMENT",
  "EMERGENCY_BUILD",
  "EMERGENCY_GAP",
  "RECIPE",
  "MANUAL",
  "API",
];

/** Union of reasons in a stable order, so every device stores the same array. */
export function unionReasons(a: readonly GroceryReason[], b: readonly GroceryReason[]): GroceryReason[] {
  const set = new Set([...a, ...b]);
  return REASON_ORDER.filter((r) => set.has(r));
}

/** Earlier creation wins; ties broken by id so the choice is deterministic. */
function isEarlier(a: GroceryCandidate, b: GroceryCandidate): boolean {
  const c = compareHlc(a.created_hlc, b.created_hlc);
  return c < 0 || (c === 0 && a.id < b.id);
}

/**
 * Decide what to do with `incoming` given the rows already on the list.
 * The earliest of the duplicates is kept whatever order they arrive in, so every
 * device and the server end with the same keeper. The caller tombstones each of
 * `merged_ids` with merged_into_id = keeper_id and writes target_qty / reasons
 * onto the keeper.
 */
export function planGroceryAdd(existing: readonly GroceryCandidate[], incoming: GroceryCandidate): GroceryAddPlan {
  if (incoming.is_checked || incoming.deleted) return { kind: "insert" };
  const key = duplicateKey(incoming);
  const group = existing.filter(
    (row) => row.id !== incoming.id && !row.deleted && !row.is_checked && duplicateKey(row) === key,
  );
  if (group.length === 0) return { kind: "insert" };
  group.push(incoming);

  let keeper = group[0]!;
  for (const row of group) if (isEarlier(row, keeper)) keeper = row;

  return {
    kind: "merge",
    keeper_id: keeper.id,
    merged_ids: group.filter((r) => r.id !== keeper.id).map((r) => r.id).sort(),
    target_qty: Math.max(...group.map((r) => r.target_qty)),
    reasons: group.reduce<GroceryReason[]>((acc, r) => unionReasons(acc, r.reasons), []),
  };
}

/**
 * Apply a sequence of adds to a list the way the server does, returning the rows.
 * Used by tests and by the in-memory repository so both layers merge identically.
 */
export function applyGroceryAdds(start: readonly GroceryCandidate[], adds: readonly GroceryCandidate[]) {
  const rows = new Map(start.map((r) => [r.id, { ...r, merged_into_id: null as string | null }]));
  for (const add of adds) {
    if (rows.has(add.id)) continue; // idempotent replay
    const plan = planGroceryAdd([...rows.values()], add);
    rows.set(add.id, { ...add, merged_into_id: null });
    if (plan.kind === "merge") {
      const keeper = rows.get(plan.keeper_id)!;
      rows.set(plan.keeper_id, { ...keeper, target_qty: plan.target_qty, reasons: plan.reasons });
      for (const id of plan.merged_ids) {
        const r = rows.get(id)!;
        rows.set(id, { ...r, deleted: true, merged_into_id: plan.keeper_id });
      }
      // Rows merged earlier into a row that has just been merged now point straight at
      // the new keeper, so merge chains never form and arrival order doesn't matter.
      const merged = new Set(plan.merged_ids);
      for (const [id, r] of rows) {
        if (r.merged_into_id && merged.has(r.merged_into_id)) rows.set(id, { ...r, merged_into_id: plan.keeper_id });
      }
    }
  }
  return [...rows.values()];
}
