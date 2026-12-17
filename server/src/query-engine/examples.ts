import type { QueryIntentInput } from "./schema";

/*
 * Question → intent pairs for the Pagila sample database.
 *
 * Used in three places:
 *  - tests (now): every valid example must parse; every invalid one must fail
 *  - few-shot examples in the LLM prompt (Phase 4)
 *  - the seed of the accuracy benchmark (Phase 9)
 *
 * The first 10 use one table; the rest use joins, HAVING, IN, BETWEEN and text search.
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
  },

  // ---------- joins (columns from other tables; "joins" lists the path, in order) ----------
  {
    question: "Which film category brings in the most revenue?",
    expectedChart: "bar",
    // payment → rental → inventory → film → film_category → category (5 joins)
    intent: {
      table: "payment",
      joins: ["rental", "inventory", "film", "film_category", "category"],
      select: [
        { table: "category", column: "name", alias: "category" },
        { column: "amount", aggregate: "sum", alias: "revenue" }
      ],
      groupBy: [{ table: "category", column: "name" }],
      orderBy: [{ field: "revenue", direction: "desc" }]
    }
  },
  {
    question: "Who are the top 5 customers by total spending? Show their names.",
    expectedChart: "bar",
    intent: {
      table: "payment",
      joins: ["customer"],
      select: [
        { column: "customer_id" },
        { table: "customer", column: "first_name" },
        { table: "customer", column: "last_name" },
        { column: "amount", aggregate: "sum", alias: "total_spent" }
      ],
      groupBy: [
        { column: "customer_id" },
        { table: "customer", column: "first_name" },
        { table: "customer", column: "last_name" }
      ],
      orderBy: [{ field: "total_spent", direction: "desc" }],
      limit: 5
    }
  },
  {
    question: "Which customers rented ACADEMY DINOSAUR, and how many times?",
    expectedChart: "table",
    // rental → customer, and rental → inventory → film (the list can branch)
    intent: {
      table: "rental",
      joins: ["customer", "inventory", "film"],
      select: [
        { table: "customer", column: "first_name" },
        { table: "customer", column: "last_name" },
        { column: "*", aggregate: "count", alias: "times_rented" }
      ],
      filters: [{ table: "film", column: "title", op: "eq", value: "ACADEMY DINOSAUR" }],
      groupBy: [
        { table: "customer", column: "first_name" },
        { table: "customer", column: "last_name" }
      ],
      orderBy: [{ field: "times_rented", direction: "desc" }]
    }
  },
  {
    question: "What is the total revenue per customer country?",
    expectedChart: "bar",
    // payment → customer → address → city → country
    intent: {
      table: "payment",
      joins: ["customer", "address", "city", "country"],
      select: [
        { table: "country", column: "country" },
        { column: "amount", aggregate: "sum", alias: "revenue" }
      ],
      groupBy: [{ table: "country", column: "country" }],
      orderBy: [{ field: "revenue", direction: "desc" }],
      limit: 20
    }
  },

  // ---------- HAVING, IN, BETWEEN, text search ----------
  {
    question: "Which customers have spent more than $300 in total?",
    expectedChart: "bar",
    intent: {
      table: "payment",
      select: [
        { column: "customer_id" },
        { column: "amount", aggregate: "sum", alias: "total_spent" }
      ],
      groupBy: [{ column: "customer_id" }],
      having: [{ field: "total_spent", op: "gt", value: 300 }],
      orderBy: [{ field: "total_spent", direction: "desc" }]
    }
  },
  {
    question: "How many films are in the Action, Comedy and Drama categories?",
    expectedChart: "bar",
    intent: {
      table: "film_category",
      joins: ["category"],
      select: [
        { table: "category", column: "name", alias: "category" },
        { column: "*", aggregate: "count", alias: "films" }
      ],
      filters: [{ table: "category", column: "name", op: "in", value: ["Action", "Comedy", "Drama"] }],
      groupBy: [{ table: "category", column: "name" }],
      orderBy: [{ field: "films", direction: "desc" }]
    }
  },
  {
    question: "Which films have LOVE in the title?",
    expectedChart: "table",
    intent: {
      table: "film",
      select: [{ column: "title" }, { column: "release_year" }],
      filters: [{ column: "title", op: "contains", value: "love" }],
      orderBy: [{ field: "title", direction: "asc" }]
    }
  },
  {
    question: "How many films of each rating are between 60 and 90 minutes long?",
    expectedChart: "bar",
    intent: {
      table: "film",
      select: [{ column: "rating" }, { column: "*", aggregate: "count", alias: "films" }],
      filters: [{ column: "length", op: "between", value: [60, 90] }],
      groupBy: [{ column: "rating" }],
      orderBy: [{ field: "films", direction: "desc" }]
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
    why: "explicit join conditions — joins is a list of table names; ON conditions come from foreign keys",
    intent: {
      table: "payment",
      select: [{ column: "amount" }],
      joins: [{ table: "customer", on: "payment.customer_id = customer.customer_id" }]
    },
    expectedError: "joins"
  },
  {
    why: "having without any aggregate",
    intent: {
      table: "film",
      select: [{ column: "title" }],
      having: [{ field: "title", op: "gt", value: 1 }]
    },
    expectedError: "having needs at least one aggregate"
  },
  {
    why: "having on a field that isn't an aggregate output",
    intent: {
      table: "film",
      select: [{ column: "rating" }, { column: "*", aggregate: "count", alias: "films" }],
      groupBy: [{ column: "rating" }],
      having: [{ field: "rating", op: "eq", value: 1 }]
    },
    expectedError: "having.field must be the output name of an aggregate: films"
  },
  {
    why: "empty IN list",
    intent: {
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "rating", op: "in", value: [] }]
    },
    expectedError: "filters"
  },
  {
    why: "between with low > high",
    intent: {
      table: "film",
      select: [{ column: "title" }],
      filters: [{ column: "length", op: "between", value: [90, 60] }]
    },
    expectedError: "low <= high"
  },
  {
    why: "grouped column from a different table than the selected one",
    intent: {
      table: "payment",
      select: [
        { table: "customer", column: "customer_id" },
        { column: "amount", aggregate: "sum" }
      ],
      groupBy: [{ column: "customer_id" }]
    },
    expectedError: "same table and bucket"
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
    expectedError: "same table and bucket"
  },
  {
    why: "limit above the maximum",
    intent: { table: "film", select: [{ column: "title" }], limit: 5000 },
    expectedError: "limit"
  },
  {
    why: "raw LIKE with a pattern — text search is contains/starts_with/ends_with with plain text",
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
