// Loads preset packs from supabase/presets/*.vN.json, expanding "include" files.
// Used by scripts/gen-presets.mjs (writes the seed migration) and by the contracts tests.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const PRESETS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "presets");

export const REGIONS = [
  { code: "CA", parent_code: null, name: "Canada" },
  { code: "CA-BC", parent_code: "CA", name: "British Columbia" },
];

export function loadPacks(dir = PRESETS_DIR) {
  return readdirSync(dir)
    .filter((f) => /^[A-Z0-9_]+\.v\d+\.json$/.test(f))
    .sort()
    .map((file) => {
      const raw = JSON.parse(readFileSync(join(dir, file), "utf8"));
      const included = (raw.include ?? []).flatMap((inc) => JSON.parse(readFileSync(join(dir, inc), "utf8")));
      const own = raw.payload.checklist ?? [];
      const ownKeys = new Set(own.map((i) => i.preset_item_key));
      const checklist = [...included.filter((i) => !ownKeys.has(i.preset_item_key)), ...own];
      const keys = checklist.map((i) => i.preset_item_key);
      const dup = keys.find((k, i) => keys.indexOf(k) !== i);
      if (dup) throw new Error(`${file}: duplicate preset_item_key ${dup}`);
      const { include: _include, ...pack } = raw;
      return { file, ...pack, payload: { ...raw.payload, checklist } };
    });
}
