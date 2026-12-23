/** lookup-barcode: shared cache, then Open Food Facts (SPEC 3.2, 5). */
import { LookupBarcodeRequest, ProductInfo } from "@pantry/contracts";
import { hasValidCheckDigit, isStoreCode, productFromOpenFoodFacts } from "@pantry/core";
import { fail, readJson } from "./http";

const DAY = 86_400_000;
/** Products change rarely; a missing one may be added by someone soon. */
const FOUND_DAYS = 90;
const MISSING_DAYS = 7;
const FIELDS = "code,product_name,product_name_en,brands,quantity,product_quantity,product_quantity_unit,categories_tags,nutriments";

export interface BarcodeDeps {
  getCached(barcode: string): Promise<{ payload: unknown; fetched_at: string } | null>;
  putCached(row: { barcode: string; payload: { product: ProductInfo | null }; source: string; fetched_at: string }): Promise<void>;
  fetch: typeof fetch;
  /** Open Food Facts asks every app to identify itself with a way to get in touch. */
  userAgent: string;
  now: () => Date;
}

export async function handleLookupBarcode(req: Request, deps: BarcodeDeps): Promise<Response> {
  const body = LookupBarcodeRequest.safeParse(await readJson(req, 1000));
  if (!body.success || !hasValidCheckDigit(body.data.barcode)) return fail("BAD_REQUEST");
  const { barcode } = body.data;
  if (isStoreCode(barcode)) return Response.json({ product: null });

  const cached = await deps.getCached(barcode).catch(() => null);
  const known = ProductInfo.nullable().safeParse((cached?.payload as { product?: unknown } | undefined)?.product);
  if (cached && known.success) {
    const age = deps.now().getTime() - Date.parse(cached.fetched_at);
    if (age < (known.data ? FOUND_DAYS : MISSING_DAYS) * DAY) return Response.json({ product: known.data });
  }

  let product: ProductInfo | null;
  try {
    const res = await deps.fetch(`https://world.openfoodfacts.org/api/v2/product/${barcode}.json?fields=${FIELDS}`, {
      headers: { "User-Agent": deps.userAgent, Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 404) product = null;
    else if (!res.ok) return known.success && known.data ? Response.json({ product: known.data }) : fail(res.status === 429 || res.status === 503 ? "BUSY" : "FAILED");
    else {
      const data = (await res.json()) as { status?: unknown; product?: Record<string, unknown> };
      const mapped = data.status === 0 || !data.product ? null : productFromOpenFoodFacts(barcode, data.product);
      const valid = ProductInfo.nullable().safeParse(mapped);
      product = valid.success ? valid.data : null;
    }
  } catch {
    // An old answer beats none.
    return known.success && known.data ? Response.json({ product: known.data }) : fail("FAILED");
  }
  await deps.putCached({ barcode, payload: { product }, source: "openfoodfacts", fetched_at: deps.now().toISOString() }).catch(() => undefined);
  return Response.json({ product });
}
