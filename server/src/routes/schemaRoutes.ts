import { Router } from "express";
import { getSchemaHandler } from "../controllers/schemaController";

export const schemaRouter = Router();

schemaRouter.get("/", getSchemaHandler);
