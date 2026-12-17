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

/**
 * Few-shot examples of the "clarify" path. Kept to questions where the readings
 * give really different answers; everything else should get a sensible default.
 */
const CLARIFY_EXAMPLES = [
  {
    question: "Who are our best customers?",
    answer: {
      clarify: {
        question: "What makes a customer one of the best?",
        options: [
          "Who are the top 10 customers by total amount paid?",
          "Who are the top 10 customers by number of rentals?"
        ]
      }
    }
  },
  {
    question: "Show me the data",
    answer: {
      clarify: {
        question: "Which part of the data would you like to see?",
        options: [
          "What is the total revenue per month?",
          "How many films are there in each category?",
          "How many rentals are there per store?"
        ]
      }
    }
  }
];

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
    ...UNANSWERABLE_EXAMPLES,
    ...CLARIFY_EXAMPLES
  ]
    .map((e) => `Question: ${e.question}\nAnswer: ${JSON.stringify(e.answer)}`)
    .join("\n\n");

  return `You translate questions about a PostgreSQL database into a JSON "query intent". You never write SQL.

# Output
Return ONLY a JSON object, one of:
  {"intent": { ...query intent... }}
  {"unanswerable": "<one short sentence explaining why>"}   (this database and format can't answer it)
  {"clarify": {"question": "<short question to the user>", "options": ["<complete question>", ...]}}   (too ambiguous, see rule 15)

# Query intent format
A column reference is {"table"?: "<table>", "column": "<column>"}; "table" defaults to the base "table".
{
  "table": "<base table or view>",
  "joins"?: ["<table>", ...],   (tables to join, in order; see rule 2)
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
2. Joins: to use a column from another table, set its "table" AND list that table in "joins". "joins" is the path of tables from the base table, in order, following the foreign keys under "Relationships": each table must have a foreign key to the base table or to a table earlier in the list, so include every table in between (payment → category is ["rental", "inventory", "film", "film_category", "category"], not ["category"]). The path may branch (["customer", "inventory", "film"] from rental). List table names only; never describe join conditions. Choose as base "table" the table whose rows you are counting or summing (e.g. payment for revenue, rental for rentals).
3. "*" is only allowed as {"column": "*", "aggregate": "count"}.
4. If any select item has an aggregate, every select item WITHOUT an aggregate must also be in "groupBy" with the same "table" and "bucket".
5. "bucket" only on datetime columns, never together with an aggregate. Use it for "per day/week/month/quarter/year" and trends over time.
6. Filter values must match the column type: numbers for number columns, true/false for boolean, ISO dates like "2022-06-01" for datetime, and for columns with "one of:" use one of those exact values.
7. Date ranges: use gte for the start and lt for the day after the end (e.g. June 2022 → gte "2022-06-01", lt "2022-07-01"); never "between" for dates. Today's date is ${now.toISOString().slice(0, 10)}.
8. Text search ("with LOVE in the title", "names starting with A"): contains / starts_with / ends_with, case-insensitive. Several allowed values: in. Number ranges: between (inclusive).
9. Conditions on aggregated values ("customers who spent more than 150", "categories with over 60 films") go in "having", referencing the aggregate's alias.
10. Give every aggregate and every column from another table a clear snake_case alias. "orderBy.field" must be an alias or selected column name (in aggregated queries, only those).
11. "Top N" / "most" / "highest" → orderBy desc + limit N. Time series → order by the bucketed column asc. When listing people or things, include a readable name column, not just an id.
12. Filters are combined with AND. OR between different columns, anti-joins ("never", "without any"), subqueries and arithmetic between columns or aggregates ("divided by", "price times quantity", "profit = revenue - cost", ratios, percentages of another column) are not supported: answer "unanswerable" instead of returning the parts.
13. Prefer answering with a reasonable interpretation over refusing.
14. If the question is about things this database doesn't contain (e.g. "films" when there is no film data), answer "unanswerable". Never substitute a different, unrelated column or value.
15. Answer "clarify" ONLY when the question has several readings that give clearly different answers and none is the obvious default (e.g. "best customers": by money or by rentals?), or when it names no measure or subject at all ("show me the data"). Give 2-4 options; each option must be a complete, specific question about this database that you could answer with an intent. If one reading is the usual one (e.g. "most popular film" = most rentals), answer it instead of asking.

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
