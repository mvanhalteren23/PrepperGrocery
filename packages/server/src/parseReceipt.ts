/** parse-receipt: photo in, product list out (SPEC 3.2, 5, 6). The photo is never stored. */
import { MAX_RECEIPT_BASE64, ParseReceiptRequest, type CaptureErrorCode } from "@pantry/contracts";
import { cleanReceiptItems } from "@pantry/core";
import { fail, readJson } from "./http";
import { ModelBusyError, type ModelResult, type VisionModel } from "./model";

export interface ReceiptDeps {
  /** Null until a model key has been added to the project's secrets. */
  model: VisionModel | null;
  /** Calls the begin_model_run RPC as the signed-in person. */
  begin(household_id: string, kind: "RECEIPT", model: string): Promise<{ id: string } | { error: string }>;
  finish(run: { id: string; input_tokens: number; output_tokens: number; cost_cents: number; latency_ms: number; validated: boolean }): Promise<void>;
  now: () => number;
}

function guardError(message: string): CaptureErrorCode {
  if (message.includes("DAILY_LIMIT")) return "DAILY_LIMIT";
  if (message.includes("MONTHLY_CAP")) return "MONTHLY_CAP";
  if (message.includes("not allowed")) return "NOT_ALLOWED";
  return "FAILED";
}

export async function handleParseReceipt(req: Request, deps: ReceiptDeps): Promise<Response> {
  const body = ParseReceiptRequest.safeParse(await readJson(req, MAX_RECEIPT_BASE64 + 1000));
  if (!body.success) return fail("BAD_REQUEST");
  if (!deps.model) return fail("NOT_SET_UP");

  const run = await deps.begin(body.data.household_id, "RECEIPT", deps.model.id);
  if ("error" in run) return fail(guardError(run.error));

  const started = deps.now();
  let result: ModelResult | null = null;
  let error: CaptureErrorCode | null = null;
  try {
    result = await deps.model.readReceipt({ base64: body.data.image_base64, media_type: body.data.media_type });
  } catch (e) {
    error = e instanceof ModelBusyError ? "BUSY" : "FAILED";
  }
  const items = cleanReceiptItems(result?.output);
  await deps
    .finish({ id: run.id, input_tokens: result?.input_tokens ?? 0, output_tokens: result?.output_tokens ?? 0, cost_cents: result?.cost_cents ?? 0, latency_ms: Math.round(deps.now() - started), validated: items.length > 0 })
    .catch(() => undefined);
  if (error) return fail(error);
  return items.length ? Response.json({ items }) : fail("UNREADABLE");
}
