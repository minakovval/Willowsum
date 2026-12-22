import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-01@PoC FR 5 (defect #2293): rows with a date and an amount above the chosen header never vanish — they are read
 * or shown as unread. Invented rows of an Italian statement with a second table of operations not yet booked.
 */
const HEADER =
  "Data contabile;Data valuta;Descrizione;Accrediti;Addebiti;Descrizione estesa;Effettuata tramite:";
const POSTED = [
  "13.11.26;13.11.26;BONIFICO ESEMPIO;500.00;;TESTO ESEMPIO;",
  "16.11.26;16.11.26;PAGAMENTO ESEMPIO;;-31.40;TESTO ESEMPIO;",
  "19.11.26;19.11.26;BONIFICO ESEMPIO;120.00;;TESTO ESEMPIO;",
];
const PENDING = [
  ";;;;;;",
  ";;;Operazioni non contabilizzate;;;",
  ";;;;;;",
  ";Data;Descrizione;Accrediti;Addebiti;Descrizione estesa;",
  ";22.11.26;PRENOTAZIONE ESEMPIO;;-75.20;TESTO ESEMPIO;",
];
const read = (...lines: string[]) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    {
      account: { currencies: ["EUR"], multiCurrency: false },
    },
  );
/** The rows of the file (1-based) that became events. */
const rowsOf = (out: ReturnType<typeof read>) => out.events.events.map((e) => e.row);

describe("IMP-01@PoC FR 5: rows above the chosen header are read or shown as unread (#2293)", () => {
  it("IMP-01@PoC FR 5: both tables — the posted operations do not vanish", () => {
    const out = read(HEADER, ...POSTED, ...PENDING);
    expect(out.analysis.table.headerRow).toBe(1);
    // The three posted operations and the pending one are events: read, or shown as unread — never gone.
    expect(rowsOf(out)).toEqual(expect.arrayContaining([2, 3, 4, 9]));
    expect(out.checks.card?.rows.inTable).toBeGreaterThanOrEqual(4);
  });

  it("IMP-01@PoC FR 5: only the first table — every row stays, read or unread", () => {
    const out = read(HEADER, ...POSTED);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([2, 3, 4]));
  });

  it("IMP-01@PoC FR 5: a first table with no header at all — its rows stay when a second table has one", () => {
    const out = read(...POSTED, ...PENDING);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([1, 2, 3, 8]));
  });

  it("IMP-01@PoC FR 5: an ordinary preamble (requisites, period, dated balances) does not become rows", () => {
    const out = read(
      "Intestatario:;ESEMPIO;;;",
      "Periodo;01.11.26;30.11.26;;",
      "Saldo iniziale;01.11.26;1000.00;;",
      "Saldo finale;30.11.26;1588.60;;",
      "Data contabile;Data valuta;Descrizione;Importo;Note",
      "13.11.26;13.11.26;BONIFICO ESEMPIO;500.00;uno",
      "16.11.26;16.11.26;PAGAMENTO ESEMPIO;-31.40;due",
      "19.11.26;19.11.26;BONIFICO ESEMPIO;120.00;tre",
    );
    expect(out.analysis.table.headerRow).toBe(5);
    expect(rowsOf(out)).toEqual([6, 7, 8]);
  });

  const TABLE = [
    "Date;Description;Amount;Balance",
    "02.11.2026;SAMPLE SHOP;-10.00;990.00",
    "13.11.2026;SAMPLE CAFE;-5.50;984.50",
    "14.11.2026;SAMPLE PAY;100.00;1084.50",
  ];
  it.each([
    ["a dated opening balance, date first", ["01.11.2026;Opening balance;1000.00"]],
    [
      "dated opening and closing balances, date first",
      ["01.11.2026;Opening balance;1000.00", "14.11.2026;Closing balance;1084.50"],
    ],
    ["a print date and a statement number", ["22.12.2026;Statement no;12"]],
    [
      "«key: value» pairs and a dated balance",
      ["Account holder;SAMPLE NAME;Account:;current", "Opening balance;01.11.2026;1000.00"],
    ],
    [
      "three dated balances, date first",
      [
        "01.11.2026;Opening balance EUR;1000.00",
        "01.11.2026;Opening balance USD;200.00",
        "14.11.2026;Closing balance EUR;1084.50",
      ],
    ],
    [
      "three dated balances as wide as the table",
      ["01.11.2026;Saldo;1000.00;EUR", "01.11.2026;Saldo;200.00;USD", "14.11.2026;Saldo;1084.50;EUR"],
    ],
    [
      "three dated lines with no balance word",
      ["01.11.2026;SAMPLE A;1000.00", "01.11.2026;SAMPLE B;200.00", "14.11.2026;SAMPLE C;1084.50"],
    ],
    [
      "a one-row summary that shares titles with the table",
      ["Date:;Opening:;Amount:;Balance:", "14.11.2026;1000.00;84.50;1084.50"],
    ],
    ["a summary with «:» titles", ["From:;To:;Opening:;Closing:", "01.11.2026;14.11.2026;1000.00;1084.50"]],
  ])("IMP-01@PoC FR 5: %s above the header stays the preamble", (_, preamble) => {
    const out = read(...preamble, ...TABLE);
    expect(out.analysis.table.headerRow).toBe(preamble.length + 1);
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-5.50", "100.00"]);
  });

  it("IMP-01@PoC FR 5: three dated balances above a debit and credit table do not become income", () => {
    const out = read(
      "01.11.2026;Opening balance EUR;1000.00",
      "01.11.2026;Opening balance USD;200.00",
      "14.11.2026;Closing balance EUR;1084.50",
      "Date;Description;Debit;Credit;Balance",
      "02.11.2026;SAMPLE SHOP;10.00;;990.00",
      "13.11.2026;SAMPLE CAFE;5.50;;984.50",
      "14.11.2026;SAMPLE PAY;;100.00;1084.50",
    );
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-5.50", "100.00"]);
  });

  it("IMP-01@PoC FR 5: a first table with no header, debit and credit columns — its rows stay", () => {
    const rows = ["02.11.2026;SAMPLE SHOP;10.00;;990.00", "13.11.2026;SAMPLE CAFE;5.50;;984.50"];
    const out = read(
      ...rows,
      "14.11.2026;SAMPLE PAY;;100.00;1084.50",
      "",
      "Date;Description;Debit;Credit;Balance",
      "20.11.2026;PENDING;7.00;;1077.50",
    );
    expect(rowsOf(out)).toEqual(expect.arrayContaining([1, 2, 3, 6]));
  });

  it("IMP-01@PoC FR 5: every title of the first table ends with «:» — its rows are read too", () => {
    const out = read(
      "Date:;Description:;Amount:;Balance:",
      ...TABLE.slice(1),
      ...["", TABLE[0]!, "20.11.2026;PENDING;-7.00;"],
    );
    expect(out.analysis.table.headerRow).toBe(1);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([2, 3, 4, 7]));
  });
});
