import type { CaptureErrorCode } from "@pantry/contracts";

const STATUS: Record<CaptureErrorCode, number> = { BAD_REQUEST: 400, SIGNED_OUT: 401, NOT_ALLOWED: 403, DAILY_LIMIT: 429, MONTHLY_CAP: 402, NOT_SET_UP: 503, BUSY: 503, UNREADABLE: 422, FAILED: 502 };

export function fail(error: CaptureErrorCode): Response {
  return Response.json({ error }, { status: STATUS[error] });
}

/** The JSON body, or null if it isn't JSON or is larger than allowed. */
export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  if (req.method !== "POST" || Number(req.headers.get("content-length") ?? 0) > maxBytes) return null;
  const text = await req.text();
  if (text.length > maxBytes) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
