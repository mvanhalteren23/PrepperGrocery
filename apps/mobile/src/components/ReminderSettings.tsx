/** This phone's reminders: morning digest time and quiet hours (SPEC 3.3.3). */
import { useState } from "react";
import { View } from "react-native";
import { askToNotify } from "@/lib/reminders/notifier";
import { formatMinute, getReminderPrefs, setReminderPrefs, type ReminderPrefs } from "@/lib/reminders/prefs";
import { Body, Button, ErrorText, Stepper, Title } from "./ui";

const DAY = 24 * 60;
const wrap = (m: number) => (m + DAY) % DAY;

export function ReminderSettings() {
  const [prefs, setPrefs] = useState(getReminderPrefs);
  const [error, setError] = useState<string | null>(null);
  const save = (patch: Partial<ReminderPrefs>) => setPrefs(setReminderPrefs(patch));

  const turnOn = async () => {
    setError(null);
    if (await askToNotify()) save({ enabled: true });
    else setError("Notifications are turned off for this app. Turn them on in your phone's settings, then try again.");
  };

  const time = (label: string, name: string, key: "digestAt" | "quietFrom" | "quietTo") => (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Body>{label}</Body>
      <Stepper label={name} value={prefs[key]} min={-30} step={30} format={formatMinute} onChange={(m) => save({ [key]: wrap(m) })} />
    </View>
  );

  return (
    <>
      <Title>Reminders</Title>
      <Body muted>One message in the morning about food to use, supplies to rotate and things running low. You&apos;re told right away only if emergency supplies drop.</Body>
      {prefs.enabled ? (
        <>
          {time("Morning message", "morning message time", "digestAt")}
          {time("Quiet from", "quiet hours start", "quietFrom")}
          {time("Quiet until", "quiet hours end", "quietTo")}
          <Button label="Turn off reminders" variant="secondary" onPress={() => save({ enabled: false })} />
        </>
      ) : (
        <Button label="Turn on reminders" icon="notifications-outline" onPress={() => void turnOn()} />
      )}
      <ErrorText message={error} />
    </>
  );
}
