// Random statements with a known truth: what a card offers never loses it, answers give what was shown, and nothing
// vanishes from a reading and its report (ENG-06 FR 5, FR 10; IMP-06 FR 1). PROPERTY_RUNS raises the number of files.
import { describe, expect, it } from "vitest";

import { DirectionError } from "../direction/decide.ts";
import { day, input, money } from "./fixtures.test-helper.ts";
import { searchTable, type SearchInput, type SearchResult, type TableAnswers } from "./search.ts";
import { readingsToShow, type Shown, type Variant } from "./variants.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 150);
const SEED = Number(process.env.PROPERTY_SEED ?? 1);

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return {
    below,
    chance: (n: number) => below(n) === 0,
    pick: <T>(l: readonly T[]): T => l[below(l.length)]!,
  };
}

const FORMS = ["unsigned", "signed", "pair", "marks"] as const;

function file(seed: number) {
  const r = random(seed);
  const form = r.pick(FORMS);
  const count = 2 + r.below(9);
  const newest = r.chance(2);
  const withBalance = !r.chance(3);
  const sparse = r.chance(4);
  const lowDays = r.chance(3);
  const posted = r.chance(5);
  let balance = 100_000;
  const rows = Array.from({ length: count }, (_, i) => {
    const value = r.chance(6) ? 100 : 1 + r.below(20_000);
    // No answer turns a single row that nothing tells apart from the others: without signs or marks, money comes in only
    // where a balance before and after it says so.
    const told = form !== "unsigned" || (withBalance && !sparse && i > 0);
    const coming = form === "pair" && i < 2 ? i === 0 : told && r.chance(4);
    const amount = coming ? value : -value;
    balance += amount;
    const size = money(value);
    const figures =
      form === "unsigned"
        ? [size]
        : form === "signed"
          ? [money(amount)]
          : form === "pair"
            ? amount < 0
              ? [size, ""]
              : ["", size]
            : [size, amount < 0 ? "DR" : "CR"];
    const two = (n: number) => String(n).padStart(2, "0");
    const date = lowDays ? `0${1 + Math.floor(i / 4)}.0${1 + Math.floor(i / 4) + (i % 4)}.2026` : day(i);
    const iso = lowDays
      ? `2026-${two(1 + Math.floor(i / 4) + (i % 4))}-${two(1 + Math.floor(i / 4))}`
      : date.split(".").reverse().join("-");
    const printed = !withBalance
      ? []
      : sparse && r.chance(3) && i > 0 && i < count - 1
        ? [""]
        : [money(balance)];
    const dates = posted ? [date, day(i + 40)] : [date];
    return { amount, iso, cells: [...dates, "Shop", ...figures, ...printed] };
  });
  if (newest) rows.reverse();
  const header = [
    "Date",
    ...(posted ? ["Posted"] : []),
    "Text",
    ...(form === "pair" ? ["Out", "In"] : form === "marks" ? ["Sum", "Kind"] : ["Sum"]),
    ...(withBalance ? ["Balance"] : []),
  ];
  // The oldest row has no balance before it: when it alone goes the other way in a column without signs, nothing tells
  // it, and a person's answer about the column turns it with the rest.
  const inOrder = newest ? [...rows].reverse() : rows;
  const oddFirst =
    form === "unsigned" &&
    new Set(inOrder.slice(1).map((row) => row.amount < 0)).size === 1 &&
    inOrder[0]!.amount < 0 !== inOrder[1]!.amount < 0;
  return { rows, cells: [header, ...rows.map((row) => row.cells)], oddFirst };
}

type File = ReturnType<typeof file>;

/** Operations as the truth of the file has them. */
function isTruth({ rows }: File, result: SearchResult): boolean {
  const operations = result.reading?.operations ?? [];
  return (
    operations.length === rows.length &&
    operations.every(
      (operation, i) =>
        operation.date === rows[i]!.iso &&
        operation.amount?.toFixed(2) === (rows[i]!.amount / 100).toFixed(2),
    )
  );
}

/** The person's answers for rows that have nothing to pick: the direction of each as the file truly has it. */
function byRow(own: File, base: SearchInput, result: SearchResult): TableAnswers | null {
  const open = result.open.find((field) => field.field === "direction");
  if (!open || result.amount === null) return null;
  const answers = base.answers ?? { table: base.table.firstRecord };
  const rows = result.directionRecords.flatMap((record, i) => {
    const row = result.direction!.rows[i]!;
    const truth = own.rows[record - 1]!.amount;
    return row.amount === null && row.magnitude
      ? [{ field: "row" as const, row: record, value: truth < 0 ? ("out" as const) : ("in" as const) }]
      : [];
  });
  if (rows.length === 0) return null;
  const direction = [...(answers.direction ?? []), ...rows];
  return { ...answers, roles: { amount: result.amount, balance: result.balance }, direction };
}

/** A row that another answer already sides takes no answer of its own. */
function attempt(next: SearchInput): Shown | null {
  try {
    return readingsToShow(next);
  } catch (error) {
    if (error instanceof DirectionError) return null;
    throw error;
  }
}

/** The truth is read, or a variant offered under it leads to it. */
function reaches(own: File, base: SearchInput, shown: Shown, depth: number): boolean {
  if (shown.kind === "refused") return false;
  if (isTruth(own, shown.result)) return true;
  const variants =
    shown.kind === "rows"
      ? shown.variants
      : shown.kind === "fields"
        ? shown.fields.flatMap((field) => field.variants)
        : [];
  if (depth === 0) return false;
  const rows = byRow(own, base, shown.result);
  if (rows) {
    const next = { ...base, answers: rows };
    const after = attempt(next);
    if (after && reaches(own, next, after, depth - 1)) return true;
  }
  return variants.some((variant) => {
    const next = { ...base, answers: variant.answers };
    return reaches(own, next, readingsToShow(next), depth - 1);
  });
}

function sameAsShown(base: SearchInput, variant: Variant, examples: readonly number[]): void {
  const result = searchTable({ ...base, answers: variant.answers });
  variant.reads.forEach((read, i) => {
    const operation = result.reading?.operations.find((o) => o.record === examples[i]);
    if (operation) {
      expect([operation.date, operation.amount?.toString()]).toEqual([read?.date, read?.amount?.toString()]);
    }
  });
}

describe("property: what a card offers", () => {
  it(
    "ENG-06@engine FR 5: truth reachable, variants distinct, answers as shown, no record lost",
    { timeout: 60_000 },
    () => {
      const failed: string[] = [];
      for (let seed = SEED; seed < SEED + RUNS; seed++) {
        const own = file(seed);
        const base = input(own.cells);
        const shown = readingsToShow(base);
        if (shown.kind === "refused") {
          failed.push(`${seed} refused`);
          continue;
        }
        if (!own.oddFirst && !reaches(own, base, shown, 4)) failed.push(`${seed} truth`);
        const groups =
          shown.kind === "rows"
            ? [shown]
            : shown.kind === "fields"
              ? shown.fields.filter((f) => f.variants.length)
              : [];
        for (const { variants, examples } of groups) {
          for (const variant of variants) {
            sameAsShown(base, variant, examples);
            expect(Object.keys(variant)).toEqual([
              "answers",
              "settles",
              "because",
              "reads",
              "doubts",
              "left",
            ]);
            const result = searchTable({ ...base, answers: variant.answers as TableAnswers });
            const listed = [
              ...(result.reading?.operations.map((o) => o.record) ?? []),
              ...result.report.map((row) => row.record),
            ].sort((a, b) => a - b);
            expect(listed).toEqual(own.cells.map((_, record) => record));
          }
          const read = variants.map((v) =>
            v.reads.map((r) => `${r?.date}|${r?.amount}|${r?.magnitude}`).join(),
          );
          if (shown.kind === "rows" && new Set(read).size !== read.length) failed.push(`${seed} alike`);
        }
      }
      expect(failed).toEqual([]);
    },
  );
});
