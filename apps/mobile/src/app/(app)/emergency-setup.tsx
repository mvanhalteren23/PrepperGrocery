/** Who we're preparing for and how fast to build the kit (SPEC 3.4.0). Used for setup and for later changes. */
import type { BuildPace, EmergencyProfile } from "@pantry/contracts";
import { DEFAULT_BUILD_WEEKS, REGIONS, addDays, dailyNeeds, daysBetween, resolvePreset, todayIn } from "@pantry/core";
import { addAllMissing, saveEmergencyProfile } from "@pantry/sync";
import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { Body, Button, Card, Chips, Divider, ErrorText, Field, IconButton, Row, Screen, SectionTitle, Stepper, fmtQty } from "@/components/ui";
import { useAction, useRepoQuery } from "@/lib/data/hooks";
import { askToNotify } from "@/lib/reminders/notifier";
import { getReminderPrefs, setReminderPrefs } from "@/lib/reminders/prefs";

const PACES: { value: BuildPace; label: string; body: string }[] = [
  { value: "DRIP", label: "A little each shop", body: "A couple of emergency items sit on your grocery list. When you've put one away, the next one appears." },
  { value: "OVER_TIME", label: "In bundles", body: "A themed bundle is added every week or two until you're done, such as water first, then food." },
  { value: "ONE_BIG_BUY", label: "All at once", body: "One separate shopping list with everything you're missing." },
];
const DAYS = [3, 7, 14, 21, 30];
const WEEKS = [4, 8, 12, 26];
const BUDGETS = [25, 50, 100, 200];

export default function EmergencySetup() {
  const { data, error } = useRepoQuery([], (repo) => repo.getEmergencyProfile());
  if (!data) return <Screen>{error ? <ErrorText message={error} /> : <Body muted>Loading…</Body>}</Screen>;
  return <Form initial={data} />;
}

function Form({ initial }: { initial: EmergencyProfile }) {
  const today = todayIn();
  const action = useAction();
  const isNew = !initial.onboarded_on;
  const [p, setP] = useState(initial);
  const [custom, setCustom] = useState(DAYS.includes(initial.target_days) ? null : String(initial.target_days));
  const set = (patch: Partial<EmergencyProfile>) => setP((cur) => ({ ...cur, ...patch }));
  const preset = resolvePreset(p.region_code);
  const needs = dailyNeeds(p, preset);
  const days = custom === null ? p.target_days : Number(custom);
  const daysOk = Number.isInteger(days) && days >= 1 && days <= 365;
  const pace = PACES.find((x) => x.value === p.build_pace)!;
  const weeksLeft = p.target_completion_date ? Math.round(daysBetween(today, p.target_completion_date) / 7) : DEFAULT_BUILD_WEEKS;

  const save = () =>
    action
      .run(async (repo) => {
        const { onboarded_on: _set, last_bundle_on: _last, ...answers } = p;
        await saveEmergencyProfile(repo, { ...answers, target_days: days }, today);
        if (p.build_pace === "ONE_BIG_BUY" && (isNew || initial.build_pace !== "ONE_BIG_BUY")) await addAllMissing(repo, today, "BUILD_LIST");
        if (isNew && !getReminderPrefs().enabled && (await askToNotify())) setReminderPrefs({ enabled: true });
        return true;
      })
      .then((ok) => ok && router.back());

  return (
    <Screen>
      <SectionTitle>People</SectionTitle>
      <Card>
        {(
          [
            ["adults", "Adults"],
            ["children", "Children"],
            ["infants", "Infants"],
          ] as const
        ).map(([k, label], i) => (
          <View key={k}>
            {i ? <Divider /> : null}
            <Row style={{ paddingLeft: 16, justifyContent: "space-between" }}>
              <Body>{label}</Body>
              <Stepper label={label.toLowerCase()} value={p[k]} onChange={(n) => set({ [k]: n })} />
            </Row>
          </View>
        ))}
      </Card>

      <SectionTitle right={<Button compact variant="ghost" icon="add" label="Add a pet" onPress={() => set({ pet_weights_kg: [...p.pet_weights_kg, 10] })} />}>Pets</SectionTitle>
      {p.pet_weights_kg.length ? (
        <Card>
          {p.pet_weights_kg.map((kg, i) => (
            <View key={i}>
              {i ? <Divider /> : null}
              <Row style={{ paddingLeft: 16 }}>
                <View style={{ flex: 1 }}>
                  <Body>Pet {i + 1}</Body>
                </View>
                <Stepper label={`weight of pet ${i + 1}`} value={kg} min={1} format={(n) => `${fmtQty(n)} kg`} onChange={(n) => set({ pet_weights_kg: p.pet_weights_kg.map((x, j) => (j === i ? n : x)) })} />
                <IconButton icon="trash-outline" label={`Remove pet ${i + 1}`} onPress={() => set({ pet_weights_kg: p.pet_weights_kg.filter((_, j) => j !== i) })} />
              </Row>
            </View>
          ))}
        </Card>
      ) : (
        <Body small muted>
          Pets need water too, based on their weight.
        </Body>
      )}
      <Body small muted>
        For medical or dietary needs, add your own items to the checklist afterwards.
      </Body>

      <SectionTitle>Where you live</SectionTitle>
      <Chips
        label="Region"
        value={p.region_code}
        onChange={(code) => {
          set({ region_code: code, ...(isNew ? { target_days: resolvePreset(code).default_target_days } : {}) });
          if (isNew) setCustom(null);
        }}
        options={REGIONS.map((r) => ({ value: r.code, label: r.code === "CA" ? "Elsewhere in Canada" : r.name }))}
      />

      <SectionTitle>Days to prepare for</SectionTitle>
      <Chips
        label="Days to prepare for"
        value={custom === null ? String(p.target_days) : "custom"}
        onChange={(v) => {
          if (v === "custom") setCustom(String(p.target_days));
          else {
            setCustom(null);
            set({ target_days: Number(v) });
          }
        }}
        options={[...DAYS.map((d) => ({ value: String(d), label: `${d} days` })), { value: "custom", label: "Other" }]}
      />
      {custom !== null ? <Field label="Number of days (1 to 365)" value={custom} onChangeText={setCustom} keyboardType="number-pad" /> : null}
      <Chips
        label="Weather"
        value={String(p.heat_multiplier)}
        onChange={(v) => set({ heat_multiplier: v === "2" ? 2 : 1 })}
        options={[
          { value: "1", label: "Normal weather" },
          { value: "2", label: "Hot: double the water" },
        ]}
      />
      {daysOk ? (
        <Body muted>
          That&apos;s {fmtQty(Math.ceil(needs.water_l * days * 10 - 1e-6) / 10)} L of water and about {Math.round(needs.kcal * days).toLocaleString("en-CA")} calories of food.
        </Body>
      ) : null}

      <SectionTitle>Food in the everyday pantry</SectionTitle>
      <Chips
        label="Count everyday pantry food"
        value={p.include_daily_pantry ? "yes" : "no"}
        onChange={(v) => set({ include_daily_pantry: v === "yes" })}
        options={[
          { value: "no", label: "Don't count it" },
          { value: "yes", label: "Count what keeps" },
        ]}
      />

      <SectionTitle>How to build it</SectionTitle>
      <Chips label="Build pace" value={p.build_pace} onChange={(v) => set({ build_pace: v })} options={PACES} />
      <Body small muted>
        {pace.body}
      </Body>
      {p.build_pace === "DRIP" ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Body>Items on the list at once</Body>
          <Stepper label="emergency items at once" value={p.drip_items_on_list} min={1} onChange={(n) => set({ drip_items_on_list: Math.min(10, n) })} />
        </View>
      ) : null}
      {p.build_pace === "OVER_TIME" ? (
        <>
          <Chips
            label="How often"
            value={String(p.bundle_interval_days)}
            onChange={(v) => set({ bundle_interval_days: v === "14" ? 14 : 7 })}
            options={[
              { value: "7", label: "Every week" },
              { value: "14", label: "Every 2 weeks" },
            ]}
          />
          <Body>Limit each bundle by</Body>
          <Chips
            label="Limit each bundle by"
            value={p.budget_per_bundle_cents ? "budget" : "date"}
            onChange={(v) => set(v === "budget" ? { budget_per_bundle_cents: 5000 } : { budget_per_bundle_cents: null })}
            options={[
              { value: "date", label: "Finish date" },
              { value: "budget", label: "Budget" },
            ]}
          />
          {p.budget_per_bundle_cents ? (
            <>
              <Chips label="Budget per bundle" value={String(p.budget_per_bundle_cents / 100)} onChange={(v) => set({ budget_per_bundle_cents: Number(v) * 100 })} options={BUDGETS.map((b) => ({ value: String(b), label: `$${b}` }))} />
              <Body small muted>
                Uses rough prices, so a bundle may cost a bit more or less.
              </Body>
            </>
          ) : (
            <Chips label="Finish in" value={String(weeksLeft)} onChange={(v) => set({ target_completion_date: addDays(today, Number(v) * 7) })} options={WEEKS.map((w) => ({ value: String(w), label: `${w} weeks` }))} />
          )}
        </>
      ) : null}

      <ErrorText message={action.error} />
      <Button label={isNew ? "Finish setup" : "Save"} icon="checkmark" busy={action.busy} disabled={!daysOk} onPress={() => void save()} />
    </Screen>
  );
}
