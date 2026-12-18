import { z } from "zod";
import { DateType, DiffAction, FillLevel, ItemCategory, PriorSpotVisibility } from "./enums";

/** SPEC 3.1.2 — one detected item in the model's structured output. */
export const VisionItem = z
  .object({
    catalog_item_id: z.uuid().nullable(),
    canonical_name: z.string().min(1).max(200),
    brand: z.string().max(120).nullable(),
    category: ItemCategory,
    estimated_packages: z.number().finite().nonnegative(),
    fill_level: FillLevel.nullable(),
    visible_date: z.iso.date().nullable(),
    visible_date_type: DateType.exclude(["NONE"]).nullable(),
    bounding_box: z.tuple([z.number(), z.number(), z.number(), z.number()]).refine(
      ([ymin, xmin, ymax, xmax]) =>
        [ymin, xmin, ymax, xmax].every((n) => n >= 0 && n <= 1000) && ymin <= ymax && xmin <= xmax,
      "bounding_box must be [ymin, xmin, ymax, xmax] within 0–1000",
    ),
    confidence: z.number().min(0).max(1),
    diff_action: DiffAction,
    prior_spot_visibility: PriorSpotVisibility,
    delta_packages: z.number().finite(),
  })
  // "Not seen" is never "eaten": CONSUMED requires the old spot to be visibly empty.
  .refine((i) => i.diff_action !== "CONSUMED" || i.prior_spot_visibility === "VISIBLE_EMPTY", {
    message: "CONSUMED is only allowed when prior_spot_visibility is VISIBLE_EMPTY",
    path: ["diff_action"],
  })
  // A hidden or out-of-frame item must be NOT_VISIBLE, not a quantity change.
  .refine(
    (i) =>
      !(i.prior_spot_visibility === "OCCLUDED" || i.prior_spot_visibility === "OUT_OF_FRAME") ||
      i.diff_action === "NOT_VISIBLE" ||
      i.diff_action === "UNCHANGED",
    {
      message: "Occluded or out-of-frame items must be NOT_VISIBLE or UNCHANGED",
      path: ["diff_action"],
    },
  )
  .refine((i) => i.diff_action !== "NOT_VISIBLE" || i.delta_packages === 0, {
    message: "NOT_VISIBLE items must not change quantity",
    path: ["delta_packages"],
  });
export type VisionItem = z.infer<typeof VisionItem>;

export const VisionOutput = z.object({
  items: z.array(VisionItem).max(200),
});
export type VisionOutput = z.infer<typeof VisionOutput>;

/** SPEC 3.1.3 — review sheet confidence bands. */
export function reviewBand(confidence: number): "PRECHECKED" | "CONFIRM" | "POSSIBLE" {
  if (confidence >= 0.85) return "PRECHECKED";
  if (confidence >= 0.55) return "CONFIRM";
  return "POSSIBLE";
}
