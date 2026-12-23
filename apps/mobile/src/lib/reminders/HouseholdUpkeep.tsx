/**
 * Keeps things in step in the background while the app is open: tops up emergency items
 * on the list, notices a drop in readiness, and reschedules this phone's reminders.
 * Runs at start, when the app comes back, and shortly after relevant data changes.
 */
import { inQuietHours, todayIn } from "@pantry/core";
import { checkDrift, planDigests, runEmergencyPlan } from "@pantry/sync";
import { router } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useRepository, useSyncStatus } from "../data/DataProvider";
import { canNotify, notifyNow, onReminderTap, scheduleDigests } from "./notifier";
import { getPrinted, getReminderPrefs, onReminderSettings } from "./prefs";

const DEBOUNCE_MS = 1500;
const DAYS_AHEAD = 7;

export function HouseholdUpkeep() {
  const repo = useRepository();
  // Never decide what's missing from data that's about to be replaced: wait out a sync in progress.
  const syncing = useSyncStatus().status?.state === "syncing";
  const syncingRef = useRef(syncing);
  const soonRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    syncingRef.current = syncing;
    if (!syncing) soonRef.current?.();
  }, [syncing]);

  useEffect(() => {
    if (!repo) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = async () => {
      if (syncingRef.current) return; // runs again when the sync ends
      const today = todayIn();
      await runEmergencyPlan(repo, today);
      const drop = await checkDrift(repo, today);
      const prefs = getReminderPrefs();
      if (!prefs.enabled || !(await canNotify())) {
        await scheduleDigests([], prefs.digestAt);
        return;
      }
      const now = new Date();
      const minute = now.getHours() * 60 + now.getMinutes();
      // In quiet hours the morning digest carries it instead.
      if (drop && !inQuietHours(minute, prefs.quietFrom, prefs.quietTo)) await notifyNow(drop, "/emergency");
      await scheduleDigests(await planDigests(repo, { today, includeToday: minute < prefs.digestAt, days: DAYS_AHEAD, printed: getPrinted() }), prefs.digestAt);
    };
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void run().catch((e: unknown) => console.warn("Household upkeep failed", e)), DEBOUNCE_MS);
    };
    soonRef.current = soon;
    soon();
    const stops = [repo.subscribe(soon), onReminderSettings(soon)];
    const app = AppState.addEventListener("change", (s) => s === "active" && soon());
    return () => {
      soonRef.current = null;
      if (timer) clearTimeout(timer);
      for (const stop of stops) stop();
      app.remove();
    };
  }, [repo]);

  useEffect(() => onReminderTap((url) => router.navigate(url)), []);
  return null;
}
