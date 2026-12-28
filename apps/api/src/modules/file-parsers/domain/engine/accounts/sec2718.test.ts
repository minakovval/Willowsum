// Signs of several accounts in a hostile or unusual file (ENG-05@engine FR 5, 6, 11): no whole card number leaves on
// «several», numbers that look like sums or dates still ask, no operation is lost, the work stays linear. Synthetic only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { book } from "./book.fixture.ts";
import { answerAccounts, decideAccounts } from "./decide.ts";

type Rows = readonly (readonly string[])[];
const day = (i: number) => `2026-03-${String((i % 28) + 1).padStart(2, "0")}`;
const column = (header: string, values: readonly string[]): Rows => [
  ["Date", header, "Amount"],
  ...Array.from({ length: 6 }, (_, i) => [day(i), values[i % values.length]!, "-5"]),
];
const several = (rows: Rows, chosen = { id: "a", number: "00123456" }) => {
  const input = book([{ rows }], { chosen });
  return answerAccounts(input, decideAccounts(input), { field: "split", value: "several" });
};
const VISA = "4" + "1".repeat(15);
const MASTER = "5".repeat(12) + "4444";
const inFours = (card: string, by: string) => card.match(/\d{4}/g)!.join(by);

describe("ENG-05@engine FR 6: no whole card number leaves on «several»", () => {
  const printed: Record<string, readonly [string, string]> = {
    "two letters before it": [`VI${VISA}`, `MC${MASTER}`],
    "a number sign before it": [`№${VISA}`, `№${MASTER}`],
    "letters between the groups": [inFours(VISA, "x"), inFours(MASTER, "x")],
    "two letters before it and letters between the groups": [
      `VI${inFours(VISA, "x")}`,
      `MC${inFours(MASTER, "x")}`,
    ],
    "two letters before it, its date and more after it": [`VI${VISA} 12/27 999`, `MC${MASTER} 12 2027 999`],
    "its date and more after it": [`${VISA} 12/2027 999`, `${MASTER} 12/2027 999`],
    "long gaps between the groups": [inFours(VISA, " _ _ "), inFours(MASTER, " _ _ ")],
  };
  it.each(Object.entries(printed))("in a column of cards, %s", (_, cards) => {
    const { blocks } = several(column("Card number", cards));
    expect(blocks.map(({ number, last4 }) => [number, last4])).toEqual([
      [null, "1111"],
      [null, "4444"],
    ]);
    const names = blocks.map(({ name }) => (name ?? "").replace(/\D/g, "").length);
    expect(Math.max(...names)).toBeLessThan(13);
  });

  it("in a column of wallets", () => {
    const { blocks } = several(column("Wallet", [`VI${inFours(VISA, "x")}`, inFours(MASTER, "x"), "Cash"]));
    expect(blocks.map(({ number, last4, name }) => [number, last4, name])).toEqual([
      [null, "1111", null],
      [null, "4444", null],
      [null, null, "Cash"],
    ]);
  });

  const AMEX = "378282246310005";
  const heads = [VISA, inFours(VISA, " "), AMEX, "3782 822463 10005"].flatMap((card) => [
    card,
    `VI${card}`,
    `№${card}`,
  ]);
  const tails = [
    "",
    " 12/27",
    " 12/2027",
    " 999",
    " 12/27 999",
    " 12/2027 999",
    " 12 27 999",
    " 12 2027 999",
  ];
  it.each(["Wallet", "Card number"])(
    "in a column «%s», whatever date or code follows the number",
    (header) => {
      for (const cell of [
        ...heads.flatMap((head) => tails.map((end) => head + end)),
        "3782x822463x10005 12/27",
      ]) {
        const { blocks } = several(column(header, [cell, "Cash"]));
        const end = cell.replace(/\D/g, "").startsWith(AMEX) ? "0005" : "1111";
        expect([cell, blocks[0]!.number, blocks[0]!.last4, blocks[0]!.name]).toEqual([cell, null, end, null]);
      }
    },
  );

  it("in unusual groups with a date after it", () => {
    const { blocks } = several(column("Wallet", ["VI411111x1111111111 12 2027", "Cash"]));
    expect([blocks[0]!.number, blocks[0]!.last4, blocks[0]!.name]).toEqual([null, "1111", null]);
  });

  it("an IBAN and an account number stay whole", () => {
    const cells = ["DE89 3704 0044 0532 0130 00", "26001234567890"];
    const { blocks } = several(column("Wallet", cells));
    expect(blocks.map(({ number }) => number)).toEqual(cells.map((cell) => cell.replace(/ /g, "")));
  });

  it("in a line of a card", () => {
    const rows = [[`Card: №${VISA}`], ["Date", "Amount"], [day(0), "-5"]];
    const [block] = decideAccounts(book([{ rows }])).blocks;
    expect([block!.number, block!.last4]).toEqual([null, "1111"]);
  });
});

describe("ENG-05@engine FR 6: however a card is grouped, neither a number nor a name holds it whole", () => {
  const columns = ["Wallet", "Account number", "IBAN", "Card number"];
  const cards = [
    ["4111", "1111", "1111", "1111"],
    ["3782", "822463", "10005"],
    inFours(MASTER, " ").split(" "),
  ];
  const prefixes = ["", "VI", "№", "Card ", "acc ", "AB13 ", "Wallet 1234567 "];
  const tails = [
    "",
    " 12/27",
    " 999",
    " 12/27 999",
    " 12 2027 123",
    " exp 12/27 cvv 999",
    " 123456",
    " acc 7654321",
  ];
  const cells = cards.flatMap((groups) =>
    prefixes.flatMap((prefix) =>
      ["", " ", "-", "x", "/"].flatMap((by) =>
        tails.map((end) => ({ card: groups.join(""), cell: prefix + groups.join(by) + end })),
      ),
    ),
  );
  const digits = (text: string | null) => (text ?? "").replace(/\D/g, "");

  it.each(columns)("in a column «%s»", (header) => {
    const leaked = cells.filter(({ card, cell }) =>
      several(column(header, [cell, "Cash"])).blocks.some(
        ({ number, name }) => digits(number).includes(card) || digits(name).includes(card),
      ),
    );
    expect(leaked.map(({ cell }) => cell)).toEqual([]);
  });

  it.each(columns.slice(0, 3))("and ordinary numbers in a column «%s» stay whole", (header) => {
    const ordinary = [
      "61 1090 1014 0000 0712 1981 2874",
      "40817810099910004312",
      "26001234567890",
      "DE89 3704 0044 0532 0130 00",
      "GB82WEST12345698765432",
      "00123456",
    ];
    const { blocks } = several(column(header, ordinary));
    expect(blocks.map(({ number }) => number)).toEqual(ordinary.map((cell) => cell.replace(/ /g, "")));
  });
});

describe("ENG-05@engine FR 6: a national account number whose groups look like a card by chance", () => {
  // «6418 2247 3041 9255» and «23959 79279573111» pass the card check.
  const polish = "25 1508 6418 2247 3041 9255 8792";
  const french = "30004 23959 79279573111 41";

  it.each(["Wallet", "Account number"])("stays whole in a column «%s»", (header) => {
    const { blocks } = several(column(header, [polish, french]));
    expect(blocks.map(({ number, last4 }) => [number, last4])).toEqual([
      [polish.replace(/ /g, ""), "8792"],
      [french.replace(/ /g, ""), "1141"],
    ]);
  });

  it("but not with wrong check digits, nor with a card beside it", () => {
    const cells = [
      "26 1508 6418 2247 3041 9255 8792",
      "30004 23959 79279573111 42",
      `${polish}, 4111x1111x1111x1111`,
      "****1234 4111x1111x1111x1111",
    ];
    const { blocks } = several(column("Wallet", cells));
    expect(blocks.map(({ number, name }) => [number, name])).toEqual(cells.map(() => [null, null]));
  });
});

it("ENG-05@engine FR 6: a line with an odd card of an IBAN's shape is read, without its number", () => {
  const rows = [["XX13 41111 11111 111111"], ["Date", "Amount"], [day(0), "-5"]];
  const [block] = decideAccounts(book([{ rows }])).blocks;
  expect([block!.number, block!.last4]).toEqual([null, "1111"]);
});

describe("ENG-05@engine FR 5: numbers of accounts that look like sums or dates still ask", () => {
  it.each([
    ["Kontonummer", "1200.01", "1200.02"],
    ["Kontonummer", "1234-56-7890", "1234-56-7891"],
    ["Account ID", "1200.01", "1200.02"],
    ["Account sort code", "20-10-05", "40-11-06"],
  ])("«%s» %s and %s", (header, one, two) => {
    const reading = decideAccounts(book([{ rows: column(header, [one, two]) }], { chosen: { id: "a" } }));
    expect(reading.split.basis).toBe("open");
    expect(reading.blocks[0]!.owner.value).toBeNull();
  });
});

it("ENG-05@engine FR 11: one masked card in a column differs from no account number", () => {
  const rows = column("Card number", ["**** 1111"]);
  const reading = decideAccounts(book([{ rows }], { chosen: { id: "a", number: "00123456" } }));
  expect(reading.split.basis).toBe("proof");
  expect(reading.blocks.map((block) => block.owner.value)).toEqual(["a"]);
});

it("ENG-05@engine FR 12: on «several» a card is not the chosen account, and every operation is in one block", () => {
  const cards = several(column("Card number", [VISA, MASTER, ""]));
  expect(cards.blocks.map((block) => block.owner.value)).toEqual([null, null, null]);
  expect(cards.blocks.flatMap((block) => block.records).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
  const names = ["Date", "Amount"];
  const headed = several([
    names,
    [day(0), "-1"],
    ["Everyday"],
    names,
    [day(1), "-2"],
    ["Savings"],
    names,
    [day(2), "-3"],
  ]);
  expect(headed.blocks.map((block) => block.records)).toEqual([[1], [4], [7]]);
  expect(headed.blocks.map((block) => block.owner.value)).toEqual([null, null, null]);
});

it("a wide table costs its cells, not the square of its columns", () => {
  const letters = (i: number) => `zq${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))}`;
  const [width, height] = [500, 1_000];
  const rows = [
    ["Date", ...Array.from({ length: width }, (_, i) => letters(i))],
    ...Array.from({ length: height }, (_, i) => [
      day(i),
      ...Array.from({ length: width }, () => (i < height - 2 ? "" : "1.50")),
    ]),
  ];
  const made = book([{ rows }]);
  const records = made.ledger.records.map((record) =>
    record.class === "operation" ? { ...record, amount: new Decimal("1.5") } : record,
  );
  const started = performance.now();
  decideAccounts({ ...made, ledger: { records } });
  expect(performance.now() - started).toBeLessThan(3_000);
}, 60_000);
