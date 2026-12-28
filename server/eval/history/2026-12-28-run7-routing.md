# Benchmark results

Run on 2026-12-28 · 109 questions · models: gemini-3.1-flash-lite, gemini-3.5-flash-lite

**Accuracy: 103/109 (94.5%)**

| Category | Passed | Accuracy |
|---|---|---|
| simple | 15/15 | 100.0% |
| time | 10/10 | 100.0% |
| join | 15/15 | 100.0% |
| filter | 9/10 | 90.0% |
| ranking | 10/10 | 100.0% |
| bookstore | 12/12 | 100.0% |
| calculated | 7/8 | 87.5% |
| never | 8/8 | 100.0% |
| periods | 5/7 | 71.4% |
| unanswerable | 7/9 | 77.8% |
| clarify | 5/5 | 100.0% |

- Median time per question (AI + database): 2.1 s
- Needed the retry with error feedback: 3
- A question passes when the rows match the reference SQL (execution accuracy),
  or, for "unanswerable" / "clarify" cases, when no query was run and the AI
  refused or asked. See `eval/cases.ts` and `eval/compare.ts`.

## Failures

- **f01** How many films are rated G or PG?
  answer: expected 1 rows, got 2
- **k08** What is the revenue per rental divided by film length for each film?
  answer: expected 958 rows, got 50
- **p03** What was the month over month revenue growth in 2025?
  answer: no column has the values of "pct"
- **p04** How did the number of payments in each quarter of 2024 compare with the same quarter of 2023?
  invalid: "payment_date (bucket: quarter)" is not aggregated, so it must also appear in groupBy with the same table and bucket
- **u11** Which films cost more to replace than the average film?
  answer: ran a query instead of refusing
- **u13** What are the 3 most rented films in each category?
  answer: ran a query instead of refusing
