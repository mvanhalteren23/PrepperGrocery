// The web build is a development preview: reminders exist only on phones.
export const canNotify = async (): Promise<boolean> => false;
export const askToNotify = async (): Promise<boolean> => false;
export async function scheduleDigests(_digests: readonly { date: string; title: string; body: string }[], _minuteOfDay: number): Promise<void> {}
export async function notifyNow(_n: { title: string; body: string }, _url: "/emergency"): Promise<void> {}
export function onReminderTap(_open: (url: "/" | "/emergency") => void): () => void {
  return () => undefined;
}
