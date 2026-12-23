/** When emergency items go on the shopping list — SPEC 3.4.0. */
import type { EmergencyProfile, GroceryItemView } from "@pantry/contracts";
import type { ChecklistEntry } from "./checklist";
import { addDays, daysBetween } from "./dates";
import { GAP_THEME, checklistLine, foodLine, gapKeyOf, nextFood, onTheWay, parseDoneNote, planFood, waterLine, type BuildLine, type Gap } from "./gaps";
import { WATER_PACKAGE } from "./emergencyFood";
import type { Readiness } from "./readiness";

type Row = Pick<GroceryItemView, "name" | "source_note" | "is_checked" | "target_qty" | "snoozed_until" | "reasons">;

export function isSnoozed(row: Pick<Row, "snoozed_until">, today: string): boolean {
  return !!row.snoozed_until && row.snoozed_until.slice(0, 10) > today;
}

/**
 * A ticked item keeps its slot until it's checked in (put away). Something owned once,
 * like a flashlight, has nothing to put away, so it keeps its slot for the rest of the
 * day. Otherwise ticking items in the store would keep adding new ones.
 */
function holdsSlot(row: Pick<Row, "source_note">, today: string): boolean {
  const done = parseDoneNote(row.source_note);
  return !done || done.date === today;
}

/** Most packages of one food to ask for at a time in DRIP. */
const DRIP_FOOD_MAX = 6;

/**
 * DRIP: top the main list up to `drip_items_on_list` unchecked emergency items.
 * Water and food come in one-day steps so they fit an ordinary shopping trip. A gap
 * that is already on a list, snoozed or in the cart isn't repeated.
 */
export function planDrip(args: {
  profile: Pick<EmergencyProfile, "build_pace" | "paused" | "drip_items_on_list" | "onboarded_on">;
  gaps: readonly Gap[];
  readiness: Readiness;
  checklist: readonly ChecklistEntry[];
  mainRows: readonly Row[];
  otherRows?: readonly Row[];
  today: string;
}): BuildLine[] {
  const { profile, gaps, readiness, checklist, mainRows, otherRows = [], today } = args;
  if (profile.build_pace !== "DRIP" || profile.paused || !profile.onboarded_on) return [];
  const open = mainRows.filter((r) => r.reasons.includes("EMERGENCY_BUILD") && (r.is_checked ? holdsSlot(r, today) : !isSnoozed(r, today))).length;
  let slots = profile.drip_items_on_list - open;
  const taken = new Set([...mainRows, ...otherRows].map((r) => gapKeyOf(r, checklist)));
  const out: BuildLine[] = [];
  for (const g of gaps) {
    if (slots <= 0) break;
    if (taken.has(g.key)) continue;
    if (g.key === "water") out.push(waterLine(Math.min(g.missing, readiness.needs.water_l)));
    else if (g.key === "food") {
      const f = nextFood(readiness.kcal_by_name);
      out.push(foodLine(f, Math.min(DRIP_FOOD_MAX, Math.ceil(Math.min(g.missing, readiness.needs.kcal) / f.kcal))));
    } else out.push(checklistLine(g));
    slots--;
  }
  return out;
}

export interface Bundle {
  date: string;
  theme: string;
  lines: BuildLine[];
  est_cost_cents: number;
}

/** Used when the household sets neither a finish date nor a budget. */
export const DEFAULT_BUILD_WEEKS = 12;

/**
 * OVER_TIME: what's missing (minus what's already on a list) split into dated
 * bundles in priority order. Re-planned from the current gaps every time, so it
 * adjusts by itself when something is bought early or used up.
 */
export function planBundles(args: {
  profile: Pick<EmergencyProfile, "target_completion_date" | "budget_per_bundle_cents" | "bundle_interval_days" | "last_bundle_on">;
  gaps: readonly Gap[];
  readiness: Readiness;
  checklist: readonly ChecklistEntry[];
  rows: readonly Row[];
  today: string;
}): Bundle[] {
  const { profile, gaps, readiness, checklist, rows, today } = args;
  const coming = onTheWay(rows, checklist);
  const lines: BuildLine[] = [];
  for (const g of gaps) {
    if (g.key === "water") {
      const step = Math.max(readiness.needs.water_l, WATER_PACKAGE.litres);
      for (let left = g.missing - coming.litres; left > 1e-6; left -= Math.ceil(Math.min(left, step) / WATER_PACKAGE.litres - 1e-6) * WATER_PACKAGE.litres) lines.push(waterLine(Math.min(left, step)));
    } else if (g.key === "food") {
      const have = new Map(readiness.kcal_by_name);
      for (const [n, k] of coming.kcalByName) have.set(n, (have.get(n) ?? 0) + k);
      // One package at a time, so a bundle can end anywhere.
      for (const l of planFood(Math.max(0, g.missing - coming.kcal), have)) for (let i = 0; i < l.qty; i++) lines.push({ ...l, qty: 1, est_cost_cents: l.est_cost_cents / l.qty });
    } else if (!coming.keys.has(g.key)) lines.push(checklistLine(g));
  }
  if (lines.length === 0) return [];

  const first = profile.last_bundle_on ? laterOf(today, addDays(profile.last_bundle_on, profile.bundle_interval_days)) : today;
  const groups: BuildLine[][] = [];
  if (profile.budget_per_bundle_cents) {
    let cost = 0;
    for (const l of lines) {
      if (groups.length === 0 || cost + l.est_cost_cents > profile.budget_per_bundle_cents) {
        groups.push([]);
        cost = 0;
      }
      groups.at(-1)!.push(l);
      cost += l.est_cost_cents;
    }
  } else {
    const end = profile.target_completion_date ?? addDays(first, (DEFAULT_BUILD_WEEKS - 1) * 7);
    const count = Math.max(1, Math.floor(daysBetween(first, end) / profile.bundle_interval_days) + 1);
    // Even spending; free tasks (documents) weigh a little so they spread out too.
    const weigh = (l: BuildLine) => Math.max(l.est_cost_cents, 100);
    const total = lines.reduce((s, l) => s + weigh(l), 0);
    let before = 0;
    let slot = -1;
    for (const l of lines) {
      const mine = Math.min(count - 1, Math.floor((before / total) * count + 1e-9));
      if (mine !== slot) groups.push([]);
      slot = mine;
      groups.at(-1)!.push(l);
      before += weigh(l);
    }
  }
  return groups.map((g, i) => {
    const merged = new Map<string, BuildLine>();
    for (const l of g) {
      const m = merged.get(l.name);
      merged.set(l.name, m ? { ...m, qty: m.qty + l.qty, est_cost_cents: m.est_cost_cents + l.est_cost_cents } : l);
    }
    const themes = [...new Set(g.map((l) => GAP_THEME[l.priority]))];
    return {
      date: addDays(first, i * profile.bundle_interval_days),
      theme: themes.length > 2 ? `${themes[0]} and more` : themes.join(" + "),
      lines: [...merged.values()],
      est_cost_cents: Math.round(g.reduce((s, l) => s + l.est_cost_cents, 0)),
    };
  });
}

function laterOf(a: string, b: string) {
  return a > b ? a : b;
}

/** The bundle to add today, or null. */
export function dueBundle(profile: Pick<EmergencyProfile, "build_pace" | "paused" | "onboarded_on">, bundles: readonly Bundle[], today: string): Bundle | null {
  if (profile.build_pace !== "OVER_TIME" || profile.paused || !profile.onboarded_on) return null;
  const b = bundles[0];
  return b && b.date <= today ? b : null;
}
