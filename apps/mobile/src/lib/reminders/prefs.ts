import { kvGet, kvSet } from "../localDb";

/** Reminder settings belong to this person's phone, so they aren't synced. */
export interface ReminderPrefs {
  enabled: boolean;
  /** Minutes after midnight. */
  digestAt: number;
  quietFrom: number;
  quietTo: number;
}

const DEFAULTS: ReminderPrefs = { enabled: false, digestAt: 8 * 60, quietFrom: 21 * 60, quietTo: 7 * 60 };
const listeners = new Set<() => void>();

function read<T>(key: string): Partial<T> {
  try {
    return JSON.parse(kvGet(key) ?? "{}") as Partial<T>;
  } catch {
    return {};
  }
}

export function getReminderPrefs(): ReminderPrefs {
  return { ...DEFAULTS, ...read<ReminderPrefs>("reminder_prefs") };
}

export function setReminderPrefs(patch: Partial<ReminderPrefs>): ReminderPrefs {
  const next = { ...getReminderPrefs(), ...patch };
  kvSet("reminder_prefs", JSON.stringify(next));
  for (const l of listeners) l();
  return next;
}

/** What the kit looked like when this phone last printed it. */
export function getPrinted(): { signature: string; date: string } | null {
  const p = read<{ signature: string; date: string }>("kit_printed");
  return p.signature && p.date ? { signature: p.signature, date: p.date } : null;
}

export function setPrinted(signature: string, date: string): void {
  kvSet("kit_printed", JSON.stringify({ signature, date }));
  for (const l of listeners) l();
}

export function onReminderSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** "8:00 am" */
export function formatMinute(m: number): string {
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
