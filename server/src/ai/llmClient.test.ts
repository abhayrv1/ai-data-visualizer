import { ApiError } from "@google/genai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GeminiClient, LlmRequestError } from "./llmClient";

const REQUEST = { system: "s", messages: [{ role: "user" as const, text: "q" }] };

/** Replace the SDK call with a fake that behaves per model name. No network. */
function clientWith(models: string[], behaviour: Record<string, () => unknown>) {
  const client = new GeminiClient("test-key", models);
  const calls: string[] = [];
  const sdk = (client as unknown as { ai: { models: { generateContent: unknown } } }).ai.models;
  vi.spyOn(sdk as { generateContent: (a: { model: string }) => Promise<unknown> }, "generateContent")
    .mockImplementation(async ({ model }) => {
      calls.push(model);
      return behaviour[model]();
    });
  return { client, calls };
}

const fail = (status: number) => () => {
  throw new ApiError({ message: `status ${status}`, status });
};
const ok = (text: string) => () => ({ text });

describe("GeminiClient model fallback", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("uses the first model when it works", async () => {
    const { client, calls } = clientWith(["a", "b"], { a: ok('{"x":1}'), b: ok("{}") });
    await expect(client.generateJson(REQUEST)).resolves.toEqual({ text: '{"x":1}', model: "a" });
    expect(calls).toEqual(["a"]);
  });

  it.each([429, 500, 503, 504])("falls back to the next model on %i", async (status) => {
    const { client, calls } = clientWith(["a", "b"], { a: fail(status), b: ok("{}") });
    await expect(client.generateJson(REQUEST)).resolves.toEqual({ text: "{}", model: "b" });
    expect(calls).toEqual(["a", "b"]);
  });

  it.each([400, 401, 403, 404])("stops immediately on %i (same result on every model)", async (status) => {
    const { client, calls } = clientWith(["a", "b"], { a: fail(status), b: ok("{}") });
    await expect(client.generateJson(REQUEST)).rejects.toMatchObject({ status });
    expect(calls).toEqual(["a"]);
  });

  it("throws the last error when every model is unavailable", async () => {
    const { client, calls } = clientWith(["a", "b"], { a: fail(503), b: fail(504) });
    await expect(client.generateJson(REQUEST)).rejects.toSatisfy((e) => {
      expect(e).toBeInstanceOf(LlmRequestError);
      expect((e as LlmRequestError).status).toBe(504);
      return true;
    });
    expect(calls).toEqual(["a", "b"]);
  });

  it("retries the same model without the schema when Gemini rejects the schema", async () => {
    const client = new GeminiClient("test-key", ["a", "b"]);
    const sdk = (client as unknown as { ai: { models: object } }).ai.models;
    const seen: { model: string; hasSchema: boolean }[] = [];
    vi.spyOn(sdk as { generateContent: (a: { model: string; config: { responseJsonSchema?: unknown } }) => Promise<unknown> }, "generateContent")
      .mockImplementation(async ({ model, config }) => {
        seen.push({ model, hasSchema: config.responseJsonSchema !== undefined });
        if (config.responseJsonSchema) {
          throw new ApiError({ message: "The specified schema produces a constraint that has too many states", status: 400 });
        }
        return { text: "{}" };
      });

    await expect(client.generateJson({ ...REQUEST, jsonSchema: { type: "object" } })).resolves.toEqual({ text: "{}", model: "a" });
    expect(seen).toEqual([
      { model: "a", hasSchema: true },
      { model: "a", hasSchema: false }
    ]);
  });

  it("treats an empty reply as non-retryable", async () => {
    const { client, calls } = clientWith(["a", "b"], { a: ok(""), b: ok("{}") });
    await expect(client.generateJson(REQUEST)).rejects.toThrow("empty response");
    expect(calls).toEqual(["a"]);
  });
});
