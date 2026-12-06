import { ApiError, GoogleGenAI } from "@google/genai";

/*
 * A tiny interface between our pipeline and the LLM vendor.
 *  - Tests swap in a fake client (no network, no cost, deterministic).
 *  - Changing provider later means writing one new class, not touching the pipeline.
 */

export interface LlmMessage {
  role: "user" | "model";
  text: string;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  /** JSON Schema the response must follow (structured output). */
  jsonSchema?: unknown;
}

export interface LlmReply {
  /** Raw text of the model's reply (expected to be JSON). */
  text: string;
  /** The model that actually answered (may be a fallback). */
  model: string;
}

export interface LlmClient {
  generateJson(request: LlmRequest): Promise<LlmReply>;
}

/** No usable API key configured → the question endpoint is unavailable (HTTP 503). */
export class LlmNotConfiguredError extends Error {
  constructor(message = "The LLM is not configured: set GEMINI_API_KEY in server/.env") {
    super(message);
    this.name = "LlmNotConfiguredError";
  }
}

/** The LLM call itself failed (network, quota, invalid key, blocked...) → HTTP 502. */
export class LlmRequestError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "LlmRequestError";
  }
}

/**
 * Models to try, in order. Override with GEMINI_MODEL (comma-separated for a chain,
 * e.g. "gemini-3.8-flash,gemini-3.5-flash-lite").
 *
 * Why "lite" by default: in live tests the full Flash models were often overloaded
 * (503 "high demand") or timed out after ~28s, while flash-lite answered in ~1.5s and
 * got every single-table question right. Translating to a small JSON intent doesn't
 * need the biggest model. ("gemini-flash-latest" is not served on the v1 API: 404.)
 */
export const DEFAULT_GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Failures where another model may well succeed: rate limit, server error, overload,
 * timeout, or a network error (no status). NOT 400/401/403/404: a bad request or a bad
 * key fails the same way on every model, so we stop immediately.
 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const isRetryable = (error: LlmRequestError) =>
  error.status === undefined || RETRYABLE_STATUS.has(error.status);

/** 400 "The specified schema produces a constraint that has too many states..." */
const isSchemaRejection = (error: LlmRequestError) =>
  error.status === 400 && /schema/i.test(error.message);

/** Treat empty values and template placeholders ("YOUR_API_KEY") as "not set". */
function configured(value: string | undefined): string | undefined {
  const v = value?.trim();
  if (!v || /^your[_-]/i.test(v) || /placeholder|xxx|changeme/i.test(v)) return undefined;
  return v;
}

export class GeminiClient implements LlmClient {
  private readonly ai: GoogleGenAI;
  readonly models: string[];

  constructor(apiKey: string, models: string | string[]) {
    this.models = Array.isArray(models) ? models : [models];
    if (this.models.length === 0) throw new Error("GeminiClient needs at least one model");
    this.ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: REQUEST_TIMEOUT_MS } });
  }

  /** Try each model in order; move on only for failures another model could avoid. */
  async generateJson(request: LlmRequest): Promise<LlmReply> {
    let lastError: LlmRequestError | undefined;
    for (const model of this.models) {
      try {
        return { text: await this.callModel(model, request), model };
      } catch (error) {
        lastError = error as LlmRequestError;
        // Gemini can refuse a response schema it finds too complex. Plain JSON mode
        // still works: the prompt describes the format and Zod validates the result.
        if (request.jsonSchema && isSchemaRejection(lastError)) {
          console.warn(`Gemini model ${model} rejected the response schema; retrying in plain JSON mode`);
          try {
            return { text: await this.callModel(model, { ...request, jsonSchema: undefined }), model };
          } catch (retryError) {
            lastError = retryError as LlmRequestError;
          }
        }
        if (!isRetryable(lastError)) throw lastError;
        console.warn(`Gemini model ${model} unavailable (${lastError.status ?? "network"}), trying next`);
      }
    }
    throw lastError!;
  }

  private async callModel(model: string, { system, messages, jsonSchema }: LlmRequest): Promise<string> {
    try {
      const response = await this.ai.models.generateContent({
        model,
        contents: messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
        config: {
          systemInstruction: system,
          // Translation task: we want the most likely answer, not creativity.
          temperature: 0,
          responseMimeType: "application/json",
          ...(jsonSchema ? { responseJsonSchema: jsonSchema } : {})
        }
      });

      const text = response.text;
      if (!text) {
        // e.g. blocked by safety filters: deterministic, so not worth another model (status 400)
        const reason = response.candidates?.[0]?.finishReason ?? "no text returned";
        throw new LlmRequestError(`The LLM returned an empty response (${reason})`, 400);
      }
      return text;
    } catch (error) {
      if (error instanceof LlmRequestError) throw error;
      if (error instanceof ApiError) {
        // Keep the vendor message server-side only (see controller); it can be long.
        throw new LlmRequestError(`Gemini API error ${error.status}: ${error.message}`, error.status);
      }
      throw new LlmRequestError(`Gemini request failed: ${(error as Error).message}`);
    }
  }
}

let client: LlmClient | null = null;

/** Lazily create the client, so the server still starts (schema, intent endpoints) without a key. */
export function getLlmClient(): LlmClient {
  if (client) return client;
  const apiKey = configured(process.env.GEMINI_API_KEY);
  if (!apiKey) throw new LlmNotConfiguredError();
  const fromEnv = configured(process.env.GEMINI_MODEL)
    ?.split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  client = new GeminiClient(apiKey, fromEnv?.length ? fromEnv : DEFAULT_GEMINI_MODELS);
  return client;
}
