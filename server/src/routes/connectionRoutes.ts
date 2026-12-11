import { Router } from "express";
import {
  createConnectionHandler,
  currentConnectionHandler,
  deleteConnectionHandler,
  testConnectionHandler
} from "../controllers/connectionController";
import { rateLimit } from "../middleware/rateLimit";
import { resolveConnection } from "../middleware/resolveConnection";

export const connectionRouter = Router();

// Each attempt is a real login on someone's database: limit how fast anyone can try.
const connectLimit = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 15,
  message: "Too many connection attempts. Wait a few minutes and try again."
});

connectionRouter.post("/test", connectLimit, testConnectionHandler);
connectionRouter.post("/", connectLimit, createConnectionHandler);
connectionRouter.get("/current", resolveConnection, currentConnectionHandler);
connectionRouter.delete("/current", resolveConnection, deleteConnectionHandler);
