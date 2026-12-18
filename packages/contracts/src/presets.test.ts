import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM helper shared with scripts/gen-presets.mjs
import { loadPacks } from "../../../scripts/presets.mjs";
import { PresetPack } from "./presets";

type Loaded = { file: string } & Record<string, unknown>;
const packs = (loadPacks() as Loaded[]).map(({ file, ...pack }) => ({ file, pack }));

describe("bundled preset packs (SPEC 3.4.1)", () => {
  it("ships the BC and federal packs", () => {
    expect(packs.map((p) => p.file).sort()).toEqual(["CA_BC.v1.json", "CA_FED.v1.json"]);
  });

  it.each(packs)("$file matches the PresetPack contract", ({ pack }) => {
    const parsed = PresetPack.safeParse(pack);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it("carries the figures checked against the official pages", () => {
    const byCode = Object.fromEntries(packs.map(({ pack }) => [pack.code, PresetPack.parse(pack)]));
    expect(byCode.CA_FED!.payload).toMatchObject({ water_l_per_person_per_day: 4, food_days_min: 3, default_target_days: 3 });
    expect(byCode.CA_BC!.payload).toMatchObject({
      water_l_per_person_per_day: 4,
      pet_water_ml_per_kg_per_day: 30,
      food_days_min: 3,
      food_days_max: 7,
      default_target_days: 7,
    });
  });

  it("only uses DOCUMENT items for confirmations, never quantities of records", () => {
    for (const { pack } of packs) {
      for (const item of PresetPack.parse(pack).payload.checklist) {
        if (item.category === "DOCUMENTS") expect(item.item_type, item.preset_item_key).toBe("DOCUMENT");
      }
    }
  });
});
