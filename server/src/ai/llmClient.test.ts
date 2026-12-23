import { ApiError } from "@google/genai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GeminiClient, LlmRequestError, parseList } from "./llmClient";

const REQUEST = { system: "s", messages: [{ role: "user" as const, text: "q" }] };

/** Replace the SDK call with a fake that behaves per model name. No network. */
function clientWith(models: string[], behaviour: Record<string, () => unknown>) {
  const client = new GeminiClient("test-key", models);
  const calls: string[] = [];
  const sdk = (client as unknown as { clients: { models: { generateContent: unknown } }[] }).clients[0].models;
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

  it.each([400, 401, 403, 404])("stops immediately on %i (same result on every model, with one key)", async (status) => {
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
    const sdk = (client as unknown as { clients: { models: object }[] }).clients[0].models;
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

describe("GeminiClient with several API keys", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** `behaviour` per "key/model", e.g. "1/a" = first key, model a. Default: works. */
  function withKeys(keys: number, behaviour: Record<string, () => unknown>) {
    const client = new GeminiClient(Array.from({ length: keys }, (_, i) => `secret-${i + 1}`), ["a", "b"]);
    const calls: string[] = [];
    (client as unknown as { clients: { models: object }[] }).clients.forEach((sdk, i) => {
      vi.spyOn(sdk.models as { generateContent: (a: { model: string }) => Promise<unknown> }, "generateContent")
        .mockImplementation(async ({ model }) => {
          calls.push(`${i + 1}/${model}`);
          return (behaviour[`${i + 1}/${model}`] ?? ok("{}"))();
        });
    });
    return { client, calls };
  }
  const invalidKey = () => {
    throw new ApiError({ message: "API key not valid. Please pass a valid API key.", status: 400 });
  };

  it("over its limit → same model with the next key, before a weaker model", async () => {
    const { client, calls } = withKeys(3, { "1/a": fail(429), "2/a": fail(429) });
    await expect(client.generateJson(REQUEST)).resolves.toMatchObject({ model: "a" });
    expect(calls).toEqual(["1/a", "2/a", "3/a"]);
  });

  it("every key over its limit → next model, starting with the first key again", async () => {
    const { client, calls } = withKeys(2, { "1/a": fail(429), "2/a": fail(429) });
    await expect(client.generateJson(REQUEST)).resolves.toMatchObject({ model: "b" });
    expect(calls).toEqual(["1/a", "2/a", "1/b"]);
  });

  it("an overloaded model is not tried with every key", async () => {
    const { client, calls } = withKeys(3, { "1/a": fail(503) });
    await client.generateJson(REQUEST);
    expect(calls).toEqual(["1/a", "1/b"]);
  });

  it("remembers a limit for a minute, then uses the key first again", async () => {
    vi.useFakeTimers();
    const behaviour: Record<string, () => unknown> = { "1/a": fail(429) };
    const { client, calls } = withKeys(2, behaviour);
    await client.generateJson(REQUEST);
    await client.generateJson(REQUEST);
    expect(calls).toEqual(["1/a", "2/a", "2/a"]); // no wasted call the second time
    behaviour["1/a"] = ok("{}");
    vi.advanceTimersByTime(60_001);
    await client.generateJson(REQUEST);
    expect(calls.at(-1)).toBe("1/a");
  });

  it.each([["invalid", invalidKey], ["forbidden", fail(403)]])("skips an %s key", async (_name, broken) => {
    const { client, calls } = withKeys(2, { "1/a": broken });
    await expect(client.generateJson(REQUEST)).resolves.toMatchObject({ model: "a" });
    expect(calls).toEqual(["1/a", "2/a"]);
  });

  it("a bad request stops at once, whatever the number of keys", async () => {
    const { client, calls } = withKeys(3, { "1/a": fail(400) });
    await expect(client.generateJson(REQUEST)).rejects.toMatchObject({ status: 400 });
    expect(calls).toEqual(["1/a"]);
  });

  it("never logs a key", async () => {
    const { client } = withKeys(2, { "1/a": fail(429), "2/a": invalidKey });
    await client.generateJson(REQUEST);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("secret");
  });
});

describe("parseList", () => {
  it("splits, trims, and drops blanks, placeholders and repeats", () => {
    expect(parseList(" k1, k2 ,,k1, YOUR_API_KEY ")).toEqual(["k1", "k2"]);
    expect(parseList(undefined)).toEqual([]);
  });
});
