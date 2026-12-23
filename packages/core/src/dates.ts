/**
 * Calendar-date helpers. Lots carry plain dates (YYYY-MM-DD) with no time zone,
 * so all arithmetic is done on whole days in UTC to avoid daylight-saving drift.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function assertIsoDate(d: string): void {
  if (!ISO_DATE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new RangeError(`Not a YYYY-MM-DD date: ${d}`);
}

export function addDays(date: string, days: number): string {
  assertIsoDate(date);
  const t = Date.parse(`${date}T00:00:00Z`) + Math.round(days) * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  assertIsoDate(from);
  assertIsoDate(to);
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Today's calendar date in a given IANA time zone (default: the device's). */
export function todayIn(timeZone?: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
