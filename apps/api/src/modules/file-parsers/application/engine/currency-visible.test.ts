// ENG-05@engine FR 2, FR 3: a currency a file shows by a sign, a name or a cell format is offered first and proves nothing.
// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { book, num, row, text } from "../../domain/engine/excel/testing.ts";
import { accountCurrencyHints } from "./header-currencies.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineReading } from "./types.ts";

const run = (bytes: Uint8Array, currency: string | null, country: string | null = null): EngineReading =>
  readEngineFile(
    bytes,
    {
      uploadedOn: "2026-07-01",
      ...(country !== null && { country }),
      account: { id: "acc-1", currency, holds: "money" },
    },
    {},
    zlibUnzip,
  );
const csv = (lines: readonly string[], currency: string | null = null, country: string | null = null) =>
  run(new TextEncoder().encode(lines.join("\n")), currency, country);

const AMOUNTS = ["-45,20", "-12,50", "100,00", "-7,30", "-20,00", "-3,75", "15,00", "-8,25"];
const BALANCES = ["954,80", "942,30", "1042,30", "1035,00", "1015,00", "1011,25", "1026,25", "1018,00"];
const NAMES = ["Shop", "Cafe", "Salary", "Kiosk", "Bakery", "Metro", "Return", "Books"];

interface Shape {
  readonly amount?: string;
  readonly cell?: (figure: string) => string;
  readonly above?: readonly string[];
  readonly below?: readonly string[];
}
const file = ({ amount = "Amount", cell = (f) => f, above = [], below = [] }: Shape = {}) => [
  ...above,
  `Date;Description;${amount};Balance`,
  ...AMOUNTS.map((a, at) => `${13 + at}.05.2026;${NAMES[at]};${cell(a)};${BALANCES[at]}`),
  ...below,
];

const hints = (reading: EngineReading) => accountCurrencyHints(reading);
const operations = (reading: EngineReading) => reading.tables.flatMap((table) => table.operations);
const money = (reading: EngineReading) =>
  operations(reading).map(({ date, amount, balance, currency }) => ({ date, amount, balance, currency }));
const offered = (reading: EngineReading): (string | undefined)[] =>
  reading.open
    .filter((field) => field.field === "currency")
    .flatMap((field) => field.variants)
    .map((variant) => {
      const choice = variant.answers.tables?.[field0(reading)]?.currency;
      return choice?.kind === "one" ? choice.code : choice?.kind;
    });
const field0 = (reading: EngineReading) => String(reading.tables[0]!.firstRecord);

/** A book whose amounts and balances carry one number format. */
const excel = (format: string, sheet = "Sheet1") =>
  book({
    formats: ["dd.mm.yyyy", format],
    sheets: [
      {
        name: sheet,
        rows: [
          row(1, text("A1", "Date"), text("B1", "Description"), text("C1", "Amount"), text("D1", "Balance")),
          ...AMOUNTS.map((amount, at) =>
            row(
              at + 2,
              num(`A${at + 2}`, String(46155 + at), 1),
              text(`B${at + 2}`, NAMES[at]!),
              num(`C${at + 2}`, amount.replace(",", "."), 2),
              num(`D${at + 2}`, BALANCES[at]!.replace(",", "."), 2),
            ),
          ),
        ].join(""),
      },
    ],
  });

describe("ENG-05@engine FR 3: what a file shows of its currency is offered first", () => {
  it("ENG-05@engine FR 3: a sign or a name in the name of the amount column", () => {
    expect(hints(csv(file({ amount: '"Сума, ₴"' })))).toEqual(["UAH"]);
    expect(hints(csv(file({ amount: "Сума (грн)" })))).toEqual(["UAH"]);
    expect(hints(csv(file({ amount: "Amount €" })))).toEqual(["EUR"]);
  });

  it("ENG-05@engine FR 3: a sign beside the amounts", () => {
    expect(hints(csv(file({ cell: (f) => `${f} ₴` })))).toEqual(["UAH"]);
  });

  it("ENG-05@engine FR 3: a line above the table and a line below it", () => {
    expect(hints(csv(file({ above: ["Залишки та суми в €"] })))).toEqual(["EUR"]);
    expect(hints(csv(file({ below: ["Усі суми наведено: гривня"] })))).toEqual(["UAH"]);
  });

  it("ENG-05@engine FR 3: the name of the sheet", () => {
    expect(hints(run(excel("#,##0.00", "Рахунок грн"), null))).toEqual(["UAH"]);
  });

  it.each([
    ['#,##0.00 "₴"', "UAH"],
    ["#,##0.00 [$€-407]", "EUR"],
    ["[$UAH] #,##0.00", "UAH"],
  ])("ENG-05@engine FR 3: the Excel format %s", (format, code) => {
    const reading = run(excel(format), null);
    expect(hints(reading)).toEqual([code]);
  });

  it("ENG-05@engine FR 2: nothing shown is proven, filled or asked, and no amount changes", () => {
    const plain = csv(file());
    for (const shown of [
      file({ amount: '"Сума, ₴"' }),
      file({ above: ["Залишки та суми в €"] }),
      file({ below: ["Усі суми наведено: гривня"] }),
    ]) {
      const reading = csv(shown);
      expect(money(reading)).toEqual(money(plain));
      expect(reading.open.map((o) => o.field)).toEqual(plain.open.map((o) => o.field));
      expect(reading.blocks.map((b) => b.currency)).toEqual(plain.blocks.map((b) => b.currency));
    }
    const bare = run(excel("#,##0.00"), null);
    const formatted = run(excel('#,##0.00 "₴"'), null);
    expect(money(formatted)).toEqual(money(bare));
    expect(formatted.open.map((o) => o.field)).toEqual(bare.open.map((o) => o.field));
    expect(bare.currencyOrder).toBeUndefined();
  });

  it("ENG-05@engine FR 2: whatever is shown and wherever, the operations and their sums are the same", () => {
    const figures = (reading: EngineReading) =>
      operations(reading).map(({ date, amount, balance }) => ({ date, amount, balance }));
    const plain = figures(csv(file()));
    // Every sign in every place with every chosen account: the whole product, so no case is left to chance.
    for (const sign of ["₴", "€", "$", "£", "kr", "грн", "USD"]) {
      for (const place of ["amount", "cell", "above", "below"]) {
        const shape: Shape = {
          ...(place === "amount" && { amount: `Amount (${sign})` }),
          ...(place === "cell" && { cell: (f: string) => `${f} ${sign}` }),
          ...(place === "above" && { above: [`Sums in ${sign}`] }),
          ...(place === "below" && { below: [`Sums in ${sign}`] }),
        };
        for (const chosen of [null, "UAH", "USD"]) {
          expect(figures(csv(file(shape), chosen)), `${sign} ${place} ${chosen}`).toEqual(plain);
        }
      }
    }
  });

  it("ENG-05@engine FR 2, FR 3, edge case 6: a shared sign orders its group, the chosen account's currency first", () => {
    const shown = file({ cell: (f) => `${f} $` });
    expect(hints(csv(shown)).slice(0, 2)).toEqual(["USD", "CAD"]);
    expect(hints(csv(shown, "AUD")).slice(0, 2)).toEqual(["AUD", "USD"]);
    expect(money(csv(shown)).map((o) => o.currency)).toEqual(AMOUNTS.map(() => null));
  });

  it("ENG-05@engine FR 3, edge case 7: a shared sign, the bank's country first and no account chosen", () => {
    const reading = csv(file({ amount: "Amount $" }), null, "CA");
    expect(hints(reading)[0]).toBe("CAD");
    expect(money(reading).map((o) => o.currency)).toEqual(AMOUNTS.map(() => null));
  });

  it("ENG-05@engine FR 3: with a hryvnia account a dollar sign puts the dollars first", () => {
    const reading = csv(file({ amount: "Amount $" }), "UAH");
    expect(offered(reading).slice(0, 2)).toEqual(["USD", "CAD"]);
    expect(offered(reading)).toContain("UAH");
  });

  it("ENG-05@engine FR 3: the sum column's own sign is offered first in the question of the currency", () => {
    const reading = csv(file({ amount: "Amount €" }), "UAH");
    expect(offered(reading)).toEqual(["EUR", "UAH"]);
  });
});

describe("ENG-08@engine FR 2: whole readings of one row stay one question", () => {
  it("ENG-05@engine FR 3, ENG-08@engine FR 2: the currency and the direction keep one list in one order", () => {
    const rows = AMOUNTS.map((a, at) => `${13 + at}.05.2026;${NAMES[at]};${a}`);
    const reading = readEngineFile(
      new TextEncoder().encode(["Date;Description;Amount €", ...rows].join("\n")),
      { uploadedOn: "2026-07-01", account: { id: "acc-1", currency: "UAH", holds: "money" } },
      { tables: { "1": { roles: { amount: 2, balance: null } } } },
      zlibUnzip,
    );
    const listOf = (name: string) =>
      reading.open.find((field) => field.field === name)!.variants.map((variant) => variant.answers);
    expect(offered(reading)).toEqual(["EUR", "EUR", "UAH", "UAH"]);
    expect(listOf("direction")).toEqual(listOf("currency"));
  });
});

describe("ENG-05@engine FR 3: a shown currency the question did not offer", () => {
  const withColumn = (line: string, cell: string) => [
    line,
    "Date;Description;Amount;Currency;Balance",
    ...AMOUNTS.map((a, at) => `${13 + at}.05.2026;${NAMES[at]};${a};${cell};${BALANCES[at]}`),
  ];

  it("ENG-05@engine FR 3, ENG-08@engine FR 2: it is added first and shows the row as the others do", () => {
    const reading = csv(withColumn("Rates in euro", "$"), "UAH");
    const variants = reading.open.find((field) => field.field === "currency")!.variants;
    expect(offered(reading).slice(0, 2)).toEqual(["EUR", "UAH"]);
    expect(variants[0]!.reads).toEqual(
      variants[1]!.reads!.map((read) => read && { ...(read as object), currency: "EUR" }),
    );
  });

  it("ENG-08@engine FR 2: nothing is added to a list that settles the date order too", () => {
    const rows = AMOUNTS.map((a, at) => `0${at + 1}.05.2026;${NAMES[at]};${a};USD;${BALANCES[at]}`);
    const reading = csv(["Rates in euro", "Date;Description;Amount;Currency;Balance", ...rows], "GBP");
    const listOf = (name: string) =>
      reading.open.find((field) => field.field === name)!.variants.map((variant) => variant.answers);
    expect(offered(reading)).toEqual(["GBP", "USD", "GBP", "USD"]);
    expect(listOf("date-order")).toEqual(listOf("currency"));
  });

  it("ENG-08@engine FR 2: nothing is added to a list that settles the direction too", () => {
    const rows = AMOUNTS.map(
      (a, at) => `${13 + at}.05.2026;${NAMES[at]};${a.replace("-", "")};${at + 1},10;USD`,
    );
    const reading = readEngineFile(
      new TextEncoder().encode(["Rates in euro", "Date;Description;Amount;Sum;Currency", ...rows].join("\n")),
      { uploadedOn: "2026-07-01", account: { id: "acc-1", currency: "UAH", holds: "money" } },
      { tables: { "2": { roles: { amount: 2, balance: null } } } },
      zlibUnzip,
    );
    const listOf = (name: string) =>
      reading.open.find((field) => field.field === name)!.variants.map((variant) => variant.answers);
    expect(offered(reading)).toEqual(["by-row", "by-row", "UAH"]);
    expect(listOf("direction")).toEqual(listOf("currency"));
  });

  it("ENG-05@engine FR 3: of a sign several currencies share none is added", () => {
    const shown = offered(csv(withColumn("Sums in £", "$"), "UAH"));
    expect(shown).toEqual(offered(csv(withColumn("Sums", "$"), "UAH")));
  });
});

describe("ENG-05@engine FR 3: evidence that contradicts itself puts nothing first", () => {
  it("ENG-05@engine FR 3: a contradiction of the sum column is not settled by a line", () => {
    expect(hints(csv(file({ amount: '"Сума, ₴"', cell: (f) => `${f} €`, above: ["Sums in €"] })))).toEqual(
      [],
    );
  });

  it("ENG-05@engine FR 3: two signs of one level", () => {
    expect(hints(csv(file({ above: ["Суми в €", "Комісії в ₴"] })))).toEqual([]);
  });

  it("ENG-05@engine FR 3: the sum column outranks the lines, the lines the sheet name", () => {
    expect(hints(csv(file({ amount: '"Сума, ₴"', above: ["Rates in €"] })))).toEqual(["UAH"]);
    expect(hints(run(excel("#,##0.00 [$€-407]", "гривня"), null))).toEqual(["EUR"]);
  });

  it("ENG-05@engine FR 2: the sign of a purchase column is not the account's", () => {
    const lines = ['"Сума операції, €";"Сума у валюті картки"'];
    const rows = AMOUNTS.map((a, at) => `${13 + at}.05.2026;${NAMES[at]};${a} €;${a}`);
    const reading = csv([`Date;Description;${lines[0]}`, ...rows]);
    expect(hints(reading)).toEqual([]);
  });

  it("ENG-05@engine FR 2: the sign beside the sums of an «original» column is not the account's", () => {
    expect(hints(csv(file({ amount: '"Original amount, €"', cell: (f) => `${f} €` })))).toEqual([]);
  });
});

describe("ENG-05@engine FR 3: hostile texts", () => {
  it("ENG-05@engine FR 3: very long names, lines and formats are read in bounded time", () => {
    const long = "₴ ".repeat(20_000) + "(".repeat(20_000);
    const started = performance.now();
    csv(file({ amount: `"${long}"`, above: Array.from({ length: 200 }, () => long) }));
    run(excel(`#,##0.00 "${"₴".repeat(10_000)}"`), null);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
