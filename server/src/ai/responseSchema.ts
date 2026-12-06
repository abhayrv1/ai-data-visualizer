import { z } from "zod";
import { QueryIntent } from "../query-engine/schema";

/*
 * What the LLM must answer with: EITHER a query intent, OR a short reason why the
 * question can't be answered with this database (e.g. it needs several tables,
 * which isn't supported yet, or it isn't about the data at all).
 *
 * Giving the model an honest "I can't" option matters: without it, it is forced to
 * invent an intent for questions it can't answer, and the user gets a wrong chart.
 */
export const LlmResponse = z
  .strictObject({
    intent: QueryIntent.optional(),
    unanswerable: z.string().trim().min(1).max(300).optional()
  })
  .refine((r) => (r.intent ? 1 : 0) + (r.unanswerable ? 1 : 0) === 1, {
    message: 'Return exactly one of "intent" or "unanswerable"'
  });

export type LlmResponse = z.output<typeof LlmResponse>;

/*
 * JSON Schema for Gemini's structured output (responseJsonSchema), so the model is
 * constrained to the right shape while generating, not just checked afterwards.
 *
 * Gemini supports only a subset of JSON Schema, so we keep the keywords it knows and
 * drop the rest (patterns, lengths, defaults...). That's fine: the schema only
 * *guides* generation; Zod still validates everything afterwards.
 *
 * Array and number limits (minItems/maxItems/minimum/maximum) are dropped too: with
 * the join/filter features, they made Gemini reject the schema ("too many states for
 * serving"), because every allowed length multiplies the states it must track.
 */
const GEMINI_KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "items",
  "enum",
  "anyOf",
  "description",
  "additionalProperties",
  "format",
  "title"
]);

export function sanitizeForGemini(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitizeForGemini);
  if (node === null || typeof node !== "object") return node;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "const") {
      out.enum = [value]; // { const: "*" } → { enum: ["*"] }
    } else if (key === "properties" && value && typeof value === "object") {
      // property NAMES are data, not keywords: keep all of them
      out.properties = Object.fromEntries(
        Object.entries(value).map(([prop, schema]) => [prop, sanitizeForGemini(schema)])
      );
    } else if (GEMINI_KEYWORDS.has(key)) {
      out[key] = sanitizeForGemini(value);
    }
  }
  return out;
}

export function llmResponseJsonSchema(): unknown {
  return sanitizeForGemini(z.toJSONSchema(LlmResponse, { io: "input", unrepresentable: "any" }));
}

/**
 * Models sometimes write `"unanswerable": null` or `"alias": null` instead of leaving
 * the key out. Our schema says "optional", not "nullable", so drop nulls first.
 */
export function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, dropNulls(v)])
  );
}
