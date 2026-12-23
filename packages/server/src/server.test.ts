import { describe, expect, it, vi } from "vitest";
import { ModelBusyError, claudeModel, handleLookupBarcode, handleParseReceipt, type BarcodeDeps, type ModelResult, type ReceiptDeps } from "./index";

const CODE = "0036000291452";
const post = (body: unknown) => new Request("http://x/", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const read = async (r: Response) => [r.status, await r.json()] as [number, { product?: unknown; error?: string; items?: { name: string }[] }];

describe("lookup-barcode", () => {
  const NOW = new Date("2026-12-23T12:00:00Z");
  const off = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
  const beans = { status: 1, product: { product_name: "Black beans", quantity: "540 ml", categories_tags: ["en:canned-foods"] } };
  const setup = (fetcher: ReturnType<typeof off>, cached: Awaited<ReturnType<BarcodeDeps["getCached"]>> = null) => {
    const put = vi.fn<BarcodeDeps["putCached"]>(async () => undefined);
    return { put, deps: { getCached: async () => cached, putCached: put, fetch: fetcher, userAgent: "Test/1 (me)", now: () => NOW } satisfies BarcodeDeps };
  };
  const stored = { barcode: CODE, name: "Old name", brand: null, category: "canned", package_size: null, package_unit: null, kcal_per_package: null };
  const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

  it("asks Open Food Facts once, identifies itself, and stores the answer", async () => {
    const f = off(beans);
    const { deps, put } = setup(f);
    expect(await read(await handleLookupBarcode(post({ barcode: CODE }), deps))).toMatchObject([200, { product: { name: "Black beans", package_size: 540 } }]);
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toMatch(/^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/0036000291452\.json\?fields=/);
    expect((init!.headers as Record<string, string>)["User-Agent"]).toBe("Test/1 (me)");
    expect(put.mock.calls[0]![0]).toMatchObject({ barcode: CODE, payload: { product: { name: "Black beans" } } });
  });
  it("uses the cache while it's fresh: 90 days if found, 7 if not", async () => {
    const f = off(beans);
    const run = async (payload: unknown, days: number) => {
      f.mockClear();
      const [, body] = await read(await handleLookupBarcode(post({ barcode: CODE }), setup(f, { payload, fetched_at: ago(days) }).deps));
      return [f.mock.calls.length, (body.product as { name: string } | null)?.name];
    };
    expect(await run({ product: stored }, 89)).toEqual([0, "Old name"]);
    expect(await run({ product: stored }, 91)).toEqual([1, "Black beans"]);
    expect(await run({ product: null }, 6)).toEqual([0, undefined]);
    expect(await run({ product: null }, 8)).toEqual([1, "Black beans"]);
    expect(await run({ wrong: "shape" }, 1)).toEqual([1, "Black beans"]);
  });
  it("remembers a missing product, but never an outage", async () => {
    for (const f of [off({}, 404), off({ status: 0 })]) {
      const { deps, put } = setup(f);
      expect(await read(await handleLookupBarcode(post({ barcode: CODE }), deps))).toEqual([200, { product: null }]);
      expect(put).toHaveBeenCalledOnce();
    }
    for (const [status, error] of [[429, "BUSY"], [500, "FAILED"]] as const) {
      const { deps, put } = setup(off({}, status));
      expect((await read(await handleLookupBarcode(post({ barcode: CODE }), deps)))[1]).toEqual({ error });
      expect(put).not.toHaveBeenCalled();
      expect((await read(await handleLookupBarcode(post({ barcode: CODE }), setup(off({}, status), { payload: { product: stored }, fetched_at: ago(200) }).deps)))[1].product).toMatchObject({ name: "Old name" });
    }
  });
  it("refuses bad codes and doesn't look up a store's own labels", async () => {
    const f = off(beans);
    for (const b of [{ barcode: "0036000291453" }, { barcode: "../admin" }, {}, "nope", "x".repeat(2000)]) expect((await handleLookupBarcode(post(b), setup(f).deps)).status).toBe(400);
    expect(await read(await handleLookupBarcode(post({ barcode: "2012340059907" }), setup(f).deps))).toSatisfy((r: [number, object]) => r[0] === 200 || r[0] === 400);
    expect(f).not.toHaveBeenCalled();
  });
});

const IMAGE = "A".repeat(400);
const HOUSE = "00000000-0000-4000-8000-000000000001";
const item = (name: string, raw_text = name) => ({ raw_text, name, brand: null, category: "canned", quantity: 1, package_size: null, package_unit: null, confidence: 0.9 });

describe("parse-receipt", () => {
  const setup = (answer: () => Promise<ModelResult>, begin: ReceiptDeps["begin"] = async () => ({ id: "run" })) => {
    const finish = vi.fn<ReceiptDeps["finish"]>(async () => undefined);
    const readReceipt = vi.fn(answer);
    let t = 0;
    return { finish, readReceipt, deps: { model: { id: "m", readReceipt }, begin: vi.fn(begin), finish, now: () => (t += 1000) } satisfies ReceiptDeps };
  };
  const ok = (output: unknown) => async () => ({ output, input_tokens: 4000, output_tokens: 900, cost_cents: 0.085 });
  const req = () => post({ household_id: HOUSE, image_base64: IMAGE, media_type: "image/jpeg" });

  it("returns products without payment lines and logs the run", async () => {
    const { deps, finish } = setup(ok({ items: [item("Black beans"), item("Visa", "VISA ****1234")] }));
    const [status, body] = await read(await handleParseReceipt(req(), deps));
    expect([status, body.items!.map((i) => i.name)]).toEqual([200, ["Black beans"]]);
    expect(finish).toHaveBeenCalledWith({ id: "run", input_tokens: 4000, output_tokens: 900, cost_cents: 0.085, latency_ms: 1000, validated: true });
  });
  it("never calls the model when the budget guard or the request says no", async () => {
    for (const [message, error, status] of [["DAILY_LIMIT", "DAILY_LIMIT", 429], ["MONTHLY_CAP", "MONTHLY_CAP", 402], ["not allowed to edit this household", "NOT_ALLOWED", 403], ["boom", "FAILED", 502]] as const) {
      const s = setup(ok({ items: [] }), async () => ({ error: message }));
      expect(await read(await handleParseReceipt(req(), s.deps))).toEqual([status, { error }]);
      expect(s.readReceipt).not.toHaveBeenCalled();
    }
    const s = setup(ok({ items: [] }));
    expect((await handleParseReceipt(post({ household_id: HOUSE, image_base64: IMAGE, media_type: "image/png" }), s.deps)).status).toBe(400);
    expect(s.deps.begin).not.toHaveBeenCalled();
    expect(await read(await handleParseReceipt(req(), { ...s.deps, model: null }))).toEqual([503, { error: "NOT_SET_UP" }]);
  });
  it("closes the run even when the model fails or the photo is unreadable", async () => {
    for (const [answer, error] of [
      [async () => Promise.reject(new ModelBusyError()), "BUSY"],
      [async () => Promise.reject(new Error("x")), "FAILED"],
      [ok(null), "UNREADABLE"],
      [ok({ items: [] }), "UNREADABLE"],
    ] as [() => Promise<ModelResult>, string][]) {
      const { deps, finish } = setup(answer);
      expect((await read(await handleParseReceipt(req(), deps)))[1]).toEqual({ error });
      expect(finish.mock.calls[0]![0]).toMatchObject({ validated: false });
    }
  });
});

describe("Claude adapter", () => {
  const reply = (body: object, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
  const image = { base64: IMAGE, media_type: "image/jpeg" as const };
  it("sends the photo with a strict output shape and prices the call", async () => {
    const f = reply({ stop_reason: "end_turn", content: [{ type: "thinking" }, { type: "text", text: '{"items":[]}' }], usage: { input_tokens: 4000, output_tokens: 900 } });
    expect(await claudeModel({ apiKey: "k", fetch: f }).readReceipt(image)).toEqual({ output: { items: [] }, input_tokens: 4000, output_tokens: 900, cost_cents: 0.085 });
    const init = f.mock.calls[0]![1]!;
    expect(init.headers).toMatchObject({ Authorization: "Bearer k", "anthropic-version": "2026-10-21" });
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ model: "claude-haiku-5-5", output_config: { format: { type: "json_schema", schema: { additionalProperties: false } } } });
    expect(body).not.toHaveProperty("temperature");
  });
  it("treats cut-off, refused or garbled answers as unreadable, and unknown models as expensive", async () => {
    for (const b of [{ stop_reason: "max_tokens", content: [{ type: "text", text: '{"items":[]}' }] }, { stop_reason: "refusal", content: [] }, { stop_reason: "end_turn", content: [{ type: "text", text: "{oops" }] }]) expect((await claudeModel({ apiKey: "k", fetch: reply(b) }).readReceipt(image)).output).toBeNull();
    const pricey = await claudeModel({ apiKey: "k", model: "new", fetch: reply({ stop_reason: "end_turn", usage: { input_tokens: 4000, output_tokens: 900 } }) }).readReceipt(image);
    expect(pricey.cost_cents).toBeGreaterThan(1);
    await expect(claudeModel({ apiKey: "k", fetch: reply({}, 529) }).readReceipt(image)).rejects.toBeInstanceOf(ModelBusyError);
    await expect(claudeModel({ apiKey: "secret-key", fetch: reply({ error: "secret-key" }, 401) }).readReceipt(image)).rejects.toThrow(/^Model request failed with status 401$/);
  });
});
