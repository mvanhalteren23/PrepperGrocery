/** Read a receipt, check the result, and put everything away at once (SPEC 3.2). */
import { todayIn } from "@pantry/core";
import { applyReceipt, prepareReceipt, type ReceiptLine } from "@pantry/sync";
import * as ImagePicker from "expo-image-picker";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { CameraBox } from "@/components/CameraBox";
import { CropLines } from "@/components/CropLines";
import { CATEGORY_OPTIONS, ZonePicker } from "@/components/pantry";
import { Badge, Banner, Body, Button, Card, Checkbox, Chips, Divider, ErrorText, Field, Row, Screen, SectionTitle, Sheet, Stepper, Title, fmtQty, useTokens } from "@/components/ui";
import { RECEIPT_ERROR, parseReceipt } from "@/lib/capture/api";
import { cropToLines, normalizePhoto, type Photo } from "@/lib/capture/image";
import { discardPhotos } from "@/lib/capture/discard";
import { useAction, useRepoQuery } from "@/lib/data/hooks";
import { useSession } from "@/lib/session";

type Step = { at: "photo" } | { at: "crop"; photo: Photo } | { at: "reading" } | { at: "review"; lines: ReceiptLine[] } | { at: "done"; stocked: number; ticked: number };

export default function ReceiptScreen() {
  const today = todayIn();
  const { household } = useSession();
  const action = useAction();
  const [step, setStep] = useState<Step>({ at: "photo" });
  const [crop, setCrop] = useState({ top: 0.1, bottom: 0.75 });
  const [error, setError] = useState<string | null>(null);

  // The photo is only needed until it's been read, or the screen is left.
  const [photo, setPhoto] = useState<string | null>(null);
  useEffect(() => () => discardPhotos(photo ? [photo] : []), [photo]);

  const usePhoto = async (uri: string) => {
    setError(null);
    try {
      const next = await normalizePhoto(uri);
      setPhoto(next.uri);
      setStep({ at: "crop", photo: next });
    } catch {
      setError("That photo couldn't be opened. Try another one.");
    }
  };
  const choose = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
    if (!r.canceled && r.assets[0]) await usePhoto(r.assets[0].uri);
  };
  const readPhoto = async (photo: Photo) => {
    setStep({ at: "reading" });
    setError(null);
    try {
      const result = await parseReceipt(household!.id, await cropToLines(photo, crop.top, crop.bottom));
      const lines = result.ok ? await action.run((repo) => prepareReceipt(repo, result.value, today)) : undefined;
      if (lines) {
        setPhoto(null);
        return setStep({ at: "review", lines });
      }
      setError(result.ok ? null : RECEIPT_ERROR[result.error]);
    } catch {
      setError(RECEIPT_ERROR.FAILED);
    }
    setStep({ at: "crop", photo }); // keep the photo so it can be tried again
  };

  switch (step.at) {
    case "photo":
      return (
        <Screen>
          <Body muted>Lay the receipt flat in good light. You can do a long one in two photos.</Body>
          <CameraBox mode="photo" onPhoto={(uri) => void usePhoto(uri)} />
          <Button label="Choose a photo" icon="image-outline" variant="secondary" onPress={() => void choose()} />
          <ErrorText message={error} />
        </Screen>
      );
    case "crop":
      return (
        <Screen>
          <Body>Drag the lines so only the products are between them. Leave out the payment part.</Body>
          <CropLines photo={step.photo} {...crop} onChange={(top, bottom) => setCrop({ top, bottom })} />
          <ErrorText message={error ?? action.error} />
          <Button label="Read this part" icon="sparkles-outline" onPress={() => void readPhoto(step.photo)} />
          <Button label="Use another photo" variant="ghost" onPress={() => setStep({ at: "photo" })} />
          <Body small muted>
            Only the part between the lines is sent, to an AI service that reads it. The photo isn&apos;t saved.
          </Body>
        </Screen>
      );
    case "reading":
      return (
        <Screen>
          <View style={{ paddingVertical: 64, gap: 16, alignItems: "center" }}>
            <ActivityIndicator size="large" />
            <Body muted>Reading your receipt…</Body>
          </View>
        </Screen>
      );
    case "review":
      return <Review initial={step.lines} onDone={(r) => setStep({ at: "done", ...r })} />;
    case "done":
      return (
        <Screen>
          <Title>All put away</Title>
          <Body>
            {step.stocked} item{step.stocked === 1 ? "" : "s"} added to your inventory{step.ticked ? ` and ${step.ticked} ticked off your list` : ""}.
          </Body>
          <Body muted>Dates are estimates from the kind of food. Change any of them in its zone.</Body>
          <Button label="Done" onPress={() => router.back()} />
          <Button label="Read another receipt" variant="secondary" onPress={() => setStep({ at: "photo" })} />
        </Screen>
      );
  }
}

function Review({ initial, onDone }: { initial: ReceiptLine[]; onDone: (r: { stocked: number; ticked: number }) => void }) {
  const t = useTokens();
  const today = todayIn();
  const action = useAction();
  const { data: zones } = useRepoQuery(["zones"], (repo) => repo.listZones());
  const [lines, setLines] = useState(initial);
  const [editing, setEditing] = useState<string | null>(null);
  const change = (key: string, patch: Partial<ReceiptLine>) => setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const zoneName = (id: string | null) => zones?.find((z) => z.id === id)?.name ?? "choose a place";
  const count = lines.filter((l) => l.include).length;
  const open = lines.find((l) => l.key === editing);
  const unsure = initial.filter((l) => !l.include).length;

  return (
    <Screen>
      <Body muted>Tick what to put away. Tap an item to change it.</Body>
      {unsure ? (
        <Banner tone="warn" icon="help-circle-outline">
          {`${unsure} line${unsure === 1 ? " was" : "s were"} hard to read and ${unsure === 1 ? "is" : "are"} left unticked. Check ${unsure === 1 ? "it" : "them"} first.`}
        </Banner>
      ) : null}
      {zones && zones.length === 0 ? <Body muted>Add a zone on the Inventory tab first.</Body> : null}
      <Card>
        {lines.map((l, i) => (
          <View key={l.key}>
            {i ? <Divider /> : null}
            <Row>
              <Checkbox checked={l.include} label={l.name} onToggle={() => change(l.key, { include: !l.include })} />
              <View style={{ flex: 1, paddingVertical: 4, gap: 6 }}>
                <Row onPress={() => setEditing(l.key)} label={`Change ${l.name}`} style={{ paddingHorizontal: 0, minHeight: 48, paddingVertical: 0 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 17, color: l.include ? t.text : t.muted }}>
                      {l.name} <Text style={{ color: t.muted, fontSize: 15 }}>× {fmtQty(l.qty)}</Text>
                    </Text>
                    <Text style={{ fontSize: 14, color: l.zone_id ? t.muted : t.warn }}>
                      {zoneName(l.zone_id)}
                      {l.raw_text ? ` · ${l.raw_text}` : ""}
                    </Text>
                  </View>
                </Row>
                {l.match?.sure ? (
                  <Badge label="On your list" tone="accent" icon="cart-outline" />
                ) : l.match ? (
                  <Button compact variant="secondary" label={`Is this ${l.match.name} from your list?`} onPress={() => change(l.key, { match: { ...l.match!, sure: true } })} />
                ) : null}
              </View>
            </Row>
          </View>
        ))}
      </Card>
      <ErrorText message={action.error} />
      <Button label={`Put away ${count} item${count === 1 ? "" : "s"}`} icon="checkmark" busy={action.busy} disabled={count === 0} onPress={() => void action.run((repo) => applyReceipt(repo, lines, today)).then((r) => r && onDone(r))} />
      {open ? (
        <Sheet visible onClose={() => setEditing(null)} title="Change item">
          {/* A new name is a different item, so forget what the old name was linked to. */}
          <Field label="Name" value={open.name} onChangeText={(name) => change(open.key, { name, catalog_item_id: null })} maxLength={200} />
          <SectionTitle>How many</SectionTitle>
          <Stepper label="quantity" value={open.qty} min={1} onChange={(qty) => change(open.key, { qty })} />
          <SectionTitle>Where</SectionTitle>
          <ZonePicker zones={zones ?? []} value={open.zone_id} onChange={(zone_id) => change(open.key, { zone_id })} />
          {open.catalog_item_id ? null : (
            <>
              <SectionTitle>What kind of item</SectionTitle>
              <Chips label="Category" value={open.category} onChange={(category) => change(open.key, { category })} options={CATEGORY_OPTIONS} />
            </>
          )}
          {open.match?.sure ? <Button variant="ghost" label={`Not ${open.match.name} from the list`} onPress={() => change(open.key, { match: null })} /> : null}
          <Button label="Done" onPress={() => setEditing(null)} />
        </Sheet>
      ) : null}
    </Screen>
  );
}
