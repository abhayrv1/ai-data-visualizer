import { Router } from "express";
import { analyzeHandler } from "../controllers/analysisController";
import { rateLimit } from "../middleware/rateLimit";

export const analysisRouter = Router();

// One analysis is 5-10 AI calls, so a few clicks could use up the AI quota.
analysisRouter.post(
  "/",
  rateLimit({ windowMs: 5 * 60_000, max: 10, message: "Too many analyses in a short time. Wait a few minutes and try again." }),
  analyzeHandler
);
