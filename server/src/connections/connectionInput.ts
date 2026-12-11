import { parse as parseConnectionString } from "pg-connection-string";
import { z } from "zod";

/*
 * What a user may send to connect a database: either the separate fields of a
 * form, or a single connection string (what Neon, Supabase, Railway... give you).
 * Both are normalized into one shape before anything connects.
 */

export const SSL_MODES = ["auto", "disable", "require", "verify-full"] as const;
export type SslMode = (typeof SSL_MODES)[number];

/** Postgres identifiers: the schema (namespace) to read, "public" by default. */
const SchemaName = z.string().trim().min(1).max(63).default("public");

const FieldsInput = z.strictObject({
  host: z.string().trim().min(1).max(253),
  port: z.coerce.number().int().min(1).max(65535).default(5432),
  database: z.string().trim().min(1).max(63),
  user: z.string().trim().min(1).max(63),
  password: z.string().max(1024).default(""),
  ssl: z.enum(SSL_MODES).default("auto"),
  schema: SchemaName
});

const UrlInput = z.strictObject({
  connectionString: z
    .string()
    .trim()
    .max(2048)
    .regex(/^postgres(ql)?:\/\//i, "Connection string must start with postgres:// or postgresql://"),
  ssl: z.enum(SSL_MODES).default("auto"),
  schema: SchemaName
});

export const ConnectionInput = z.union([FieldsInput, UrlInput]);
export type ConnectionInput = z.input<typeof ConnectionInput>;

export interface ConnectionSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  /** Resolved: never "auto". */
  ssl: Exclude<SslMode, "auto">;
  schemaName: string;
}

export class ConnectionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectionInputError";
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** libpq sslmode → ours. "prefer"/"allow" mean "try SSL", which node-pg can't do: treat as auto. */
function fromSslmode(value: string | undefined): SslMode | undefined {
  switch (value) {
    case "disable":
      return "disable";
    case "require":
    case "verify-ca":
      return "require";
    case "verify-full":
      return "verify-full";
    case "prefer":
    case "allow":
      return "auto";
    default:
      return undefined;
  }
}

/** Validate (Zod) and normalize. Throws ConnectionInputError with a readable message. */
export function parseConnectionInput(body: unknown): ConnectionSettings {
  // Validate against the shape the user clearly meant, so the error names the
  // field that's wrong (a plain union would only say "matches neither shape").
  const isUrl = typeof body === "object" && body !== null && "connectionString" in body;
  const result = (isUrl ? UrlInput : FieldsInput).safeParse(body);
  if (!result.success) {
    const first = result.error.issues[0];
    const field = first?.path.join(".");
    if (first?.code === "unrecognized_keys" || !field) {
      throw new ConnectionInputError("Fill in host, database and user, or paste a connection string.");
    }
    const missing = first.code === "invalid_type" && /received undefined/.test(first.message);
    throw new ConnectionInputError(missing ? `${field} is required` : `${field}: ${first.message}`);
  }
  const input = result.data;

  let settings: Omit<ConnectionSettings, "ssl"> & { ssl: SslMode };

  if ("connectionString" in input) {
    let parsed: ReturnType<typeof parseConnectionString>;
    try {
      parsed = parseConnectionString(input.connectionString);
    } catch {
      throw new ConnectionInputError("That connection string couldn't be read.");
    }
    if (!parsed.host || !parsed.database || !parsed.user) {
      throw new ConnectionInputError("The connection string needs a host, a database name and a user.");
    }
    const sslmode = new URL(input.connectionString.replace(/^postgres(ql)?:/i, "http:")).searchParams.get("sslmode") ?? undefined;
    settings = {
      host: parsed.host,
      // A missing port comes back as "" or undefined, never as a number
      port: parsed.port ? Number(parsed.port) : 5432,
      database: parsed.database,
      user: parsed.user,
      password: parsed.password ?? "",
      // An explicit choice in the form wins over the string's sslmode
      ssl: input.ssl !== "auto" ? input.ssl : (fromSslmode(sslmode) ?? "auto"),
      schemaName: input.schema
    };
    if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
      throw new ConnectionInputError("The port in the connection string isn't valid.");
    }
  } else {
    const { schema, ...fields } = input;
    settings = { ...fields, schemaName: schema };
  }

  // auto: no TLS for a database on this machine, TLS everywhere else
  const ssl = settings.ssl === "auto" ? (LOCAL_HOSTS.has(settings.host.toLowerCase()) ? "disable" : "require") : settings.ssl;
  return { ...settings, ssl };
}

/** node-pg `ssl` option for a mode. "require" encrypts without checking the certificate, like libpq. */
export function sslOption(mode: ConnectionSettings["ssl"]): false | { rejectUnauthorized: boolean } {
  if (mode === "disable") return false;
  return { rejectUnauthorized: mode === "verify-full" };
}
