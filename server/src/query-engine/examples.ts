import type { QueryIntentInput } from "./schema";

/*
 * Question → intent pairs for the Pagila sample database.
 *
 * Used in three places:
 *  - tests (now): every valid example must parse; every invalid one must fail
 *  - few-shot examples in the LLM prompt (Phase 4)
 *  - the seed of the accuracy benchmark (Phase 9)
 *
 * All single-table (no joins until Phase 5).
 */

export interface IntentExample {
  question: string;
  intent: QueryIntentInput;
  /** What chart this should end up as (Phase 6), for documentation. */
  expectedChart: "bar" | "line" | "pie" | "scatter" | "table" | "number";
}

export const VALID_EXAMPLES: IntentExample[] = [
  {
    question: "How many films are there in each rating?",
    expectedChart: "bar",
    intent: {
      table: "film",
      select: [
        { column: "rating" },
        { column: "*", aggregate: "count", alias: "film_count" }
      ],
      groupBy: [{ column: "rating" }],
      orderBy: [{ field: "film_count", direction: "desc" }]
    }
  },
  {
    question: "What is the total revenue per month?",
    expectedChart: "line",
    intent: {
      table: "payment",
      select: [
        { column: "payment_date", bucket: "month", alias: "month" },
        { column: "amount", aggregate: "sum", alias: "revenue" }
      ],
      groupBy: [{ column: "payment_date", bucket: "month" }],
      orderBy: [{ field: "month", direction: "asc" }]
    }
  },
  {
    question: "What is the average film length for each rating?",
    expectedChart: "bar",
    intent: {
      table: "film",
      select: [
        { column: "rating" },
        { column: "length", aggregate: "avg", alias: "avg_length_minutes" }
      ],
      groupBy: [{ column: "rating" }],
      orderBy: [{ field: "avg_length_minutes", direction: "desc" }]
    }
  },
  {
    question: "Who are the top 10 customers by total amount paid?",
    expectedChart: "bar",
    intent: {
      table: "payment",
      select: [
        { column: "customer_id" },
        { column: "amount", aggregate: "sum", alias: "total_paid" }
      ],
      groupBy: [{ column: "customer_id" }],
      orderBy: [{ field: "total_paid", direction: "desc" }],
      limit: 10
    }
  },
  {
    question: "Which films are longer than 3 hours?",
    expectedChart: "table",
    intent: {
      table: "film",
      select: [{ column: "title" }, { column: "length" }],
      filters: [{ column: "length", op: "gt", value: 180 }],
      orderBy: [{ field: "length", direction: "desc" }]
    }
  },
  {
    question: "How many rentals did each staff member process?",
    expectedChart: "bar",
    intent: {
      table: "rental",
      select: [
        { column: "staff_id" },
        { column: "*", aggregate: "count", alias: "rentals" }
      ],
      groupBy: [{ column: "staff_id" }],
      orderBy: [{ field: "rentals", direction: "desc" }]
    }
  },
  {
    question: "How many rentals were there each day in June 2022?",
    expectedChart: "line",
    intent: {
      table: "rental",
      select: [
        { column: "rental_date", bucket: "day", alias: "day" },
        { column: "*", aggregate: "count", alias: "rentals" }
      ],
      filters: [
        { column: "rental_date", op: "gte", value: "2022-06-01" },
        { column: "rental_date", op: "lt", value: "2022-07-01" }
      ],
      groupBy: [{ column: "rental_date", bucket: "day" }],
      orderBy: [{ field: "day", direction: "asc" }]
    }
  },
  {
    question: "How many customers are active vs inactive?",
    expectedChart: "pie",
    intent: {
      table: "customer",
      select: [
        { column: "activebool", alias: "is_active" },
        { column: "*", aggregate: "count", alias: "customers" }
      ],
      groupBy: [{ column: "activebool" }]
    }
  },
  {
    question: "How many different customers paid us each month?",
    expectedChart: "line",
    intent: {
      table: "payment",
      select: [
        { column: "payment_date", bucket: "month", alias: "month" },
        { column: "customer_id", aggregate: "count_distinct", alias: "paying_customers" }
      ],
      groupBy: [{ column: "payment_date", bucket: "month" }],
      orderBy: [{ field: "month", direction: "asc" }]
    }
  },
  {
    question: "List PG-13 films that rent for less than $1, cheapest to replace first",
    expectedChart: "table",
    intent: {
      table: "film",
      select: [
        { column: "title" },
        { column: "rental_rate" },
        { column: "replacement_cost" }
      ],
      filters: [
        { column: "rating", op: "eq", value: "PG-13" },
        { column: "rental_rate", op: "lt", value: 1 }
      ],
      orderBy: [{ field: "replacement_cost", direction: "asc" }],
      limit: 50
    }
  }
];

export interface InvalidExample {
  why: string;
  intent: unknown;
  /** A substring expected in one of the Zod error messages or paths. */
  expectedError: string;
}

/** Things an LLM realistically gets wrong. Each must be rejected. */
export const INVALID_EXAMPLES: InvalidExample[] = [
  {
    why: "unknown key (joins aren't supported yet) — strict objects reject it",
    intent: { table: "payment", select: [{ column: "amount" }], joins: [{ table: "customer" }] },
    expectedError: "joins"
  },
  {
    why: "raw SQL smuggled in as an extra key",
    intent: { table: "film", select: [{ column: "title" }], sql: "DROP TABLE film" },
    expectedError: "sql"
  },
  {
    why: "empty select",
    intent: { table: "film", select: [] },
    expectedError: "select"
  },
  {
    why: '"*" with an aggregate other than count',
    intent: { table: "payment", select: [{ column: "*", aggregate: "sum" }] },
    expectedError: '"*" can only be used with aggregate "count"'
  },
  {
    why: "plain column next to an aggregate but missing from groupBy",
    intent: {
      table: "film",
      select: [{ column: "rating" }, { column: "*", aggregate: "count" }]
    },
    expectedError: "must also appear in groupBy"
  },
  {
    why: "grouped by raw date but selected the month bucket",
    intent: {
      table: "payment",
      select: [
        { column: "payment_date", bucket: "month" },
        { column: "amount", aggregate: "sum" }
      ],
      groupBy: [{ column: "payment_date" }]
    },
    expectedError: "same bucket"
  },
  {
    why: "limit above the maximum",
    intent: { table: "film", select: [{ column: "title" }], limit: 5000 },
    expectedError: "limit"
  },
  {
    why: "operator not supported yet (LIKE comes in Phase 5)",
    intent: {
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "title", op: "like", value: "%LOVE%" }]
    },
    expectedError: "filters"
  },
  {
    why: "IS NULL with a value",
    intent: {
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "original_language_id", op: "is_null", value: 1 }]
    },
    expectedError: "filters"
  },
  {
    why: "two outputs with the same name",
    intent: {
      table: "payment",
      select: [
        { column: "amount", aggregate: "sum", alias: "total" },
        { column: "amount", aggregate: "avg", alias: "total" }
      ]
    },
    expectedError: 'duplicate output name "total"'
  },
  {
    why: "alias that tries to break out of quoting",
    intent: {
      table: "film",
      select: [{ column: "title", alias: 'x"; DROP TABLE film; --' }]
    },
    expectedError: "alias must be letters"
  },
  {
    why: "bucket on an aggregate",
    intent: {
      table: "payment",
      select: [{ column: "amount", aggregate: "sum", bucket: "month" }]
    },
    expectedError: "bucket can only be used on a non-aggregated column"
  }
];
