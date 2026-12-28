/**
 * The shape of a database as the rest of the app sees it.
 *
 * Used by:
 *  - the validator (Phase 3): "does this table/column exist?"
 *  - the LLM prompt (Phase 4): compact description of tables and columns
 *  - the join-path finder (Phase 5): `relationships` are the edges of the FK graph
 *  - chart selection (Phase 6): `category` says whether a column is a number/date/text
 */

/** Coarse type bucket — what the rest of the app actually cares about. */
export type ColumnCategory = "number" | "text" | "datetime" | "boolean" | "other";

export type RelationKind = "table" | "view" | "materialized_view";

export interface ColumnInfo {
  name: string;
  /** Exact Postgres type as written in DDL, e.g. "numeric(5,2)", "mpaa_rating", "text[]". */
  dataType: string;
  category: ColumnCategory;
  nullable: boolean;
  isPrimaryKey: boolean;
  /** Allowed values when the column is an enum (e.g. film.rating). Lets the LLM filter correctly. */
  enumValues?: string[];
  /** First and last date in a date column ("2022-01-23"), so nobody has to guess the years. */
  range?: { from: string; to: string };
  description: string | null;
}

export interface TableInfo {
  name: string;
  kind: RelationKind;
  /** Planner estimate (pg_class.reltuples), not an exact count. 0 if never analyzed. */
  estimatedRows: number;
  description: string | null;
  columns: ColumnInfo[];
  /** Column names, in key order. Empty for views. */
  primaryKey: string[];
}

/** A foreign key: fromTable(fromColumns) → toTable(toColumns). Columns are paired by index. */
export interface Relationship {
  name: string;
  fromTable: string;
  fromColumns: string[];
  toTable: string;
  toColumns: string[];
}

export interface DatabaseSchema {
  /** Postgres schema (namespace) that was introspected, e.g. "public". */
  schemaName: string;
  introspectedAt: string;
  /**
   * Keyed by table name. Built with a null prototype so a lookup like
   * tables["constructor"] is undefined instead of Object.prototype.constructor.
   * Still prefer Object.hasOwn(tables, name) when validating untrusted names.
   */
  tables: Record<string, TableInfo>;
  relationships: Relationship[];
}
