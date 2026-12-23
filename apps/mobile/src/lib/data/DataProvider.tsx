/**
 * Gives screens the household's HouseholdRepository and sync status.
 *
 * Screens only ever use `useRepository()` (the contracts interface), so Lane B can
 * swap in the in-memory repository during development by passing `repository`.
 */
import { randomUUID } from "expo-crypto";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { HouseholdRepository } from "@pantry/contracts";
import { todayIn } from "@pantry/core";
import { EngineRepository, SqliteStore, SyncEngine, createMemoryRepository, seedDevHousehold } from "@pantry/sync";
import { DEV_DATA } from "../devMode";
import { hlc } from "../localDb";
import { openExpoSyncDriver } from "./expoDriver";
import { supabaseTransport } from "./supabaseTransport";
import { SyncController, type SyncStatus } from "./syncController";

interface DataState {
  repository: HouseholdRepository | null;
  controller: SyncController | null;
  error: string | null;
}

const DataContext = createContext<DataState>({ repository: null, controller: null, error: null });

export function DataProvider({
  householdId,
  userId,
  repository: injected,
  children,
}: {
  householdId: string;
  userId: string;
  /** Development only: use this repository instead of SQLite + sync. */
  repository?: HouseholdRepository;
  children: ReactNode;
}) {
  const [state, setState] = useState<DataState>({ repository: injected ?? null, controller: null, error: null });

  useEffect(() => {
    if (injected) return;
    let controller: SyncController | null = null;
    let cancelled = false;
    if (DEV_DATA) {
      (async () => {
        const repo = await createMemoryRepository(randomUUID);
        await seedDevHousehold(repo, todayIn());
        if (!cancelled) setState({ repository: repo, controller: null, error: null });
      })().catch((e) => !cancelled && setState({ repository: null, controller: null, error: e instanceof Error ? e.message : String(e) }));
      return () => {
        cancelled = true;
      };
    }
    (async () => {
      const store = await SqliteStore.open(await openExpoSyncDriver(householdId));
      const engine = new SyncEngine({
        store,
        transport: supabaseTransport,
        clock: hlc(),
        householdId,
        userId,
        newId: randomUUID,
        onChange: (tables) => {
          repo.notify(tables);
          // Local writes (not pulls) are what need pushing soon.
          void engine.pendingCount().then((n) => n > 0 && controller?.scheduleAfterWrite());
        },
      });
      const repo = new EngineRepository(engine, randomUUID);
      if (cancelled) return;
      controller = new SyncController(engine, householdId);
      controller.start();
      setState({ repository: repo, controller, error: null });
    })().catch((e) => !cancelled && setState({ repository: null, controller: null, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      cancelled = true;
      controller?.stop();
    };
  }, [householdId, userId, injected]);

  return <DataContext.Provider value={state}>{children}</DataContext.Provider>;
}

/** The household's data. Null until the local database has opened. */
export function useRepository(): HouseholdRepository | null {
  return useContext(DataContext).repository;
}

export function useDataError(): string | null {
  return useContext(DataContext).error;
}

export function useSyncStatus(): { status: SyncStatus | null; syncNow: () => void } {
  const { controller } = useContext(DataContext);
  const [status, setStatus] = useState<SyncStatus | null>(controller?.getStatus() ?? null);
  useEffect(() => {
    if (!controller) return;
    setStatus(controller.getStatus());
    return controller.subscribe(setStatus);
  }, [controller]);
  return { status, syncNow: () => controller?.syncNow() };
}
