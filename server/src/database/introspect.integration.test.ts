import "dotenv/config";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { introspectSchema } from "./introspect";
import type { RunQuery } from "./readOnly";

/** Needs the admin login to create a temporary role; everything is rolled back. */
describe.skipIf(!process.env.DATABASE_ADMIN_URL)("introspection with limited permissions", () => {
  const client = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });

  beforeAll(async () => {
    await client.connect();
    await client.query("BEGIN");
    await client.query("CREATE ROLE introspect_test_role");
    await client.query("GRANT USAGE ON SCHEMA public TO introspect_test_role");
    await client.query("GRANT SELECT ON store TO introspect_test_role");
    await client.query("GRANT SELECT (staff_id, first_name) ON staff TO introspect_test_role");
    await client.query("SET LOCAL ROLE introspect_test_role");
  });

  afterAll(async () => {
    await client.query("ROLLBACK");
    await client.end();
  });

  it("hides unreadable tables and columns, but keeps a table with some readable columns", async () => {
    const run = ((text: string, values?: unknown[]) => client.query(text, values)) as RunQuery;
    const schema = await introspectSchema(run, "public");
    expect(Object.keys(schema.tables).sort()).toEqual(["staff", "store"]);
    expect(schema.tables.staff.columns.map((c) => c.name)).toEqual(["staff_id", "first_name"]); // no password
    expect(schema.relationships).toContainEqual(expect.objectContaining({ fromTable: "staff", toTable: "store" }));
  });
});
