/** Cleaning up and matching receipt lines — SPEC 3.2, 6. */
import { ReceiptItem } from "@pantry/contracts";
import { normalizeItemName } from "@pantry/contracts";

const PAYMENT = /\b(visa|master ?card|amex|american express|interac|debit|credit|discover|card|acct|account|auth(orization)?|approv(ed|al)|terminal|contactless|cash back|tender|change due)\b/i;
const NOT_AN_ITEM = /^\W*(sub ?total|total|balance|tax|gst|pst|hst|tps|tvq|savings?|discount|coupon|points|loyalty|deposit|eco fee|bag fee|rounding|cash|change)\b/i;
/** A masked number like **** 1234. */
const MASKED = /[*xX•]{4,}[ -]?\d{2,4}\b/;
/** Any run of 7+ digits, spaces and dashes allowed: product codes, phone, account or card numbers. */
const LONG_NUMBER = /(?:\d[ -]?){6,}\d/g;

/** Card numbers are 13–19 digits and pass the Luhn check. Product codes printed on receipts mostly don't. */
function isCardNumber(s: string): boolean {
  const d = s.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = d.length - 1, dbl = false; i >= 0; i--, dbl = !dbl) {
    const n = Number(d[i]) * (dbl ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

export function looksLikePayment(s: string): boolean {
  if (MASKED.test(s) || (s.match(LONG_NUMBER) ?? []).some(isCardNumber)) return true;
  // Words like "card" also appear in products (birthday card), so on their own they need a number beside them.
  return PAYMENT.test(s) && /\d{4,}|\*{2,}/.test(s.replace(LONG_NUMBER, ""));
}

/**
 * Keep only valid product lines. Anything that looks like card or payment data is
 * dropped before the result leaves the server; any other long number is blanked.
 * Repeated lines for the same product are added together.
 */
export function cleanReceiptItems(raw: unknown): ReceiptItem[] {
  const list = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(list)) return [];
  const out = new Map<string, ReceiptItem>();
  for (const r of list) {
    const parsed = ReceiptItem.safeParse(r);
    if (!parsed.success) continue;
    const i = parsed.data;
    if ([i.raw_text, i.name, i.brand ?? ""].some(looksLikePayment) || NOT_AN_ITEM.test(i.name) || NOT_AN_ITEM.test(i.raw_text)) continue;
    const blank = (t: string) => t.replace(LONG_NUMBER, " ").replace(/\s+/g, " ").trim();
    const item = { ...i, name: blank(i.name), brand: i.brand && (blank(i.brand) || null), raw_text: blank(i.raw_text) };
    if (!item.name) continue;
    const key = `${normalizeItemName(item.name)}|${normalizeItemName(item.brand ?? "")}|${item.package_size ?? ""}`;
    const same = out.get(key);
    out.set(key, same ? { ...same, quantity: same.quantity + item.quantity, confidence: Math.min(same.confidence, item.confidence) } : item);
  }
  return [...out.values()].slice(0, 150);
}

// ------------------------------------------------------------------ matching

const FILLER = new Set(["organic", "org", "fresh", "large", "small", "medium", "pack", "box", "bag", "the", "of", "and", "with", "in", "a"]);

function words(name: string): Set<string> {
  const plain = normalizeItemName(name)
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ");
  const out = new Set<string>();
  for (const w of plain.split(" ")) {
    if (!w || FILLER.has(w) || /^\d/.test(w)) continue;
    out.add(w.length > 3 ? w.replace(/(?<=(s|x|z|ch|sh|to))es$|(?<!s)s$/, "").replace(/ie$/, "y") : w);
  }
  return out;
}

/** 0–1: how alike two product names are, ignoring size, filler words and plurals. */
export function nameSimilarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return normalizeItemName(a) === normalizeItemName(b) ? 1 : 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return (2 * both) / (x.size + y.size);
}

/** At or above this the match is applied; between the two it's only suggested. "Milk" vs "almond milk" is 0.67. */
export const SURE_MATCH = 0.8;
export const POSSIBLE_MATCH = 0.5;

export interface NameMatch {
  id: string;
  name: string;
  sure: boolean;
}

/** Pair each line with at most one target, best matches first, never using a target twice. */
export function matchNames(lines: readonly { name: string }[], targets: readonly { id: string; name: string }[]): (NameMatch | null)[] {
  const pairs = lines
    .flatMap((l, line) => targets.map((t, target) => ({ line, target, score: nameSimilarity(l.name, t.name) })))
    .filter((p) => p.score >= POSSIBLE_MATCH)
    .sort((a, b) => b.score - a.score || a.line - b.line || a.target - b.target);
  const out: (NameMatch | null)[] = lines.map(() => null);
  const used = new Set<number>();
  for (const p of pairs) {
    if (out[p.line] || used.has(p.target)) continue;
    used.add(p.target);
    out[p.line] = { ...targets[p.target]!, sure: p.score >= SURE_MATCH };
  }
  return out;
}
