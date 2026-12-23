/** Barcode lookup and receipt reading through the Edge Functions (SPEC 5). Both need a connection. */
import { CaptureErrorBody, LookupBarcodeResponse, ParseReceiptResponse, type CaptureErrorCode, type ProductInfo, type ReceiptItem } from "@pantry/contracts";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { DEV_DATA } from "../devMode";
import { supabase } from "../supabase";
import { devLookup, devReceipt } from "./devSamples";

export type CaptureFailure = CaptureErrorCode | "OFFLINE";
export type CaptureResult<T> = { ok: true; value: T } | { ok: false; error: CaptureFailure };

async function call(name: string, body: object): Promise<CaptureResult<unknown>> {
  const { data, error } = await supabase.functions.invoke<unknown>(name, { body });
  if (!error) return { ok: true, value: data };
  if (error instanceof FunctionsHttpError) {
    const parsed = CaptureErrorBody.safeParse(await (error.context as Response).json().catch(() => null));
    return { ok: false, error: parsed.success ? parsed.data.error : (error.context as Response).status === 404 ? "NOT_SET_UP" : "FAILED" };
  }
  return { ok: false, error: "OFFLINE" };
}

export async function lookupBarcode(barcode: string): Promise<CaptureResult<ProductInfo | null>> {
  if (DEV_DATA) return devLookup(barcode);
  const r = await call("lookup-barcode", { barcode });
  if (!r.ok) return r;
  const parsed = LookupBarcodeResponse.safeParse(r.value);
  return parsed.success ? { ok: true, value: parsed.data.product } : { ok: false, error: "FAILED" };
}

export async function parseReceipt(household_id: string, image_base64: string): Promise<CaptureResult<ReceiptItem[]>> {
  if (DEV_DATA) return devReceipt();
  const r = await call("parse-receipt", { household_id, image_base64, media_type: "image/jpeg" });
  if (!r.ok) return r;
  const parsed = ParseReceiptResponse.safeParse(r.value);
  return parsed.success ? { ok: true, value: parsed.data.items } : { ok: false, error: "FAILED" };
}

export const RECEIPT_ERROR: Record<CaptureFailure, string> = {
  OFFLINE: "Reading a receipt needs a connection. Try again when you're back online.",
  SIGNED_OUT: "Sign in again to read receipts.",
  NOT_ALLOWED: "You don't have permission to add items to this household.",
  DAILY_LIMIT: "You've reached today's limit of 30 scans. Try again tomorrow, or add items by hand.",
  MONTHLY_CAP: "This month's spending limit for reading photos has been reached. You can still add items by hand.",
  NOT_SET_UP: "Receipt reading isn't switched on yet. It needs an AI key added to the project.",
  BUSY: "The reader is busy. Wait a minute and try again.",
  UNREADABLE: "No products could be read. Try a flatter, brighter photo with the item lines filling the frame.",
  BAD_REQUEST: "That photo couldn't be used. Try taking it again.",
  FAILED: "Something went wrong reading the receipt. Try again.",
};
