import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeTopic, HouseholdRepository } from "@pantry/contracts";
import { useRepository } from "./DataProvider";

/**
 * Load data from the repository and reload whenever one of `topics` changes
 * (local writes and synced changes alike).
 */
export function useRepoQuery<T>(
  topics: readonly ChangeTopic[],
  load: (repo: HouseholdRepository) => Promise<T>,
  deps: readonly unknown[] = [],
): { data: T | undefined; error: string | null; reload: () => void } {
  const repo = useRepository();
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const run = useCallback(() => {
    if (!repo) return;
    const mine = ++seq.current;
    load(repo).then(
      (d) => mine === seq.current && (setData(d), setError(null)),
      (e: unknown) => mine === seq.current && setError(e instanceof Error ? e.message : String(e)),
    );
  }, [repo, ...deps]);

  useEffect(() => {
    run();
    if (!repo) return;
    const wanted = new Set(topics);
    return repo.subscribe((changed) => {
      for (const t of changed) if (wanted.has(t)) return run();
    });
  }, [run, repo, topics.join()]);

  return { data, error, reload: run };
}

/** Run a write, keeping its error for display. */
export function useAction() {
  const repo = useRepository();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(fn: (repo: HouseholdRepository) => Promise<T>): Promise<T | undefined> => {
      if (!repo) return undefined;
      setBusy(true);
      setError(null);
      try {
        return await fn(repo);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [repo],
  );
  return { run, busy, error, clearError: () => setError(null) };
}
