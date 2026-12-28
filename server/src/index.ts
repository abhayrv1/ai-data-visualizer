
import "dotenv/config";

import express from "express";
import cors from "cors";
import { assertReadOnlyConnection, closePool } from "./database/connection";
import {
  closeUserConnections,
  getDemoConnection,
  registerDemoConnection,
  startIdleEviction
} from "./database/registry";
import { resolveConnection } from "./middleware/resolveConnection";
import { analysisRouter } from "./routes/analysisRoutes";
import { connectionRouter } from "./routes/connectionRoutes";
import { schemaRouter } from "./routes/schemaRoutes";
import { queryRouter } from "./routes/queryRoutes";

const app = express();

const PORT = Number(process.env.PORT) || 5000;
const CLIENT_ORIGIN =
  process.env.CLIENT_ORIGIN || "http://localhost:5173";

// Behind a hosting proxy (Render, Railway, Vercel rewrites) every request comes
// from the proxy's address, so per-IP rate limits would lump all users together.
// TRUST_PROXY=1 makes req.ip the client address from X-Forwarded-For — only set it
// when a proxy really is in front, or clients could fake their IP.
if (process.env.TRUST_PROXY) {
  const hops = Number(process.env.TRUST_PROXY);
  app.set("trust proxy", Number.isInteger(hops) ? hops : process.env.TRUST_PROXY);
}

// Middleware
app.use(
  cors({
    origin: CLIENT_ORIGIN
  })
);

app.use(express.json({ limit: "1mb" }));

// Basic server health check
app.get("/api/health", (_req, res) => {
  res.json({
    success: true,
    message: "AI Data Visualizer API is running"
  });
});

// PostgreSQL connection health check
app.get("/api/database/health", async (_req, res) => {
  try {
    const result = await getDemoConnection().query<{ database_time: Date }>(
      "SELECT NOW() AS database_time"
    );

    res.json({
      success: true,
      message: "PostgreSQL connected successfully",
      databaseTime: result.rows[0].database_time
    });
  } catch (error) {
    console.error("Database connection error:", error);

    res.status(500).json({
      success: false,
      message: "Could not connect to PostgreSQL"
    });
  }
});

// Database schema (tables, columns, keys, relationships)
// (X-Connection-Id header picks the database; none = demo)
app.use("/api/schema", resolveConnection, schemaRouter);

// Run queries (Phase 3: intent JSON directly; Phase 4: natural-language questions)
app.use("/api/query", resolveConnection, queryRouter);

// The analyst agent: several questions in a row, then an explanation (streamed)
app.use("/api/analyze", resolveConnection, analysisRouter);

// Connect your own database (test, connect, check, disconnect)
app.use("/api/connections", connectionRouter);

// Start server: verify the DB connection is safe *before* accepting requests.
async function start() {
  try {
    await assertReadOnlyConnection();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    await closePool();
    process.exit(1);
  }

  registerDemoConnection();
  startIdleEviction();

  const server = app.listen(PORT, () => {
    console.log(`AI Data Visualizer API running at http://localhost:${PORT}`);
  });

  // Warm the schema cache so the first question doesn't pay for introspection.
  // Not fatal: if it fails, GET /api/schema retries on demand.
  getDemoConnection()
    .getSchema()
    .then((schema) => {
      const tableCount = Object.keys(schema.tables).length;
      console.log(
        `Schema loaded: ${tableCount} tables/views, ${schema.relationships.length} relationships`
      );
    })
    .catch((error) => {
      console.error("Initial schema introspection failed:", error);
    });

  // Graceful shutdown: stop taking new requests, let in-flight ones finish,
  // then release DB connections so nothing is left open in Postgres.
  let shuttingDown = false;

  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return; // Ctrl+C pressed twice, or SIGINT + SIGTERM
    shuttingDown = true;
    console.log(`${signal} received, shutting down...`);

    // If something hangs (e.g. a keep-alive socket), don't wait forever.
    setTimeout(() => {
      console.error("Shutdown timed out, forcing exit");
      process.exit(1);
    }, 10_000).unref();

    server.close(async () => {
      await closeUserConnections();
      await closePool();
      console.log("Shutdown complete");
      process.exit(0);
    });

    // Express 5 / Node 19+: drop idle keep-alive connections so close() can finish.
    server.closeIdleConnections();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start();
