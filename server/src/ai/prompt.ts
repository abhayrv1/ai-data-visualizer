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

/** Few-shot examples of the "unanswerable" path. */
const UNANSWERABLE_EXAMPLES = [
  {
    question: "Which customers have never rented a film?",
    answer: {
      unanswerable:
        "Finding rows with NO matching rows in another table (anti-join) is not supported yet."
    }
  },
  {
    question: "What's the weather in Paris?",
    answer: { unanswerable: "This question is not about the data in this database." }
  },
  {
    // The film-store database has no music data: refuse instead of answering
    // about films. On another database, the same applies to e.g. "films".
    question: "Which albums are in the jazz genre?",
    answer: { unanswerable: "This database has no data about albums or music." }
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
or, if the question cannot be answered with this database and format:
  {"unanswerable": "<one short sentence explaining why>"}

# Query intent format
A column reference is {"table"?: "<table>", "column": "<column>"}; "table" defaults to the base "table".
{
  "table": "<base table or view>",
  "select": [ { "table"?, "column": "<column or * >", "aggregate"?: "<${AGGREGATES.join(" | ")}>", "bucket"?: "<${DATE_BUCKETS.join(" | ")}>", "alias"?: "<snake_case name>" } ],
  "filters"?: [
    { "table"?, "column", "op": "<eq | neq | gt | gte | lt | lte>", "value": <string | number | boolean> }
    | { "table"?, "column", "op": "<in | not_in>", "value": [<string | number>, ...] }
    | { "table"?, "column", "op": "between", "value": [<low number>, <high number>] }
    | { "table"?, "column", "op": "<contains | starts_with | ends_with>", "value": "<plain text, no wildcards>" }
    | { "table"?, "column", "op": "<is_null | is_not_null>" }
  ],
  "groupBy"?: [ { "table"?, "column", "bucket"?: "<unit>" } ],
  "having"?: [ { "field": "<alias of an aggregate in select>", "op": "<eq | neq | gt | gte | lt | lte>", "value": <number | ISO date> } ],
  "orderBy"?: [ { "field": "<alias or column name>", "direction": "<asc | desc>" } ],
  "limit"?: <1..${MAX_LIMIT}>
}

# Rules
1. Use ONLY tables and columns listed in the schema below, spelled exactly.
2. Joins are automatic: to use a column from another table, set its "table". The engine connects the tables along the foreign keys listed under "Relationships". Never describe join conditions. Choose as base "table" the table whose rows you are counting or summing (e.g. payment for revenue, rental for rentals).
3. "*" is only allowed as {"column": "*", "aggregate": "count"}.
4. If any select item has an aggregate, every select item WITHOUT an aggregate must also be in "groupBy" with the same "table" and "bucket".
5. "bucket" only on datetime columns, never together with an aggregate. Use it for "per day/week/month/quarter/year" and trends over time.
6. Filter values must match the column type: numbers for number columns, true/false for boolean, ISO dates like "2022-06-01" for datetime, and for columns with "one of:" use one of those exact values.
7. Date ranges: use gte for the start and lt for the day after the end (e.g. June 2022 → gte "2022-06-01", lt "2022-07-01"); never "between" for dates. Today's date is ${now.toISOString().slice(0, 10)}.
8. Text search ("with LOVE in the title", "names starting with A"): contains / starts_with / ends_with, case-insensitive. Several allowed values: in. Number ranges: between (inclusive).
9. Conditions on aggregated values ("customers who spent more than 150", "categories with over 60 films") go in "having", referencing the aggregate's alias.
10. Give every aggregate and every column from another table a clear snake_case alias. "orderBy.field" must be an alias or selected column name (in aggregated queries, only those).
11. "Top N" / "most" / "highest" → orderBy desc + limit N. Time series → order by the bucketed column asc. When listing people or things, include a readable name column, not just an id.
12. Filters are combined with AND. OR between different columns, anti-joins ("never", "without any") and subqueries are not supported: answer "unanswerable".
13. Prefer answering with a reasonable interpretation over refusing.
14. If the question is about things this database doesn't contain (e.g. "films" when there is no film data), answer "unanswerable". Never substitute a different, unrelated column or value.

# Database schema
${schemaText}

# Examples
These come from a DIFFERENT sample database (a film rental store). They show the JSON format and how to reason; use only the tables and columns of the schema above.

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
