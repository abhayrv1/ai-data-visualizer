import { addDateRanges } from "./date-ranges";
import type { RunQuery } from "./readOnly";
import type {
  ColumnCategory,
  ColumnInfo,
  DatabaseSchema,
  RelationKind,
  Relationship,
  TableInfo
} from "./schema-types";

/*
 * Why pg_catalog and not information_schema?
 *
 * information_schema.table_constraints / key_column_usage only show constraints on
 * tables the current role OWNS or has a privilege other than SELECT on. Our app
 * connects as a SELECT-only role, so information_schema returns zero primary and
 * foreign keys. pg_catalog has no such filter, so we read it directly and apply our
 * own visibility rule: has_any_column_privilege / has_column_privilege(..., 'SELECT').
 *
 * Partitioned tables: Pagila's `payment` is split into monthly partitions
 * (payment_p2022_01, ...). We hide the partitions and expose only the parent;
 * constraints defined on a partition are attributed to its root via
 * pg_partition_root() and then de-duplicated.
 */

// ---------- raw row shapes returned by the SQL below ----------

interface RelationRow {
  name: string;
  kind: "r" | "p" | "v" | "m";
  estimated_rows: string; // bigint arrives as string from pg
  description: string | null;
}

interface ColumnRow {
  table_name: string;
  name: string;
  data_type: string;
  type_category: string; // pg_type.typcategory, single char
  is_enum: boolean;
  nullable: boolean;
  description: string | null;
  enum_values: string[] | null;
}

interface ConstraintRow {
  name: string;
  type: "p" | "f";
  table_name: string;
  columns: string[];
  ref_table: string | null;
  ref_columns: string[] | null;
  defined_on_root: boolean;
}

export interface RawCatalog {
  relations: RelationRow[];
  columns: ColumnRow[];
  constraints: ConstraintRow[];
}

// ---------- SQL (schema name is always a $1 parameter) ----------
//
// Note the ::text[] casts: attname/enumlabel are Postgres's internal `name` type,
// and node-pg has no parser for name[] — it would return the raw string
// "{a,b}" instead of a JS array. text[] is parsed into string[].

const RELATIONS_SQL = `
  SELECT c.relname AS name,
         c.relkind AS kind,
         CASE
           WHEN c.relkind = 'p' THEN (
             SELECT COALESCE(SUM(GREATEST(pc.reltuples, 0)), 0)
               FROM pg_partition_tree(c.oid) pt
               JOIN pg_class pc ON pc.oid = pt.relid
              WHERE pt.isleaf)
           ELSE GREATEST(c.reltuples, 0)
         END::bigint AS estimated_rows,
         obj_description(c.oid, 'pg_class') AS description
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = $1
     AND c.relkind IN ('r', 'p', 'v', 'm')
     AND NOT c.relispartition
     -- A materialized view created WITH NO DATA (never refreshed) errors on SELECT;
     -- don't offer it to the LLM.
     AND (c.relkind <> 'm' OR c.relispopulated)
     -- Any readable column is enough: hiding one (staff.password) must not hide the table.
     AND has_any_column_privilege(c.oid, 'SELECT')
   ORDER BY c.relname`;

const COLUMNS_SQL = `
  SELECT c.relname AS table_name,
         a.attname AS name,
         format_type(a.atttypid, a.atttypmod) AS data_type,
         -- domains (e.g. Pagila's "year") take the category of their base type
         COALESCE(bt.typcategory, t.typcategory) AS type_category,
         t.typtype = 'e' AS is_enum,
         NOT a.attnotnull AS nullable,
         col_description(c.oid, a.attnum) AS description,
         CASE WHEN t.typtype = 'e' THEN
           ARRAY(SELECT e.enumlabel FROM pg_enum e
                  WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder)::text[]
         END AS enum_values
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_type bt ON t.typtype = 'd' AND bt.oid = t.typbasetype
   WHERE n.nspname = $1
     AND c.relkind IN ('r', 'p', 'v', 'm')
     AND NOT c.relispartition
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND has_column_privilege(c.oid, a.attnum, 'SELECT')
   ORDER BY c.relname, a.attnum`;

const CONSTRAINTS_SQL = `
  SELECT con.conname AS name,
         con.contype AS type,
         src.relname AS table_name,
         ARRAY(SELECT a.attname
                 FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
                ORDER BY k.ord)::text[] AS columns,
         ref.relname AS ref_table,
         CASE WHEN con.contype = 'f' THEN
           ARRAY(SELECT a.attname
                   FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
                  ORDER BY k.ord)::text[]
         END AS ref_columns,
         src.oid = con.conrelid AS defined_on_root
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = COALESCE(pg_partition_root(con.conrelid), con.conrelid)
    JOIN pg_namespace n ON n.oid = src.relnamespace
    LEFT JOIN pg_class ref ON ref.oid = COALESCE(pg_partition_root(con.confrelid), con.confrelid)
   WHERE n.nspname = $1
     AND con.contype IN ('p', 'f')
   ORDER BY src.relname, con.conname`;

/** Run the catalog queries. Only reads system catalogs; values passed as parameters. */
export async function readCatalog(query: RunQuery, schemaName: string): Promise<RawCatalog> {
  const [relations, columns, constraints] = await Promise.all([
    query<RelationRow>(RELATIONS_SQL, [schemaName]),
    query<ColumnRow>(COLUMNS_SQL, [schemaName]),
    query<ConstraintRow>(CONSTRAINTS_SQL, [schemaName])
  ]);

  return {
    relations: relations.rows,
    columns: columns.rows,
    constraints: constraints.rows
  };
}

// ---------- pure transformation: raw catalog rows → DatabaseSchema ----------

const KIND: Record<RelationRow["kind"], RelationKind> = {
  r: "table",
  p: "table", // partitioned parent is "just a table" to users
  v: "view",
  m: "materialized_view"
};

// https://www.postgresql.org/docs/current/catalog-pg-type.html#CATALOG-TYPCATEGORY-TABLE
function toCategory(typcategory: string, isEnum: boolean): ColumnCategory {
  if (isEnum) return "text";
  switch (typcategory) {
    case "N": return "number";
    case "S": return "text";
    case "D": return "datetime";
    case "B": return "boolean";
    default:  return "other"; // arrays, json, tsvector, bytea, uuid, ...
  }
}

/**
 * Turn raw catalog rows into the app's schema object. Pure (no I/O), so it can be
 * unit-tested with hand-written rows.
 */
export function buildSchema(
  raw: RawCatalog,
  schemaName: string,
  now: Date = new Date()
): DatabaseSchema {
  const tables: Record<string, TableInfo> = Object.create(null);

  for (const r of raw.relations) {
    tables[r.name] = {
      name: r.name,
      kind: KIND[r.kind],
      estimatedRows: Number(r.estimated_rows),
      description: r.description,
      columns: [],
      primaryKey: []
    };
  }

  for (const c of raw.columns) {
    const table = tables[c.table_name];
    if (!table) continue;
    const column: ColumnInfo = {
      name: c.name,
      dataType: c.data_type,
      category: toCategory(c.type_category, c.is_enum),
      nullable: c.nullable,
      isPrimaryKey: false,
      description: c.description
    };
    if (c.enum_values) column.enumValues = c.enum_values;
    table.columns.push(column);
  }

  // Constraints defined on the root table win over copies inherited from partitions.
  const ordered = [...raw.constraints].sort(
    (a, b) => Number(b.defined_on_root) - Number(a.defined_on_root)
  );

  const relationships: Relationship[] = [];
  const seenFk = new Set<string>();

  for (const con of ordered) {
    const table = tables[con.table_name];
    if (!table) continue; // table not visible to this role

    if (con.type === "p") {
      if (table.primaryKey.length > 0) continue; // already set (dedupe partitions)
      table.primaryKey = con.columns;
      for (const col of table.columns) {
        if (con.columns.includes(col.name)) col.isPrimaryKey = true;
      }
      continue;
    }

    // Foreign key: both ends must be visible, otherwise the join is unusable.
    if (!con.ref_table || !con.ref_columns || !tables[con.ref_table]) continue;

    const key = `${con.table_name}(${con.columns.join(",")})->${con.ref_table}(${con.ref_columns.join(",")})`;
    if (seenFk.has(key)) continue;
    seenFk.add(key);

    relationships.push({
      // A key copied from a partition is named after it ("payment_p2022_01_..."); use
      // Postgres's default naming for the parent instead.
      name: con.defined_on_root ? con.name : `${con.table_name}_${con.columns.join("_")}_fkey`,
      fromTable: con.table_name,
      fromColumns: con.columns,
      toTable: con.ref_table,
      toColumns: con.ref_columns
    });
  }

  relationships.sort(
    (a, b) => a.fromTable.localeCompare(b.fromTable) || a.toTable.localeCompare(b.toTable)
  );

  return {
    schemaName,
    introspectedAt: now.toISOString(),
    tables,
    relationships
  };
}

export async function introspectSchema(
  query: RunQuery,
  schemaName = "public"
): Promise<DatabaseSchema> {
  const raw = await readCatalog(query, schemaName);
  const schema = buildSchema(raw, schemaName);
  await addDateRanges(query, schema);
  return schema;
}
