import { stepToText } from "./facts";
import type { AnalysisReport, AnalysisStep } from "./state";

/*
 * Does every number in the explanation really come from the query results?
 *
 * Language models write fluent sentences with invented numbers in them. This check is
 * plain code: it collects every number the AI was shown and looks up each number it
 * wrote. It can't judge whether a sentence is a smart conclusion, but it makes sure
 * the numbers in it are real.
 */

/** 26,505.44 | 30% | 12.5K | 3 million */
const NUMBER = /(?<![\w.])[-+−]?\$?(\d[\d,]*(?:\.\d+)?)(?:\s?(%|percent\b|k\b|thousand\b|m\b|million\b))?/gi;

interface Mention {
  text: string;
  value: number;
  /** Decimal places written, scaled: "26.5K" is exact to hundreds (-2). */
  decimals: number;
  percent: boolean;
}

export function numbersIn(text: string): Mention[] {
  return [...text.matchAll(NUMBER)].map(([match, digits, unit = ""]) => {
    const u = unit.toLowerCase();
    const power = u === "k" || u === "thousand" ? 3 : u === "m" || u === "million" ? 6 : 0;
    const plain = digits.replace(/,/g, "");
    return {
      text: match.trim(),
      value: Number(plain) * 10 ** power,
      decimals: (plain.split(".")[1]?.length ?? 0) - power,
      percent: u === "%" || u === "percent"
    };
  });
}

/** The written number is the real one, rounded to the decimals the AI chose. */
function matches(mention: Mention, real: number): boolean {
  const step = 10 ** -mention.decimals;
  // Signs are words in a sentence ("fell by 9%"), so compare sizes. Slightly more than
  // half a step: "3.4" is fine for 3.45 whichever way it was rounded.
  return Math.abs(Math.abs(real) - mention.value) <= step * 0.501;
}

/** One message per number that can't be found (empty = all fine). */
export function findUnsupportedNumbers(text: string, steps: AnalysisStep[], question: string): string[] {
  const known = [question, ...steps.map((s, i) => stepToText(s, i + 1))].flatMap(numbersIn).map((n) => n.value);
  return numbersIn(text)
    .filter((n) => {
      // "the top 3", "two of the 5 ratings": counting words, not data. Percentages always count as data.
      if (!n.percent && Number.isInteger(n.value) && n.value <= 10) return false;
      return !known.some((real) => matches(n, real));
    })
    .map((n) => n.text);
}

/** Problems per sentence, written so the AI can fix them. */
export function checkReport(report: AnalysisReport, steps: AnalysisStep[], question: string): string[] {
  const problems: string[] = [];
  const check = (text: string, where: string) => {
    const bad = findUnsupportedNumbers(text, steps, question);
    if (bad.length) problems.push(`${where}: ${bad.join(", ")} does not appear in the results`);
  };
  check(report.headline, "headline");
  for (const [name, items] of [["finding", report.findings], ["explanation", report.explanations]] as const) {
    items.forEach((f, i) => {
      check(f.text, `${name} ${i + 1}`);
      if (!steps[f.step - 1]?.ok) problems.push(`${name} ${i + 1}: step ${f.step} has no result to refer to`);
    });
  }
  return problems;
}

/** Last resort after the second draft: keep only what can be backed up. */
export function keepSupported(report: AnalysisReport, steps: AnalysisStep[], question: string): AnalysisReport {
  const fine = (text: string) => findUnsupportedNumbers(text, steps, question).length === 0;
  const supported = (f: { text: string; step: number }) => fine(f.text) && Boolean(steps[f.step - 1]?.ok);
  return {
    headline: fine(report.headline) ? report.headline : "Here is what the data shows",
    findings: report.findings.filter(supported),
    explanations: report.explanations.filter(supported)
  };
}
