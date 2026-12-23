// Web build (development preview only): no SQLite, so the device id and HLC state live in memory.
import { HlcClock } from "@pantry/core";

const kv = new Map<string, string>();

export const kvGet = (key: string): string | null => kv.get(key) ?? null;
export const kvSet = (key: string, value: string): void => void kv.set(key, value);

export function openLocalDb(): void {}

export function localSchemaVersion(): number {
  return 1;
}

export function deviceId(): string {
  let id = kv.get("device_id");
  if (!id) kv.set("device_id", (id = `web-${Math.random().toString(36).slice(2, 10)}`));
  return id;
}

let clock: HlcClock | null = null;

export function hlc(): { now(): string; receive(remote: string): string } {
  if (!clock) clock = new HlcClock({ deviceId: deviceId() });
  return clock;
}
