// ENG-08@engine AC 20, ENG-05@engine FR 5, FR 8, FR 11: several accounts of one file are asked beside the sum column, not
// after it. Every file, card and account here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { book, row, text } from "../../domain/engine/excel/testing.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";
import type { EngineAnswers, EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const read = (lines: readonly string[], answers: EngineAnswers = {}): EngineReading =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), INPUT, answers, zlibUnzip);

const day = (at: number) => `${13 + at}.05.2026`;
/** Two columns of figures that nothing proves to be the sum, so no row is an operation until it is chosen. */
const figures = (at: number) => `-${at + 1}0.00;${at + 1}.00`;
const table = (column: string, of: readonly string[]): string[] => [
  `Date;Description;${column}Amount;Fee total`,
  ...of.map((name, at) => `${day(at)};Shop ${at};${name && `${name};`}${figures(at)}`),
];
const alternate = (first: string, second: string) => [first, second, first, second, first, second];
const CARDS = alternate("5168 **** **** 0042", "4149 **** **** 0043");
const ONE_CARD = alternate("5168 **** **** 0042", "5168 **** **** 0042");
const headed = (...headings: readonly string[]) =>
  headings.flatMap((heading, one) => [
    heading,
    "Date;Description;Amount;Fee total",
    ...[0, 1, 2].map((at) => `${day(at)};Shop ${one}-${at};${figures(3 * one + at)}`),
  ]);

const fields = (reading: EngineReading) => reading.open.filter((f) => f.blocks).map((f) => f.field);
const blocksOf = ({ blocks }: EngineReading) =>
  blocks.map(({ id, name, last4, records, owner }) => ({ id, name, last4, records, owner }));
const operations = (reading: EngineReading) => reading.tables.flatMap((one) => one.operations);

/** The reading with the sum column, and whatever it opens, answered by the first variant of each. */
function chosen(lines: readonly string[], given: EngineAnswers = {}) {
  let answers = given;
  let reading = read(lines, answers);
  for (;;) {
    const next = reading.open.find(
      (f) => f.blocks && f.table !== null && f.field !== "owner" && f.variants.length > 0,
    );
    if (!next) return { answers, reading };
    const tables = { ...answers.tables };
    for (const [at, more] of Object.entries(next.variants[0]!.answers.tables ?? {})) {
      tables[at] = { ...tables[at], ...more };
    }
    answers = { ...answers, tables };
    reading = read(lines, answers);
  }
}

const SEVERAL: readonly (readonly [string, string[]])[] = [
  ["a card column", table("Card;", CARDS)],
  ["a wallet column", table("Wallet;", alternate("Main", "Savings"))],
  ["headings over blocks", headed("Main account", "Savings account")],
];

describe("ENG-08@engine AC 20: several accounts are asked with the sum column", () => {
  it.each(SEVERAL)("%s: both questions stand on the first card", (_, lines) => {
    const first = read(lines);
    expect(fields(first)).toEqual(expect.arrayContaining(["amount", "accounts-split"]));
    const split = first.open.find((f) => f.field === "accounts-split")!;
    expect(split).toMatchObject({ table: null, blocks: true });
    expect(split.variants.map((v) => v.answers.accounts!.split).sort()).toEqual(["one", "several"]);
    // Nothing can be applied yet.
    expect(operations(first)).toEqual([]);
    expect(chosen(lines).reading.open.map((f) => f.field)).toContain("accounts-split");
  });

  it.each(SEVERAL.flatMap(([name, lines]) => (["one", "several"] as const).map((s) => [name, s, lines])))(
    "%s: «%s» answered before the sum is kept and gives the blocks it gives after it",
    (_, split, lines) => {
      const answer: EngineAnswers = { accounts: { split: split as "one" | "several" } };
      const early = read(lines as string[], answer);
      expect(early.rejected).toEqual([]);
      expect(fields(early)).toContain("amount");
      expect(fields(early)).not.toContain("accounts-split");
      expect(operations(early)).toEqual([]);

      const sumFirst = chosen(lines as string[]);
      const after = read(lines as string[], { ...sumFirst.answers, ...answer });
      const before = chosen(lines as string[], answer).reading;
      expect(after.rejected).toEqual([]);
      expect(before.rejected).toEqual([]);
      expect(blocksOf(before)).toEqual(blocksOf(after));
      expect(blocksOf(early)).toEqual(blocksOf(after));
      expect(after.blocks).toHaveLength(split === "one" ? 1 : 2);
    },
  );

  // The headers the old reading took for an account's: no return to it asks for them any more (ENG-05 FR 5, FR 11).
  const NAMES = alternate("Main", "Savings");
  it.each([
    ...["Source", "Джерело", "Source of funds", "Рах", "Wallet name", "Мій гаманець"].map((h) => [h, NAMES]),
    ...["Картки", "Картку", "Card no", "Bank card", "Payment card", "Моя картка", "Картка списання"].map(
      (h) => [h, CARDS],
    ),
    ...["Номер карти", "Карта/рахунок", "Card used", "Картка операції", "Transaction card"].map((h) => [
      h,
      CARDS,
    ]),
  ] as [string, string[]][])(
    "a column «%s» with two values asks before the sum and after it",
    (header, of) => {
      const lines = table(`${header};`, of);
      expect(fields(read(lines))).toContain("accounts-split");
      expect(chosen(lines).reading.open.map((f) => f.field)).toContain("accounts-split");
    },
  );

  it.each([
    ...["Source", "Wallet name"].map((h) => [h, alternate("Main", "Main")]),
    ...["Bank card", "Картка списання"].map((h) => [h, ONE_CARD]),
    ...["Card holder", "Картка отримувача", "Card transaction"].map((h) => [h, NAMES]),
    ["Discard reason", NAMES],
  ] as [string, string[]][])("a column «%s» of one value or of another party asks nothing", (header, of) => {
    const { reading } = chosen(table(`${header};`, of));
    expect(reading.open.map((f) => f.field)).not.toContain("accounts-split");
  });

  it("an own account column without another sign asks after the sum: balances may prove it yet", () => {
    const lines = table("Account;", alternate("Main", "Savings"));
    expect(fields(read(lines))).toContain("amount");
    expect(fields(read(lines))).not.toContain("accounts-split");
    expect(chosen(lines).reading.open.map((f) => f.field)).toContain("accounts-split");
  });

  it.each([
    ["one card", table("Card;", ONE_CARD)],
    ["one wallet", table("Wallet;", alternate("Main", "Main"))],
    ["one heading", headed("Main account")],
    ["no account at all", table("", ["", "", "", ""])],
    // The dated line of a total is no operation once the sum is chosen, so its word names no second account.
    [
      "one wallet and a total line",
      [...table("Wallet;", alternate("Main", "Main")), "19.05.2026;Total;Total;210.00;21.00"],
    ],
  ])("%s: no account question, before the sum or after it", (_, lines) => {
    const first = read(lines);
    expect(fields(first)).toContain("amount");
    expect(fields(first)).not.toContain("accounts-split");
    expect(first.blocks).toEqual([]);
    expect(chosen(lines).reading.open.map((f) => f.field)).not.toContain("accounts-split");
  });
});

/** A workbook with one sheet per account; every sheet prints `headers` and `count` rows of `line`. */
const workbook = (
  headers: readonly string[],
  line: (at: number, sheet: string) => readonly string[],
  sheets: readonly (readonly [string, number])[],
): Uint8Array =>
  book({
    sheets: sheets.map(([name, count]) => ({
      name,
      rows: [headers, ...Array.from({ length: count }, (_, at) => line(at, name))]
        .map((cells, at) => row(at + 1, ...cells.map((value, c) => text(`${"ABCDE"[c]!}${at + 1}`, value))))
        .join(""),
    })),
  });
const amount = (at: number) => `${at % 3 ? "-" : ""}${at + 1}.00`;
const dated = (at: number) => `2026-05-${13 + (at % 15)}`;
const SHEETS = [
  ["Everyday", 15],
  ["Savings", 20],
  ["Travel", 25],
] as const;
const PLAIN = workbook(
  ["Date", "Description", "Amount"],
  (at, sheet) => [dated(at), `Shop ${sheet} ${at}`, amount(at)],
  SHEETS,
);
/** A second figure that may yet be a balance. */
const TWO_FIGURES = workbook(
  ["Date", "Description", "Amount", "Fee total"],
  (at, sheet) => [dated(at), `Shop ${sheet} ${at}`, `-${at + 1}0.00`, `${at + 1}.00`],
  SHEETS,
);
const readBook = (bytes: Uint8Array, answers: EngineAnswers = {}) =>
  readEngineFile(bytes, INPUT, answers, zlibUnzip);
const shape = ({ blocks }: EngineReading) => blocks.map(({ id, sheets, rows }) => [id, sheets, rows]);
const openFields = (reading: EngineReading) => reading.open.map((f) => f.field);

/** Every table answered by the first variant of its questions, `upTo` of them in all. */
function answeredTables(bytes: Uint8Array, given: EngineAnswers, upTo = Infinity) {
  let answers = given;
  let reading = readBook(bytes, answers);
  for (let done = 0; done < upTo; done++) {
    const next = reading.open.find((f) => f.table !== null && f.variants.length > 0);
    if (!next) break;
    const tables = { ...answers.tables };
    for (const [at, more] of Object.entries(next.variants[0]!.answers.tables ?? {})) {
      tables[at] = { ...tables[at], ...more };
    }
    answers = { ...answers, tables };
    reading = readBook(bytes, answers);
    expect(reading.rejected).toEqual([]);
  }
  return reading;
}

describe("ENG-08@engine FR 4, FR 7: the accounts of a book of sheets are asked once", () => {
  it("ENG-08@engine AC 12: the first card asks every sheet's sum and the split, with every sheet's account", () => {
    const first = readBook(PLAIN);
    expect(openFields(first).filter((f) => f === "amount")).toHaveLength(3);
    expect(openFields(first).filter((f) => f === "accounts-split")).toHaveLength(1);
    expect(openFields(first).filter((f) => f === "owner")).toHaveLength(3);
    expect(shape(first)).toEqual([
      [0, ["Everyday"], 15],
      [1, ["Savings"], 20],
      [2, ["Travel"], 25],
    ]);
  });

  it("ENG-08@engine FR 7: «several» and three accounts given first stay through every later answer", () => {
    const early: EngineAnswers = {
      accounts: { split: "several", owners: { "0": "acc-1", "1": "skip", "2": "acc-1" } },
    };
    const first = readBook(PLAIN, early);
    const after = answeredTables(PLAIN, early);
    expect(first.rejected).toEqual([]);
    expect(after.open.filter((f) => f.field === "amount")).toEqual([]);
    expect(shape(after)).toEqual(shape(first));
    expect(after.blocks.map((b) => b.owner)).toEqual(first.blocks.map((b) => b.owner));
  });

  it("IMP-15@engine AC 2: sheets named by their years are asked early, «one» first", () => {
    const years = workbook(
      ["Date", "Description", "Amount"],
      (at, sheet) => [dated(at), `Shop ${sheet} ${at}`, amount(at)],
      [
        ["2023", 4],
        ["2024", 5],
      ],
    );
    const split = readBook(years).open.find((f) => f.field === "accounts-split")!;
    expect(split.variants.map((v) => v.answers.accounts!.split)).toEqual(["one", "several"]);
  });

  it("ENG-08@engine AC 20: sheets that may yet have a balance wait; once two are read the third joins at once", () => {
    const first = readBook(TWO_FIGURES);
    expect(openFields(first)).not.toContain("accounts-split");
    expect(first.blocks).toEqual([]);
    // One table read: still nothing to list. Two: the list is asked, with the unread sheet in it.
    expect(openFields(answeredTables(TWO_FIGURES, {}, 1))).not.toContain("accounts-split");
    const two = answeredTables(TWO_FIGURES, {}, 2);
    expect(openFields(two)).toContain("amount");
    expect(openFields(two)).toContain("accounts-split");
    expect(shape(two)).toEqual([
      [0, ["Everyday"], 15],
      [1, ["Savings"], 20],
      [2, ["Travel"], 25],
    ]);
  });

  it("ENG-08@engine AC 12: an account whose rows are not read yet shows the rows of its sheet", () => {
    const rowCounts = (reading: EngineReading) =>
      statementOfEngine(parseStatement(PLAIN), reading, "money").parsed.checks.accounts!.accounts.map(
        (account) => account.rowCount,
      );
    expect(rowCounts(readBook(PLAIN))).toEqual([15, 20, 25]);
    expect(rowCounts(answeredTables(PLAIN, {}))).toEqual([15, 20, 25]);
  });
});
