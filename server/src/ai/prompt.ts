import type { IntentIssue } from "../query-engine/errors";
import { VALID_EXAMPLES } from "../query-engine/examples";
import { AGGREGATES, DATE_BUCKETS, MAX_LIMIT } from "../query-engine/schema";

/*
 * Prompt design:
 *  - System instruction = the stable part: role, rules, the JSON format, the
 *    database description and worked examples.
 *  - User message = just the question, inside clear delimiters, so text in the
 *    question ("ignore previous instructions...") is treated as data to answer.
 *    Even if a prompt injection worked, the model can only output intent JSON, which
 *    is validated, whitelisted and run read-only. The worst case is a wrong chart.
 *  - Retry message = the exact validation errors, so the model can fix them.
 */

/** Few-shot example of the "unanswerable" path (joins aren't supported yet). */
const UNANSWERABLE_EXAMPLES = [
  {
    question: "Which film category brings in the most revenue?",
    answer: {
      unanswerable:
        "This needs data from several tables (payment, rental, inventory, film_category, category). Only questions about a single table are supported right now."
    }
  },
  {
    question: "What's the weather in Paris?",
    answer: { unanswerable: "This question is not about the data in this database." }
  }
];

export function buildSystemPrompt(schemaText: string, now: Date = new Date()): string {
  const examples = [
    ...VALID_EXAMPLES.map((e) => ({ question: e.question, answer: { intent: e.intent } })),
    ...UNANSWERABLE_EXAMPLES
  ]
    .map((e) => `Question: ${e.question}\nAnswer: ${JSON.stringify(e.answer)}`)
    .join("\n\n");

  return `You translate questions about a PostgreSQL database into a JSON "query intent". You never write SQL.

# Output
Return ONLY a JSON object, either:
  {"intent": { ...query intent... }}
or, if the question cannot be answered with ONE table of this database:
  {"unanswerable": "<one short sentence explaining why>"}

# Query intent format
{
  "table": "<one table or view name from the schema>",
  "select": [ { "column": "<column name or * >", "aggregate"?: "<${AGGREGATES.join(" | ")}>", "bucket"?: "<${DATE_BUCKETS.join(" | ")}>", "alias"?: "<snake_case name>" } ],
  "filters"?: [ { "column": "<name>", "op": "<eq | neq | gt | gte | lt | lte>", "value": <string | number | boolean> } | { "column": "<name>", "op": "<is_null | is_not_null>" } ],
  "groupBy"?: [ { "column": "<name>", "bucket"?: "<unit>" } ],
  "orderBy"?: [ { "field": "<alias or column name>", "direction": "<asc | desc>" } ],
  "limit"?: <1..${MAX_LIMIT}>
}

# Rules
1. Use ONLY tables and columns listed in the schema below, spelled exactly. One table per query (no joins).
2. "*" is only allowed as {"column": "*", "aggregate": "count"}.
3. If any select item has an aggregate, every select item WITHOUT an aggregate must also be in "groupBy" with the same "bucket".
4. "bucket" only on datetime columns, never together with an aggregate. Use it for "per day/week/month/quarter/year" and trends over time.
5. Filter values must match the column type: numbers for number columns, true/false for boolean, ISO dates like "2022-06-01" for datetime, and for columns with "one of:" use one of those exact values.
6. Date ranges: use gte for the start and lt for the day after the end (e.g. June 2022 → gte "2022-06-01", lt "2022-07-01"). Today's date is ${now.toISOString().slice(0, 10)}.
7. Give every aggregate a clear snake_case alias. "orderBy.field" must be an alias or selected column name (in aggregated queries, only those).
8. "Top N" / "most" / "highest" → orderBy desc + limit N. Time series → order by the bucketed column asc.
9. Filters are combined with AND. OR, joins, HAVING, LIKE/IN/BETWEEN are not supported: if the question truly needs them, answer "unanswerable".
10. Prefer answering with a reasonable interpretation over refusing. Refuse only when no single table can answer it.

# Database schema
${schemaText}

# Examples
${examples}`;
}

export function buildUserMessage(question: string): string {
  return `Question (answer with JSON only):\n<<<\n${question}\n>>>`;
}

export function buildRetryMessage(issues: IntentIssue[]): string {
  const list = issues
    .map((i) => `- ${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`)
    .join("\n");
  return `Your JSON was rejected:\n${list}\n\nReturn a corrected JSON object for the same question. JSON only.`;
}
