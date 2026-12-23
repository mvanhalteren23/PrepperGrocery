import * as Print from "expo-print";

/** Opens Android's print screen, which can also save as PDF. */
export async function printHtml(html: string): Promise<void> {
  await Print.printAsync({ html });
}
