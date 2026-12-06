import { Router } from "express";
import { runIntentHandler } from "../controllers/queryController";

export const queryRouter = Router();

// Phase 4 adds: POST /  (natural-language question → LLM → intent → results)
queryRouter.post("/intent", runIntentHandler);
