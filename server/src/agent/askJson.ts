import { z } from "zod";
import type { LlmClient, LlmMessage } from "../ai/llmClient";
import { dropNulls, sanitizeForGemini } from "../ai/responseSchema";
import { stripCodeFence } from "../ai/questionToIntent";

/** The AI's answer had the wrong shape twice. */
export class AgentAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentAnswerError";
  }
}

/**
 * Ask for JSON of a given shape: structured output, then Zod, then one retry with the
 * exact errors. The same recipe as questionToIntent, for the agent's small answers.
 */
export async function askJson<T extends z.ZodType>(
  llm: LlmClient,
  schema: T,
  prompt: { system: string; user: string }
): Promise<z.output<T>> {
  const jsonSchema = sanitizeForGemini(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));
  const messages: LlmMessage[] = [{ role: "user", text: prompt.user }];
  let problem = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { text } = await llm.generateJson({ system: prompt.system, messages, jsonSchema });
    const parsed = schema.safeParse(dropNulls(tryParse(text)));
    if (parsed.success) return parsed.data;
    problem = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    messages.push({ role: "model", text }, { role: "user", text: `Your JSON was rejected: ${problem}. Return corrected JSON only.` });
  }
  throw new AgentAnswerError(problem);
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(stripCodeFence(text));
  } catch {
    return undefined; // Zod then reports "expected object, received undefined"
  }
}
