// A hostile or unusual file (ENG-05@engine FR 5, 6, 8, 11, 12): no whole card number leaves, no account of the file is
// silently taken for the chosen one or joined with another, and the work stays linear. Synthetic data only.
import { describe, expect, it } from "vitest";

import { book } from "./book.fixture.ts";
import { answerAccounts, decideAccounts, type AccountsInput } from "./decide.ts";

type Rows = readonly (readonly string[])[];
const CHOSEN = { id: "a", number: "00123456" };
const PLAIN = [
  ["Date", "Amount"],
  ["2026-01-01", "-5"],
];
const read = (rows: Rows, chosen: AccountsInput["chosen"] = CHOSEN) =>
  decideAccounts(book([{ rows }], { chosen }));
const column = (headers: readonly string[], ...values: (readonly string[])[]): Rows => [
  ["Date", ...headers, "Amount"],
  ...values.map((cells, i) => [`2026-01-0${i + 1}`, ...cells, "-5"]),
];
const owners = (rows: Rows, chosen: AccountsInput["chosen"] = CHOSEN) =>
  read(rows, chosen).blocks.map((block) => block.owner.value);

describe("ENG-05@engine FR 6: no whole number of a card leaves", () => {
  const cards = {
    "non-breaking hyphens": "4111\u20111111\u20111111\u20111111",
    "en dashes": "4111\u20131111\u20131111\u20131111",
    "non-breaking spaces": "4111\u00a01111\u00a01111\u00a01111",
    "soft hyphens": "4111\u00ad1111\u00ad1111\u00ad1111",
    "Arabic digits": "\u0664" + "\u0661".repeat(15),
    commas: "4111,1111,1111,1111",
    bars: "4111|1111|1111|1111",
    "expiry date": "4111 1111 1111 1111 12/27",
    "expiry month": "4111111111111111 2027-01",
    "security code": "4111 1111 1111 1111 123",
  };
  it.each(Object.entries(cards))("%s", (_, card) => {
    const reading = decideAccounts(
      book([
        { name: card, rows: [] },
        { name: `Card ${card}`, rows: column(["Account"], [card], [`Main ${card}`]) },
        { name: "", rows: [[`Account: ${card}`], ...PLAIN] },
      ]),
    );
    const digits = JSON.stringify(reading.blocks.map(({ name, number, last4 }) => [name, number, last4]));
    const out = `${digits}${reading.skipped[0]!.name}`.replace(/[^\p{Nd}"]/gu, "");
    expect(out).not.toMatch(/\p{Nd}{12}/u);
    expect(reading.blocks.every((block) => block.last4 === "1111")).toBe(true);
  });
});

describe("ENG-05@engine FR 12: another account in the file is never silently the chosen one", () => {
  const lines: Record<string, readonly string[]> = {
    "a label beside other pairs": ["Account:", "00987654", "Currency:", "EUR"],
    "a longer label": ["Account number (IBAN): GB82WEST12345698765432"],
    "a label of a client": ["Рахунок клієнта: 26001234567890"],
    "words before the number": ["Statement for account 00987654"],
    "a word with «card» inside": ["Account: 00987654 Cardiff"],
    "an account number that passes a card's check": ["Account: 5500000000000004"],
  };
  it.each(Object.entries(lines))("%s", (_, line) => {
    expect(owners([line, ...PLAIN])).toEqual([null]);
  });

  it("dates, a card and other parties in a line name no account", () => {
    for (const line of [
      "Account statement 2026-01-01 - 2026-01-31",
      "Account balance 1234567",
      "Card account 1234567890",
    ]) {
      expect([line, owners([[line], ...PLAIN])]).toEqual([line, ["a"]]);
    }
  });

  it("one other number in a column that only may name accounts asks", () => {
    const rows = column(["Kontonummer"], ["00987654"], ["00987654"]);
    expect(read(rows).marks).toEqual(["doubtful-account-column"]);
    expect(owners(rows)).toEqual([null]);
    expect(owners(column(["Kontonummer"], ["00123456"]))).toEqual(["a"]);
  });

  it("a column of names does not hide the number of the line above", () => {
    const rows = [["Account: 00987654"], ...column(["Account name"], ["Main"])];
    expect(owners(rows)).toEqual([null]);
    expect(read([...rows, ["Account: 00555555"], ["2026-01-05", "Main", "-6"]]).blocks).toHaveLength(2);
  });

  it("two account columns with different numbers prove no owner", () => {
    const reading = read(column(["Account", "Source account"], ["00123456", "00987654"]));
    expect(reading.marks).toEqual(["several-numbers-in-line"]);
    expect(reading.blocks[0]!.owner.basis).toBe("open");
  });

  it("a sheet named by another IBAN", () => {
    const sheets = [{ name: "GB82WEST12345698765432", rows: PLAIN }];
    const [block] = decideAccounts(book(sheets, { chosen: CHOSEN })).blocks;
    expect(block!.owner.value).toBeNull();
  });
});

describe("ENG-05@engine FR 9, 12: a number told loosely proves no owner and joins no sheets", () => {
  const IBAN = "GB82WEST12345698765432";
  const named = column(["Account name"], ["Main"]);
  const cases: [string, string, Rows, string][] = [
    ["words beside the number", "s", [["Account: 00123456 Savings"], ...PLAIN], "00123456"],
    ["a longer label", "s", [["Statement for account 00123456"], ...PLAIN], "00123456"],
    ["a line above a column of names", "s", [["Account: 00123456"], ...named], "00123456"],
    ["the name of the sheet", IBAN, PLAIN, IBAN],
  ];
  it.each(cases)("%s", (_, name, rows, number) => {
    const reading = decideAccounts(
      book(
        [
          { name, rows },
          { name, rows },
        ],
        { chosen: { id: "a", number } },
      ),
    );
    expect(reading.blocks.map((block) => block.owner.basis)).toEqual(["open", "open"]);
    const [single] = decideAccounts(book([{ name, rows }], { chosen: { id: "a", number } })).blocks;
    expect(single!.owner).toMatchObject({ value: "a", basis: "person" });
  });
});

describe("ENG-05@engine FR 5: accounts that differ only beside the number stay apart", () => {
  it.each([
    ["1234567.01", "1234567.02"],
    ["1234567/0100", "1234567/0800"],
    ["00123456 Savings", "00123456 Checking"],
    ["****3456 Savings", "****3456 Checking"],
  ])("%s and %s", (one, other) => {
    const reading = read(column(["Account"], [one], [other]), { id: "a", number: one.split(/[ ./]/)[0]! });
    expect(reading.blocks.map((block) => block.owner.basis)).toEqual(["open", "open"]);
    expect(reading.split.basis).toBe("open");
    expect(new Set(reading.blocks.map((block) => block.name)).size).toBe(2);
  });

  it("sections of two accounts of one Ricardo, or with numbers like a card's", () => {
    for (const [one, other] of [
      ["00987654 Ricardo", "00555555 Ricardo"],
      ["4111111111111111", "5500000000000004"],
    ]) {
      const rows = [[`Account: ${one}`], ...PLAIN, [`Account: ${other}`], ["2026-01-02", "-6"]];
      expect(owners(rows)).toEqual([null, null]);
    }
  });
});

it("names like object keys are plain names, and only a whole block number is answered", () => {
  const input = book([{ name: "__proto__", rows: column(["Account"], ["__proto__"], ["constructor"]) }]);
  const reading = decideAccounts(input);
  expect(reading.blocks.map((block) => block.name)).toEqual(["__proto__", "constructor"]);
  for (const block of ["constructor", "length", -1, 0.5, 2]) {
    const answer = { field: "owner" as const, block: block as number, value: "a" };
    expect(() => answerAccounts(input, reading, answer)).toThrow(
      expect.objectContaining({ code: "ACCOUNTS_NO_FIELD" }),
    );
  }
});

describe("hostile sizes stay linear", () => {
  const timed = (rows: Rows) => {
    const input = book([{ rows }]);
    const started = performance.now();
    decideAccounts(input);
    return performance.now() - started;
  };
  const many = (count: number, row: (i: number) => string[]) =>
    Array.from({ length: count }, (_, i) => row(i));

  it("long runs of mask signs", () => {
    expect(timed([...many(20_000, (i) => ["x".repeat(190) + (10_000 + i)]), ...PLAIN])).toBeLessThan(5_000);
  }, 60_000);

  it("lines below a very wide header", () => {
    const wide = ["Date", "Amount", ...many(500, (i) => ["w".repeat(2000) + i]).flat()];
    const rows = [wide, ["2026-01-01", "-1"], ...many(20_000, () => ["n"]), ["2026-01-02", "-1"]];
    expect(timed(rows)).toBeLessThan(4_000);
  }, 60_000);

  it("currency signs in every line above fifty accounts", () => {
    const rows = [
      ...many(4_000, () => ["$".repeat(400)]),
      ["Date", "Account", "Amount"],
      ...many(50, (i) => ["2026-01-01", `acc${i}`, "-1"]),
    ];
    expect(timed(rows)).toBeLessThan(2_500);
  }, 60_000);
});
