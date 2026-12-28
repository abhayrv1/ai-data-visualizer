# Benchmark results

Run on 2026-12-28 · 109 questions · models: gemini-3.5-flash-lite, gemini-3.1-flash-lite

**Accuracy: 104/109 (95.4%)**

| Category | Passed | Accuracy |
|---|---|---|
| simple | 15/15 | 100.0% |
| time | 10/10 | 100.0% |
| join | 14/15 | 93.3% |
| filter | 9/10 | 90.0% |
| ranking | 10/10 | 100.0% |
| bookstore | 12/12 | 100.0% |
| calculated | 7/8 | 87.5% |
| never | 8/8 | 100.0% |
| periods | 5/7 | 71.4% |
| unanswerable | 9/9 | 100.0% |
| clarify | 5/5 | 100.0% |

- Median time per question (AI + database): 3.0 s
- Needed the retry with error feedback: 6
- A question passes when the rows match the reference SQL (execution accuracy),
  or, for "unanswerable" / "clarify" cases, when no query was run and the AI
  refused or asked. See `eval/cases.ts` and `eval/compare.ts`.

## Failures

- **j13** Which 5 countries have the most rentals?
  answer: no column has the values of "country"
- **f01** How many films are rated G or PG?
  answer: expected 1 rows, got 2
- **k08** What is the revenue per rental divided by film length for each film?
  answer: expected 958 rows, got 50
- **p04** How did the number of payments in each quarter of 2024 compare with the same quarter of 2023?
  invalid: "payment_date (bucket: quarter)" is not aggregated, so it must also appear in groupBy with the same table and bucket
- **p07** By what percentage did customer sign-ups change from 2023 to 2024?
  answer: expected 1 rows, got 2
