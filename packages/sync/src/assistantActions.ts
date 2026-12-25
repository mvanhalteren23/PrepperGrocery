/** Undoing or keeping what an assistant added to the list — SPEC 3.5. */
import type { PantryRepository } from "@pantry/contracts";
import { keptNote, parseAssistantNote } from "@pantry/core";

async function openRows(repo: PantryRepository, batch_id: string) {
  const list = await repo.getMainList();
  return (await repo.listGroceryItems(list.id)).filter((r) => r.batch_id === batch_id && r.reasons.includes("API") && parseAssistantNote(r.source_note));
}

/** Take the batch off the list. An item someone also asked for themselves stays, without the assistant's tag. */
export async function undoAssistantBatch(repo: PantryRepository, batch_id: string): Promise<{ removed: number; stayed: number }> {
  let stayed = 0;
  const rows = await openRows(repo, batch_id);
  for (const r of rows) {
    const others = r.reasons.filter((x) => x !== "API");
    if (others.length) {
      stayed++;
      await repo.updateGroceryItem(r.id, { reasons: others });
    } else await repo.deleteGroceryItem(r.id);
  }
  return { removed: rows.length - stayed, stayed };
}

/** Accept the batch, on every phone. */
export async function keepAssistantBatch(repo: PantryRepository, batch_id: string): Promise<void> {
  for (const r of await openRows(repo, batch_id)) await repo.updateGroceryItem(r.id, { source_note: keptNote(r.source_note!) });
}
