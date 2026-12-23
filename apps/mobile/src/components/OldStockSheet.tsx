/** A replacement has been put away: offer to use up the older stock (SPEC 3.3.2). */
import type { Lot } from "@pantry/contracts";
import { moveToDaily } from "@pantry/sync";
import { useAction } from "@/lib/data/hooks";
import { Body, Button, ErrorText, Sheet, fmtQty } from "./ui";

export function OldStockSheet({ name, lots, onClose }: { name: string; lots: readonly Lot[]; onClose: () => void }) {
  const action = useAction();
  const n = lots.reduce((sum, l) => sum + l.qty_packages, 0);
  return (
    <Sheet visible onClose={onClose} title="Use up the old ones">
      <Body>
        The new stock is put away. Move the older {name} ({fmtQty(n)}) to the pantry to use up?
      </Body>
      <ErrorText message={action.error} />
      <Button label="Move to pantry" busy={action.busy} onPress={() => void action.run((repo) => moveToDaily(repo, lots)).then((z) => z && onClose())} />
      <Button label="Leave them" variant="ghost" onPress={onClose} />
    </Sheet>
  );
}
