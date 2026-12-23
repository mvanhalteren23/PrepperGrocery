/**
 * When to sync (SPEC 2.2): on start, on app resume, 2 s after local writes,
 * on a Realtime nudge from another household device, and every 15 minutes while
 * the app is in the foreground. Failures (offline, server down) keep the outbox
 * and retry on the next trigger.
 */
import { AppState, type AppStateStatus, type NativeEventSubscription } from "react-native";
import type { RealtimeChannel } from "@supabase/supabase-js";
import type { SyncEngine } from "@pantry/sync";
import { supabase } from "../supabase";

export interface SyncStatus {
  state: "idle" | "syncing" | "error";
  pending: number;
  rejected: number;
  lastSyncedAt: string | null;
  lastError: string | null;
}

const WRITE_DEBOUNCE_MS = 2000;
const FOREGROUND_INTERVAL_MS = 15 * 60 * 1000;

export class SyncController {
  private status: SyncStatus = { state: "idle", pending: 0, rejected: 0, lastSyncedAt: null, lastError: null };
  private listeners = new Set<(s: SyncStatus) => void>();
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private appState: NativeEventSubscription | null = null;
  private channel: RealtimeChannel | null = null;
  private again = false;
  private stopped = false;

  constructor(
    private readonly engine: SyncEngine,
    private readonly householdId: string,
  ) {}

  start(): void {
    this.appState = AppState.addEventListener("change", (s: AppStateStatus) => {
      if (s === "active") {
        this.syncNow();
        this.startInterval();
      } else this.stopInterval();
    });
    this.startInterval();
    this.subscribeRealtime();
    this.syncNow();
  }

  stop(): void {
    this.stopped = true;
    this.appState?.remove();
    this.stopInterval();
    if (this.writeTimer) clearTimeout(this.writeTimer);
    if (this.channel) void supabase.removeChannel(this.channel);
  }

  /** Call after any local write. */
  scheduleAfterWrite(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => this.syncNow(), WRITE_DEBOUNCE_MS);
    void this.refreshCounts();
  }

  syncNow(): void {
    if (this.stopped) return;
    if (this.status.state === "syncing") {
      this.again = true; // run once more when the current sync ends
      return;
    }
    void this.run();
  }

  getStatus(): SyncStatus {
    return this.status;
  }

  subscribe(listener: (s: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async run() {
    this.set({ state: "syncing" });
    try {
      const result = await this.engine.sync();
      this.set({ state: "idle", lastSyncedAt: new Date().toISOString(), lastError: null });
      if (result.pushed > 0) this.nudgeOthers();
    } catch (e) {
      this.set({ state: "error", lastError: e instanceof Error ? e.message : String(e) });
    }
    await this.refreshCounts();
    if (this.again && !this.stopped) {
      this.again = false;
      void this.run();
    }
  }

  private async refreshCounts() {
    this.set({ pending: await this.engine.pendingCount(), rejected: (await this.engine.rejectedOps()).length });
  }

  private set(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch };
    for (const l of this.listeners) l(this.status);
  }

  private startInterval() {
    this.stopInterval();
    this.interval = setInterval(() => this.syncNow(), FOREGROUND_INTERVAL_MS);
  }

  private stopInterval() {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  /** Household channel: the broadcast carries no data, it only tells devices to pull. */
  private subscribeRealtime() {
    this.channel = supabase
      .channel(`household:${this.householdId}`, { config: { broadcast: { self: false } } })
      .on("broadcast", { event: "changed" }, () => this.syncNow())
      .subscribe();
  }

  private nudgeOthers() {
    void this.channel?.send({ type: "broadcast", event: "changed", payload: {} });
  }
}
