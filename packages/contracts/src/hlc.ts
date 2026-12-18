import { z } from "zod";

/**
 * Hybrid Logical Clock timestamp (SPEC 2.2), encoded so that plain string
 * comparison gives the correct order:
 *
 *   <wall_ms: 15 digits, zero-padded>-<counter: 4 hex digits>-<device_id>
 *
 * e.g. "001766080000000-0000-pixel10-matt"
 */
export const HLC_PATTERN = /^\d{15}-[0-9a-f]{4}-[A-Za-z0-9_.-]{1,64}$/;

export const HlcString = z.string().regex(HLC_PATTERN, "Invalid HLC timestamp");
export type HlcString = z.infer<typeof HlcString>;
