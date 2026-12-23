/** Barcode lookup and receipt reading — SPEC 3.2, 5. */
import { z } from "zod";
import { ItemCategory } from "./enums";

/** Codes are stored as GTIN-13 (UPC-A with a leading zero) or EAN-8. */
export const Barcode = z.string().regex(/^(\d{8}|\d{13})$/);

export const ProductInfo = z.object({
  barcode: Barcode,
  name: z.string().min(1).max(200),
  brand: z.string().max(120).nullable(),
  category: ItemCategory,
  package_size: z.number().positive().nullable(),
  package_unit: z.enum(["g", "ml"]).nullable(),
  kcal_per_package: z.number().nonnegative().nullable(),
});
export type ProductInfo = z.infer<typeof ProductInfo>;

export const LookupBarcodeRequest = z.object({ barcode: Barcode });
export const LookupBarcodeResponse = z.object({ product: ProductInfo.nullable() });
export type LookupBarcodeResponse = z.infer<typeof LookupBarcodeResponse>;

/** One line of a receipt, as read by the model. */
export const ReceiptItem = z.object({
  /** The line as printed, e.g. "ORG BNS BLK 15OZ". */
  raw_text: z.string().max(200),
  name: z.string().min(1).max(200),
  brand: z.string().max(120).nullable(),
  category: ItemCategory,
  /** Packages bought. */
  quantity: z.number().positive().max(999),
  package_size: z.number().positive().nullable(),
  package_unit: z.enum(["g", "ml", "count"]).nullable(),
  confidence: z.number().min(0).max(1),
});
export type ReceiptItem = z.infer<typeof ReceiptItem>;

export const ReceiptOutput = z.object({ items: z.array(ReceiptItem).max(150) });
export type ReceiptOutput = z.infer<typeof ReceiptOutput>;

/** About 4 MB of JPEG, well above a cropped receipt. */
export const MAX_RECEIPT_BASE64 = 5_500_000;

export const ParseReceiptRequest = z.object({
  household_id: z.uuid(),
  image_base64: z.string().min(100).max(MAX_RECEIPT_BASE64).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  media_type: z.literal("image/jpeg"),
});
export type ParseReceiptRequest = z.infer<typeof ParseReceiptRequest>;
export const ParseReceiptResponse = ReceiptOutput;

/** Why a capture request failed, so the app can say something useful. */
export const CaptureErrorCode = z.enum(["BAD_REQUEST", "SIGNED_OUT", "NOT_ALLOWED", "DAILY_LIMIT", "MONTHLY_CAP", "NOT_SET_UP", "BUSY", "UNREADABLE", "FAILED"]);
export type CaptureErrorCode = z.infer<typeof CaptureErrorCode>;
export const CaptureErrorBody = z.object({ error: CaptureErrorCode });
