import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Share } from "react-native";

/** Android's share sheet with plain text. */
export async function shareText(message: string): Promise<void> {
  await Share.share({ message });
}

/** Android's share sheet with a file, written to this app's cache first. */
export async function shareCsv(name: string, text: string): Promise<void> {
  const file = new File(Paths.cache, name);
  file.create({ overwrite: true });
  file.write(text);
  await Sharing.shareAsync(file.uri, { mimeType: "text/csv", dialogTitle: name });
}
