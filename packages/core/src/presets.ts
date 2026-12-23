/** Resolving emergency presets for a region — SPEC 3.4.1. */
import type { PresetChecklistItem, PresetPack } from "@pantry/contracts";
import { PRESET_PACKS, REGIONS } from "./presets.generated";

export interface ResolvedPreset {
  water_l_per_person_per_day: number;
  pet_water_ml_per_kg_per_day: number;
  food_days_min: number;
  food_days_max: number | null;
  default_target_days: number;
  checklist: PresetChecklistItem[];
  /** Packs used, most specific first. */
  sources: { code: string; region_name: string; version: number; source_url: string; checked_on: string }[];
}

type Region = { code: string; parent_code: string | null; name: string };

/** The region and its ancestors, most specific first. */
export function regionPath(code: string, regions: readonly Region[] = REGIONS): Region[] {
  const byCode = new Map(regions.map((r) => [r.code, r]));
  const out: Region[] = [];
  for (let r = byCode.get(code); r && !out.includes(r); r = r.parent_code ? byCode.get(r.parent_code) : undefined) out.push(r);
  return out;
}

/**
 * Numbers come from the most specific pack that defines them; checklists are the
 * union of every pack on the path, the most specific version of an item winning.
 */
export function resolvePreset(regionCode: string, packs: readonly PresetPack[] = PRESET_PACKS, regions: readonly Region[] = REGIONS): ResolvedPreset {
  const chain: { pack: PresetPack; region: Region }[] = [];
  for (const region of regionPath(regionCode, regions)) {
    const latest = new Map<string, PresetPack>();
    for (const p of packs) if (p.region_code === region.code && p.version > (latest.get(p.code)?.version ?? 0)) latest.set(p.code, p);
    for (const pack of [...latest.values()].sort((a, b) => (a.code < b.code ? -1 : 1))) chain.push({ pack, region });
  }
  if (chain.length === 0) throw new Error(`No emergency preset covers region ${regionCode}.`);
  const first = <K extends "water_l_per_person_per_day" | "pet_water_ml_per_kg_per_day" | "food_days_min" | "food_days_max" | "default_target_days">(k: K) =>
    chain.map((c) => c.pack.payload[k]).find((v) => v !== undefined);
  const checklist = new Map<string, PresetChecklistItem>();
  for (const { pack } of chain) for (const i of pack.payload.checklist) if (!checklist.has(i.preset_item_key)) checklist.set(i.preset_item_key, i);
  const water = first("water_l_per_person_per_day");
  if (water === undefined) throw new Error(`The preset for ${regionCode} has no water guidance.`);
  const foodMin = first("food_days_min") ?? 3;
  return {
    water_l_per_person_per_day: water,
    pet_water_ml_per_kg_per_day: first("pet_water_ml_per_kg_per_day") ?? 30, // SPEC 3.4.2 formula
    food_days_min: foodMin,
    food_days_max: first("food_days_max") ?? null,
    default_target_days: first("default_target_days") ?? foodMin,
    checklist: [...checklist.values()],
    sources: chain.map(({ pack, region }) => ({ code: pack.code, region_name: region.name, version: pack.version, source_url: pack.source_url, checked_on: pack.checked_on })),
  };
}
