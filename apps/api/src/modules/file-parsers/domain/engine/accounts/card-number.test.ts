// A whole card number never leaves, however it is printed (ENG-05@engine FR 6): read straight from a text, from the
// columns that already split a file and from the lines above a table. Synthetic only.
import { describe, expect, it } from "vitest";

import { book } from "./book.fixture.ts";
import { answerAccounts, decideAccounts } from "./decide.ts";
import { accountOf, lineAccount, shownText } from "./identity.ts";

const day = (i: number) => `2026-03-${String(i + 1).padStart(2, "0")}`;
const several = (header: string, values: readonly string[]) => {
  const rows = [
    ["Date", header, "Amount"],
    ...Array.from({ length: 6 }, (_, i) => [day(i), values[i % values.length]!, "-5"]),
  ];
  const input = book([{ rows }], { chosen: { id: "a", number: "00123456" } });
  return answerAccounts(input, decideAccounts(input), { field: "split", value: "several" });
};
/** A text as a cell of any column (false) and as a cell of a column of cards (true). */
const MODES = [false, true] as const;
const VISA = "4" + "1".repeat(15);
const MASTER = "5".repeat(12) + "4444";
const AMEX = "378282246310005";
const inFours = (card: string, by: string) => card.match(/\d{4}/g)!.join(by);
const digits = (text: string | null | undefined) => (text ?? "").replace(/\D/g, "");

describe("ENG-05@engine FR 6: no whole card number leaves one text", () => {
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
  it.each(Object.entries(printed))("%s", (_, cards) => {
    for (const card of MODES) {
      const refs = cards.map((cell) => accountOf(cell, card)!);
      expect(refs.map(({ number, last4 }) => [number, last4])).toEqual([
        [null, "1111"],
        [null, "4444"],
      ]);
      expect(Math.max(...refs.map(({ name }) => digits(name).length))).toBeLessThan(13);
    }
  });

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
  it.each(MODES)("whatever date or code follows the number (a column of cards: %s)", (card) => {
    for (const cell of [
      ...heads.flatMap((head) => tails.map((end) => head + end)),
      "3782x822463x10005 12/27",
    ]) {
      const found = accountOf(cell, card)!;
      const end = digits(cell).startsWith(AMEX) ? "0005" : "1111";
      expect([cell, found.number, found.last4, found.name]).toEqual([cell, null, end, null]);
    }
  });

  it("in unusual groups with a date after it", () => {
    const found = accountOf("VI411111x1111111111 12 2027")!;
    expect([found.number, found.last4, found.name]).toEqual([null, "1111", null]);
  });
});

describe("ENG-05@engine FR 6: however a card is grouped, neither a number nor a name holds it whole", () => {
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
  const holds = (card: string, found: { number: string | null; name: string | null } | null) =>
    digits(found?.number).includes(card) || digits(found?.name).includes(card);

  it.each(MODES)("in one text (a column of cards: %s)", (mode) => {
    const leaked = cells.filter(({ card, cell }) => holds(card, accountOf(cell, mode)));
    expect(leaked.map(({ cell }) => cell)).toEqual([]);
  });

  const columns = ["Account", "Account number", "IBAN"];
  it.each(columns)("in a column «%s»", (header) => {
    const leaked = cells.filter(({ card, cell }) =>
      several(header, [cell, "Cash"]).blocks.some((block) => holds(card, block)),
    );
    expect(leaked.map(({ cell }) => cell)).toEqual([]);
  });

  const ordinary = [
    "61 1090 1014 0000 0712 1981 2874",
    "40817810099910004312",
    "26001234567890",
    "DE89 3704 0044 0532 0130 00",
    "GB82WEST12345698765432",
    "00123456",
  ];
  const whole = ordinary.map((cell) => cell.replace(/ /g, ""));
  it("and ordinary numbers stay whole in one text", () => {
    expect(ordinary.map((cell) => accountOf(cell)!.number)).toEqual(whole);
  });

  it.each(columns)("and ordinary numbers in a column «%s» stay whole", (header) => {
    expect(several(header, ordinary).blocks.map(({ number }) => number)).toEqual(whole);
  });
});

describe("ENG-05@engine FR 6: a national account number whose groups look like a card by chance", () => {
  // «6418 2247 3041 9255» and «23959 79279573111» pass the card check.
  const polish = "25 1508 6418 2247 3041 9255 8792";
  const french = "30004 23959 79279573111 41";
  const kept = [
    [polish.replace(/ /g, ""), "8792"],
    [french.replace(/ /g, ""), "1141"],
  ];

  it("stays whole in one text", () => {
    const refs = [polish, french].map((cell) => accountOf(cell)!);
    expect(refs.map(({ number, last4 }) => [number, last4])).toEqual(kept);
  });

  it.each(["Account", "Account number"])("stays whole in a column «%s»", (header) => {
    const { blocks } = several(header, [polish, french]);
    expect(blocks.map(({ number, last4 }) => [number, last4])).toEqual(kept);
  });

  it("but not with wrong check digits, nor with a card beside it", () => {
    for (const cell of [
      "26 1508 6418 2247 3041 9255 8792",
      "30004 23959 79279573111 42",
      `${polish}, 4111x1111x1111x1111`,
      "****1234 4111x1111x1111x1111",
    ]) {
      const found = accountOf(cell)!;
      expect([cell, found.number, found.name]).toEqual([cell, null, null]);
    }
  });
});

describe("ENG-05@engine FR 6: a line above the table", () => {
  it.each([
    ["of a card", `Card: №${VISA}`],
    ["with an odd card of an IBAN's shape", "XX13 41111 11111 111111"],
  ])("%s is read, without its number", (_, line) => {
    const rows = [[line], ["Date", "Amount"], [day(0), "-5"]];
    const [block] = decideAccounts(book([{ rows }])).blocks;
    expect([block!.number, block!.last4]).toEqual([null, "1111"]);
  });
});

describe("ENG-05@engine FR 6: numbers that are not a card stay as they are", () => {
  it.each(["GB82WEST12345698765432", "AT611904300234573201", "CH9300762011623852957", "NO9386011117947"])(
    "an IBAN %s beside the word «card»",
    (iban) => {
      for (const found of [accountOf(`Card account ${iban}`)!, accountOf(iban, true)!])
        expect([found.number, found.last4]).toEqual([iban, iban.slice(-4)]);
    },
  );

  // Joined, the digits of each line pass the card check by chance.
  it.each([
    ["Account: 2692401354 (12.07.2026)", "2692401354", "1354"],
    ["Account: 2616541621, branch 4584", "2616541621", "1621"],
    ["Account: ****1234 from 2026-11-21 to 2026-12-21", null, "1234"],
    ["Card: ****1234 from 2026-11-21 to 2026-12-21", null, "1234"],
  ])("«%s» keeps its own end", (line, number, last4) => {
    const found = lineAccount([line])!;
    expect([found.number, found.last4]).toEqual([number, last4]);
  });

  it.each([
    ["2692401354 (12.07.2026)", "2692401354", "1354"],
    ["2616541621, branch 4584", "2616541621", "1621"],
    ["****1234 from 2026-11-21 to 2026-12-21", null, "1234"],
    ["****2652 2026-04-26 EUR 2500", null, "2652"],
  ])("«%s» keeps its own end as a cell and a line", (cell, number, last4) => {
    for (const found of [accountOf(cell)!, lineAccount([`Account: ${cell}`])!])
      expect([found.number, found.last4]).toEqual([number, last4]);
  });

  // The long-number cut alone, as before: nothing is taken for a card.
  it.each([
    ["Account: 2692401354 (12.07.2026)", "Account: …2026)"],
    ["Account: 2616541621, branch 4584", "Account: …1621, branch 4584"],
    ["****2652 2026-04-26 EUR 2500", "****…0426 EUR 2500"],
  ])("a shown «%s» holds no card", (text, shown) => {
    expect(shownText(text)).toBe(shown);
  });

  it("a period of two dates is no card", () => {
    const found = accountOf("Savings from 2026-11-21 to 2026-12-21")!;
    expect([found.last4, found.name === null]).toEqual([null, false]);
  });
});

describe("ENG-05@engine FR 6: a card stays closed beside words and dates", () => {
  it.each([
    "4111 card 1111 card 1111 card 1111",
    "4111-1111-1111-1111 12.07.2026",
    "4111 1111 1111 1111 exp 12/27",
    "4111x1111x1111x1111 2026-04-26",
  ])("«%s»", (cell) => {
    const card = "4111111111111111";
    for (const found of [accountOf(cell)!, accountOf(cell, true)!, lineAccount([`Account: ${cell}`])!]) {
      expect([found.number, found.last4]).toEqual([null, "1111"]);
      expect(digits(found.name)).not.toContain(card);
    }
    expect(digits(shownText(cell))).not.toContain(card);
  });
});

describe("ENG-05@engine FR 6: a short date beside a number is not part of a card", () => {
  // Each pair of digit groups passes the card check by chance.
  it.each(["2692401354 (04.07.26)", "2692401354 04.07.26", "269240105 20261121"])("«%s»", (cell) => {
    expect(accountOf(cell)!.card).toBe(false);
    expect(lineAccount([`Account: ${cell}`])!.key).toContain(cell.split(" ")[0]);
  });

  it("the number of a cell stays beside a short date in brackets", () => {
    expect(accountOf("2692401354 (04.07.26)")).toMatchObject({ number: "2692401354", last4: "1354" });
  });

  it("digits that run on after the shape of a date are no date", () => {
    expect(accountOf("4111111-11-11-11111")).toMatchObject({ number: null, last4: "1111" });
  });

  it.each(["****1234 20261121 20261218", "****1234 20261121-20261218"])("«%s»", (cell) => {
    expect(accountOf(cell)).toMatchObject({ last4: "1234" });
  });

  it.each([
    "4111 1111 1111 1111 12.07.26",
    "4111111111111111 12.07.26",
    "4111-11-11-1111-1111",
    "411111 11-11-11 1111",
    "411111 11-11-11 1111 12.07.26",
    "41111103 20261121",
  ])("«%s» still holds a card", (cell) => {
    for (const found of MODES.map((card) => accountOf(cell, card)!)) expect(found.number).toBeNull();
    expect(digits(shownText(cell)).length).toBeLessThan(13);
  });

  it("a card of 19 digits in its print groups stays closed beside words", () => {
    const cell = ["4111", "1111", "1111", "1112", "001"].join(" then ");
    expect(shownText(cell)).toBe("…2001");
  });

  it("a private-use sign between the groups hides no card", () => {
    const cell = ["4111", "1111", "1111", "1111"].join("x\uE000");
    expect(accountOf(cell)).toMatchObject({ number: null, last4: "1111", name: null });
    expect(shownText(cell)).toBe("…1111");
  });
});
