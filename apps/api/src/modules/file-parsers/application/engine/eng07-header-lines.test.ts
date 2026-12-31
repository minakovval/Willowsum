// The block of balances and limits a statement prints above its column names (ENG-07 FR 2, FR 4, FR 7, FR 9). A row of
// money must never leave the review by looking like such a line. Every file is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { onlyInforms } from "../../domain/engine/index.ts";
import { kindOfLabel } from "../../domain/engine/status/figures.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineInput } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "a", currency: "UAH", holds: "money" },
};
const AMOUNTS = ["-10.00", "-5.00", "100.00", "-20.00", "-7.50", "-3.00", "40.00", "-8.00"];
const ROWS = AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop ${i};${amount}`);
const HEADER = "Date;Description;Amount";
const LIMIT = "Credit limit (as of 01.05.2026): 0.00 UAH";
const OPENING = "Balance at the beginning of the period: 1000.00 UAH";
const CLOSING = "Balance at the end of the period: 1086.50 UAH";
const BLOCK = [LIMIT, OPENING, CLOSING];

/** A credit limit above the table makes the engine ask whether the balance is money or a debt: it is money here. */
const read = (lines: readonly string[]) => {
  const bytes = new TextEncoder().encode(lines.join("\n"));
  const first = readEngineFile(bytes, input, {}, zlibUnzip);
  const tables = Object.fromEntries(
    first.open.flatMap((field) =>
      field.field === "money-or-debt" ? [[String(field.table), { moneyOrDebt: "money" as const }]] : [],
    ),
  );
  return Object.keys(tables).length === 0 ? first : readEngineFile(bytes, input, { tables }, zlibUnzip);
};
/** A statement with these lines above the column names, and these under the rows. */
const statement = (above: readonly string[], under: readonly string[] = []) =>
  read([...above, HEADER, ...ROWS, ...under]);
/** The lines of the file that ask to be looked at, by their place. */
const asks = (above: readonly string[], line: string) => {
  const reading = statement(above);
  expect(reading.unplaced).toContain(above.indexOf(line));
  expect(reading.review).toBe(true);
  return reading;
};
const clean = (reading: ReturnType<typeof read>) => {
  expect(reading.status.status).toBe("verified");
  expect(reading.unplaced).toEqual([]);
  expect(reading.review).toBe(false);
  expect(reading.tables.flatMap((table) => table.operations)).toHaveLength(AMOUNTS.length);
};

describe("balances and limits above the column names", () => {
  it.each([
    ["English", BLOCK],
    [
      "«start» and «as of»",
      ["Balance at start of period: 1000.00 UAH", "Balance as of the end of the period: 1086.50 UAH"],
    ],
    ["«opening» and «closing»", [LIMIT, "Opening balance: 1000.00 UAH", "Closing balance: 1086.50 UAH"]],
    [
      "Ukrainian",
      [
        "Кредитний ліміт станом на 01.05.2026: 0.00 грн",
        "Залишок на початок періоду: 1000.00 грн",
        "Залишок на кінець періоду: 1086.50 грн",
      ],
    ],
    [
      "other limits and balances",
      [
        ...BLOCK,
        "Available balance: 1086.50 UAH",
        "Available funds;-3.00",
        "Indebtedness;0.00;UAH",
        "Доступний залишок на 01.05.2026: 1086.50 UAH",
      ],
    ],
    ["cells", ["Credit limit;5 000.00", "Opening balance;1000.00", "Closing balance;1086.50"]],
  ])("ENG-07@engine FR 7: %s: the lines are read, and none of them asks for a look", (_, above) => {
    clean(statement(above));
  });

  it.each([
    ["a dated line with an unknown word", "Cashdesk 01.05.2026: 50.00 UAH"],
    ["an unknown word beside the limit", "Credit limit fee (as of 01.05.2026): 50.00 UAH"],
    ["a date without «as of»", "Credit limit 01.05.2026: 50.00 UAH"],
    ["two numbers", "Credit limit;50.00;60.00"],
    ["a second number that looks like a day", "Credit limit;12.05;-50.00"],
    ["a number in the label", "Credit limit 70.00: 50.00 UAH"],
    ["a cell too long to be read whole", `Credit limit;50.00;${" ".repeat(5000)}60.00`],
  ])("ENG-07@engine FR 9: %s stays for the review", (_, line) => {
    asks([...BLOCK, line], line);
  });

  // Such a row may make a table of its own above the statement: it is then counted or listed, never passed over.
  it.each([
    ["an operation that speaks of a limit", "14.05.2026;Raising the credit limit;-50.00"],
    ["an operation that speaks of a balance", "14.05.2026;Balance transfer;-50.00"],
    ["a limit in a row of its own date", "14.05.2026;Credit limit;-50.00"],
    ["a date in a cell of its own", "Credit limit;01.05.2026;-50.00"],
  ])("ENG-07@engine FR 9: %s stays visible", (_, line) => {
    const reading = statement([...BLOCK, line, ""]);
    const record = BLOCK.length;
    const seen = [
      ...reading.unplaced,
      ...reading.report.map((row) => row.record),
      ...reading.tables.flatMap((table) => table.operations.map((operation) => operation.record)),
    ];
    expect(seen).toContain(record);
    expect(reading.review).toBe(true);
  });

  it.each([
    ["a limit under the table", "Credit limit: 50.00 UAH"],
    ["an opening balance under the table", OPENING],
  ])("ENG-07@engine FR 7: %s is read as before", (_, line) => {
    const reading = statement([], ["", line]);
    expect(reading.unplaced).not.toEqual([]);
    expect(reading.review).toBe(true);
  });

  it("ENG-07@engine FR 7: a limit inside the table is no line of the block above it", () => {
    const reading = read([HEADER, ...ROWS.slice(0, 4), ";Credit limit;50.00", ...ROWS.slice(4)]);
    expect(reading.review).toBe(true);
  });

  it("ENG-07@engine FR 2: an opening balance that does not reconcile stays for the review", () => {
    const above = [OPENING, "Balance at the end of the period: 1087.50 UAH"];
    const reading = asks(above, OPENING);
    expect(reading.status.status).toBe("mismatch");
    expect(reading.unplaced).toEqual([0, 1]);
  });

  it("ENG-07@engine FR 2: a balance with nothing to check it against stays for the review", () => {
    expect(asks([OPENING], OPENING).status.status).toBe("unverified");
  });

  it("ENG-07@engine FR 2: a balance in another currency stays for the review", () => {
    const other = "Opening balance: 1000.00 USD";
    const reading = asks([...BLOCK, other], other);
    expect(reading.unplaced).toContain(3);
  });

  it("ENG-07@engine FR 2: two different opening lines both stay for the review", () => {
    const other = "Opening balance: 2000.00 UAH";
    expect(asks([...BLOCK, other], other).unplaced).toEqual(expect.arrayContaining([1, 3]));
  });

  it("ENG-07@engine FR 7: a balance line with other money stays for the review", () => {
    const line = "Closing balance;1086.50;12.05";
    asks([OPENING, line], line);
  });

  it("ENG-07@engine FR 2: with two tables it is unclear whose balance a line is", () => {
    const reading = read([...BLOCK, HEADER, ...ROWS, "", "Date;Note;Sum", ...ROWS]);
    expect(reading.tables.length).toBeGreaterThan(1);
    expect(reading.unplaced).toEqual(expect.arrayContaining([1, 2]));
    expect(reading.review).toBe(true);
  });

  it("ENG-07@engine FR 9: a hostile row of 100 000 cells is no line that only informs", () => {
    expect(onlyInforms(Array.from({ length: 100_000 }, () => "Credit limit"))).toBe(false);
  });

  it.each([
    ["opening", "Balance at beginning of period"],
    ["opening", "Balance as at the start of the period"],
    ["opening", "Saldo zu Beginn"],
    ["opening", "Saldo al inicio del periodo"],
    ["opening", "Saldo na początek okresu"],
    ["closing", "Balance at end of period"],
    ["closing", "Kontostand am Ende"],
    ["closing", "Solde à la fin"],
    [null, "Balance at the end of the day"],
    [null, "Balance at the beginning of the fee period"],
  ])("ENG-07@engine FR 4: %s is what «%s» names", (kind, label) => {
    expect(kindOfLabel(label)).toBe(kind);
  });
});
