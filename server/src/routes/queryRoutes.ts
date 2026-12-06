import { Router } from "express";
import { askQuestionHandler, runIntentHandler } from "../controllers/queryController";

export const queryRouter = Router();

// English question → LLM → intent → SQL → rows
queryRouter.post("/", askQuestionHandler);

// Intent JSON → SQL → rows (no LLM)
queryRouter.post("/intent", runIntentHandler);
