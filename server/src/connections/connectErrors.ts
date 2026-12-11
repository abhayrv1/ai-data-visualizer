/*
 * Turn low-level connection failures into messages a person can act on. Postgres
 * and Node report these as error codes; the raw messages are cryptic, and some
 * (pg_hba lines) reveal server configuration we shouldn't echo.
 */

interface ErrorLike {
  code?: string;
  message?: string;
}

export function describeConnectError(error: unknown, target: { host: string; port: number; database: string; user: string }): string {
  const e = (error ?? {}) as ErrorLike;
  const where = `${target.host}:${target.port}`;
  const message = String(e.message ?? "");

  switch (e.code) {
    case "ECONNREFUSED":
      return `Nothing is accepting connections at ${where}. Check the host and port, and that PostgreSQL is running.`;
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return `The host "${target.host}" couldn't be found. Check the spelling.`;
    case "ETIMEDOUT":
    case "ECONNRESET":
      return `Connecting to ${where} timed out. The database may be behind a firewall or not reachable from this server.`;
    case "28P01": // invalid_password
      return `Wrong password for user "${target.user}".`;
    case "28000": // invalid_authorization_specification (pg_hba, missing role)
      return `The database refused this login for "${target.user}". The user may not exist or may not be allowed to connect from here.`;
    case "3D000": // invalid_catalog_name
      return `There's no database called "${target.database}" on ${where}.`;
    case "53300": // too_many_connections
      return "The database has too many open connections right now. Try again in a moment.";
    case "57P03": // cannot_connect_now
      return "The database is starting up or shutting down. Try again in a moment.";
  }

  if (/timeout/i.test(message)) {
    return `Connecting to ${where} timed out. The database may be behind a firewall or not reachable from this server.`;
  }
  if (/does not support SSL|SSL off|no pg_hba.conf entry.*SSL off/i.test(message)) {
    return "The database requires a different SSL setting. Try SSL \"require\" (cloud databases) or \"disable\" (local).";
  }
  if (/self[- ]signed|certificate|SSL|TLS/i.test(message)) {
    return 'There was an SSL problem. If the server uses a self-signed certificate, choose SSL "require" instead of "verify-full".';
  }
  return "Couldn't connect to the database. Check the details and try again.";
}
