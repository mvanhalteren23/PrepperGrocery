/** Product barcodes — SPEC 3.2 (UPC-A, UPC-E, EAN-13, EAN-8). */

export type BarcodeType = "upc_a" | "upc_e" | "ean13" | "ean8";

/** Last digit check shared by every GTIN length. */
export function hasValidCheckDigit(code: string): boolean {
  if (!/^\d+$/.test(code)) return false;
  let sum = 0;
  for (let i = code.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(code[i]) * w;
  return (10 - (sum % 10)) % 10 === Number(code.at(-1));
}

/** UPC-E is a shortened UPC-A: put the dropped zeros back. */
function expandUpcE(code: string): string | null {
  // Scanners report 6 digits, or 7 (with the number system), or 8 (with the check digit too).
  const ns = code.length >= 7 ? code[0]! : "0";
  const d = code.length === 6 ? code : code.slice(1, 7);
  if (d.length !== 6 || (ns !== "0" && ns !== "1")) return null;
  const [a, b, c, x, y, last] = d as unknown as [string, string, string, string, string, string];
  const body =
    last <= "2" ? `${a}${b}${last}0000${c}${x}${y}` : last === "3" ? `${a}${b}${c}00000${x}${y}` : last === "4" ? `${a}${b}${c}${x}00000${y}` : `${a}${b}${c}${x}${y}0000${last}`;
  for (let check = 0; check < 10; check++) {
    const full = `${ns}${body}${check}`;
    if (hasValidCheckDigit(full)) return code.length === 8 && Number(code[7]) !== check ? null : full;
  }
  return null;
}

/**
 * One form per product: 13 digits (UPC-A gets a leading zero) or 8 for EAN-8. Returns
 * null for a misread code. Without a type, 8 digits are read as EAN-8, then UPC-E.
 */
export function normalizeBarcode(raw: string, type?: BarcodeType | string): string | null {
  const code = raw.replace(/[\s-]/g, "");
  if (!/^\d{6,14}$/.test(code)) return null;
  if (type === "upc_e" || code.length === 6 || code.length === 7) {
    if (code.length > 8) return normalizeBarcode(code);
    const a = expandUpcE(code);
    return a && `0${a}`;
  }
  if (code.length === 8) {
    if (hasValidCheckDigit(code)) return code;
    return type === "ean8" ? null : normalizeBarcode(code, "upc_e");
  }
  const padded = code.length === 14 && code.startsWith("0") ? code.slice(1) : code.padStart(13, "0");
  return padded.length === 13 && hasValidCheckDigit(padded) ? padded : null;
}

/**
 * Codes a store prints itself (deli, bakery, weighed meat and produce). They carry a
 * weight or price, so the same item gets a different code each time: never remember them.
 */
export function isStoreCode(barcode: string): boolean {
  return barcode.length === 13 ? /^(2|02|04)/.test(barcode) : barcode.startsWith("0") || barcode.startsWith("2");
}
