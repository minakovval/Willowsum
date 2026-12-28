// Signs that a file holds several accounts and nothing proves it: the person is asked, never read as one silently
// (ENG-05@engine FR 5, 8, 11, 12, edge case 10). Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { book, HEADER, statement } from "./book.fixture.ts";
import { answerAccounts, decideAccounts, type AccountsReading } from "./decide.ts";

type Rows = readonly (readonly string[])[];

const sizes = (reading: AccountsReading) => reading.blocks.map((block) => block.records.length);
const day = (i: number) => `2026-03-${String(i + 1).padStart(2, "0")}`;

/** Eight rows «Date, <header>, Amount», the values of the column in turn. */
const column = (header: string, values: readonly string[]): Rows => [
  ["Date", header, "Amount"],
  ...Array.from({ length: 8 }, (_, i) => [day(i), values[i % values.length]!, `-${i + 2}.50`]),
];

/** Rows under the headers, each with an amount in one money column in turn. */
const wide = (headers: readonly string[], cells = headers.map((_, k) => k)): Rows => [
  ["Date", ...headers],
  ...Array.from({ length: 6 }, (_, i) => [
    day(i),
    ...headers.map((_, k) => (cells[i % cells.length] === k ? `-${i + 2}.50` : "")),
  ]),
];

/** Statements under one header each, the balance running on from one to the next. */
function chained(count: number): Rows[] {
  let opening = "900";
  return Array.from({ length: count }, (_, k) => {
    const { rows, closing } = statement(opening, ["-5", "-6"], 1 + 2 * k);
    opening = closing;
    return rows;
  });
}
const headed = (...headings: readonly string[]): Rows =>
  chained(headings.length).flatMap((rows, k) => [...(headings[k] ? [[headings[k]!]] : []), HEADER, ...rows]);
/** One table with a card line above each block of rows. */
const cardBlocks = (one: string, two: string): Rows => {
  const [first, second] = chained(2);
  return [[`Card: ${one}`], HEADER, ...first!, [`Card: ${two}`], ...second!];
};

function read(rows: Rows) {
  const made = book([{ rows }], { chosen: { id: "a" } });
  // The fixture reads an amount only under «Amount»: a wide table has it under the name of an account.
  const records = made.ledger.records.map((record, i) =>
    record.class === "operation" && record.amount === null
      ? { ...record, amount: new Decimal(rows[i]!.slice(1).find((cell) => cell !== "")!) }
      : record,
  );
  const input = { ...made, ledger: { records } };
  const reading = decideAccounts(input);
  const several = () => answerAccounts(input, reading, { field: "split", value: "several" });
  return { reading, several };
}

const asksOneFirst = (reading: AccountsReading) => {
  expect(reading.split).toMatchObject({ basis: "open", alive: ["one", "several"] });
  expect(reading.blocks.map((block) => block.owner.value)).toEqual([null]);
};
const asksNothing = (rows: Rows) => {
  const { reading } = read(rows);
  expect(reading.split.basis).toBe("proof");
  expect(reading.blocks).toHaveLength(1);
};

describe("ENG-05@engine FR 8, 11: a column that may name accounts asks «one or several»", () => {
  const columns: readonly (readonly [string, string, string])[] = [
    ["Wallet", "Cash", "Main card"],
    ["Гаманець", "Готівка", "Банк"],
    ["Кошелек", "Наличные", "Банк"],
    ["Card", "Visa Gold", "Mastercard"],
    ["Card name", "Visa Gold", "Mastercard"],
    ["Картка", "Чорна", "Біла"],
    ["Карта", "Чёрная", "Белая"],
    ["Account type", "Checking", "Savings"],
    ["Тип рахунку", "Поточний", "Накопичувальний"],
    ["Product", "Current", "Savings"],
  ];
  it.each(columns)("%s", (header, one, two) => {
    const { reading, several } = read(column(header, [one, two]));
    expect(reading.marks).toContain("doubtful-account-column");
    asksOneFirst(reading);
    expect(sizes(several())).toEqual([4, 4]);
  });

  it("FR 8: a row without a value is a block of its own on «several»", () => {
    const { several } = read(column("Wallet", ["Cash", "Bank", "", "Cash"]));
    expect(sizes(several())).toEqual([4, 2, 2]);
  });

  it.each(["Wallet", "Card", "Product", "Account type"])("one value of «%s» asks nothing", (header) => {
    asksNothing(column(header, ["Main"]));
  });

  it.each(["Card amount", "Валюта картки", "Card type", "Type", "Category", "Receipt number"])(
    "«%s» is not a column of accounts",
    (header) => asksNothing(column(header, ["First", "Second"])),
  );

  it.each(["Ut fra konto", "Inn på konto", "Dare/avere conto", "Data contabile"])(
    "«%s» holds money or dates and names no account",
    (header) => {
      const values = header === "Data contabile" ? ["01.03.2026", "02.03.2026"] : ["12,50", "", "-1 200,00"];
      asksNothing(column(header, values));
    },
  );

  it("sub-account numbers with a point are not money", () => {
    const { reading } = read(column("Sub-account", ["2600.100200", "2600.100300"]));
    asksOneFirst(reading);
  });
});

describe("ENG-05@engine edge case 10 (FR 11): two or more different cards ask", () => {
  const numbers = ["4111 1111 1111 1111", "5555 5555 5555 4444"];

  it.each(["Card number", "Номер картки"])("in the column «%s», without a whole number", (header) => {
    const { reading, several } = read(column(header, numbers));
    asksOneFirst(reading);
    const split = several();
    expect(split.blocks.map((block) => block.last4)).toEqual(["1111", "4444"]);
    expect(JSON.stringify([reading, split])).not.toMatch(/4111 ?1111|5555 ?5555/);
  });

  it("in block lines: «several» gives a block for each card", () => {
    const { reading, several } = read(cardBlocks("**** 1111", "**** 2222"));
    expect(reading.marks).toContain("several-cards");
    asksOneFirst(reading);
    expect(several().blocks.map((block) => block.last4)).toEqual(["1111", "2222"]);
  });

  const cardSheets = (follow: boolean) => {
    const first = statement("900", ["-5", "-6", "-7"], 1);
    const second = statement(follow ? first.closing : "40", ["-5", "-6", "-7"], 4);
    return [first, second].map((sheet) => sheet.rows);
  };
  const inColumn = (name: string, card: string, rows: Rows) => ({
    name,
    rows: [["Date", "Card", ...HEADER.slice(1)], ...rows.map(([date, ...rest]) => [date!, card, ...rest])],
  });
  const inLine = (name: string, card: string, rows: Rows) => ({
    name,
    rows: [[`Card: ${card}`], HEADER, ...rows],
  });

  it.each([
    ["columns, balances that follow", inColumn, inColumn, true],
    ["columns, other balances", inColumn, inColumn, false],
    ["lines, balances that follow", inLine, inLine, true],
    ["lines, other balances", inLine, inLine, false],
    ["a line and a column", inLine, inColumn, true],
  ] as const)("a card on each sheet asks, «one» first: %s", (_, one, two, follow) => {
    const [first, second] = cardSheets(follow);
    const input = book([one("A", "**** 1111", first!), two("B", "**** 2222", second!)], {
      chosen: { id: "a" },
    });
    const reading = decideAccounts(input);
    expect(reading.split).toMatchObject({ basis: "open", alive: ["one", "several"] });
    expect(reading.blocks.every((block) => block.owner.value === null)).toBe(true);
  });

  it.each([
    ["columns", inColumn],
    ["lines", inLine],
  ] as const)("a card on each sheet in %s: «several» gives a block for each", (_, sheet) => {
    const [first, second] = cardSheets(true);
    const input = book([sheet("A", "**** 1111", first!), sheet("B", "**** 2222", second!)], {
      chosen: { id: "a" },
    });
    const split = answerAccounts(input, decideAccounts(input), { field: "split", value: "several" });
    expect(split.blocks.map((block) => block.last4)).toEqual(["1111", "2222"]);
  });

  it("cards beside an account column on each sheet ask nothing about cards", () => {
    const sheet = (name: string, card: string, from: number) => ({
      name,
      rows: [
        [`Card: ${card}`],
        ["Date", "Account", "Amount"],
        [day(from), "Main", "-5"],
        [day(from + 1), "Main", "-6"],
      ],
    });
    const reading = decideAccounts(book([sheet("A", "**** 1111", 0), sheet("B", "**** 2222", 2)]));
    expect(reading.marks).not.toContain("several-cards");
  });

  it("the same card again asks nothing", () => {
    asksNothing(cardBlocks("**** 1111", "**** 1111"));
    asksNothing(column("Card number", ["**** 1111"]));
  });

  it("more cards than can be split are only confirmed as one", () => {
    const lines = Array.from({ length: 51 }, (_, k) => [
      [`Card: **** ${1000 + k}`],
      [day(k % 28), "-5"],
    ]).flat();
    const rows = [lines[0]!, ["Date", "Amount"], ...lines.slice(1)];
    const { reading } = read(rows);
    expect(reading.marks).toContain("too-many-accounts");
    expect(reading.split.alive).toEqual(["one"]);
    expect(reading.blocks).toHaveLength(1);
  });
});

describe("ENG-05@engine FR 5, 12: blocks headed by bare words ask", () => {
  it("more headings than can be split are only confirmed as one", () => {
    const rows = [
      ["Date", "Amount"],
      ...Array.from({ length: 60 }, (_, k) => [
        [`Account ${"abcdefghij"[Math.floor(k / 10)]}${"abcdefghij"[k % 10]}`],
        [day(k % 28), "-5"],
      ]).flat(),
    ];
    const { reading } = read(rows);
    expect(reading.marks).toContain("too-many-accounts");
    expect(reading.marks).not.toContain("headed-blocks");
    expect(reading.split.alive).toEqual(["one"]);
  });

  it.each([
    ["Everyday", "Savings"],
    ["Everyday account", "Savings account"],
  ])("«%s» and «%s»", (one, two) => {
    const { reading, several } = read(headed(one, two));
    expect(reading.marks).toContain("headed-blocks");
    asksOneFirst(reading);
    expect(sizes(several())).toEqual([2, 2]);
  });

  it.each([
    ["the same words again", ["Everyday", "Everyday"]],
    ["months", ["January", "February"]],
    ["pages", ["Page 1 of 2", "Page 2 of 2"]],
    ["totals", ["Total", "Closing balance"]],
    ["states of operations", ["Pending transactions", "Posted transactions"]],
    ["directions", ["Deposits", "Withdrawals"]],
  ])("%s head no accounts", (_, [one, two]) => {
    // Two tables under one header are asked by themselves: the words add no sign.
    const { reading } = read(headed(one!, two!));
    expect(reading.marks).not.toContain("headed-blocks");
    expect(reading.split).toEqual(read(headed("", "")).reading.split);
  });
});

describe("ENG-05@engine FR 8: a column for each account asks, and nothing splits it", () => {
  it.each([
    ["Cash", "Main card", "Savings"],
    ["Cash", "Bank"],
    ["Joint", "Personal"],
    ["EUR", "USD"],
    ["Cuenta principal", "Ahorro"],
    ["Compte principal", "Livret"],
  ])("%s, %s", (...headers) => {
    const { reading } = read(wide(headers.filter((header) => typeof header === "string")));
    expect(reading.marks).toContain("columns-name-accounts");
    expect(reading.split).toMatchObject({ basis: "open", alive: ["one"] });
    expect(reading.blocks.map((block) => block.owner.value)).toEqual([null]);
  });

  it.each(["oldest first", "newest first"])("a balance under an unknown name is no account, %s", (order) => {
    const moves = ["-5.00", "12.50", "-3.00", "-1.25"];
    const rests = ["95.00", "107.50", "104.50", "103.25"];
    const rows = moves.map((move, i) => [day(i), move, rests[i]!]);
    const { reading } = read([
      ["Date", "Cash", "Zzz"],
      ...(order === "oldest first" ? rows : rows.reverse()),
    ]);
    expect(reading.marks).not.toContain("columns-name-accounts");
  });

  it("a column with a single sum is not counted", () => {
    const { reading } = read(wide(["Cash", "Reserve"], [0, 0, 1, 0, 0, 0]));
    expect(reading.marks).not.toContain("columns-name-accounts");
  });

  it.each([
    ["Приход", "Расход"],
    ["Видаток", "Прибуток"],
    ["Списано", "Зараховано"],
    ["Ud", "Ind"],
    ["Purchases", "Refunds"],
    ["Payment", "Principal"],
    ["Principal", "Escrow"],
    ["Debit", "Credit"],
    ["Out", "In"],
    ["Spent", "Received", "Balance"],
    ["Amount", "Fee", "Balance"],
    ["Amount", "Original amount"],
    ["Amount (GBP)", "Cashback"],
  ])("%s and %s are figures of one account", (...headers) => {
    const names = headers.filter((header) => typeof header === "string");
    const reading = read(
      wide(
        names,
        names.map((_, k) => k),
      ),
    ).reading;
    expect(reading.marks).not.toContain("columns-name-accounts");
  });
});
