import { File, Paths } from "expo-file-system";

/** Delete temporary photo files. Only ever touches this app's cache, never the person's gallery. */
export function discardPhotos(uris: readonly string[]): void {
  for (const uri of uris) {
    if (!uri.startsWith(Paths.cache.uri)) continue;
    try {
      const f = new File(uri);
      if (f.exists) f.delete();
    } catch {
      // Android clears the cache by itself eventually.
    }
  }
}
