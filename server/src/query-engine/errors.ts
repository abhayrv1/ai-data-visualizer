import type { z } from "zod";

/** One problem with an intent, pointing at where it is (e.g. ["filters", 0, "value"]). */
export interface IntentIssue {
  path: (string | number)[];
  message: string;
}

/**
 * Thrown when an intent can't be turned into SQL.
 *  - stage "shape":  failed the Zod schema (wrong keys/types)        → HTTP 400
 *  - stage "schema": table/column/type doesn't fit the real database → HTTP 422
 *
 * `issues` are written so they can be fed straight back to the LLM for a retry
 * (Phase 4): specific, with the allowed alternatives where possible.
 */
export class IntentValidationError extends Error {
  constructor(
    public readonly stage: "shape" | "schema",
    public readonly issues: IntentIssue[]
  ) {
    super(
      `Invalid query intent (${stage}): ` +
        issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")
    );
    this.name = "IntentValidationError";
  }

  static fromZod(error: z.ZodError): IntentValidationError {
    return new IntentValidationError(
      "shape",
      error.issues.map((i) => ({
        path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
        message: i.message
      }))
    );
  }
}
