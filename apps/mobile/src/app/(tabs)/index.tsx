import { Body, Screen, Title } from "@/components/ui";
import { useSession } from "@/lib/session";

/** Home / grocery list — built by Lane B in Phase 1 (SPEC 3.0). */
export default function ListScreen() {
  const { household } = useSession();
  return (
    <Screen>
      <Title>{household?.name ?? "Groceries"}</Title>
      <Body muted>Your shared grocery list will appear here in Phase 1.</Body>
    </Screen>
  );
}
