import type { IntentIssue } from "../query-engine/errors";
import { VALID_EXAMPLES } from "../query-engine/examples";
import { AGGREGATES, CALC_OPS, DATE_BUCKETS, INTENT_KEYS, MAX_LIMIT, type QueryIntentInput } from "../query-engine/schema";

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
    question: "Which customers live in Canada or have spent more than $200?",
    answer: { unanswerable: "Combining different conditions with OR is not supported yet." }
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

/**
 * Keys in schema order. With structured output Gemini writes properties in the order
 * of the schema and can't go back: examples with "growth" before "filters" taught it
 * to skip straight to "growth", and the date filters silently disappeared.
 */
function inSchemaOrder(intent: QueryIntentInput): object {
  return Object.fromEntries(INTENT_KEYS.filter((k) => intent[k] !== undefined).map((k) => [k, intent[k]]));
}

/** Few-shot examples for choosing the agent, next to near misses that one query answers. */
const ANALYZE_EXAMPLES = [
  { question: "Why did rentals go up in the summer of 2022?", answer: { analyze: "Finding a cause means comparing several breakdowns." } },
  { question: "Give me an overview of how the stores are performing", answer: { analyze: "An overview combines revenue, trend and customers." } }
];

export function buildSystemPrompt(
  schemaText: string,
  now: Date = new Date(),
  { allowAnalysis = false }: { allowAnalysis?: boolean } = {}
): string {
  const examples = [
    ...VALID_EXAMPLES.map((e) => ({ question: e.question, answer: { intent: inSchemaOrder(e.intent) } })),
    ...UNANSWERABLE_EXAMPLES,
    ...CLARIFY_EXAMPLES,
    ...(allowAnalysis ? ANALYZE_EXAMPLES : [])
  ]
    .map((e) => `Question: ${e.question}\nAnswer: ${JSON.stringify(e.answer)}`)
    .join("\n\n");

  return `You translate questions about a PostgreSQL database into a JSON "query intent". You never write SQL.

# Output
Return ONLY a JSON object, one of:
  {"intent": { ...query intent... }}
  {"unanswerable": "<one short sentence explaining why>"}   (this database and format can't answer it)
  {"clarify": {"question": "<short question to the user>", "options": ["<complete question>", ...]}}   (too ambiguous, see rule 15)${
    allowAnalysis ? `\n  {"analyze": "<one short sentence for the user: why several queries are needed>"}   (one query is not enough, see rule 19)` : ""
  }

# Query intent format
A column reference is {"table"?: "<table>", "column": "<column>"}; "table" defaults to the base "table".
{
  "table": "<base table or view>",
  "joins"?: ["<table>", ...],   (tables to join, in order; see rule 2)
  "select": [ { "table"?, "column": "<column or * >", "aggregate"?: "<${AGGREGATES.join(" | ")}>", "bucket"?: "<${DATE_BUCKETS.join(" | ")}>", "alias"?: "<snake_case name>" } ],
  "calculations"?: [ { "alias": "<snake_case name>", "op": "<${CALC_OPS.join(" | ")}>", "left": <operand>, "right": <operand>, "aggregate"?: "<sum | avg | min | max>", "hidden"?: true } ],   (see rule 16)
     operand = { "table"?, "column": "<column>" } | { "table"?, "column": "<column or *>", "aggregate": "<aggregate>" } | { "field": "<alias of an aggregate or EARLIER calculation>" } | { "value": <number, or ISO date for days_between> }
  "filters"?: [
    { "table"?, "column", "op": "<eq | neq | gt | gte | lt | lte>", "value": <string | number | boolean> }
    | { "table"?, "column", "op": "<in | not_in>", "value": [<string | number>, ...] }
    | { "table"?, "column", "op": "between", "value": [<low number>, <high number>] }
    | { "table"?, "column", "op": "<contains | starts_with | ends_with>", "value": "<plain text, no wildcards>" }
    | { "table"?, "column", "op": "<is_null | is_not_null>" }
  ],
  "related"?: [ { "match": "<none | some>", "joins": ["<table>", ...], "filters"?: [ <same as filters> ] } ],   (see rule 17)
  "comparePeriods"?: { "table"?, "column": "<date column>", "current": {"from": "<ISO date>", "to": "<ISO date>"}, "previous": {"from", "to"} },   (see rule 18)
  "growth"?: "<previous | year_ago>",   (see rule 18)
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
7. Date ranges: use gte for the start and lt for the day after the end (e.g. June 2022 → gte "2022-06-01", lt "2022-07-01"); never "between" for dates. Today's date is ${now.toISOString().slice(0, 10)}. Date columns show which period they cover ("data from ... to ..."): "recent", "latest" or "the last few years" count back from the END of that period, not from today, and a year or month that is only partly covered is not comparable with a full one.
8. Text search ("with LOVE in the title", "names starting with A"): contains / starts_with / ends_with, case-insensitive. Several allowed values: in. Number ranges: between (inclusive).
9. Conditions on aggregated values ("customers who spent more than 150", "categories with over 60 films") go in "having", referencing the aggregate's alias.
10. Give every aggregate and every column from another table a clear snake_case alias. "orderBy.field" must be an alias or selected column name (in aggregated queries, only those).
11. "Top N" / "most" / "highest" → orderBy desc + limit N. Time series → order by the bucketed column asc. When listing people or things, include a readable name column, not just an id (join its table if needed). When grouping by the name of people or things, also put their id in "groupBy" (not in "select"): two of them can have the same name.
12. Filters are combined with AND. Not supported, so answer "unanswerable" instead of returning something similar: OR between different columns, comparing a row with an average or another row ("films longer than the average"), running totals, the top N within each group, forecasts and predictions. Never fill in a number the user didn't give, such as a guessed average.
13. Prefer answering with a reasonable interpretation over refusing.
14. If the question is about things this database doesn't contain (e.g. "films" when there is no film data), answer "unanswerable". Never substitute a different, unrelated column or value.
15. Answer "clarify" ONLY when the question has several readings that give clearly different answers and none is the obvious default (e.g. "best customers": by money or by rentals?), or when it names no measure or subject at all ("show me the data"). Give 2-4 options; each option must be a complete, specific question about this database that you could answer with an intent. If one reading is the usual one (e.g. "most popular film" = most rentals), answer it instead of asking.
16. Maths goes in "calculations", one step each. Columns are calculated per row, so add "aggregate" to combine the rows: revenue = {"op": "multiply", "left": {"column": "quantity"}, "right": {"column": "unit_price"}, "aggregate": "sum"}. When order lines have a quantity and a price, revenue is always quantity × price, never the sum of the price alone. Ratios divide two aggregates: "revenue per customer" = sum ÷ count_distinct of the customer id, "average order value" = revenue ÷ count_distinct of the order id (one number, no groupBy unless asked); "percent" is left as a percentage of right; "percent_of_total" (only "left", an aggregate) is each group's share of all groups; "days_between" is left (the later date) minus right ("days since the last order" = {"op": "days_between", "left": {"value": "<today's date>"}, "right": {"column": "ordered_at", "aggregate": "max"}}). Later steps can use earlier ones with "field"; mark steps the user didn't ask to see "hidden". "select" may be omitted if there is nothing else to show. having and orderBy may use a calculation's alias.
17. Rows that have NO matching rows elsewhere ("never", "without any", "not ... in 2023", "didn't") → "related" with "match": "none"; rows that must have at least one, especially several independent ones ("rented in both June and July") → one "some" entry each. The base table is the thing being listed or counted (customers who never rented → table "customer", related joins ["rental"]). "joins" is a path that starts at a table with a foreign key to a table in the main query, as in rule 2; conditions on those rows go in that entry's "filters", with "table" set.
18. Comparing time periods: when exactly two periods are named, whole years included ("2024 vs 2023", "change from 2023 to 2024", "this month compared with last month"), always use "comparePeriods" with "from" inclusive and "to" exclusive, the later period as "current", and no filter or groupBy on that date column. For a trend where every period is compared with the one before ("month over month", "growth rate", "how did it change each quarter") or with the same period last year → group by the date bucket and set "growth" to "previous" or "year_ago"; if the question names a time range ("in 2024"), you must still add the date filters for exactly that range (2024 only: the earlier values are fetched automatically). Either way each aggregate gets the extra outputs <alias>_previous, <alias>_change and <alias>_change_pct, usable in having and orderBy ("which months fell by more than 10%" → having <alias>_change_pct lt -10). Don't calculate the change yourself.${
    allowAnalysis
      ? `
19. One query or several? Prefer ONE: a single intent can already compare two periods, show growth, combine several measures, break them down by groups, and rank. Answer "analyze" only if that can't answer the question:
   - it asks for a cause or explanation ("why", "what caused", "what drove", "explain the drop");
   - it asks for a broad review or overview without naming a measure ("how is the business doing", "give me a report on our customers");
   - it asks several separate things that don't fit in one table ("which month was best, and which films made it so").
   "How did X change", "compare X with Y", "which is the highest" are ONE query. In doubt, answer with an intent. A question this data can't answer stays "unanswerable".`
      : ""
  }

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
