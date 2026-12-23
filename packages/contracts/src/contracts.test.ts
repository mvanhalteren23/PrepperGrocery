import { describe, expect, it } from "vitest";
import {
  Barcode,
  EmergencyProfile,
  ParseReceiptRequest,
  HlcString,
  InventoryEvent,
  PatchFieldOp,
  PresetPack,
  SyncPushRequest,
  VisionItem,
  normalizeItemName,
  reviewBand,
} from "./index";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HLC = "001766080000000-0000-pixel-matt";

const baseEvent = {
  id: U(1),
  household_id: U(2),
  lot_id: U(3),
  actor_user_id: U(4),
  source: "MANUAL",
  client_op_id: U(5),
  occurred_at_hlc: HLC,
};

describe("HLC string", () => {
  it("accepts a well-formed timestamp", () => {
    expect(HlcString.safeParse(HLC).success).toBe(true);
  });
  it("rejects bad shapes", () => {
    for (const bad of ["", "1766080000000-0000-dev", "001766080000000-zz00-dev", "001766080000000-0000-"]) {
      expect(HlcString.safeParse(bad).success).toBe(false);
    }
  });
});

describe("InventoryEvent", () => {
  it("parses each valid event type", () => {
    const ok = [
      { ...baseEvent, event_type: "ADD", delta_qty: 2 },
      { ...baseEvent, event_type: "CONSUME", delta_qty: -0.5 },
      { ...baseEvent, event_type: "ADJUST", delta_qty: -1 },
      { ...baseEvent, event_type: "EXPIRE", delta_qty: -1 },
      { ...baseEvent, event_type: "SET", set_qty: 0 },
      { ...baseEvent, event_type: "TRANSFER", to_lot_id: U(9), delta_qty: 1 },
    ];
    for (const e of ok) expect(InventoryEvent.safeParse(e).success, e.event_type).toBe(true);
  });

  it("rejects wrong-signed deltas and bad transfers", () => {
    const bad = [
      { ...baseEvent, event_type: "ADD", delta_qty: -1 },
      { ...baseEvent, event_type: "CONSUME", delta_qty: 1 },
      { ...baseEvent, event_type: "ADJUST", delta_qty: 0 },
      { ...baseEvent, event_type: "SET", set_qty: -1 },
      { ...baseEvent, event_type: "TRANSFER", to_lot_id: U(3), delta_qty: 1 },
      { ...baseEvent, event_type: "TRANSFER", to_lot_id: U(9), delta_qty: 0 },
    ];
    for (const e of bad) expect(InventoryEvent.safeParse(e).success, JSON.stringify(e)).toBe(false);
  });
});

describe("Sync ops", () => {
  it("refuses patches to server-owned fields", () => {
    const op = {
      op: "patch",
      client_op_id: U(10),
      household_id: U(2),
      hlc: HLC,
      table: "inventory_lots",
      row_id: U(3),
      field: "cached_qty_packages",
      value: 5,
    };
    expect(PatchFieldOp.safeParse(op).success).toBe(false);
    expect(PatchFieldOp.safeParse({ ...op, field: "zone_id", value: U(11) }).success).toBe(true);
  });

  it("caps a push batch at 500 ops", () => {
    const op = {
      op: "delete",
      client_op_id: U(10),
      household_id: U(2),
      hlc: HLC,
      table: "staples",
      row_id: U(3),
    };
    expect(SyncPushRequest.safeParse({ ops: Array(500).fill(op) }).success).toBe(true);
    expect(SyncPushRequest.safeParse({ ops: Array(501).fill(op) }).success).toBe(false);
    expect(SyncPushRequest.safeParse({ ops: [] }).success).toBe(false);
  });
});

describe("VisionItem — not seen is not eaten", () => {
  const item = {
    catalog_item_id: U(20),
    canonical_name: "Greek yogurt",
    brand: null,
    category: "dairy",
    estimated_packages: 0,
    fill_level: null,
    visible_date: null,
    visible_date_type: null,
    bounding_box: [100, 100, 200, 200],
    confidence: 0.9,
    diff_action: "CONSUMED",
    prior_spot_visibility: "VISIBLE_EMPTY",
    delta_packages: -1,
  };

  it("allows CONSUMED when the old spot is visibly empty", () => {
    expect(VisionItem.safeParse(item).success).toBe(true);
  });
  it("rejects CONSUMED when the item was only hidden", () => {
    expect(VisionItem.safeParse({ ...item, prior_spot_visibility: "OCCLUDED" }).success).toBe(false);
    expect(VisionItem.safeParse({ ...item, prior_spot_visibility: "OUT_OF_FRAME" }).success).toBe(false);
  });
  it("requires hidden items to be NOT_VISIBLE with no quantity change", () => {
    const hidden = { ...item, prior_spot_visibility: "OCCLUDED", diff_action: "NOT_VISIBLE" };
    expect(VisionItem.safeParse({ ...hidden, delta_packages: 0 }).success).toBe(true);
    expect(VisionItem.safeParse({ ...hidden, delta_packages: -1 }).success).toBe(false);
  });
  it("rejects out-of-range bounding boxes", () => {
    expect(VisionItem.safeParse({ ...item, bounding_box: [0, 0, 1001, 10] }).success).toBe(false);
    expect(VisionItem.safeParse({ ...item, bounding_box: [300, 0, 200, 10] }).success).toBe(false);
  });
  it("bands confidence per SPEC 3.1.3", () => {
    expect(reviewBand(0.85)).toBe("PRECHECKED");
    expect(reviewBand(0.8499)).toBe("CONFIRM");
    expect(reviewBand(0.55)).toBe("CONFIRM");
    expect(reviewBand(0.5499)).toBe("POSSIBLE");
  });
});

describe("Preset pack", () => {
  it("parses the BC pack shape", () => {
    const pack = {
      code: "CA_BC",
      region_code: "CA-BC",
      version: 1,
      source_url: "https://www2.gov.bc.ca/gov/content/safety/emergency-management/preparedbc/build-an-emergency-kit-and-grab-and-go-bag",
      checked_on: "2026-12-18",
      payload: { water_l_per_person_per_day: 4, pet_water_ml_per_kg_per_day: 30, food_days_min: 3, food_days_max: 7 },
    };
    const parsed = PresetPack.parse(pack);
    expect(parsed.payload.checklist).toEqual([]);
    expect(PresetPack.safeParse({ ...pack, region_code: "bc" }).success).toBe(false);
  });
});

describe("normalizeItemName", () => {
  it("collapses case and whitespace so offline duplicates merge", () => {
    expect(normalizeItemName("  Black   Beans ")).toBe("black beans");
    expect(normalizeItemName("BLACK BEANS")).toBe(normalizeItemName("black beans"));
  });
});

describe("entities", () => {
  it("Lot requires a date exactly when date_type is not NONE", async () => {
    const { Lot } = await import("./entities");
    const base = { id: U(30), catalog_item_id: U(31), zone_id: U(32), opened_at: null, qty_packages: 2, created_at: "2026-12-18T00:00:00Z" };
    expect(Lot.safeParse({ ...base, date_value: "2027-01-01", date_type: "BEST_BEFORE" }).success).toBe(true);
    expect(Lot.safeParse({ ...base, date_value: null, date_type: "NONE" }).success).toBe(true);
    expect(Lot.safeParse({ ...base, date_value: null, date_type: "EXPIRY" }).success).toBe(false);
    expect(Lot.safeParse({ ...base, date_value: "2027-01-01", date_type: "NONE" }).success).toBe(false);
    expect(Lot.safeParse({ ...base, date_value: null, date_type: "NONE", qty_packages: -1 }).success).toBe(false);
  });
});

describe("Emergency entities (SPEC 3.4)", () => {
  const profile = {
    region_code: "CA-BC", target_days: 7, build_pace: "DRIP", drip_items_on_list: 2, target_completion_date: null, budget_per_bundle_cents: null,
    adults: 2, children: 1, infants: 0, pet_weights_kg: [20], heat_multiplier: 1, daily_kcal_target: null, include_daily_pantry: false, paused: false,
    onboarded_on: null, bundle_interval_days: 7, last_bundle_on: null,
  };
  it("accepts a new household's profile", () => expect(EmergencyProfile.parse(profile)).toEqual(profile));
  it("matches the database limits", () => {
    for (const bad of [{ target_days: 0 }, { drip_items_on_list: 11 }, { heat_multiplier: 1.5 }, { bundle_interval_days: 10 }, { pet_weights_kg: [0] }]) {
      expect(EmergencyProfile.safeParse({ ...profile, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("Capture (SPEC 3.2)", () => {
  it("barcodes are EAN-8 or 13 digits", () => {
    expect(["96385074", "0012345678905", "012345678905", "x"].map((b) => Barcode.safeParse(b).success)).toEqual([true, true, false, false]);
  });
  it("receipt images must be plain base64 JPEG for a household", () => {
    const ok = { household_id: U(1), image_base64: "A".repeat(200), media_type: "image/jpeg" };
    expect(ParseReceiptRequest.safeParse(ok).success).toBe(true);
    for (const bad of [{ image_base64: "data:image/jpeg;base64," + "A".repeat(200) }, { media_type: "text/html" }, { household_id: "x" }]) expect(ParseReceiptRequest.safeParse({ ...ok, ...bad }).success).toBe(false);
  });
});
