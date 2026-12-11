import { introspectSchema } from "./introspect";
import type { RunQuery } from "./readOnly";
import type { DatabaseSchema } from "./schema-types";

/*
 * The schema rarely changes, but every question needs it (prompt + validation).
 * So we introspect once per database connection and keep the result in memory.
 *
 * We cache the *promise*, not the value: if 10 requests arrive before the first
 * introspection finishes, they all await the same promise instead of firing 10
 * identical catalog queries.
 */
export type GetSchema = (options?: { refresh?: boolean }) => Promise<DatabaseSchema>;

export function createSchemaCache(query: RunQuery, schemaName: string, initial?: DatabaseSchema): GetSchema {
  // Start from a schema we already read (e.g. while testing a new connection).
  let cached: Promise<DatabaseSchema> | null = initial ? Promise.resolve(initial) : null;

  return (options = {}) => {
    if (!cached || options.refresh) {
      const attempt = introspectSchema(query, schemaName);
      cached = attempt;

      // A failed introspection must not be cached forever: drop it so the next call
      // retries. Only clear if no newer attempt has replaced it meanwhile.
      attempt.catch(() => {
        if (cached === attempt) cached = null;
      });
    }
    return cached;
  };
}
