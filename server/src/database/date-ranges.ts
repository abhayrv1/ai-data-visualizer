import { quoteIdent, quoteQualified } from "../query-engine/quote";
import type { RunQuery } from "./readOnly";
import type { DatabaseSchema, TableInfo } from "./schema-types";

/*
 * First and last date of every date column.
 *
 * Without this the AI has to guess which years a database covers. It guessed 2005 and
 * 2006 for data from 2022-2026, found nothing, and concluded there was no data.
 *
 * It is an extra: tables that are slow or fail are left out, and the whole step has a
 * time limit, so connecting to a database never fails or hangs because of it.
 */

/** Finding min and max reads a whole table without an index; not for huge ones. */
const MAX_ROWS = 2_000_000;
const MAX_TABLES = 40;
const TIME_LIMIT_MS = 6_000;
/** Few at a time: hosted databases often allow only a handful of connections. */
const PARALLEL = 2;

export async function addDateRanges(query: RunQuery, schema: DatabaseSchema, timeLimitMs = TIME_LIMIT_MS): Promise<void> {
  const tables = Object.values(schema.tables)
    .filter((t) => t.kind === "table" && t.estimatedRows <= MAX_ROWS && dateColumns(t).length > 0)
    .sort((a, b) => b.estimatedRows - a.estimatedRows)
    .slice(0, MAX_TABLES);

  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeLimitMs);
  });
  let stopped = false;
  const worker = async () => {
    for (let t = tables.shift(); t && !stopped; t = tables.shift()) {
      await readRanges(query, schema.schemaName, t).catch(() => {}); // leave this table out
    }
  };
  await Promise.race([Promise.all(Array.from({ length: PARALLEL }, worker)), timeUp]);
  stopped = true;
  clearTimeout(timer);
}

/** Dates and timestamps; a time of day ("time without time zone") has no year. */
const dateColumns = (t: TableInfo) => t.columns.filter((c) => c.category === "datetime" && /^(date|timestamp)/.test(c.dataType));

async function readRanges(query: RunQuery, schemaName: string, table: TableInfo): Promise<void> {
  const columns = dateColumns(table);
  // Names come from the catalog and are quoted, like everywhere else.
  const select = columns.flatMap((c, i) => [
    `min(${quoteIdent(c.name)})::date::text AS "from${i}"`,
    `max(${quoteIdent(c.name)})::date::text AS "to${i}"`
  ]);
  const { rows } = await query<Record<string, string | null>>(
    `SELECT ${select.join(", ")} FROM ${quoteQualified(schemaName, table.name)}`
  );
  columns.forEach((c, i) => {
    const [from, to] = [rows[0]?.[`from${i}`], rows[0]?.[`to${i}`]];
    // "infinity" and years before 1 AD exist in Postgres but help nobody
    if (from && to && /^\d{4}-/.test(from) && /^\d{4}-/.test(to)) c.range = { from, to };
  });
}
