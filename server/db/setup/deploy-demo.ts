import "dotenv/config";

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lookup, Resolver } from "node:dns/promises";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

/*
 * Copy the local sample database to a hosted Postgres (Neon) and create the
 * read-only login the app uses there.   npm run db:deploy
 *
 * Needs in server/.env:
 *   DATABASE_ADMIN_URL   local database to copy from (already there)
 *   NEON_OWNER_URL       owner connection string of the target, from the Neon console
 * Adds to server/.env:
 *   NEON_DATABASE_URL    read-only login: this is DATABASE_URL on Render
 *
 * With --login it skips the copy and only (re)creates the read-only login with a new
 * password, e.g. after an interrupted run or if the password got out.
 *
 * Safe to run: it refuses a target that already has tables, loads everything in one
 * transaction (all or nothing), and never prints a connection string or password.
 */

const ENV_FILE = join(__dirname, "../../.env");
const ROLE = "ai_readonly";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing in server/.env`);
  return value;
}

/**
 * IP address of the target. Some internet providers' DNS doesn't know Neon's addresses;
 * then ask a public one. The TLS certificate is still checked against the real host
 * name, so a wrong address could not pretend to be Neon.
 */
async function addressOf(host: string): Promise<string> {
  try {
    return (await lookup(host, { family: 4 })).address;
  } catch {
    const publicDns = new Resolver();
    publicDns.setServers(["1.1.1.1", "8.8.8.8"]);
    const [address] = await publicDns.resolve4(host);
    console.log("(Your DNS doesn't know this address; using a public DNS for this script.)");
    return address;
  }
}

function clientFor(url: URL, address: string): Client {
  return new Client({
    host: address,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.slice(1),
    ssl: { servername: url.hostname, rejectUnauthorized: true },
    connectionTimeoutMillis: 20_000
  });
}

/** Connection settings for psql/pg_dump as environment, so no password is in a command line. */
function pgEnv(url: string, address?: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  return {
    ...process.env,
    PGHOST: u.hostname,
    ...(address ? { PGHOSTADDR: address } : {}), // skips the DNS lookup, keeps the name for TLS
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: u.pathname.slice(1),
    PGSSLMODE: u.searchParams.get("sslmode") ?? "prefer",
    PGCLIENTENCODING: "UTF8"
  };
}

function run(tool: "pg_dump" | "psql", args: string[], env: NodeJS.ProcessEnv, input?: string): string {
  const bin = process.env.PG_BIN ? join(process.env.PG_BIN, tool) : tool;
  const result = spawnSync(bin, args, { env, input, encoding: "utf8", maxBuffer: 1024 * 1024 * 512 });
  if (result.error) throw new Error(`${tool} could not start (set PG_BIN to PostgreSQL's bin folder): ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${tool} failed:\n${result.stderr.slice(0, 1500)}`);
  return result.stdout;
}

async function main() {
  // The app sets options when it connects; Neon's pooled address ("-pooler") refuses them.
  const target = new URL(required("NEON_OWNER_URL").replace("-pooler.", "."));
  const source = required("DATABASE_ADMIN_URL");
  if (["localhost", "127.0.0.1"].includes(target.hostname)) throw new Error("NEON_OWNER_URL points to this computer");

  const address = await addressOf(target.hostname);
  const owner = clientFor(target, address);
  await owner.connect();
  try {
    const { rows } = await owner.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'");
    const loginOnly = process.argv.includes("--login");
    if (loginOnly && rows[0].n === 0) throw new Error("The target is empty; run without --login first.");
    if (!loginOnly) {
      if (rows[0].n > 0) throw new Error(`The target already has ${rows[0].n} tables. Nothing was changed.`);

      console.log("Reading the local sample database...");
      const dump = run("pg_dump", ["--no-owner", "--no-acl", "--schema=public"], pgEnv(source))
        // The target already has a public schema, and an older server may not know newer settings.
        .replace(/^CREATE SCHEMA public;$/m, "")
        .replace(/^COMMENT ON SCHEMA public .*$/m, "");

      console.log(`Loading ${(dump.length / 1024 / 1024).toFixed(1)} MB into ${target.pathname.slice(1)}...`);
      run("psql", ["-q", "--single-transaction", "-v", "ON_ERROR_STOP=1", "-f", "-"], pgEnv(target.href, address), dump);
    }

    console.log(`Creating the read-only login ${ROLE}...`);
    const password = randomBytes(24).toString("base64url");
    const setup = readFileSync(join(__dirname, "readonly-role.sql"), "utf8");
    run("psql", ["-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], pgEnv(target.href, address), `\\set ro_password '${password}'\n${setup}`);
    // readonly-role.sql keeps an existing role; make sure it has the new password.
    await owner.query(`ALTER ROLE ${ROLE} PASSWORD '${password}'`); // base64url: no quotes possible
    // Pagila's staff table has (made up) password hashes; a public demo shouldn't offer them.
    await owner.query(`REVOKE SELECT ON staff FROM ${ROLE}`);
    await owner.query(
      `GRANT SELECT (staff_id, first_name, last_name, address_id, email, store_id, active, username, last_update) ON staff TO ${ROLE}`
    );
    await owner.query("ANALYZE");

    const reader = new URL(target.href);
    reader.username = ROLE;
    reader.password = password;
    const envFile = readFileSync(ENV_FILE, "utf8").replace(/^NEON_DATABASE_URL=.*\r?\n?/gm, "");
    writeFileSync(ENV_FILE, envFile);
    appendFileSync(ENV_FILE, `\n# Read-only login on Neon: use this as DATABASE_URL on Render\nNEON_DATABASE_URL=${reader.href}\n`);

    await check(reader, address);
  } finally {
    await owner.end();
  }
}

/** Log in as the app would: it must be able to read, and unable to write. */
async function check(url: URL, address: string) {
  const client = clientFor(url, address);
  await client.connect();
  const { rows } = await client.query("SELECT (SELECT count(*) FROM film)::int AS films, (SELECT count(*) FROM payment)::int AS payments");
  const refused = async (sql: string) => client.query(sql).then(() => false, () => true);
  const safe = (await refused("DELETE FROM payment")) && (await refused("SELECT password FROM staff"));
  await client.end();
  if (!safe) throw new Error("The new login can do more than read. Don't use it.");
  console.log(`Done: ${rows[0].films} films and ${rows[0].payments} payments. The login can read but not write.`);
  console.log("NEON_DATABASE_URL was added to server/.env.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
