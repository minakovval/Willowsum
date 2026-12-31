// An amount with a currency word beside it reads as one with a currency sign (ENG-03@engine FR 2, ENG-05@engine FR 3).
// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { mentionOf } from "../../domain/engine/currency/mention.ts";
import { cellShape } from "../../domain/engine/table/shape.ts";
import { headerCurrencyHints } from "./header-currencies.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineReading } from "./types.ts";

const read = (rows: readonly string[], currency: string | null = "EUR"): EngineReading =>
  readEngineFile(
    new TextEncoder().encode(rows.join("\n")),
    { uploadedOn: "2026-07-01", account: { id: "acc-1", currency, holds: "money" } },
    {},
    zlibUnzip,
  );

const AMOUNTS = ["-45,20", "-12,50", "100,00", "-7,30", "-20,00", "-3,75", "15,00", "-8,25"];
const BALANCES = ["954,80", "942,30", "1042,30", "1035,00", "1015,00", "1011,25", "1026,25", "1018,00"];
const NAMES = ["Shop", "Cafe", "Salary", "Kiosk", "Bakery", "Metro", "Return", "Books"];
const READ = ["-45.2", "-12.5", "100", "-7.3", "-20", "-3.75", "15", "-8.25"];
type Style = (figure: string, row: number) => string;
const after =
  (word: string, space = " "): Style =>
  (figure) =>
    `${figure}${space}${word}`;
const before =
  (word: string, space = " "): Style =>
  (figure) =>
    `${word}${space}${figure}`;
const file = (style: Style) => [
  "Date;Description;Amount;Balance",
  ...AMOUNTS.map(
    (amount, at) => `${13 + at}.05.2026;${NAMES[at]};${style(amount, at)};${style(BALANCES[at]!, at)}`,
  ),
];

const operations = (reading: EngineReading) => reading.tables.flatMap((table) => table.operations);
const money = (reading: EngineReading) =>
  operations(reading).map(({ date, amount, balance }) => ({ date, amount, balance }));
const currencies = (reading: EngineReading) => [...new Set(operations(reading).map((o) => o.currency))];
const open = (reading: EngineReading) => reading.open.map(({ field, blocks }) => ({ field, blocks }));
/** Everything of a reading that a currency beside a number may change. */
const said = (reading: EngineReading) => ({
  money: money(reading),
  currencies: currencies(reading),
  accounts: reading.blocks.map(({ currency }) => currency),
  // A file of ASCII and one no-break space also asks for its encoding: nothing of the currency.
  open: open(reading).filter(({ field }) => field !== "encoding"),
  review: reading.review,
});

const euro = read(file(after("€")));
const dollar = read(file(after("$")));

/** The word, the codes it may be offered as. Each is a sign's equal: it proves nothing. */
const WEAK: readonly (readonly [string, string])[] = [
  ["kr", "SEK"],
  ["kr.", "NOK"],
  ["Kr", "DKK"],
  ["Ft", "HUF"],
  ["ft.", "HUF"],
  ["лв", "BGN"],
  ["лв.", "BGN"],
  ["lei", "RON"],
  ["Lei", "MDL"],
  ["Fr.", "CHF"],
  ["Fr", "CHF"],
  ["sFr.", "CHF"],
  ["zl", "PLN"],
  ["Kc", "CZK"],
  ["TL", "TRY"],
  ["ден.", "MKD"],
  ["дин.", "RSD"],
  ["din.", "RSD"],
  ["₺", "TRY"],
  ["C$", "CAD"],
  ["CA$", "CAD"],
  ["US$", "USD"],
  ["A$", "AUD"],
];
/** Names of one currency: they prove it as «грн» does. */
const PROVING: readonly (readonly [string, string])[] = [
  ["zł", "PLN"],
  ["zł.", "PLN"],
  ["ZŁ", "PLN"],
  ["Kč", "CZK"],
  ["KČ", "CZK"],
  ["грн", "UAH"],
  ["грн.", "UAH"],
];

describe("a currency word beside an amount", () => {
  it("ENG-03@engine FR 2: the file with a sign is read, as the measure", () => {
    expect(money(euro).map((o) => o.amount)).toEqual(READ);
  });

  it.each(WEAK)("ENG-05@engine FR 3: «%s» reads as a sign does and leaves %s to be chosen", (word, code) => {
    // Against «$» with the same spacing.
    for (const [place, space] of [
      [after, " "],
      [after, "\u00a0"],
      [before, "\u202f"],
    ] as const) {
      expect(said(read(file(place(word, space))))).toEqual(said(read(file(place("$", space)))));
    }
    const { codes, shared } = mentionOf(word, "cell");
    expect(codes).toEqual([]);
    expect(shared.flat()).toContain(code);
    expect(money(dollar)).toEqual(money(euro));
    expect(currencies(dollar)).toEqual([null]);
  });

  it.each(PROVING)("ENG-05@engine FR 3: «%s» names %s and proves it", (word, code) => {
    for (const style of [after(word), after(word, ""), before(word, "\u00a0")]) {
      const reading = read(file(style), code);
      expect(money(reading)).toEqual(money(euro));
      expect(open(reading)).toEqual(open(euro));
      expect(currencies(reading)).toEqual([code]);
    }
    expect(read(file(after(word))).open).toContainEqual(
      expect.objectContaining({ contradiction: { chosen: "EUR", file: [code] } }),
    );
  });

  it.each([
    ["zł", "€"],
    ["zł", "kr"],
    ["kr", "€"],
    ["Ft", "lei"],
    ["грн", "€"],
    ["CHF", "€"],
  ])("ENG-05@engine FR 2: «%s» in some rows and «%s» in others is never one currency", (one, other) => {
    const style: Style = (figure, at) => `${figure} ${at < 4 ? one : other}`;
    // With the currency beside the balances too, and beside the amounts alone.
    const bare = file(style).map((line, at) => (at ? line.replace(/ [^ ;]+$/u, "") : line));
    for (const rows of [file(style), bare]) {
      for (const chosen of [null, "EUR", "PLN", "UAH", "CHF"]) {
        const mixed = read(rows, chosen);
        expect(money(mixed)).toEqual(money(euro));
        expect(currencies(mixed)).toEqual([null]);
        expect(mixed.blocks.map(({ currency }) => currency)).toEqual([null]);
      }
    }
  });

  it.each(["zł", "lei", "Fr.", "ден."])(
    "ENG-05@engine FR 2: a column of «%s» is one of currencies",
    (word) => {
      const rows = (own: string) => [
        "Date;Description;Amount;Cur;Balance",
        ...AMOUNTS.map((amount, at) => `${13 + at}.05.2026;${NAMES[at]};${amount};${own};${BALANCES[at]}`),
      ];
      const reading = read(rows(word), null);
      expect(money(reading)).toEqual(money(euro));
      expect(currencies(reading)).toEqual(word === "zł" ? ["PLN"] : [null]);
    },
  );

  it.each([
    ["Kawa 12,50 zł", "Czynsz 100,00 zł"],
    ["Fr. 3 Müller", "Fr. 12 Meier"],
    ["2 kr rabatt", "lei 5 cadou"],
  ])("ENG-03@engine FR 2: a description «%s» is no amount column", (one, other) => {
    const rows = (style: Style) => [
      "Date;Description;Amount;Balance",
      ...AMOUNTS.map(
        (amount, at) =>
          `${13 + at}.05.2026;${at % 2 ? other : one};${style(amount, at)};${style(BALANCES[at]!, at)}`,
      ),
    ];
    const reading = read(rows(after("€")));
    expect(money(reading)).toEqual(money(euro));
    expect(open(reading)).toEqual(open(euro));
  });

  it.each(["C", "D", "K", "L", "Q", "B", "M", "tys."])(
    "ENG-03@engine FR 2: «%s» beside a number is no currency",
    (word) => {
      expect(money(read(file(after(word))))).not.toEqual(money(euro));
      expect(currencies(read(file(after(word))))).toEqual(currencies(read(file(after("xyz")))));
    },
  );

  it.each([
    ["Cr", "Dr"],
    ["CR", "DR"],
  ])("ENG-03@engine FR 3: a column of «%s» and «%s» stays one of direction marks", (into, out) => {
    const rows = (word: string) => [
      "Date;Description;Amount;D/C;Balance",
      ...AMOUNTS.map(
        (amount, at) =>
          `${13 + at}.05.2026;${NAMES[at]};${amount.replace("-", "")} ${word};` +
          `${amount.startsWith("-") ? out : into};${BALANCES[at]} ${word}`,
      ),
    ];
    const reading = read(rows("kr"));
    expect(money(reading)).toEqual(money(read(rows("€"))));
    expect(money(reading).map((o) => o.amount)).toEqual(READ);
  });

  it("ENG-05@engine FR 3: a closing balance written with a word is the same figure", () => {
    const rows = (word: string) => [...file(after(word)), "", `Closing balance: 1018,00 ${word}`];
    const closing = (reading: EngineReading) => reading.status?.groups.map((group) => group.closing);
    expect(closing(read(rows("€")))).toEqual(["1018"]);
    expect(closing(read(rows("Ft")))).toEqual(closing(read(rows("€"))));
  });

  it.each(["45,20 zł", "лв. -45,20", "lei 45,20", "-45,20kr", "US$45.20", "Fr.45,20", "1 045,20 TL"])(
    "ENG-03@engine FR 2: «%s» has the shape of a figure",
    (cell) => expect(cellShape(cell)).toBe("figure"),
  );

  it.each(["Kawa 12,50 zł", "Fr. 3 Müller", "45,20 Frau", "FR 12", "12 K"])(
    "ENG-03@engine FR 2: «%s» has not",
    (cell) => expect(cellShape(cell)).toBe("text"),
  );
});

describe("a sign the list does not know", () => {
  it.each([
    ["₼", "AZN"],
    ["₡", "CRC"],
    ["₮", "MNT"],
  ])("ENG-05@engine FR 2: «%s» does not unprove the code of its rows", (sign, code) => {
    const [head, ...rows] = file(after(sign));
    const reading = read([`${head};Currency`, ...rows.map((row) => `${row};${code}`)], code);
    expect(currencies(reading)).toEqual([code]);
  });
});

describe("ENG-05@engine FR 2, FR 3: a code in the name of a sum column is a hint, never a proof", () => {
  /** No balance, so no sum is proven to be the account's. */
  const foreign = (account: string, purchase: string) => [
    `Date;Description;MCC;${account};${purchase};Operation currency;Commission (PLN);Balance (CHF)`,
    ...AMOUNTS.map((amount, at) => {
      const code = at % 3 === 2 ? "EUR" : "UAH";
      const bought = code === "EUR" ? `${at + 2},00` : amount;
      return `${13 + at}.05.2026;${NAMES[at]};5411;${amount};${bought};${code};—;—`;
    }),
  ];
  const hints = (rows: readonly string[]) => headerCurrencyHints(read(rows, null));

  it("ENG-05@engine FR 3: the code of the account's sum column is hinted and no row takes it", () => {
    const rows = foreign('"Card currency amount, (UAH)"', "Operation amount");
    const reading = read(rows, null);
    expect(open(reading).map((o) => o.field)).toContain("amount");
    expect(headerCurrencyHints(reading)).toEqual(["UAH"]);
    expect(reading.unreadCurrency).toBeUndefined();
    expect(currencies(reading)).toEqual([]);
    expect(reading.blocks.map((b) => b.currency)).not.toContain("UAH");
  });

  it("ENG-05@engine FR 3: an unambiguous name of a currency hints as its code does", () => {
    expect(hints(foreign('"Card currency amount, hryvnia"', "Operation amount"))).toEqual(["UAH"]);
  });

  it("ENG-05@engine FR 2: several codes are all hinted, the account's column first and the purchase's last", () => {
    expect(hints(foreign("Card currency amount (UAH)", "Transaction amount (EUR)"))).toEqual(["UAH", "EUR"]);
    expect(hints(foreign("Transaction amount (EUR)", "Card currency amount (UAH)"))).toEqual(["UAH", "EUR"]);
    expect(hints(foreign("Amount (USD)", "Transaction amount (EUR)"))).toEqual(["USD", "EUR"]);
  });

  it("ENG-05@engine FR 3: no code, a sign or the name of a column that is no sum hints nothing", () => {
    expect(hints(foreign("Card currency amount", "Operation amount"))).toEqual([]);
    expect(hints(foreign("Card currency amount ($)", "Operation amount"))).toEqual([]);
  });
});
