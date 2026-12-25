/** Sharing the grocery list and exporting the inventory — SPEC 3.5. */
import type { CatalogItem, GroceryItemView, Lot, Zone } from "@pantry/contracts";
import { STORE_TYPE_LABEL, groupGroceryItems } from "./groceryView";
import { effectiveDate } from "./shelfLife";

export type ListFormat = "TEXT" | "MARKDOWN" | "CSV";
type ListItem = Pick<GroceryItemView, "id" | "name" | "target_qty" | "unit" | "store_type" | "aisle">;

/** Spreadsheets run cells that start with these, and names can come from scans or an assistant. */
const cell = (v: string | number | null | undefined): string => {
  let s = v == null ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// The byte-order mark makes Excel read accents correctly.
const csv = (rows: (string | number | null | undefined)[][]) => "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

/** What's still to buy, in the order the app shows it. */
export function exportGroceryList(items: readonly ListItem[], opts: { title: string; format: ListFormat; aisles?: readonly string[] }): string {
  const groups = groupGroceryItems(items, opts.aisles);
  const rows = groups.map((g) => ({ store: STORE_TYPE_LABEL[g.store_type], items: g.aisles.flatMap((a) => a.items) }));
  if (opts.format === "CSV") return csv([["Item", "Quantity", "Unit", "Store", "Aisle"], ...rows.flatMap((g) => g.items.map((i) => [i.name, i.target_qty, i.unit, g.store, i.aisle]))]);
  const md = opts.format === "MARKDOWN";
  const line = (i: ListItem) => {
    const name = i.name.replace(/\s+/g, " ");
    const amount = i.target_qty !== 1 || i.unit ? ` × ${i.target_qty}${i.unit ? ` ${i.unit}` : ""}` : "";
    return `${md ? "- [ ] " : "• "}${md ? name.replace(/([\\`*_[\]<>#])/g, "\\$1") : name}${amount}`;
  };
  // Store headings only help when there's more than one.
  const body = rows.map((g) => [...(rows.length > 1 ? [md ? `## ${g.store}\n` : `${g.store}:`] : []), ...g.items.map(line)].join("\n"));
  return [md ? `# ${opts.title}` : opts.title, ...body].join("\n\n") + "\n";
}

/** Everything in stock, one row per lot. */
export function exportInventory(stock: { lots: readonly Lot[]; zones: readonly Pick<Zone, "id" | "name">[]; items: readonly CatalogItem[] }): string {
  const zones = new Map(stock.zones.map((z) => [z.id, z.name]));
  const items = new Map(stock.items.map((i) => [i.id, i]));
  const rows = stock.lots.flatMap((l) => {
    const item = items.get(l.catalog_item_id);
    if (!item || !(l.qty_packages > 0)) return [];
    const size = item.package_size && item.package_unit !== "count" ? `${item.package_size} ${item.package_unit}` : "";
    return [[zones.get(l.zone_id) ?? "", item.name, item.brand, item.category.replace(/_/g, " "), l.qty_packages, size, effectiveDate(l, item)?.date ?? "", l.date_value ? (l.date_type === "EXPIRY" ? "Expiry" : "Best before") : effectiveDate(l, item) ? "Estimated" : "", item.barcode ? `${item.barcode}` : ""]];
  });
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])));
  return csv([["Zone", "Item", "Brand", "Category", "Packages", "Package size", "Date", "Date type", "Barcode"], ...rows]);
}
