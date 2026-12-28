import { Router } from "express";
import { answerTextHandler, askQuestionHandler, runIntentHandler } from "../controllers/queryController";

export const queryRouter = Router();

// English question → LLM → intent → SQL → rows
queryRouter.post("/", askQuestionHandler);

// The answer in words for a chart that was just sent
queryRouter.get("/answer/:id", answerTextHandler);

// Intent JSON → SQL → rows (no LLM)
queryRouter.post("/intent", runIntentHandler);
