import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";

/*
 * Real connections to the local PostgreSQL server, using the app's own read-only
 * login (DATABASE_URL) and the admin login. Skipped when they aren't configured.
 */
const readOnlyUrl = process.env.DATABASE_URL;
const adminUrl = process.env.DATABASE_ADMIN_URL;

describe.skipIf(!readOnlyUrl)("connectionService against local PostgreSQL", async () => {
  const service = await import("./connectionService");
  const registry = await import("../database/registry");
  const { runIntent } = await import("./queryService");

  afterAll(() => registry.closeUserConnections());

  it("tests a connection: version, counts, no warnings for a read-only login", async () => {
    const summary = await service.testConnection({ connectionString: readOnlyUrl });
    expect(summary.database).toBe("ai_visualizer");
    expect(Number(summary.serverVersion.split(".")[0])).toBeGreaterThanOrEqual(12);
    expect(summary.tableCount).toBe(15);
    expect(summary.relationshipCount).toBe(21);
    expect(summary.warnings).toEqual([]);
  });

  it("connects, registers, and the connection answers queries", async () => {
    const { connection, summary } = await service.connectDatabase({ connectionString: readOnlyUrl });
    expect(connection.id).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(registry.getConnection(connection.id)).toBe(connection);
    expect(summary.tableCount).toBe(15);

    const result = await runIntent({ table: "film", select: [{ column: "*", aggregate: "count", alias: "n" }] }, connection);
    expect(result.rows[0].n).toBe(1000);

    // public info never includes the password
    const visible = JSON.stringify(service.publicConnection(connection));
    const password = new URL(readOnlyUrl!.replace(/^postgres(ql)?:/, "http:")).password;
    if (password) expect(visible).not.toContain(decodeURIComponent(password));

    expect(await registry.removeConnection(connection.id)).toBe(true);
    expect(registry.getConnection(connection.id)).toBeUndefined();
  });

  it("wrong password → a readable error", async () => {
    const url = new URL(readOnlyUrl!.replace(/^postgres(ql)?:/, "http:"));
    await expect(
      service.testConnection({ host: url.hostname, port: url.port || 5432, database: "ai_visualizer", user: url.username, password: "wrong-password" })
    ).rejects.toThrow(/Wrong password|refused this login/);
  });

  it("unknown database → a readable error", async () => {
    const url = new URL(readOnlyUrl!.replace(/^postgres(ql)?:/, "http:"));
    url.pathname = "/no_such_database_xyz";
    await expect(service.testConnection({ connectionString: url.toString().replace(/^http:/, "postgres:") })).rejects.toThrow(
      'no database called "no_such_database_xyz"'
    );
  });

  it("unknown schema → a readable error", async () => {
    await expect(service.testConnection({ connectionString: readOnlyUrl, schema: "nope" })).rejects.toThrow(
      'no schema called "nope"'
    );
  });

  it("nothing listening → a readable error", async () => {
    await expect(service.testConnection({ host: "127.0.0.1", port: 1, database: "d", user: "u" })).rejects.toThrow(
      "Nothing is accepting connections"
    );
  });

  it.skipIf(!process.env.BOOKSTORE_DATABASE_URL)("works with a second, unrelated database (bookstore demo)", async () => {
    const { connection, summary } = await service.connectDatabase({ connectionString: process.env.BOOKSTORE_DATABASE_URL });
    expect(summary).toMatchObject({ database: "bookstore_demo", tableCount: 5, relationshipCount: 4, warnings: [] });

    const schema = await connection.getSchema();
    expect(schema.tables.books.columns.find((c) => c.name === "genre")?.enumValues).toContain("mystery");

    // A join path checked against this database's foreign keys: order_items → books → authors
    const result = await runIntent(
      {
        table: "order_items",
        joins: ["books", "authors"],
        select: [
          { table: "authors", column: "name", alias: "author" },
          { column: "quantity", aggregate: "sum", alias: "books_sold" }
        ],
        groupBy: [{ table: "authors", column: "name" }],
        orderBy: [{ field: "books_sold", direction: "desc" }],
        limit: 5
      },
      connection
    );
    expect(result.rows).toHaveLength(5);
    expect(result.sql.text).toContain('JOIN "public"."authors" AS "authors"');
    await registry.removeConnection(connection.id);
  });

  it.skipIf(!adminUrl)("warns when the login can change data", async () => {
    const summary = await service.testConnection({ connectionString: adminUrl });
    expect(summary.warnings[0]).toContain("superuser");
  });
});
