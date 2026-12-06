import { pool } from "./connection";
import { introspectSchema } from "./introspect";
import type { DatabaseSchema } from "./schema-types";

/*
 * The schema rarely changes, but every question needs it (prompt + validation).
 * So we introspect once and keep the result in memory.
 *
 * We cache the *promise*, not the value: if 10 requests arrive before the first
 * introspection finishes, they all await the same promise instead of firing 10
 * identical catalog queries.
 */
let cached: Promise<DatabaseSchema> | null = null;

export function getSchema(options: { refresh?: boolean } = {}): Promise<DatabaseSchema> {
  if (!cached || options.refresh) {
    const attempt = introspectSchema(pool);
    cached = attempt;

    // A failed introspection must not be cached forever: drop it so the next call
    // retries. Only clear if no newer attempt has replaced it meanwhile.
    attempt.catch(() => {
      if (cached === attempt) cached = null;
    });
  }
  return cached;
}
