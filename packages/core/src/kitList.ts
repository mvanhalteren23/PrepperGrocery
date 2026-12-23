/** The printable kit list — SPEC 3.4.4. Plain HTML, so it can be printed or saved as a PDF offline. */
import type { CatalogItem, Lot, Zone } from "@pantry/contracts";
import { KIT_LABEL, KIT_ORDER, type ChecklistEntry } from "./checklist";
import { STORAGE_TIERS, readinessHeadline, type Readiness } from "./readiness";
import { effectiveDate } from "./shelfLife";

export interface KitListInput {
  household: string;
  today: string;
  readiness: Readiness;
  checklist: readonly ChecklistEntry[];
  lots: readonly Lot[];
  zones: readonly Zone[];
  items: readonly CatalogItem[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const qty = (n: number) => String(Math.round(n * 100) / 100);

function stored(input: Pick<KitListInput, "lots" | "zones" | "items">) {
  const items = new Map(input.items.map((i) => [i.id, i]));
  return input.zones
    .filter((z) => STORAGE_TIERS.has(z.tier))
    .map((zone) => ({
      zone,
      rows: input.lots
        .filter((l) => l.zone_id === zone.id && l.qty_packages > 0 && items.has(l.catalog_item_id))
        .map((l) => ({ name: items.get(l.catalog_item_id)!.name, qty: l.qty_packages, eff: effectiveDate(l, items.get(l.catalog_item_id)!) }))
        .sort((a, b) => a.name.localeCompare(b.name) || (a.eff?.date ?? "9").localeCompare(b.eff?.date ?? "9")),
    }))
    .filter((z) => z.rows.length > 0);
}

/** Changes whenever the printed list would, so the app can say when to print again. */
export function kitListSignature(input: Pick<KitListInput, "lots" | "zones" | "items" | "checklist">): string {
  const text = JSON.stringify([
    stored(input).map((z) => [z.zone.name, z.rows.map((r) => [r.name, r.qty, r.eff?.date ?? ""])]),
    input.checklist.filter((e) => e.needed).map((e) => [e.key, e.satisfied]),
  ]);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length}-${h.toString(36)}`;
}

const PLAN_FIELDS = [
  "Meeting place near home",
  "Meeting place outside the neighbourhood",
  "Out-of-area contact (name and phone)",
  "Emergency contacts (names and phones)",
  "School or daycare (phone, who can pick up)",
  "Family doctor and pharmacy",
  "Medical needs, medications and allergies",
  "Insurance company and phone",
  "Where the gas, water and power shut-offs are",
  "Pet plan",
];

export function kitListHtml(input: KitListInput): string {
  const { readiness: r, checklist } = input;
  const kits = KIT_ORDER.map((kit) => ({ kit, rows: checklist.filter((e) => e.kit_type === kit && e.needed) })).filter((k) => k.rows.length);
  const zones = stored(input);
  const checkRow = (e: ChecklistEntry) => {
    const detail = e.item_type === "CONSUMABLE" ? `${qty(e.have_qty ?? 0)} of ${qty(e.required_qty)}${e.linked_name ? ` · ${esc(e.linked_name)}` : ""}` : e.required_qty > 1 ? `need ${qty(e.required_qty)}` : "";
    return `<tr><td class="box">${e.satisfied ? "&#9745;" : "&#9744;"}</td><td>${esc(e.label)}</td><td>${detail}</td><td>${e.earliest_date ?? ""}</td></tr>`;
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Emergency kit list</title>
<style>
@page { margin: 16mm; }
body { font: 11pt/1.4 sans-serif; color: #111; }
h1 { font-size: 20pt; margin: 0; } h2 { font-size: 14pt; margin: 18pt 0 4pt; page-break-after: avoid; } h3 { font-size: 11.5pt; margin: 10pt 0 2pt; page-break-after: avoid; }
table { width: 100%; border-collapse: collapse; } td, th { text-align: left; padding: 3pt 6pt 3pt 0; border-bottom: 0.5pt solid #bbb; vertical-align: top; } tr { page-break-inside: avoid; }
.box { width: 16pt; font-size: 13pt; line-height: 1; } .muted { color: #555; } .plan td:first-child { width: 42%; } .plan td { height: 24pt; }
</style></head><body>
<h1>Emergency kit list</h1>
<p class="muted">${esc(input.household)} · printed ${input.today}</p>
<p><strong>${esc(readinessHeadline(r))}</strong><br>
Water: ${qty(Math.floor(r.water_l * 10) / 10)} L of ${qty(Math.ceil(r.water_needed_l * 10 - 1e-6) / 10)} L · Food: about ${Math.floor(r.food_days + 1e-9)} of ${r.target_days} days</p>
<h2>What we have and where</h2>
${
  zones.length
    ? zones
        .map(
          (z) =>
            `<h3>${esc(z.zone.name)}</h3><table>${z.rows.map((x) => `<tr><td>${esc(x.name)}</td><td>${qty(x.qty)}</td><td>${x.eff ? `${x.eff.kind === "EXPIRY" ? "expires" : "best before"} ${x.eff.date}` : ""}</td></tr>`).join("")}</table>`,
        )
        .join("\n")
    : "<p>Nothing is stored in a long-term or emergency zone yet.</p>"
}
<h2>Checklist</h2>
${kits.map((k) => `<h3>${esc(KIT_LABEL[k.kit])}</h3><table>${k.rows.map(checkRow).join("")}</table>`).join("\n")}
<h2>Our emergency plan</h2>
<p class="muted">Fill this in by hand. The app does not store it.</p>
<table class="plan">${PLAN_FIELDS.map((f) => `<tr><td>${esc(f)}</td><td></td></tr>`).join("")}</table>
</body></html>`;
}
