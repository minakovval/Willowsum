import { describe, expect, it } from "vitest";
import { accountDisplayName, readFileAccounts, TableLimitError, wideSourceRow } from "../domain/index.ts";
import { ROW_NUMBER_MAX } from "../domain/file-accounts.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-15@main-flows FR 1, FR 2, FR 3, IMP-06@main-flows FR 1 (G2 part 2: the account of a row). Synthetic files. */
const parse = (lines: readonly string[], rules = {}) =>
  parseStatement(new TextEncoder().encode(lines.join("\n")), {}, { rules });

const TWO = [
  "Дата;Рахунок;Опис;Сума",
  "13.03.2026;Моно чорна;Кава;-45,00",
  "14.03.2026;Готівка;Ринок;-120,50",
  "15.03.2026;готівка ;Хліб;-30,00",
  "16.03.2026;Моно чорна;Аптека;-80,00",
  "17.03.2026;;Без рахунку;-5,00",
];

describe("IMP-15@main-flows FR 2: each row carries its account", () => {
  it("IMP-15@main-flows FR 2: rows are tagged a0, a1… in order of appearance, never with the file's text", () => {
    const out = parse(TWO);
    expect(out.checks.accounts?.accounts.map((a) => [a.key, a.name, a.source, a.rowCount])).toEqual([
      ["a0", "Моно чорна", "column", 2],
      ["a1", "Готівка", "column", 2],
    ]);
    expect(out.events.events.map((e) => e.account)).toEqual(["a0", "a1", "a1", "a0", undefined]);
  });

  it("IMP-08@main-flows FR 7: an account whose rows print one currency in the currency column is in it — the step does not make it in the space's currency", () => {
    const out = parse([
      "Дата;Рахунок;Опис;Сума;Валюта",
      "13.03.2026;Моно чорна;Кава;-45,00;EUR",
      "13.03.2026;Моно чорна;Чай;-30,00;EUR",
      "14.03.2026;Готівка;Ринок;-120,50;UAH",
      "15.03.2026;Готівка;Хліб;-30,00;UAH",
      "16.03.2026;Картка;Квиток;-12,00;USD",
      "17.03.2026;Картка;Книга;-9,00;EUR",
    ]);
    expect(out.checks.accounts?.accounts.map((a) => [a.name, a.currency])).toEqual([
      ["Моно чорна", "EUR"],
      ["Готівка", "UAH"],
      // Two currencies in one account: none is picked for it.
      ["Картка", null],
    ]);
  });

  it("IMP-08@main-flows FR 7: without a currency column an account names no currency (the space's applies)", () => {
    expect(parse(TWO).checks.accounts?.accounts.map((a) => a.currency)).toEqual([null, null]);
  });

  it("IMP-15@main-flows FR 3: a row with no account cell is counted, not given to an account", () => {
    expect(parse(TWO).checks.accounts?.unassigned).toBe(1);
  });

  it("IMP-15@main-flows FR 2: a file whose column names one account lists that one account and tags its rows (#1731)", () => {
    const one = TWO.filter((l) => !l.includes("Готівка") && !l.includes("готівка"));
    const out = parse(one);
    expect(out.checks.accounts?.accounts.map((a) => [a.key, a.name, a.source, a.rowCount])).toEqual([
      ["a0", "Моно чорна", "column", 2],
    ]);
    expect(out.events.events.map((e) => e.account)).toEqual(["a0", "a0", undefined]);
  });

  it("IMP-15@main-flows FR 2: a file with no account column has no summary and no tags (it goes as before)", () => {
    const none = TWO.map((l) =>
      l
        .split(";")
        .filter((_, i) => i !== 1)
        .join(";"),
    );
    const out = parse(none);
    expect(out.checks.accounts).toBeUndefined();
    expect(out.events.events.every((e) => e.account === undefined)).toBe(true);
  });

  it("IMP-06@main-flows FR 1: the recipe's role «account» names the column the engine would not find", () => {
    const lines = TWO.map((l, i) => (i === 0 ? l.replace("Рахунок", "Поле") : l));
    expect(parse(lines).checks.accounts).toBeUndefined();
    const out = parse(lines, { columns: [{ column: 2, role: "account" }] });
    expect(out.checks.accounts?.accounts).toHaveLength(2);
    expect(out.events.events[0]!.account).toBe("a0");
  });

  it("IMP-15@main-flows AC7: the wide format is listed as «column» accounts and no row is tagged", () => {
    const wide = readFileAccounts(
      [
        ["Дата", "Моно чорна", "Готівка"],
        ["01.03.2026", "-45,00", ""],
        ["02.03.2026", "", "-120,50"],
        ["03.03.2026", "1 200,00", ""],
        ["04.03.2026", "", "-30,00"],
      ],
      0,
    );
    expect(wide.summary?.accounts.map((a) => a.source)).toEqual(["wide", "wide"]);
    expect(wide.byRow.size).toBe(0);
    expect(wide.wide?.map((e) => e.account)).toEqual(["a0", "a1", "a0", "a1"]);
  });

  it("IMP-15@main-flows FR 2: an IBAN or card number is kept as «…» and 4 characters", () => {
    expect(accountDisplayName("UA213223130000026007233566001")).toBe("…6001");
    expect(accountDisplayName("4441 1111 2222 3333")).toBe("…3333");
    expect(accountDisplayName("Моно чорна")).toBe("Моно чорна");
  });

  it("IMP-15@main-flows FR 6: a card statement with several amount columns (fee, cashback, balance) is one account, not a wide file", () => {
    const out = parse([
      "Дата;Деталі;Сума в валюті картки (UAH);Сума комісій (UAH);Сума кешбеку (UAH);Залишок після операції",
      "13.03.2026;Кава;-45,00;0,00;0,45;955,00",
      "14.03.2026;Ринок;-120,50;1,00;0,00;833,50",
      "15.03.2026;Хліб;-30,00;0,00;0,30;803,50",
    ]);
    expect(out.checks.accounts).toBeUndefined();
    expect(out.events.events.every((e) => e.account === undefined)).toBe(true);
  });

  it("IMP-15@main-flows FR 6, AC7: a table of a date and account-named amount columns is proposed as «wide» with no row tagged", () => {
    const out = parse([
      "Дата;Моно чорна;Готівка",
      "13.03.2026;-45,00;",
      "14.03.2026;;-120,50",
      "15.03.2026;1 200,00;",
      "16.03.2026;;-30,00",
    ]);
    expect(out.checks.accounts?.source).toBe("wide");
    expect(out.checks.accounts?.accounts.map((a) => a.name)).toEqual(["Моно чорна", "Готівка"]);
  });

  it("IMP-15@main-flows FR 7: each amount of a wide column is a row of its account, as decimal text, with a number of its own", () => {
    const out = parse([
      "Дата;Моно чорна;Готівка",
      "13.03.2026;-45,00;",
      "14.03.2026;;-120,50",
      "15.03.2026;1 200,00;-3,00",
      "16.03.2026;;-30,00",
    ]);
    const events = out.events.events;
    expect(events.map((e) => [e.account, e.date, e.legs[0]!.amount])).toEqual([
      ["a0", "2026-03-13", "-45.00"],
      ["a1", "2026-03-14", "-120.50"],
      ["a0", "2026-03-15", "1200.00"],
      ["a1", "2026-03-15", "-3.00"],
      ["a1", "2026-03-16", "-30.00"],
    ]);
    expect(new Set(events.map((e) => e.row)).size).toBe(events.length);
    // The number says which file row it stands for: row = index * columns + column + 1.
    expect(events.map((e) => wideSourceRow(e.row, 2))).toEqual([2, 3, 4, 4, 5]);
    expect(out.checks.accounts?.accounts.map((a) => a.rowCount)).toEqual([2, 3]);
  });

  it("IMP-15@main-flows FR 7: more rows of columns than a row number takes is refused with the rows ceiling, never cut", () => {
    // The widest file the engine reads (50 accounts) crosses the ceiling at the fewest rows. One amount in each row
    // keeps the cells to read few: reading every cell of a million is the engine's linear cost, not what is asserted.
    const accounts = 50;
    const atCeiling = Math.floor(ROW_NUMBER_MAX / accounts);
    const over = [
      ["Дата", ...Array.from({ length: accounts }, (_, c) => `Рахунок ${c}`)],
      ...Array.from({ length: atCeiling }, (_, r) => {
        const row = ["01.03.2026", ...Array.from({ length: accounts }, () => "")];
        row[(r % accounts) + 1] = "-1,00";
        return row;
      }),
    ];
    // One row fewer is exactly the ceiling: read whole, every amount kept.
    expect(readFileAccounts(over.slice(0, -1), 0).wide).toHaveLength(atCeiling - 1);
    expect(() => readFileAccounts(over, 0)).toThrowError(TableLimitError);
    expect(() => readFileAccounts(over, 0)).toThrowError(/rows/);
  });

  it("IMP-15@main-flows FR 6: a statement whose amount columns the recipe named (debit, credit) is one account, not a wide file", () => {
    const out = parse(
      [
        "Date,Payee,Out,In",
        "2026-03-13,Coffee,45.00,",
        "2026-03-14,Salary,,1000.00",
        "2026-03-15,Bread,30.00,",
      ],
      {
        columns: [
          { column: 1, role: "date" },
          { column: 2, role: "description" },
          { column: 3, role: "debit" },
          { column: 4, role: "credit" },
        ],
      },
    );
    expect(out.checks.accounts).toBeUndefined();
  });
});
