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

export interface LlmClient {
  readonly model: string;
  /** Returns the raw text of the model's reply (expected to be JSON). */
  generateJson(request: LlmRequest): Promise<string>;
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

/** Moving alias for the newest Flash model; override with GEMINI_MODEL. */
export const DEFAULT_GEMINI_MODEL = "gemini-flash-latest";
const REQUEST_TIMEOUT_MS = 30_000;

/** Treat empty values and template placeholders ("YOUR_API_KEY") as "not set". */
function configured(value: string | undefined): string | undefined {
  const v = value?.trim();
  if (!v || /^your[_-]/i.test(v) || /placeholder|xxx|changeme/i.test(v)) return undefined;
  return v;
}

export class GeminiClient implements LlmClient {
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string, public readonly model: string) {
    this.ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: REQUEST_TIMEOUT_MS } });
  }

  async generateJson({ system, messages, jsonSchema }: LlmRequest): Promise<string> {
    try {
      const response = await this.ai.models.generateContent({
        model: this.model,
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
        const reason = response.candidates?.[0]?.finishReason ?? "no text returned";
        throw new LlmRequestError(`The LLM returned an empty response (${reason})`);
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
  const model = configured(process.env.GEMINI_MODEL) ?? DEFAULT_GEMINI_MODEL;
  client = new GeminiClient(apiKey, model);
  return client;
}
