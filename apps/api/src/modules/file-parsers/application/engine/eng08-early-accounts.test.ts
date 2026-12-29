// ENG-08@engine AC 20, ENG-05@engine FR 5, FR 8, FR 11: several accounts of one file are asked beside the sum column, not
// after it. Every file, card and account here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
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
