/**
 * Reminder rules — SPEC 3.3.3. Evaluated on each phone from local data, so they work
 * offline. The phone schedules one morning digest per day; only a drop in readiness
 * alerts straight away.
 */
import type { NotificationState } from "@pantry/contracts";
import type { Readiness } from "./readiness";
import type { RotationEntry } from "./rotation";
import type { UseFirstEntry } from "./useFirst";

export type RuleKey = "use_first" | "rotate" | "low_stock" | "readiness_drift" | "kit_list";
type States = readonly NotificationState[];

const find = (states: States, rule: RuleKey, lot: string) => states.find((s) => s.rule_key === rule && s.lot_key === lot);

/** Hidden while snoozed, or once someone in the household has dealt with it. */
export function isSilenced(states: States, rule: RuleKey, lot: string, date: string): boolean {
  const s = find(states, rule, lot);
  if (!s) return false;
  if (s.status === "ACTED") return true;
  return s.status === "SNOOZED" && !!s.snoozed_until && s.snoozed_until.slice(0, 10) > date;
}

// ------------------------------------------------------------------ readiness drift

export type DriftSubject = "water" | "food";

/**
 * "More than 10% below target" only means something once the target was reached, or a
 * household still building its kit would be alerted every day. So each subject is
 * watched (OPEN) once it reaches the target; dropping under 90% alerts once (ACTED);
 * getting back to target watches it again. After the household changes its own
 * settings the drop is expected, so it goes quiet (SNOOZED) instead.
 */
export function evaluateDrift(r: Pick<Readiness, "water_days" | "food_days" | "target_days">, states: States, opts: { settingsChanged?: boolean } = {}): { alerts: DriftSubject[]; updates: NotificationState[] } {
  const alerts: DriftSubject[] = [];
  const updates: NotificationState[] = [];
  for (const subject of ["water", "food"] as const) {
    const days = subject === "water" ? r.water_days : r.food_days;
    const now = find(states, "readiness_drift", subject)?.status;
    const set = (status: NotificationState["status"]) => updates.push({ rule_key: "readiness_drift", lot_key: subject, status, snoozed_until: null });
    if (days >= r.target_days - 1e-9) {
      if (now !== "OPEN") set("OPEN");
    } else if (now === "OPEN" && days < r.target_days * 0.9 - 1e-9) {
      if (opts.settingsChanged) set("SNOOZED");
      else {
        set("ACTED");
        alerts.push(subject);
      }
    }
  }
  return { alerts, updates };
}

export function driftMessage(alerts: readonly DriftSubject[], r: Pick<Readiness, "water_days" | "food_days" | "target_days">): { title: string; body: string } {
  const part = (s: DriftSubject) => `${s} covers ${Math.floor((s === "water" ? r.water_days : r.food_days) + 1e-9)} of ${r.target_days} days`;
  const text = alerts.map(part).join(" and ");
  return { title: "Emergency supplies dropped", body: `${text.charAt(0).toUpperCase()}${text.slice(1)}. Tap to review what's missing.` };
}

// ------------------------------------------------------------------ morning digest

export interface DigestInput {
  /** The morning the digest is for (YYYY-MM-DD). */
  date: string;
  useFirst: readonly UseFirstEntry[];
  rotation: readonly RotationEntry[];
  lowStock: readonly { catalog_item_id: string; name: string }[];
  readiness: Pick<Readiness, "water_days" | "food_days" | "target_days"> | null;
  states: States;
  /** The printed kit list is out of date. */
  reprintKitList?: boolean;
}

function names(list: readonly string[], max = 3): string {
  const u = [...new Set(list)];
  return u.length <= max ? u.join(", ") : `${u.slice(0, max).join(", ")} and ${u.length - max} more`;
}

/** One notification for the morning, or null when there is nothing to say. */
export function buildDigest(input: DigestInput): { title: string; body: string } | null {
  const { date, states } = input;
  const live = <T,>(rows: readonly T[], rule: RuleKey, key: (t: T) => string) => rows.filter((r) => !isSilenced(states, rule, key(r), date));
  const parts: string[] = [];
  const use = live(input.useFirst, "use_first", (e) => e.lot_id);
  if (use.length) parts.push(`Use first: ${names(use.map((e) => e.item_name))}.`);
  // Once a replacement is on the list there's nothing left to do until it's bought.
  const rotate = live(input.rotation, "rotate", (e) => e.lot_id).filter((e) => e.swap !== "ON_LIST");
  if (rotate.length) parts.push(`Rotate from storage: ${names(rotate.map((e) => e.item_name))}.`);
  const low = live(input.lowStock, "low_stock", (e) => e.catalog_item_id);
  if (low.length) parts.push(`Running low: ${names(low.map((e) => e.name))}.`);
  const r = input.readiness;
  if (r) {
    const dropped = (["water", "food"] as const).filter((s) => find(states, "readiness_drift", s)?.status === "ACTED" && (s === "water" ? r.water_days : r.food_days) < r.target_days * 0.9);
    const days = Math.floor(Math.min(r.water_days, r.food_days) + 1e-9);
    if (dropped.length) parts.push(`Emergency ${dropped.join(" and ")} below target.`);
    else if (date.endsWith("-01")) parts.push(days >= r.target_days ? `Emergency supplies cover all ${r.target_days} days.` : `Emergency supplies cover ${days} of ${r.target_days} days.`);
  }
  if (input.reprintKitList && !isSilenced(states, "kit_list", "", date)) parts.push("Your printed kit list is out of date.");
  return parts.length ? { title: "Pantry check", body: parts.join(" ") } : null;
}

/** Items at or below their par level that aren't on the list yet (SPEC 3.3.3 low stock). */
export function lowStockItems(args: { items: readonly { id: string; name: string; par_level_packages: number | null }[]; lots: readonly { catalog_item_id: string; qty_packages: number }[]; onList: ReadonlySet<string> }) {
  const stock = new Map<string, number>();
  for (const l of args.lots) stock.set(l.catalog_item_id, (stock.get(l.catalog_item_id) ?? 0) + l.qty_packages);
  return args.items.filter((i) => i.par_level_packages != null && !args.onList.has(i.id) && (stock.get(i.id) ?? 0) <= i.par_level_packages).map((i) => ({ catalog_item_id: i.id, name: i.name }));
}

// ------------------------------------------------------------------ quiet hours

/** True when an immediate alert should wait for the morning digest. Handles ranges over midnight. */
export function inQuietHours(minuteOfDay: number, startMinute: number, endMinute: number): boolean {
  if (startMinute === endMinute) return false;
  return startMinute < endMinute ? minuteOfDay >= startMinute && minuteOfDay < endMinute : minuteOfDay >= startMinute || minuteOfDay < endMinute;
}
