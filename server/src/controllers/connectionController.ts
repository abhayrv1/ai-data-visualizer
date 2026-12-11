import type { Request, Response } from "express";
import { ConnectionInputError } from "../connections/connectionInput";
import { HostNotAllowedError } from "../connections/hostGuard";
import { removeConnection, TooManyConnectionsError } from "../database/registry";
import { connectionOf } from "../middleware/resolveConnection";
import {
  ConnectFailedError,
  connectDatabase,
  publicConnection,
  testConnection
} from "../services/connectionService";

/** POST /api/connections/test — check the details, keep nothing. */
export async function testConnectionHandler(req: Request, res: Response) {
  try {
    const summary = await testConnection(req.body);
    res.json({ success: true, summary });
  } catch (error) {
    sendConnectionError(res, error);
  }
}

/** POST /api/connections — connect and return an id for X-Connection-Id. */
export async function createConnectionHandler(req: Request, res: Response) {
  try {
    const { connection, summary } = await connectDatabase(req.body);
    res.status(201).json({ success: true, connection: publicConnection(connection), summary });
  } catch (error) {
    sendConnectionError(res, error);
  }
}

/** GET /api/connections/current — is the connection in X-Connection-Id still open? */
export async function currentConnectionHandler(_req: Request, res: Response) {
  const connection = connectionOf(res);
  try {
    const schema = await connection.getSchema();
    const tables = Object.values(schema.tables);
    res.json({
      success: true,
      connection: publicConnection(connection),
      tableCount: tables.filter((t) => t.kind === "table").length,
      viewCount: tables.filter((t) => t.kind !== "table").length
    });
  } catch (error) {
    console.error("Reading schema for current connection failed:", (error as { code?: string }).code ?? error);
    res.status(502).json({ success: false, code: "connection_failed", message: "The database isn't responding right now." });
  }
}

/** DELETE /api/connections/current — disconnect (the demo can't be removed). */
export async function deleteConnectionHandler(_req: Request, res: Response) {
  const connection = connectionOf(res);
  if (connection.kind === "demo") {
    res.status(400).json({ success: false, code: "bad_request", message: "The sample database can't be disconnected." });
    return;
  }
  await removeConnection(connection.id);
  res.json({ success: true });
}

function sendConnectionError(res: Response, error: unknown) {
  if (error instanceof ConnectionInputError) {
    res.status(400).json({ success: false, code: "invalid_connection", message: error.message });
    return;
  }
  if (error instanceof HostNotAllowedError) {
    res.status(403).json({ success: false, code: "host_not_allowed", message: error.message });
    return;
  }
  if (error instanceof ConnectFailedError) {
    res.status(422).json({ success: false, code: "connection_failed", message: error.message });
    return;
  }
  if (error instanceof TooManyConnectionsError) {
    res.status(503).json({ success: false, code: "too_many_connections", message: error.message });
    return;
  }
  console.error("Unexpected connection error:", error instanceof Error ? error.name : error);
  res.status(500).json({ success: false, code: "unknown", message: "Something went wrong while connecting." });
}
