# Benchmark results

Run on 2026-12-23 · 109 questions · models: gemini-3.5-flash-lite, gemini-3.1-flash-lite

**Accuracy: 100/109 (91.7%)**

| Category | Passed | Accuracy |
|---|---|---|
| simple | 15/15 | 100.0% |
| time | 10/10 | 100.0% |
| join | 15/15 | 100.0% |
| filter | 9/10 | 90.0% |
| ranking | 8/10 | 80.0% |
| bookstore | 12/12 | 100.0% |
| calculated | 6/8 | 75.0% |
| never | 8/8 | 100.0% |
| periods | 5/7 | 71.4% |
| unanswerable | 8/9 | 88.9% |
| clarify | 4/5 | 80.0% |

- Median time per question (AI + database): 2.0 s
- Needed the retry with error feedback: 5
- A question passes when the rows match the reference SQL (execution accuracy),
  or, for "unanswerable" / "clarify" cases, when no query was run and the AI
  refused or asked. See `eval/cases.ts` and `eval/compare.ts`.

## Failures

- **f01** How many films are rated G or PG?
  answer: expected 1 rows, got 2
- **r02** Which customers made more than 85 payments?
  answer: expected 3 columns, got 2
- **r04** Which actors have appeared in more than 40 films?
  answer: expected 2 rows, got 3
- **k04** Which 3 authors earned the most revenue?
  answer: no column has the values of "name"
- **k08** What is the revenue per rental divided by film length for each film?
  invalid: the operands are already aggregated; remove "aggregate"
- **p01** How did total revenue in 2025 compare to 2024?
  answer: expected 1 rows, got 2
- **p07** By what percentage did customer sign-ups change from 2023 to 2024?
  answer: expected 1 rows, got 2
- **u11** Which films cost more to replace than the average film?
  answer: ran a query instead of refusing
- **c03** Which store is doing best?
  answer: ran a query instead of refusing
