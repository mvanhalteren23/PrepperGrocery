/** Create, rename or delete a storage zone. */
import type { ZoneTier } from "@pantry/contracts";
import { useState } from "react";
import { TIER_LABEL } from "./pantry";
import { Body, Button, Chips, ErrorText, Field, Sheet } from "./ui";
import { useAction } from "@/lib/data/hooks";

export const TIER_OPTIONS: { value: ZoneTier; label: string }[] = (Object.keys(TIER_LABEL) as ZoneTier[]).map((value) => ({ value, label: TIER_LABEL[value] }));

/** Create or edit a zone. */
export function ZoneSheet({
  visible,
  onClose,
  zone,
  onDeleted,
  hasStock,
}: {
  visible: boolean;
  onClose: () => void;
  zone?: { id: string; name: string; tier: ZoneTier };
  onDeleted?: () => void;
  hasStock?: boolean;
}) {
  const action = useAction();
  const [name, setName] = useState(zone?.name ?? "");
  const [tier, setTier] = useState<ZoneTier>(zone?.tier ?? "DAILY_PANTRY");
  return (
    <Sheet visible={visible} onClose={onClose} title={zone ? "Edit zone" : "New zone"}>
      <Field label="Name" placeholder="e.g. Fridge top shelf" value={name} onChangeText={setName} maxLength={100} />
      <Body small muted>
        What kind of storage is it? This decides which reminders it gets.
      </Body>
      <Chips label="Kind of storage" value={tier} onChange={setTier} options={TIER_OPTIONS} />
      <ErrorText message={action.error} />
      <Button
        label={zone ? "Save" : "Add zone"}
        busy={action.busy}
        disabled={!name.trim()}
        onPress={() =>
          void action
            .run(async (repo) => {
              if (zone) await repo.updateZone(zone.id, { name: name.trim(), tier });
              else await repo.createZone({ name: name.trim(), tier, sort_order: (await repo.listZones()).length });
              return true;
            })
            .then((ok) => {
              if (!ok) return;
              if (!zone) setName("");
              onClose();
            })
        }
      />
      {zone ? (
        <>
          <Button
            label="Delete zone"
            variant="ghost"
            icon="trash-outline"
            disabled={hasStock}
            onPress={() => void action.run((repo) => repo.deleteZone(zone.id).then(() => true)).then((ok) => ok && onDeleted?.())}
          />
          {hasStock ? (
            <Body small muted>
              Move or use up the stock here before deleting this zone.
            </Body>
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}
