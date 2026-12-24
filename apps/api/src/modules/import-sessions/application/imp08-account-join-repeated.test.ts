import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { judgeFiles } from "./account-join.ts";
import { accountRows } from "./account-rows.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview, type StoredDecision } from "./review.ts";

/** IMP-08@main-flows FR 21: an operation in two files of one account is counted once on the joined row. Synthetic. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const MINE = "00000000-0000-4000-8000-0000000000a1";

interface Figures {
  readonly start: string;
  readonly end: string;
  readonly opening: string | null;
  readonly closing: string | null;
  readonly beforeLastDay?: string;
  readonly first?: readonly string[];
  readonly last?: readonly string[];
  readonly rows: number | null;
}

const review = (n: number, f: Figures): FileReview =>
  ({
    batchFileId: id(n),
    batchId: id(9),
    accountId: null,
    accountCurrency: null,
    suggestedAccountId: null,
    checks: {
      currency: "EUR",
      currencies: ["EUR"],
      controls: [],
      bounds: {
        start: f.start,
        end: f.end,
        opening: f.opening,
        closing: f.closing,
        currency: "EUR",
        ...(f.beforeLastDay ? { beforeLastDay: f.beforeLastDay } : {}),
        firstDayAmounts: f.first,
        lastDayAmounts: f.last,
      },
      account: { status: "match", reasons: [] },
      detected: { bank: "Приклад Банк", mask: "…4417", currency: "EUR", bankInDirectory: false },
      ...(f.rows === null ? {} : { card: { rows: { parsed: f.rows, inTable: f.rows } } }),
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

const forms = new Map([1, 2, 3].map((n) => [id(n), "form"]));
const stored = (d: DecisionInput): Decided => ({
  slot: slotOf(d),
  fileId: d.fileId,
  decision: d as StoredDecision,
  decidedBy: id(8),
  decidedAt: new Date(0),
});
const existing = (n: number) =>
  stored({
    kind: "file-account",
    fileId: id(n),
    account: "own",
    action: "existing",
    accountId: MINE,
  } as DecisionInput);

// Three operations on 31.01, two of them of one amount; the later file repeats that day.
const DAY = ["-10.00", "-10.00", "-30.00"];
const jan: Figures = {
  start: "2026-01-01",
  end: "2026-01-31",
  opening: "100.00",
  closing: "250.00",
  beforeLastDay: "300.00",
  last: DAY,
  rows: 8,
};
const feb: Figures = {
  start: "2026-01-31",
  end: "2026-02-28",
  opening: "300.00",
  closing: "180.00",
  beforeLastDay: "200.00",
  first: DAY,
  last: ["-20.00"],
  rows: 7,
};
const mar: Figures = {
  start: "2026-02-28",
  end: "2026-03-31",
  opening: "200.00",
  closing: "90.00",
  first: ["-20.00"],
  rows: 4,
};
const files = (...figures: Figures[]) => figures.map((f, i) => review(i + 1, f));
const count = (reviews: readonly FileReview[], decisions: readonly Decided[] = []) =>
  accountRows(reviews, decisions, forms).map((r) => [r.parts.length, r.rowCount]);

describe("IMP-08@main-flows FR 21: a repeated border day is counted once", () => {
  it("IMP-08@main-flows FR 21: two files sharing a day of three operations", () => {
    expect(count(files(jan, feb))).toEqual([[2, 12]]);
    expect(judgeFiles(files(jan, feb)).repeatedRows).toBe(3);
  });

  it("IMP-08@main-flows FR 21: three files with two repeated borders", () => {
    expect(count(files(jan, feb, mar))).toEqual([[3, 15]]);
  });

  it("IMP-08@main-flows FR 21: a file of one day in the middle", () => {
    const day: Figures = {
      start: "2026-01-31",
      end: "2026-01-31",
      opening: "300.00",
      closing: "250.00",
      beforeLastDay: "300.00",
      first: DAY,
      last: DAY,
      rows: 3,
    };
    const after: Figures = { ...feb, rows: 7 };
    expect(count(files(jan, day, after))).toEqual([[3, 12]]);
  });

  it("IMP-08@main-flows FR 21: the same date with other operations takes nothing off", () => {
    const other: Figures = { ...feb, opening: "250.00", first: ["-1.00"] };
    expect(count(files(jan, other), [existing(1), existing(2)])).toEqual([[2, 15]]);
  });

  it("IMP-08@main-flows FR 21: an overlap of several days takes nothing off", () => {
    const over: Figures = { ...feb, start: "2026-01-20" };
    expect(judgeFiles(files(jan, over)).repeatedRows).toBe(0);
    expect(count(files(jan, over), [existing(1), existing(2)])).toEqual([[2, 15]]);
  });

  it("IMP-08@main-flows FR 21: an unknown count stays unknown", () => {
    expect(count(files(jan, { ...feb, rows: null }))).toEqual([[2, null]]);
    expect(count(files(jan, { ...feb, rows: null }), [existing(1), existing(2)])).toEqual([[2, null]]);
  });

  it("IMP-08@main-flows FR 21: files of one existing account count the day once", () => {
    expect(count(files(jan, feb, mar), [existing(1), existing(2), existing(3)])).toEqual([[3, 15]]);
  });

  it("IMP-08@main-flows FR 21: a joined row that shares an existing account is not subtracted twice", () => {
    const reviews = files(jan, feb, mar).map((r, i) => (i < 2 ? { ...r, accountId: MINE } : r));
    const put = stored({
      kind: "file-account",
      fileId: id(2),
      account: "own",
      action: "merge",
      intoFile: id(1),
    } as DecisionInput);
    // The first two files are one row of the bound account; the third goes there too, so the proof is refused
    // (two files are bound) and the plain sum of the rows stands: 12 + 4.
    expect(count(reviews, [put, existing(3)])).toEqual([[3, 16]]);
  });

  it("IMP-08@main-flows FR 21: a border with an unknown balance takes nothing off", () => {
    expect(judgeFiles(files(jan, { ...feb, opening: null })).repeatedRows).toBe(0);
    const put = stored({
      kind: "file-account",
      fileId: id(2),
      account: "own",
      action: "merge",
      intoFile: id(1),
    } as DecisionInput);
    expect(count(files(jan, { ...feb, opening: null }), [put])).toEqual([[2, 15]]);
  });

  it("IMP-08@main-flows FR 21: the count of the repeated day is no part of the row the step shows", () => {
    const [row] = accountRows(files(jan, feb), [], forms);
    expect(Object.keys(row!.joined!).sort()).toEqual(["gaps", "reasons", "status"]);
  });
});
