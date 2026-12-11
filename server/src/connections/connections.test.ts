import { describe, expect, it } from "vitest";
import { describeConnectError } from "./connectErrors";
import { ConnectionInputError, parseConnectionInput, sslOption } from "./connectionInput";
import { assertHostAllowed, classifyAddress, HostNotAllowedError, privateHostsAllowed } from "./hostGuard";

describe("parseConnectionInput", () => {
  it("accepts form fields with defaults (port 5432, public schema, auto SSL)", () => {
    expect(parseConnectionInput({ host: "db.example.com", database: "shop", user: "reader", password: "x" })).toEqual({
      host: "db.example.com",
      port: 5432,
      database: "shop",
      user: "reader",
      password: "x",
      ssl: "require", // remote host → TLS
      schemaName: "public"
    });
  });

  it("auto SSL is off for localhost", () => {
    expect(parseConnectionInput({ host: "localhost", database: "d", user: "u" }).ssl).toBe("disable");
  });

  it("reads a connection string, including sslmode and port", () => {
    const s = parseConnectionInput({
      connectionString: "postgresql://reader:p%40ss@ep-cool-1.eu.aws.neon.tech:6543/shop?sslmode=verify-full"
    });
    expect(s).toMatchObject({
      host: "ep-cool-1.eu.aws.neon.tech",
      port: 6543,
      database: "shop",
      user: "reader",
      password: "p@ss", // percent-decoded
      ssl: "verify-full"
    });
  });

  it("an explicit SSL choice wins over the string's sslmode", () => {
    expect(parseConnectionInput({ connectionString: "postgres://u@h/d?sslmode=require", ssl: "disable" }).ssl).toBe("disable");
  });

  it.each([
    [{}, "host is required"],
    [{ host: "h", database: "d" }, "user is required"],
    [{ host: "h", database: "d", user: "u", port: 70000 }, "port"],
    [{ connectionString: "mysql://u@h/d" }, "postgres://"],
    [{ connectionString: "postgres://h" }, "needs a host, a database name and a user"],
    [{ host: "h", database: "d", user: "u", ssl: "maybe" }, "ssl"],
    [{ host: "h", database: "d", user: "u", extra: 1 }, "Fill in"]
  ])("rejects %j", (body, message) => {
    expect(() => parseConnectionInput(body)).toThrow(ConnectionInputError);
    expect(() => parseConnectionInput(body)).toThrow(message);
  });

  it("maps SSL modes to node-pg options", () => {
    expect(sslOption("disable")).toBe(false);
    expect(sslOption("require")).toEqual({ rejectUnauthorized: false });
    expect(sslOption("verify-full")).toEqual({ rejectUnauthorized: true });
  });
});

describe("SSRF guard", () => {
  it.each([
    ["8.8.8.8", "public"],
    ["10.1.2.3", "private"],
    ["172.16.0.1", "private"],
    ["172.32.0.1", "public"],
    ["192.168.1.10", "private"],
    ["100.64.0.1", "private"],
    ["127.0.0.1", "loopback"],
    ["169.254.169.254", "link-local"], // cloud metadata endpoint
    ["0.0.0.0", "reserved"],
    ["224.0.0.1", "reserved"],
    ["::1", "loopback"],
    ["fe80::1", "link-local"],
    ["fd12:3456::1", "private"],
    ["::ffff:10.0.0.1", "private"], // IPv4-mapped IPv6
    ["2606:4700::1111", "public"]
  ])("%s is %s", (ip, kind) => {
    expect(classifyAddress(ip)).toBe(kind);
  });

  it("always blocks the metadata endpoint", async () => {
    await expect(assertHostAllowed("169.254.169.254", true)).rejects.toThrow(HostNotAllowedError);
  });

  it("blocks private and local hosts unless allowed", async () => {
    await expect(assertHostAllowed("10.0.0.5", false)).rejects.toThrow("private or local");
    await expect(assertHostAllowed("127.0.0.1", false)).rejects.toThrow(HostNotAllowedError);
    await expect(assertHostAllowed("10.0.0.5", true)).resolves.toBeUndefined();
    await expect(assertHostAllowed("8.8.8.8", false)).resolves.toBeUndefined();
  });

  it("checks what a hostname resolves to (localhost → loopback)", async () => {
    await expect(assertHostAllowed("localhost", false)).rejects.toThrow(HostNotAllowedError);
  });

  it("private hosts: allowed in development, blocked in production, env overrides", () => {
    expect(privateHostsAllowed({ NODE_ENV: "development" })).toBe(true);
    expect(privateHostsAllowed({ NODE_ENV: "production" })).toBe(false);
    expect(privateHostsAllowed({ NODE_ENV: "production", ALLOW_PRIVATE_DB_HOSTS: "true" })).toBe(true);
    expect(privateHostsAllowed({ ALLOW_PRIVATE_DB_HOSTS: "false" })).toBe(false);
  });
});

describe("describeConnectError", () => {
  const target = { host: "db.example.com", port: 5432, database: "shop", user: "reader" };
  it.each([
    [{ code: "ECONNREFUSED" }, "Nothing is accepting connections at db.example.com:5432"],
    [{ code: "ENOTFOUND" }, 'The host "db.example.com" couldn\'t be found'],
    [{ code: "28P01" }, 'Wrong password for user "reader"'],
    [{ code: "3D000" }, `There's no database called "shop"`],
    [{ code: "28000", message: 'no pg_hba.conf entry for host "1.2.3.4"' }, "refused this login"],
    [{ message: "Connection terminated due to connection timeout" }, "timed out"],
    [{ message: "The server does not support SSL connections" }, 'SSL "require"'],
    [{ message: "self-signed certificate in certificate chain" }, '"verify-full"'],
    [new Error("weird"), "Couldn't connect"]
  ])("%j", (error, expected) => {
    expect(describeConnectError(error, target)).toContain(expected);
  });

  it("never repeats raw server details like pg_hba lines", () => {
    const msg = describeConnectError({ code: "28000", message: 'no pg_hba.conf entry for host "10.0.0.7"' }, target);
    expect(msg).not.toContain("pg_hba");
    expect(msg).not.toContain("10.0.0.7");
  });
});
