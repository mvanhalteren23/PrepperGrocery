/**
 * Grocery list layout — SPEC 3.0: grouped by store type, then by the household's
 * aisle order for the chosen store. Aisles the store doesn't know come after the
 * known ones (alphabetically); items with no aisle go last.
 */
import type { StoreType } from "@pantry/contracts";

export const STORE_TYPE_ORDER: readonly StoreType[] = ["GROCERY", "PHARMACY", "HARDWARE", "OTHER"];

export const STORE_TYPE_LABEL: Record<StoreType, string> = {
  GROCERY: "Grocery",
  PHARMACY: "Pharmacy",
  HARDWARE: "Hardware",
  OTHER: "Other",
};

export interface GroupableItem {
  id: string;
  name: string;
  store_type: StoreType;
  aisle: string | null;
}

export interface AisleGroup<T> {
  aisle: string | null;
  items: T[];
}

export interface StoreGroup<T> {
  store_type: StoreType;
  aisles: AisleGroup<T>[];
}

const norm = (s: string) => s.trim().toLowerCase();

export function groupGroceryItems<T extends GroupableItem>(items: readonly T[], aisleOrder: readonly string[] = []): StoreGroup<T>[] {
  const position = new Map(aisleOrder.map((a, i) => [norm(a), i]));
  const groups: StoreGroup<T>[] = [];
  for (const store_type of STORE_TYPE_ORDER) {
    const inStore = items.filter((i) => i.store_type === store_type);
    if (inStore.length === 0) continue;
    const byAisle = new Map<string, { aisle: string | null; items: T[] }>();
    for (const item of inStore) {
      const label = item.aisle?.trim() || null;
      const key = label ? norm(label) : "";
      if (!byAisle.has(key)) byAisle.set(key, { aisle: label, items: [] });
      byAisle.get(key)!.items.push(item);
    }
    const aisles = [...byAisle.entries()]
      .sort(([ka], [kb]) => {
        if (ka === "" || kb === "") return ka === "" ? (kb === "" ? 0 : 1) : -1;
        const pa = position.get(ka);
        const pb = position.get(kb);
        if (pa !== undefined && pb !== undefined) return pa - pb;
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
        return ka.localeCompare(kb);
      })
      .map(([, g]) => ({ aisle: g.aisle, items: g.items.sort((a, b) => a.name.localeCompare(b.name)) }));
    groups.push({ store_type, aisles });
  }
  return groups;
}
