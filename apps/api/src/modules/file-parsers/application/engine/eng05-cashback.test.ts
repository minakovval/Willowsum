// ENG-05@engine FR 4: the purchase stays beside the account's sum in a table with a cashback column. All data invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineOperation, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-12-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};

const money = (cents: number): string => (cents / 100).toFixed(2);

/** Ten operations, oldest first, with a running balance: one income, every third in hryvnias, the rest in euros. */
const ROWS = Array.from({ length: 10 }, (_, i) => {
  const foreign = i % 3 !== 0;
  const bought = i === 3 ? 90_000 : -(1500 + ((i * 733) % 9000));
  const card = foreign ? bought * 40 : bought;
  return {
    day: 10 + i,
    foreign,
    bought,
    card,
    cashback: card < 0 && i % 4 === 1 ? Math.round(-card / 100) : 0,
  };
});

interface Columns {
  readonly purchase?: string;
  readonly cashback?: string;
}

const file = ({ purchase = "Operation amount", cashback = "Cashback amount (UAH)" }: Columns): string[] => {
  let balance = 5_000_000;
  return [
    [
      "Date",
      "Description",
      "Card currency amount (UAH)",
      purchase,
      "Operation currency",
      cashback,
      "Balance",
    ].join(";"),
    ...ROWS.map((row, i) => {
      balance += row.card;
      return [
        `${row.day}.03.2026`,
        `Shop ${i}`,
        money(row.card),
        money(row.bought),
        row.foreign ? "EUR" : "UAH",
        row.cashback ? money(row.cashback) : "—",
        money(balance),
      ].join(";");
    }),
  ];
};

const read = (lines: readonly string[], answers: EngineAnswers = {}): EngineReading =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), INPUT, answers, zlibUnzip);
const operations = (reading: EngineReading): EngineOperation[] =>
  reading.tables.flatMap((table) => table.operations);
const originals = (reading: EngineReading) => operations(reading).map((own) => own.original);
const amounts = (reading: EngineReading) => operations(reading).map((own) => Number(own.amount));

const PURCHASES = ROWS.map((row) =>
  row.foreign ? { amount: String(Math.abs(row.bought) / 100), currency: "EUR" } : null,
);
const CARD = ROWS.map((row) => row.card / 100);

describe("ENG-05 a cashback column beside the purchase", () => {
  it.each([
    "Cashback amount (UAH)",
    "Cash back (UAH)",
    "Rewards (UAH)",
    "Bonus (UAH)",
    "Сума кешбеку (UAH)",
    "Кэшбэк (UAH)",
    "Бонуси (UAH)",
  ])("ENG-05@engine FR 4: «%s» does not hide the purchase amount and currency", (cashback) => {
    const reading = read(file({ cashback }));
    expect(originals(reading)).toEqual(PURCHASES);
    expect(amounts(reading)).toEqual(CARD);
    expect(operations(reading).map((own) => own.fee)).toEqual(ROWS.map(() => null));
  });

  it.each(["Operation amount incl. cashback", "Purchase amount (cashback)", "Сума операції з кешбеком"])(
    "ENG-05@engine FR 4: a purchase column headed «%s» is not set aside as cashback",
    (purchase) => {
      expect(originals(read(file({ purchase, cashback: "Note" })))).toEqual(PURCHASES);
    },
  );

  it.each([
    "Amount without cashback",
    "Amount excluding bonus",
    "Сума без кешбеку",
    "Сума з урахуванням бонусів",
    "Amount net of cashback",
    "Amount less rewards",
    "Amount (cashback deducted)",
    "Сума за вирахуванням кешбеку",
    "Сума мінус бонуси",
  ])("ENG-05@engine FR 4: «%s» is money counted beside a cashback and keeps the purchase", (purchase) => {
    expect(originals(read(file({ purchase, cashback: "Note" })))).toEqual(PURCHASES);
  });

  it("ENG-05@engine FR 4: a purchase column without a heading is not set aside as cashback", () => {
    const lines = file({ purchase: "" }).map((line, i) => {
      const cells = line.split(";");
      if (i > 0) cells[3] = `${cells[3]} ${cells[4]}`;
      return cells.join(";");
    });
    expect(originals(read(lines))).toEqual(PURCHASES);
  });

  it("ENG-05@engine FR 4: without a purchase column the cashback is no original amount", () => {
    const lines = file({}).map((line) => {
      const cells = line.split(";");
      cells.splice(3, 1);
      return cells.join(";");
    });
    const reading = read(lines);
    expect(originals(reading)).toEqual(ROWS.map(() => null));
    expect(amounts(reading)).toEqual(CARD);
    expect(operations(reading).map((own) => own.fee)).toEqual(ROWS.map(() => null));
  });

  it("ENG-05@engine FR 4: beside a sum of zero the cashback is no purchase", () => {
    // Without a balance the person names the column, and nothing checks the row of zero.
    const lines = [...file({}), "25.03.2026;Shop 10;0.00;0.00;EUR;3.00;"].map((line) =>
      line.replace(/;[^;]*$/, ""),
    );
    const roles = { amount: 2, balance: null };
    const currency = { kind: "one" as const, code: "UAH" };
    const direction = [{ field: "table" as const, value: "as-marked" as const }];
    const reading = read(lines, { tables: { 1: { roles, currency, direction } } });
    expect(operations(reading)).toHaveLength(11);
    expect(originals(reading)).toEqual([...PURCHASES, null]);
    expect(amounts(reading)).toEqual([...CARD, 0]);
  });

  it("ENG-05@engine FR 4: a column the rate proves is the purchase whatever its name says", () => {
    const reading = read([
      "Date;Description;Card currency amount (UAH);Bonus sum;Operation currency;Exchange rate",
      "13.11.2026;Grocery;-46.75;-46.75;UAH;—",
      "14.11.2026;Books;-412.50;-10.00;EUR;41.2500",
      "15.11.2026;Hotel;-1031.66;-25.01;EUR;41.2500",
      "16.11.2026;Cloud;-310.43;-7.50;USD;41.3900",
      "17.11.2026;Transfer;500.00;500.00;UAH;—",
    ]);
    const answered = read([
      "Date;Description;Card currency amount (UAH);Other sum;Operation currency;Exchange rate",
      "13.11.2026;Grocery;-46.75;-46.75;UAH;—",
      "14.11.2026;Books;-412.50;-10.00;EUR;41.2500",
      "15.11.2026;Hotel;-1031.66;-25.01;EUR;41.2500",
      "16.11.2026;Cloud;-310.43;-7.50;USD;41.3900",
      "17.11.2026;Transfer;500.00;500.00;UAH;—",
    ]);
    expect(reading.open.map((field) => field.field)).toEqual(answered.open.map((field) => field.field));
    expect(originals(reading)).toEqual(originals(answered));
    expect(originals(reading).filter(Boolean)).toHaveLength(3);
  });
});
