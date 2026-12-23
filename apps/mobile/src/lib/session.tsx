import type { Session } from "@supabase/supabase-js";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { DEV_HOUSEHOLD_ID, DEV_USER_ID } from "@pantry/sync";
import { DEV_DATA } from "./devMode";
import { supabase } from "./supabase";

/** Development mode: a fixed signed-in user and household (see devMode.ts). */
const DEV_SESSION = { user: { id: DEV_USER_ID, email: "dev@pantry.local" } } as unknown as Session;
const DEV_HOUSEHOLD: Household = { id: DEV_HOUSEHOLD_ID, name: "Dev household", role: "OWNER" };

export interface Household {
  id: string;
  name: string;
  role: "OWNER" | "EDITOR" | "VIEWER";
}

interface SessionState {
  loading: boolean;
  session: Session | null;
  household: Household | null;
  refreshHousehold: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [household, setHousehold] = useState<Household | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshHousehold = useCallback(async () => {
    if (DEV_DATA) return;
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) {
      setHousehold(null);
      return;
    }
    // v1 has one household per person; take the earliest membership.
    const { data, error } = await supabase
      .from("household_members")
      .select("role, joined_at, households(id, name)")
      .eq("user_id", auth.user.id)
      .order("joined_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const h = data?.households as unknown as { id: string; name: string } | null | undefined;
    setHousehold(h ? { id: h.id, name: h.name, role: data!.role as Household["role"] } : null);
  }, []);

  useEffect(() => {
    if (DEV_DATA) {
      setSession(DEV_SESSION);
      setHousehold(DEV_HOUSEHOLD);
      setLoading(false);
      return;
    }
    let active = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      setSession(data.session);
      if (data.session) await refreshHousehold().catch(() => setHousehold(null));
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      if (next) refreshHousehold().catch(() => setHousehold(null));
      else setHousehold(null);
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [refreshHousehold]);

  return (
    <SessionContext.Provider value={{ loading, session, household, refreshHousehold }}>{children}</SessionContext.Provider>
  );
}

export function useSession(): SessionState {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}
