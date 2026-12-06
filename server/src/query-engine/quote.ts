/**
 * Quote a Postgres identifier (table, column, alias): wrap in double quotes and
 * double any embedded double quote. Same rule as Postgres's own quote_ident().
 *
 *   film            -> "film"
 *   Order Date      -> "Order Date"
 *   evil"; DROP --  -> "evil""; DROP --"   (stays ONE identifier, can't break out)
 *
 * Quoting is the second line of defence. The first is the whitelist: the
 * validator only lets through names that exactly match the introspected schema.
 * We quote anyway because real names can contain spaces, capitals or keywords
 * ("order", "user") that would otherwise break or change the SQL.
 */
export function quoteIdent(name: string): string {
  if (name.length === 0) throw new Error("Empty identifier");
  // Postgres identifiers can't contain NUL; reject rather than silently truncate.
  if (name.includes("\u0000")) throw new Error("Identifier contains NUL character");
  return `"${name.replace(/"/g, '""')}"`;
}

/** schema.table, both parts quoted. */
export function quoteQualified(schemaName: string, tableName: string): string {
  return `${quoteIdent(schemaName)}.${quoteIdent(tableName)}`;
}
