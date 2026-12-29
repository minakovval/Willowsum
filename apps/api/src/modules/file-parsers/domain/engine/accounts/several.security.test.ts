// Signs of several accounts in a hostile or unusual file (ENG-05@engine FR 5, 6, 11, 12): no whole card number leaves on
// «several», numbers that look like sums or dates still ask, no operation is lost, the work stays linear. Every printed
// form of a card number is in card-number.test.ts. Synthetic only.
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
  it("in a column of cards, neither as a number nor in a name", () => {
    const { blocks } = several(
      column("Card number", [`VI${inFours(VISA, "x")}`, `MC${inFours(MASTER, "x")}`]),
    );
    expect(blocks.map(({ number, last4 }) => [number, last4])).toEqual([
      [null, "1111"],
      [null, "4444"],
    ]);
    const names = blocks.map(({ name }) => (name ?? "").replace(/\D/g, "").length);
    expect(Math.max(...names)).toBeLessThan(13);
  });

  it("in a column of cards, though the digits fail the card check", () => {
    const wrong = `${VISA.slice(0, -1)}2`;
    const { blocks } = several(column("Card number", [wrong, MASTER]));
    expect(blocks.map(({ number, last4 }) => [number, last4])).toEqual([
      [null, "1112"],
      [null, "4444"],
    ]);
  });

  it("in a column of wallets", () => {
    const { blocks } = several(column("Wallet", [`VI${inFours(VISA, "x")}`, inFours(MASTER, "x"), "Cash"]));
    expect(blocks.map(({ number, last4, name }) => [number, last4, name])).toEqual([
      [null, "1111", null],
      [null, "4444", null],
      [null, null, "Cash"],
    ]);
  });

  it("ordinary numbers in a column of wallets stay whole", () => {
    const ordinary = [
      "61 1090 1014 0000 0712 1981 2874",
      "40817810099910004312",
      "26001234567890",
      "DE89 3704 0044 0532 0130 00",
      "GB82WEST12345698765432",
      "00123456",
    ];
    const { blocks } = several(column("Wallet", ordinary));
    expect(blocks.map(({ number }) => number)).toEqual(ordinary.map((cell) => cell.replace(/ /g, "")));
  });
});

describe("ENG-05@engine FR 6: a national account number whose groups look like a card by chance", () => {
  // «6418 2247 3041 9255» and «23959 79279573111» pass the card check.
  const polish = "25 1508 6418 2247 3041 9255 8792";
  const french = "30004 23959 79279573111 41";

  it("stays whole in a column of wallets", () => {
    const { blocks } = several(column("Wallet", [polish, french]));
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

describe("ENG-05@engine FR 5: numbers of accounts that look like sums or dates still ask", () => {
  it.each([
    ["Kontonummer", "1200.01", "1200.02"],
    ["Kontonummer", "1234-56-7890", "1234-56-7891"],
    ["Account ID", "1200.01", "1200.02"],
    ["Account sort code", "20-10-05", "40-11-06"],
    ["Konto", "1200.01", "1200.02"],
    ["Konto", "1234-56-7890", "1234-56-7891"],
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
