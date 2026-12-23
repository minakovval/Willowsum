import { describe, expect, it } from "vitest";
import { alignSecondHeaders } from "../domain/index.ts";
import { parseHistory } from "./parse-history.ts";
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
      "three dated balances as wide as the table, no balance word",
      ["01.11.2026;Opening;1000.00;EUR", "01.11.2026;Opening;200.00;USD", "14.11.2026;Closing;1084.50;EUR"],
    ],
    [
      "three exchange rates",
      ["01.11.2026;EUR;USD;1.0800", "01.11.2026;EUR;UAH;45.10", "01.11.2026;EUR;PLN;4.30"],
    ],
    [
      "a two-row summary that shares titles with the table",
      [
        "Date:;Opening:;Amount:;Balance:",
        "01.11.2026;0.00;1000.00;1000.00",
        "14.11.2026;1000.00;84.50;1084.50",
      ],
    ],
    ["one balance under «key:» titles", ["Date:;Description:;Amount:", "01.11.2026;Opening balance;1000.00"]],
    [
      "a one-row summary whose first title has no «:»",
      ["Date;Opening:;Amount:;Balance:", "14.11.2026;1000.00;84.50;1084.50"],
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

  it.each([
    [
      "Opening / Closing",
      ["01.11.2026;Opening;1000.00", "01.11.2026;Opening;200.00", "14.11.2026;Closing;1084.50"],
    ],
    [
      "balances in Russian",
      ["01.11.2026;Остаток;1000.00", "01.11.2026;Остаток;200.00", "14.11.2026;Остаток;1084.50"],
    ],
  ])(
    "IMP-01@PoC FR 5: three balances above a three-column table do not become operations: %s",
    (_, preamble) => {
      const out = read(...preamble, ...TABLE.map((row) => row.split(";").slice(0, 3).join(";")));
      expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-5.50", "100.00"]);
    },
  );

  it.each([
    [
      "first title with «:»",
      ["From:;To:;Currency;Balance", "01.11.2026;30.11.2026;EUR;1084.50", "01.11.2026;30.11.2026;USD;200.00"],
    ],
    ["first title without «:»", ["Currency;From:;To:;Balance:", "EUR;01.11.2026;30.11.2026;1084.50"]],
    ["with the account's name", ["Account;Date:;Currency;Balance:", "SAMPLE ACCOUNT;30.11.2026;EUR;1084.50"]],
  ])("IMP-01@PoC FR 5: a summary by currency stays the preamble: %s", (_, summary) => {
    const out = read(
      ...summary,
      "",
      "Date;Description;Account;Currency;Amount;Balance",
      "02.11.2026;SAMPLE SHOP;SAMPLE ACCOUNT;EUR;-10.00;990.00",
      "13.11.2026;SAMPLE CAFE;SAMPLE ACCOUNT;EUR;-5.50;984.50",
      "14.11.2026;SAMPLE PAY;SAMPLE ACCOUNT;EUR;100.00;1084.50",
    );
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-5.50", "100.00"]);
  });

  const DEBIT_CREDIT = [
    "Date;Description;Debit;Credit;Balance",
    "02.11.2026;SAMPLE SHOP;10.00;;990.00",
    "13.11.2026;SAMPLE CAFE;5.50;;984.50",
    "14.11.2026;SAMPLE PAY;;100.00;1084.50",
  ];
  const TYPED = TABLE.map((row, i) =>
    row
      .split(";")
      .with(1, i === 0 ? "Type" : "Card")
      .join(";"),
  );
  const UNTITLED = ["Date;Description;;Balance", ...TABLE.slice(1)];
  it.each([
    [
      "balances by description, debit and credit columns",
      ["Description;Currency;Date;Balance:", "Closing balance;EUR;30.11.2026;1084.50"],
      DEBIT_CREDIT,
    ],
    [
      "turnover by description, debit and credit columns",
      ["Description:;Date:;Amount:", "Money in;30.11.2026;100.00", "Money out;30.11.2026;15.50"],
      DEBIT_CREDIT,
    ],
    ["balances by description", ["Description;Date;Balance:", "Closing balance;30.11.2026;1084.50"], TABLE],
    [
      "accounts by type",
      ["Account;Type;Currency;Date;Balance:", "Main;Current;EUR;30.11.2026;1084.50"],
      TYPED,
    ],
    [
      "balances by description, amounts under no title",
      ["Description;Date;Balance:", "Closing balance;30.11.2026;1084.50"],
      UNTITLED,
    ],
  ])("IMP-01@PoC FR 5: a summary without the table's amounts stays the preamble: %s", (_, summary, table) => {
    const out = read(...summary, "", ...table);
    // The blank line counts as a row of the file.
    expect(out.analysis.table.headerRow).toBe(summary.length + 2);
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-5.50", "100.00"]);
  });

  const COMPACT = TABLE.map((row) => row.replace(/^(\d\d)\.(\d\d)\.(\d{4})/, "$3$2$1"));
  it.each([
    [
      "balance before amount",
      ["Date;Description;Balance;Amount:", "30.11.2026;Closing balance;1084.50;1084.50"],
      TABLE,
    ],
    [
      "one more column before the amount",
      [
        "Date:;Description:;Number:;Amount:;Balance:",
        "01.11.2026;Opening;1;1000.00;1000.00",
        "30.11.2026;Closing;2;1084.50;1084.50",
      ],
      TABLE,
    ],
    [
      "balance before debit and credit",
      ["Date;Description;Balance;Debit;Credit:", "30.11.2026;Closing balance;1084.50;15.50;100.00"],
      DEBIT_CREDIT,
    ],
    [
      "no amounts, the table's dates as 20261102",
      ["Description;Date;Balance:", "Closing balance;30.11.2026;1084.50"],
      COMPACT,
    ],
  ])(
    "IMP-01@PoC FR 5: a summary with the table's titles in other places stays the preamble: %s",
    (_, summary, table) => {
      const out = read(...summary, "", ...table);
      expect(out.analysis.table.headerRow).toBe(summary.length + 2);
      expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-5.50", "100.00"]);
    },
  );

  it.each([
    [
      "the currency in the titles",
      ["Date;Description;Amount (EUR);Balance (EUR):", "13.11.2026;SAMPLE BAR;-3.00;1000.00"],
      [
        "Date;Description;Amount (USD);Balance (USD)",
        "14.11.2026;SAMPLE SHOP;-10.00;990.00",
        "15.11.2026;SAMPLE CAFE;-5.50;984.50",
        "16.11.2026;SAMPLE PAY;100.00;1084.50",
      ],
    ],
    [
      "a currency column the first block lacks",
      ["Date;Description;Amount:", "30.11.2026;Closing balance;1084.50"],
      [
        "Date;Description;Amount;Currency",
        "14.11.2026;SAMPLE SHOP;-10.00;USD",
        "15.11.2026;SAMPLE CAFE;-5.50;USD",
        "16.11.2026;SAMPLE PAY;100.00;USD",
      ],
    ],
  ])("IMP-01@PoC FR 5: operations keep the currency of their own header: %s", (_, block, table) => {
    const out = read(...block, "", ...table);
    expect(out.analysis.table.headerRow).toBe(block.length + 2);
    expect(out.events.events.map((e) => [e.legs[0]?.amount, e.legs[0]?.currency])).toEqual([
      ["-10.00", "USD"],
      ["-5.50", "USD"],
      ["100.00", "USD"],
    ]);
  });

  it.each([
    [
      "one balance, last title with «:»",
      ["Date;Description;Amount:", "30.11.2026;Closing balance;1084.50"],
      "Date;Description;Amount",
    ],
    [
      "opening and closing balances, every title with «:»",
      [
        "Date:;Description:;Amount:",
        "01.11.2026;Opening balance;1000.00",
        "30.11.2026;Closing balance;1084.50",
      ],
      "Date;Description;Amount",
    ],
    [
      "balances in Ukrainian",
      ["Дата:;Опис:;Сума:", "01.11.2026;Вхідний залишок;1000.00", "30.11.2026;Вихідний залишок;1084.50"],
      "Дата;Опис;Сума",
    ],
  ])(
    "IMP-01@PoC FR 5: balances under the table's own titles do not become income: %s",
    (_, block, header) => {
      const out = read(...block, "", header, "14.11.2026;SAMPLE SHOP;-10.00", "15.11.2026;SAMPLE CAFE;-5.50");
      expect(out.analysis.table.headerRow).toBe(block.length + 2);
      expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-5.50"]);
    },
  );

  it("IMP-01@PoC FR 5: a first table with a balance line keeps its operations", () => {
    const out = read(
      "Date;Description;Amount;Made via:",
      "01.11.2026;Opening balance;1000.00;",
      "13.11.2026;SAMPLE BAR;-3.00;App",
      "",
      "Date;Description;Amount",
      "14.11.2026;SAMPLE SHOP;-10.00",
      "15.11.2026;SAMPLE CAFE;-5.50",
    );
    expect(out.analysis.table.headerRow).toBe(1);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([3, 6, 7]));
  });

  it.each([
    ["an opening balance, date first", "01.11.2026;Opening balance;1000.00"],
    ["a closing balance, amount first", "1084.50;Closing balance;30.11.2026"],
    ["debit turnovers", "30.11.2026;Total debits;15.50"],
    ["a total", "30.11.2026;Разом:;1084.50"],
  ])("IMP-01@PoC FR 5: a figure line of a first table is no operation: %s", (_, figure) => {
    const lines = [
      "Date:;Description;Amount",
      figure,
      "12.11.2026;SAMPLE PUB;-4.00",
      "13.11.2026;SAMPLE BAR;-3.00",
      "",
      "Date;Description;Amount",
      "14.11.2026;SAMPLE SHOP;-10.00",
    ];
    const out = read(...lines);
    expect(out.analysis.table.headerRow).toBe(1);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([3, 4, 7]));
    expect(rowsOf(out)).not.toContain(2);
    const history = parseHistory(new TextEncoder().encode(lines.join("\n") + "\n"));
    expect(history.rows.map((r) => r.row)).not.toContain(2);
  });

  it("IMP-01@PoC FR 5: balances above a second table's header are still the statement's figures", () => {
    const out = read(
      "Date:;Description;Amount",
      "Opening balance;01.11.2026;1000.00",
      "12.11.2026;SAMPLE PUB;-4.00",
      "13.11.2026;SAMPLE BAR;-3.00",
      "Date;Description;Amount",
      "14.11.2026;SAMPLE SHOP;-10.00",
    );
    expect(out.checks.figures.opening).toBe("1000.00");
    expect(rowsOf(out)).not.toContain(2);
  });

  it.each([
    "Credit limit",
    "Available balance",
    "Turnover",
    "Grand total",
    "Your closing balance",
    "Saldo finale",
    "Ліміт кредиту",
    "Доступний залишок",
    "Баланс",
    "Исходящий остаток",
    "Итого",
  ])(
    "IMP-01@PoC FR 5: a balance, turnover, total or limit line above the table is no income: %s",
    (label) => {
      const out = read(
        "Date;Description;Amount:",
        `30.11.2026;${label};5000.00`,
        "",
        "Date;Description;Amount",
        "14.11.2026;SAMPLE SHOP;-10.00",
        "15.11.2026;SAMPLE CAFE;-5.50",
      );
      expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-5.50"]);
    },
  );

  it("IMP-01@PoC FR 5: empty marks in the rows do not turn a closing balance into income", () => {
    const out = read(
      "Date;Description;Amount;Ref;Note:",
      "12.11.2026;SAMPLE BAR;-3.00;—;—",
      "Not booked;see below",
      "30.11.2026;Closing balance;1084.50;—;—",
      "",
      "Date;Description;Amount;Ref;Note",
      "14.11.2026;SAMPLE SHOP;-10.00;—;—",
      "15.11.2026;SAMPLE CAFE;-5.50;—;—",
      "16.11.2026;SAMPLE PAY;100.00;—;—",
      "17.11.2026;SAMPLE PAY;7.00;—;—",
    );
    expect(rowsOf(out)).not.toContain(4);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([2, 7, 8, 9, 10]));
  });

  it("IMP-01@PoC FR 5: with the header given by the user or a recipe no operation is left out by its first word", () => {
    const bytes = new TextEncoder().encode(
      [
        "Date;Description;Amount;Made via:",
        "13.11.2026;SAMPLE BAR;-3.00;App",
        "14.11.2026;TOTAL 1234 FUEL;-40.00;Card",
        "",
        "Date;Description;Amount",
        "16.11.2026;SAMPLE SHOP;-10.00",
      ].join("\n") + "\n",
    );
    const account = { currencies: ["EUR"], multiCurrency: false };
    const amounts = ["-3.00", "-40.00", undefined, "-10.00"];
    const statement = parseStatement(bytes, { headerRow: 0 }, { account });
    expect(statement.events.events.map((e) => e.legs[0]?.amount)).toEqual(amounts);
    const history = parseHistory(bytes, {}, { headerRow: 1 });
    expect(history.rows.map((r) => r.amount ?? undefined)).toEqual(amounts);
  });

  it("IMP-01@PoC FR 5: both tables with a debit or credit mark — an expense stays an expense", () => {
    const out = read(
      "Date;Description;Amount;D/C;Made via:",
      "10.11.2026;SAMPLE BAKERY;7.00;D;App",
      "11.11.2026;SAMPLE REFUND;12.00;C;App",
      "",
      "Date;Description;Amount;D/C",
      "14.11.2026;SAMPLE SHOP;10.00;D",
      "15.11.2026;SAMPLE CAFE;5.50;D",
    );
    expect(out.analysis.table.headerRow).toBe(1);
    const operations = out.events.events.filter((e) => e.legs.length > 0);
    expect(operations.map((e) => e.legs[0]?.amount)).toEqual(["-7.00", "12.00", "-10.00", "-5.50"]);
  });

  // A repeated header is a row of the table, but its words are no values of a column (`repeatsHeader`).
  const SHOP = "SAMPLE SHOP;-10.00";
  const CAFE = "SAMPLE CAFE;-5.50";
  const OUT = ["-10.00 EUR", "-5.50 EUR"];
  it.each([
    ["no mark at all", "Date;Description;Amount", [SHOP, CAFE], OUT],
    [
      "a sign column",
      "Date;Description;Amount;D/C",
      ["SHOP;10.00;D", "PAY;5.50;C"],
      ["-10.00 EUR", "5.50 EUR"],
    ],
    [
      "a currency column",
      "Date;Description;Amount;Currency",
      [`${SHOP};USD`, `${CAFE};USD`],
      ["-10.00 USD", "-5.50 USD"],
    ],
    ["a status column", "Date;Description;Amount;Status", [`${SHOP};Pending`, `${CAFE};Booked`], OUT],
    [
      "a type column",
      "Date;Type;Description;Amount",
      ["Debit;SHOP;10.00", "Credit;PAY;5.50"],
      ["-10.00 EUR", "5.50 EUR"],
    ],
    [
      "a merchant code",
      "Date;Description;MCC;Commission;Amount",
      ["SHOP;5411;0.00;-10.00", "CAFE;5812;0.00;-5.50"],
      OUT,
    ],
    [
      "debit and credit",
      "Date;Description;Debit;Credit",
      ["SHOP;10.00;", "PAY;;5.50"],
      ["-10.00 EUR", "5.50 EUR"],
    ],
    [
      "a thousands point",
      "Date;Description;Amount",
      ["SHOP;-1.000", "CAFE;-5,50"],
      ["-1000 EUR", "-5.50 EUR"],
    ],
  ])("IMP-01@PoC FR 5: a small second table is read as alone: %s", (_, header, cells, expected) => {
    const rows = cells.map((c, i) => `1${4 + i}.11.2026;${c}`);
    const out = read(`${header};Made via:`, `${rows[0]};App`, "", header, ...rows);
    const second = out.events.events.filter((e) => e.row === 5 || e.row === 6);
    expect(second.map((e) => `${e.legs[0]?.amount} ${e.legs[0]?.currency}`)).toEqual(expected);
    // The repeated header stays a row of the table, as no operation.
    expect(out.events.events.find((e) => e.row === 4)?.legs).toEqual([]);
  });

  it("IMP-01@PoC FR 5: a repeated header opens no account of its own", () => {
    const out = read(
      "Date;Description;Amount;Account;Made via:",
      "13.11.2026;SAMPLE BAR;-3.00;Main;App",
      "",
      "Date;Description;Amount;Account",
      "14.11.2026;SAMPLE SHOP;-10.00;Main",
      "15.11.2026;SAMPLE CAFE;-5.50;Main",
      "16.11.2026;SAMPLE BAR;-2.50;Spare",
      "17.11.2026;SAMPLE BAR;-2.50;Spare",
    );
    expect(out.checks.accounts?.accounts.map((a) => a.name)).toEqual(["Main", "Spare"]);
  });

  it("IMP-01@PoC FR 5: a second table with a header and no rows does not hide the first table", () => {
    const out = read(HEADER, ...POSTED, ...PENDING.slice(0, -1));
    expect(out.analysis.table.headerRow).toBe(1);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([2, 3, 4]));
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

  it("IMP-01@PoC FR 5: every title of the first table ends with «:» — its rows are read too", () => {
    const out = read(
      "Date:;Description:;Amount:;Balance:",
      ...TABLE.slice(1),
      ...["", TABLE[0]!, "20.11.2026;PENDING;-7.00;"],
    );
    expect(out.analysis.table.headerRow).toBe(1);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([2, 3, 4, 7]));
  });

  // A second table of the same kind may name its date column otherwise; its header is a repeated one all the same.
  const bytesOf = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n") + "\n");
  const account = { currencies: ["EUR"], multiCurrency: false };
  /** The operations as read: legs, account and flags of every event with a leg. */
  const operationsOf = (out: ReturnType<typeof read>) =>
    out.events.events.filter((e) => e.legs.length > 0).map((e) => [e.legs, e.account, e.flags]);
  const two = (header: string, cells: readonly string[], second: readonly string[], colon = ":") => {
    const posted = cells.map((c, i) => `${13 + i}.11.2026;${13 + i}.11.2026;${c};`);
    const pending = cells.map((c, i) => `;${23 + i}.11.2026;${c};`);
    const first = `Booked on;Value on;${header};Made by${colon}`;
    // Without a second header a «key:» title would leave the file with no header, so `alone` is written without it.
    const alone = [`Booked on;Value on;${header};Made by`, ...posted, ...pending];
    return { alone, split: [first, ...posted, ...second, ...pending] };
  };

  const SIGNED = ["SHOP;10.00;D", "PAY;5.50;C"];
  it.each([
    ["currency", "Description;Amount;Currency", ["SHOP;-10.00;USD", "CAFE;-5.50;USD"]],
    ["sign", "Description;Amount;D/C", SIGNED],
    ["status", "Description;Amount;Status", ["SHOP;-10.00;Pending", "CAFE;-5.50;Booked"]],
    ["type", "Type;Description;Amount", ["Debit;SHOP;10.00", "Credit;PAY;5.50"]],
    [
      "MCC and commission",
      "Description;MCC;Commission;Amount",
      ["SHOP;5411;0.00;-10.00", "CAFE;5812;0.00;-5.50"],
    ],
    ["debit and credit", "Description;Debit;Credit", ["SHOP;10.00;", "PAY;;5.50"]],
    ["thousands point", "Description;Amount", ["SHOP;-1.000", "CAFE;-5,50"]],
    ["account column", "Account;Description;Amount", ["Card;SHOP;-10.00", "Cash;CAFE;-5.50"]],
    ["accounts in columns", "Description;Card;Cash", ["SHOP;-10.00;", "CAFE;;-5.50"]],
  ])("IMP-01@PoC FR 5: a second header with other date titles changes no reading: %s", (_, header, cells) => {
    const { alone, split } = two(header, cells, [`;Date;${header};`]);
    const [expected, out] = [alone, split].map((lines) => parseStatement(bytesOf(lines), {}, { account }));
    expect(operationsOf(out!)).toEqual(operationsOf(expected!));
    expect(operationsOf(out!).length).toBeGreaterThanOrEqual(cells.length * 2);
    expect(out!.checks.accounts).toEqual(expected!.checks.accounts);
  });

  it.each([
    ["a first header without «:»", "", [`;Date;Description;Amount;D/C;`], {}],
    [
      "a third block",
      ":",
      [`;Date;Description;Amount;D/C;`, ";29.11.2026;BAR;2.00;D;", `;Date;Description;Amount;D/C;`],
      {},
    ],
    ["a header given by the user or a recipe", ":", [`;Date;Description;Amount;D/C;`], { headerRow: 0 }],
  ])("IMP-01@PoC FR 5: a second header is a repeated one: %s", (_, colon, second, options) => {
    const { alone, split } = two("Description;Amount;D/C", SIGNED, second, colon);
    // The third block's own operation stands in both files.
    const between = second.filter((line) => /^;\d/.test(line));
    const whole = [...alone.slice(0, 3), ...between, ...alone.slice(3)];
    const [expected, out] = [whole, split].map((lines) =>
      parseStatement(bytesOf(lines), options, { account }),
    );
    expect(operationsOf(out!)).toEqual(operationsOf(expected!));
    expect(operationsOf(out!)[0]?.[0]).toMatchObject([{ amount: "-10.00" }]);
  });

  it("IMP-01@PoC FR 5: a history file reads a second header as a repeated one", () => {
    const { alone, split } = two("Description;Amount;D/C", SIGNED, [";Date;Description;Amount;D/C;"]);
    const [expected, out] = [alone, split].map((lines) =>
      parseHistory(bytesOf(lines))
        .rows.filter((r) => r.amount !== null)
        .map((r) => [r.date, r.amount]),
    );
    expect(out).toEqual(expected);
    expect(out?.map(([, amount]) => amount)).toEqual(["-10.00", "5.50", "-10.00", "5.50"]);
  });

  it.each([
    ["the same two titles", "Date;Value date"],
    ["one other title", "Booked on;Value date"],
  ])("IMP-01@PoC FR 5: swapped date columns — an operation keeps its own date: %s", (_, dates) => {
    const lines = [
      `${dates};Description;Amount:`,
      "10.11.2026;12.11.2026;SAMPLE BAR;-3.00",
      "",
      "Value date;Date;Description;Amount",
      "17.11.2026;14.11.2026;SAMPLE SHOP;-10.00",
      "18.11.2026;15.11.2026;SAMPLE CAFE;-5.50",
    ];
    const events = read(...lines).events.events.filter((e) => e.row >= 5);
    expect(events.map((e) => e.date)).toEqual(["2026-11-14", "2026-11-15"]);
  });

  it("IMP-01@PoC FR 5: another table's header printed twice is not taken for a repeated one", () => {
    const rows = [
      "Date;Description;Amount;Reference",
      "10.11.2026;SAMPLE BAR;-3.00;1001",
      "Date;Description;Reference",
      "11.11.2026;SAMPLE SHOP;1002",
      "Date;Description;Reference",
      "12.11.2026;SAMPLE CAFE;",
    ].map((line) => line.split(";"));
    expect(alignSecondHeaders(rows, 0, 0)).toBe(rows);
  });

  it.each([
    ["another currency in a title", "Description;Amount;D/C", ";Date;Description;Amount (USD);D/C;", SIGNED],
    [
      "debit and credit swapped",
      "Description;Debit;Credit",
      ";Date;Description;Credit;Debit;",
      ["SHOP;10.00;", "PAY;;5.50"],
    ],
  ])(
    "IMP-01@PoC FR 5: another table's header is not taken for a repeated one: %s",
    (_, header, second, cells) => {
      const { split } = two(header, cells, [second]);
      const rows = split.map((line) => line.split(";"));
      expect(alignSecondHeaders(rows, 0, 0)).toBe(rows);
    },
  );
});
