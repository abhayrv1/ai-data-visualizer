import type { Request, Response } from "express";
import { DatabaseError } from "pg";
import { IntentValidationError } from "../query-engine/errors";
import { runIntent } from "../services/queryService";

/**
 * POST /api/query/intent   body: a QueryIntent JSON
 *
 * Runs an intent directly, without the LLM. Useful for testing the engine and for
 * the frontend while Phase 4 isn't done. Safe to expose: the intent goes through the
 * same validation, whitelist and read-only connection as LLM-generated ones.
 */
export async function runIntentHandler(req: Request, res: Response) {
  try {
    const result = await runIntent(req.body);
    res.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof IntentValidationError) {
      res.status(error.stage === "shape" ? 400 : 422).json({
        success: false,
        message: "Invalid query intent",
        stage: error.stage,
        issues: error.issues
      });
      return;
    }

    if (error instanceof DatabaseError && error.code === "57014") {
      // statement_timeout fired
      res.status(504).json({ success: false, message: "The query took too long and was cancelled" });
      return;
    }

    console.error("Query failed:", error);
    // Don't leak database internals to the client; the server log has the details.
    res.status(500).json({ success: false, message: "The query could not be executed" });
  }
}
