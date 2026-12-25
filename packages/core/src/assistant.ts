/** Items an assistant put on the grocery list, and undoing them as a group — SPEC 3.5. */
import type { GroceryItemView } from "@pantry/contracts";

const ADDED = "api:";
const KEPT = "api-kept:";

type Row = Pick<GroceryItemView, "id" | "name" | "batch_id" | "source_note" | "reasons" | "is_checked">;

/** Stored on each added row: which connection added it, and why. */
export function assistantNote(label: string, note: string): string {
  return `${ADDED}${label}\n${note}`;
}

export function parseAssistantNote(source_note: string | null): { label: string; note: string; kept: boolean } | null {
  const prefix = [ADDED, KEPT].find((p) => source_note?.startsWith(p));
  if (!prefix) return null;
  const [label = "", ...rest] = source_note!.slice(prefix.length).split("\n");
  return { label, note: rest.join("\n"), kept: prefix === KEPT };
}

/** The same note once the household has said the item can stay. */
export function keptNote(source_note: string): string {
  return source_note.startsWith(ADDED) ? KEPT + source_note.slice(ADDED.length) : source_note;
}

export interface AssistantBatch {
  batch_id: string;
  label: string;
  note: string;
  names: string[];
}

/** Batches still waiting for "Undo" or "Keep". Items already bought don't count. */
export function assistantBatches(rows: readonly Row[]): AssistantBatch[] {
  const out = new Map<string, AssistantBatch>();
  for (const r of rows) {
    const by = parseAssistantNote(r.source_note);
    if (!r.batch_id || !by || by.kept || r.is_checked || !r.reasons.includes("API")) continue;
    const b = out.get(r.batch_id) ?? { batch_id: r.batch_id, label: by.label, note: by.note, names: [] };
    b.names.push(r.name);
    out.set(r.batch_id, b);
  }
  return [...out.values()];
}
