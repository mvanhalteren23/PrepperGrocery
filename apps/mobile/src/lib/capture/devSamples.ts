/** Made-up answers for development mode, where there is no server. */
import type { ProductInfo, ReceiptItem } from "@pantry/contracts";
import type { CaptureResult } from "./api";

const PRODUCTS: Record<string, Omit<ProductInfo, "barcode">> = {
  "0036000291452": { name: "Red lentils", brand: "Sample Foods", category: "canned", package_size: 540, package_unit: "ml", kcal_per_package: 480 },
  "4006381333931": { name: "Black beans", brand: "Sample Foods", category: "canned", package_size: 540, package_unit: "ml", kcal_per_package: 490 },
};

const wait = () => new Promise((r) => setTimeout(r, 400));

export async function devLookup(barcode: string): Promise<CaptureResult<ProductInfo | null>> {
  await wait();
  if (barcode === "73513537") return { ok: false, error: "OFFLINE" };
  const p = PRODUCTS[barcode];
  return { ok: true, value: p ? { barcode, ...p } : null };
}

export async function devReceipt(): Promise<CaptureResult<ReceiptItem[]>> {
  await wait();
  const item = (raw_text: string, name: string, category: ReceiptItem["category"], quantity: number, confidence = 0.95): ReceiptItem => ({ raw_text, name, brand: null, category, quantity, package_size: null, package_unit: null, confidence });
  return {
    ok: true,
    value: [
      item("ORG BANANAS", "Organic bananas", "produce", 6),
      item("CHDR CHS MRBL", "Marble cheddar", "dairy", 1),
      item("BNS BLK 540ML", "Black beans", "canned", 4),
      item("OAT MLK 1.75L", "Oat milk", "beverage", 2),
      item("GV XTR 22 KR", "Paper towels", "hygiene", 1, 0.4),
    ],
  };
}
