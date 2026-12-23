# Benchmark results

Run on 2026-12-23 · 109 questions · models: gemini-3.5-flash-lite, gemini-3.1-flash-lite

**Accuracy: 103/109 (94.5%)**

| Category | Passed | Accuracy |
|---|---|---|
| simple | 15/15 | 100.0% |
| time | 10/10 | 100.0% |
| join | 15/15 | 100.0% |
| filter | 9/10 | 90.0% |
| ranking | 7/10 | 70.0% |
| bookstore | 12/12 | 100.0% |
| calculated | 8/8 | 100.0% |
| never | 8/8 | 100.0% |
| periods | 6/7 | 85.7% |
| unanswerable | 8/9 | 88.9% |
| clarify | 5/5 | 100.0% |

- Median time per question (AI + database): 1.8 s
- Needed the retry with error feedback: 4
- A question passes when the rows match the reference SQL (execution accuracy),
  or, for "unanswerable" / "clarify" cases, when no query was run and the AI
  refused or asked. See `eval/cases.ts` and `eval/compare.ts`.

## Failures

- **f01** How many films are rated G or PG?
  answer: expected 1 rows, got 2
- **r02** Which customers made more than 85 payments?
  answer: expected 3 columns, got 2
- **r04** Which actors have appeared in more than 40 films?
  answer: expected 3 columns, got 2
- **r07** Which countries have more than 50 customers?
  answer: no column has the values of "count"
- **p01** How did total revenue in 2025 compare to 2024?
  invalid: don't group by the compared date: for a trend per month use "growth" ("year_ago" = same month last year) instead of comparePeriods, and filter the date to the later period
- **u08** Which films are rated PG?
  answer: ran a query instead of refusing
