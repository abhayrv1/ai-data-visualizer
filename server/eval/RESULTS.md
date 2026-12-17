# Benchmark results

Run on 2026-12-17 · 86 questions · models: gemini-3.5-flash-lite, gemini-3.1-flash-lite

**Accuracy: 83/86 (96.5%)**

| Category | Passed | Accuracy |
|---|---|---|
| simple | 15/15 | 100.0% |
| time | 10/10 | 100.0% |
| join | 15/15 | 100.0% |
| filter | 9/10 | 90.0% |
| ranking | 9/10 | 90.0% |
| bookstore | 12/12 | 100.0% |
| unanswerable | 8/9 | 88.9% |
| clarify | 5/5 | 100.0% |

- Median time per question (AI + database): 4.4 s
- Needed the retry with error feedback: 1
- A question passes when the rows match the reference SQL (execution accuracy),
  or, for "unanswerable" / "clarify" cases, when no query was run and the AI
  refused or asked. See `eval/cases.ts` and `eval/compare.ts`.

## Failures

- **f01** How many films are rated G or PG?
  answer: expected 1 rows, got 2
- **r02** Which customers made more than 85 payments?
  answer: expected 3 columns, got 2
- **u08** Which films are rated PG?
  answer: ran a query instead of refusing
