import type { NextFunction, Request, Response } from "express";
import { DEMO_CONNECTION_ID, getConnection, type DbConnection } from "../database/registry";

/*
 * Which database does this request use?
 *
 *   X-Connection-Id: <id>   → that connection
 *   (no header)             → the demo database
 *
 * A header rather than a URL segment keeps ids out of server access logs and
 * browser history, since the id works like a password for that connection.
 */

export const CONNECTION_HEADER = "x-connection-id";

/** demo, or the 24-character base64url ids the registry creates. */
const ID_FORMAT = /^(demo|[A-Za-z0-9_-]{16,64})$/;

export function resolveConnection(req: Request, res: Response, next: NextFunction) {
  const raw = req.get(CONNECTION_HEADER)?.trim() || DEMO_CONNECTION_ID;
  const connection = ID_FORMAT.test(raw) ? getConnection(raw) : undefined;

  if (!connection) {
    res.status(404).json({
      success: false,
      code: "connection_not_found",
      message: "This database connection is no longer open. Connect to it again."
    });
    return;
  }

  res.locals.connection = connection;
  next();
}

/** The connection resolved for this request (resolveConnection must run first). */
export function connectionOf(res: Response): DbConnection {
  return res.locals.connection as DbConnection;
}
