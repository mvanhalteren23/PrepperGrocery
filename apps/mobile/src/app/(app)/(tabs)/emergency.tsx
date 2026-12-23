/** Emergency readiness: how many days we're covered, what's missing and what to rotate (SPEC 3.4). */
import type { CatalogItem } from "@pantry/contracts";
import { bottleneckLine, gapKeyOf, isSilenced, isSnoozed, kitListHtml, kitListSignature, readinessHeadline, todayIn, wholeDays, type RotationEntry } from "@pantry/core";
import { addAllMissing, loadEmergency, moveToDaily, replaceLot, saveEmergencyProfile, snoozeReminder, type EmergencyState } from "@pantry/sync";
import { router } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { ItemFactsSheet, Meter, rotationLabel } from "@/components/emergency";
import { formatDate } from "@/components/pantry";
import { Badge, Banner, Body, Button, Card, Divider, ErrorText, Row, Screen, SectionTitle, Sheet, Title, fmtQty, useTokens } from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";
import { printHtml } from "@/lib/printKitList";
import { setPrinted } from "@/lib/reminders/prefs";
import { useSession } from "@/lib/session";

export default function EmergencyScreen() {
  const today = todayIn();
  const { data, error } = useRepoQuery(["emergency", "lots", "zones", "catalog", "grocery", "notifications"], (repo) => loadEmergency(repo, today), [today]);
  if (!data) return <Screen>{error ? <ErrorText message={error} /> : <Body muted>Loading…</Body>}</Screen>;
  return data.profile.onboarded_on ? <Dashboard s={data} /> : <Intro s={data} />;
}

function Intro({ s }: { s: EmergencyState }) {
  return (
    <Screen>
      <Title>Be ready for an emergency</Title>
      <Body>
        Tell the app who lives here and it works out how much water and food you need, checks it against what you already have, and adds what&apos;s missing to your grocery list a little at a time.
      </Body>
      <Body muted>
        Uses guidance from {s.preset.sources.map((x) => x.region_name).join(" and ")}. It takes about a minute.
      </Body>
      <Button label="Set up" icon="arrow-forward" onPress={() => router.push("/emergency-setup")} />
    </Screen>
  );
}

function Dashboard({ s }: { s: EmergencyState }) {
  const t = useTokens();
  const { household } = useSession();
  const action = useAction();
  const [facts, setFacts] = useState<CatalogItem | null>(null);
  const [showEstimates, setShowEstimates] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { readiness: r, score, today } = s;
  const dayCount = (d: number) => `${wholeDays(d)} of ${r.target_days} days`;
  const itemOf = (id: string) => s.items.find((i) => i.id === id) ?? null;
  const rotation = s.rotation.filter((e) => !isSilenced(s.states, "rotate", e.lot_id, today));
  const reviews = s.checklist.filter((e) => e.needed && e.review_due).length;

  const print = () =>
    action.run(async () => {
      await printHtml(kitListHtml({ ...s, household: household?.name ?? "Our household" }));
      setPrinted(kitListSignature(s), today);
    });

  return (
    <Screen>
      <Card style={{ padding: 16, gap: 16 }}>
        <View style={{ gap: 4 }}>
          <Title>{readinessHeadline(r).split(" · ")[0]}</Title>
          <Body muted>{bottleneckLine(r, s.gaps)}</Body>
        </View>
        <Meter label="Water" value={dayCount(r.water_days)} fraction={r.water_days / r.target_days} detail={`${fmtQty(Math.floor(r.water_l * 10) / 10)} L of ${fmtQty(Math.ceil(r.water_needed_l * 10 - 1e-6) / 10)} L`} />
        <Meter label="Food" value={dayCount(r.food_days)} fraction={r.food_days / r.target_days} detail={`${Math.round(r.kcal).toLocaleString("en-CA")} of ${Math.round(r.kcal_needed).toLocaleString("en-CA")} calories`} />
        <Meter label="Essentials" value={`${score.percent}%`} fraction={score.required ? score.satisfied / score.required : 1} detail={`${score.satisfied} of ${score.required} checklist items`} />
      </Card>

      {r.unsized_water.length ? (
        <Banner tone="warn" icon="water-outline" actions={r.unsized_water.map((i) => <Button key={i.id} compact variant="secondary" label={`Size of ${i.name}`} onPress={() => setFacts(itemOf(i.id))} />)}>
          Some water isn&apos;t counted because we don&apos;t know how big the package is.
        </Banner>
      ) : null}
      {r.estimated_items.length ? (
        <Banner tone="neutral" icon="calculator-outline" actions={<Button compact variant="ghost" label="Enter calories" onPress={() => setShowEstimates(true)} />}>
          {`Calories are estimated for ${r.estimated_items.length} item${r.estimated_items.length === 1 ? "" : "s"}.`}
        </Banner>
      ) : null}
      <ErrorText message={action.error} />
      {message ? <Banner icon="checkmark-circle" actions={<Button compact variant="ghost" label="OK" onPress={() => setMessage(null)} />}>{message}</Banner> : null}

      <BuildCard s={s} onMessage={setMessage} />

      {rotation.length ? <RotationCard entries={rotation} s={s} onMessage={setMessage} /> : null}

      <Card>
        <Row label="Open checklist" onPress={() => router.push("/checklist")} style={{ paddingHorizontal: 16 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 17, color: t.text }}>Checklist</Text>
            <Body small muted>
              {score.required - score.satisfied === 0 ? "Everything is ready" : `${score.required - score.satisfied} still to get`}
              {reviews ? ` · ${reviews} due for a yearly check` : ""}
            </Body>
          </View>
          <Button compact variant="ghost" label="Open" onPress={() => router.push("/checklist")} />
        </Row>
        <Divider />
        <Row style={{ paddingHorizontal: 16 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 17, color: t.text }}>Paper copy</Text>
            <Body small muted>
              Every item, place and date, plus a blank emergency plan to fill in
            </Body>
          </View>
          <Button compact variant="ghost" label="Print or save" busy={action.busy} onPress={() => void print()} />
        </Row>
        <Divider />
        <Row style={{ paddingHorizontal: 16 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 17, color: t.text }}>Household and pace</Text>
            <Body small muted>
              {describeHousehold(s)}
            </Body>
          </View>
          <Button compact variant="ghost" label="Change" onPress={() => router.push("/emergency-setup")} />
        </Row>
      </Card>

      <Body small muted>
        Based on {s.preset.sources.map((x) => `${x.region_name} guidance (checked ${formatDate(x.checked_on, today)})`).join(" and ")}: {s.preset.water_l_per_person_per_day} L of water per person per day.
      </Body>

      {showEstimates ? (
        <Sheet visible onClose={() => setShowEstimates(false)} title="Estimated calories">
          <Body muted>Enter the real figure from the label for a more accurate count.</Body>
          {r.estimated_items.map((i) => (
            <Button
              key={i.id}
              variant="secondary"
              label={i.name}
              onPress={() => {
                setShowEstimates(false);
                setFacts(itemOf(i.id));
              }}
            />
          ))}
        </Sheet>
      ) : null}
      {facts ? <ItemFactsSheet item={facts} onClose={() => setFacts(null)} /> : null}
    </Screen>
  );
}

function describeHousehold({ profile: p }: EmergencyState): string {
  const n = (c: number, one: string, many = `${one}s`) => (c ? `${c} ${c === 1 ? one : many}` : null);
  return [n(p.adults, "adult"), n(p.children, "child", "children"), n(p.infants, "infant"), n(p.pet_weights_kg.length, "pet"), `${p.target_days} days`].filter(Boolean).join(" · ");
}

/** What the app will put on the list next, by pace. */
function BuildCard({ s, onMessage }: { s: EmergencyState; onMessage: (m: string) => void }) {
  const t = useTokens();
  const action = useAction();
  const { profile: p, today } = s;
  const emergency = s.mainRows.filter((r) => r.reasons.includes("EMERGENCY_BUILD") || r.reasons.includes("EMERGENCY_GAP"));
  const open = emergency.filter((r) => !r.is_checked && !isSnoozed(r, today));
  const waiting = emergency.filter((r) => r.is_checked && gapKeyOf(r, s.checklist));
  const next = p.build_pace === "OVER_TIME" ? s.bundles[0] : undefined;
  const all = (where: "BUILD_LIST" | "MAIN_LIST") =>
    void action.run((repo) => addAllMissing(repo, today, where)).then((n) => {
      if (n === undefined) return;
      const list = where === "BUILD_LIST" ? "Emergency kit build list" : "grocery list";
      onMessage(n ? `Added ${n} item${n === 1 ? "" : "s"} to your ${list}.` : `Everything missing is already on a list.`);
    });

  if (s.gaps.length === 0) return <Banner icon="shield-checkmark">Your kit is complete. We&apos;ll tell you when something needs rotating.</Banner>;
  return (
    <View style={{ gap: 8 }}>
      <SectionTitle>Building your kit</SectionTitle>
      <Card style={{ padding: 16, gap: 10 }}>
        {p.build_pace === "DRIP" ? (
          <Body>{p.paused ? "Paused. Nothing new will be added to your list." : `We keep up to ${p.drip_items_on_list} emergency item${p.drip_items_on_list === 1 ? "" : "s"} on your grocery list.`}</Body>
        ) : p.build_pace === "OVER_TIME" ? (
          <Body>
            {p.paused
              ? "Paused. Nothing new will be added to your list."
              : next
                ? `Next: ${next.theme} on ${formatDate(next.date, today)}, then ${s.bundles.length - 1} more ${p.bundle_interval_days === 7 ? "weekly" : "two-weekly"} bundle${s.bundles.length === 2 ? "" : "s"}.`
                : "Everything missing is already on your list."}
          </Body>
        ) : (
          <Body>Get everything in one trip with a separate shopping list.</Body>
        )}
        {next && !p.paused ? (
          <Body small muted>
            {next.lines.map((l) => `${l.name} × ${fmtQty(l.qty)}`).join(", ")}
          </Body>
        ) : null}
        {open.length ? (
          <Body small muted>
            On your list now: {open.map((r) => r.name).join(", ")}
          </Body>
        ) : null}
        {waiting.length ? (
          <Text style={{ fontSize: 14, color: t.warn }}>In the cart, not put away yet: {waiting.map((r) => r.name).join(", ")}</Text>
        ) : null}
        <ErrorText message={action.error} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {p.build_pace === "ONE_BIG_BUY" ? (
            <Button compact label={s.buildList ? "Update the shopping list" : "Make the shopping list"} busy={action.busy} onPress={() => all("BUILD_LIST")} />
          ) : (
            <>
              <Button compact variant="secondary" label={p.paused ? "Resume" : "Pause"} icon={p.paused ? "play" : "pause"} onPress={() => void action.run((repo) => saveEmergencyProfile(repo, { paused: !p.paused }, today))} />
              <Button compact variant="ghost" label="Add all missing to list" busy={action.busy} onPress={() => all("MAIN_LIST")} />
            </>
          )}
        </View>
      </Card>
    </View>
  );
}

/** Stored items to replace soon (SPEC 3.3.2). */
function RotationCard({ entries, s, onMessage }: { entries: readonly RotationEntry[]; s: EmergencyState; onMessage: (m: string) => void }) {
  const t = useTokens();
  const action = useAction();
  const zone = (id: string) => s.zones.find((z) => z.id === id)?.name ?? "";
  return (
    <View style={{ gap: 8 }}>
      <SectionTitle>Rotate soon</SectionTitle>
      <Card>
        {entries.map((e, i) => (
          <View key={e.lot_id}>
            {i ? <Divider /> : null}
            <View style={{ padding: 16, gap: 8 }}>
              <Text style={{ fontSize: 17, color: t.text }}>
                {e.item_name} <Text style={{ color: t.muted }}>× {fmtQty(e.qty_packages)} · {zone(e.zone_id)}</Text>
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Badge label={rotationLabel(e)} tone={e.expired ? "danger" : e.days_left < 0 ? "warn" : "neutral"} icon="calendar-outline" />
                {e.swap === "ON_LIST" ? <Badge label="Replacement on your list" tone="accent" icon="cart-outline" /> : e.swap === "BOUGHT" ? <Badge label="Replacement bought" tone="accent" icon="checkmark" /> : null}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {e.swap === "NONE" || e.swap === "REMOVED" ? <Button compact variant="secondary" label="Add replacement" onPress={() => void action.run((repo) => replaceLot(repo, e.lot_id))} /> : null}
                {e.expired ? (
                  <Button compact variant="ghost" label="Thrown out" onPress={() => void action.run((repo) => repo.recordEvent({ event_type: "EXPIRE", lot_id: e.lot_id, delta_qty: -e.qty_packages }))} />
                ) : (
                  <Button
                    compact
                    variant={e.swap === "BOUGHT" ? "primary" : "ghost"}
                    label="Move to pantry"
                    onPress={() => void action.run((repo) => moveToDaily(repo, s.lots.filter((l) => l.id === e.lot_id))).then((z) => z && onMessage(`Moved ${e.item_name} to ${z}.`))}
                  />
                )}
                <Button compact variant="ghost" label="Remind me in a week" onPress={() => void action.run((repo) => snoozeReminder(repo, "rotate", e.lot_id, 7, s.today))} />
              </View>
            </View>
          </View>
        ))}
      </Card>
      <ErrorText message={action.error} />
    </View>
  );
}
