import type { Request, Response } from "express";
import { connectionOf } from "../middleware/resolveConnection";

// GET /api/schema           → cached schema of the request's database
// GET /api/schema?refresh=1 → re-introspect (e.g. after the database changed)
export async function getSchemaHandler(req: Request, res: Response) {
  const refresh = req.query.refresh === "1" || req.query.refresh === "true";

  try {
    const schema = await connectionOf(res).getSchema({ refresh });
    res.json({ success: true, schema });
  } catch (error) {
    console.error("Schema introspection failed:", error);
    res.status(500).json({
      success: false,
      message: "Could not read the database schema"
    });
  }
}
