/** Local notifications on this phone (SPEC 3.3.3). Nothing goes through a push server. */
import * as Notifications from "expo-notifications";

const CHANNEL = "reminders";
const DIGEST_PREFIX = "digest-";

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

/** Android 13+ only shows the permission prompt once a channel exists. */
async function channel() {
  await Notifications.setNotificationChannelAsync(CHANNEL, { name: "Pantry reminders", importance: Notifications.AndroidImportance.DEFAULT });
}

export async function canNotify(): Promise<boolean> {
  return (await Notifications.getPermissionsAsync()).granted;
}

export async function askToNotify(): Promise<boolean> {
  await channel();
  if (await canNotify()) return true;
  return (await Notifications.requestPermissionsAsync()).granted;
}

/** Replace every scheduled morning digest with these. */
export async function scheduleDigests(digests: readonly { date: string; title: string; body: string }[], minuteOfDay: number): Promise<void> {
  await channel();
  const wanted = new Set(digests.map((d) => DIGEST_PREFIX + d.date));
  for (const n of await Notifications.getAllScheduledNotificationsAsync()) {
    if (n.identifier.startsWith(DIGEST_PREFIX) && !wanted.has(n.identifier)) await Notifications.cancelScheduledNotificationAsync(n.identifier);
  }
  for (const d of digests) {
    const [y, m, day] = d.date.split("-").map(Number) as [number, number, number];
    const id = DIGEST_PREFIX + d.date;
    await Notifications.cancelScheduledNotificationAsync(id);
    await Notifications.scheduleNotificationAsync({
      identifier: id,
      content: { title: d.title, body: d.body, data: { url: "/" } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(y, m - 1, day, Math.floor(minuteOfDay / 60), minuteOfDay % 60), channelId: CHANNEL },
    });
  }
}

export async function notifyNow(n: { title: string; body: string }, url: "/emergency"): Promise<void> {
  await channel();
  await Notifications.scheduleNotificationAsync({ content: { ...n, data: { url } }, trigger: { channelId: CHANNEL } });
}

/** Calls back with the screen to open when a reminder is tapped, including the tap that started the app. */
export function onReminderTap(open: (url: "/" | "/emergency") => void): () => void {
  const handle = (r: Notifications.NotificationResponse | null) => {
    const url = r?.notification.request.content.data?.url;
    if (url === "/" || url === "/emergency") open(url);
  };
  void Notifications.getLastNotificationResponseAsync().then(async (r) => {
    handle(r);
    await Notifications.clearLastNotificationResponseAsync();
  });
  const sub = Notifications.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}
