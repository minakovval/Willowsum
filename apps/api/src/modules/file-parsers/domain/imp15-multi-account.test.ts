import { describe, expect, it } from "vitest";
import {
  accountKey,
  detectBlocks,
  detectSheetAccounts,
  detectWide,
  findAccountColumn,
  inferHints,
  isPeriodName,
  normalizeAmount,
  planSheets,
  wideEntries,
} from "./multi-account.ts";
import { findHeaderRow } from "./format.ts";

/** IMP-15@main-flows FR 1, FR 6, FR 8 (G2 part 1: detection). Synthetic tables. */
const hints = { dateOrder: "dmy", decimal: "," } as const;

const withColumn = [
  ["Дата", "Рахунок", "Опис", "Сума"],
  ["01.03.2026", "Моно чорна", "Кава", "-45,00"],
  ["02.03.2026", "Готівка", "Ринок", "-120,50"],
  ["03.03.2026", "готівка ", "Хліб", "-30,00"],
  ["04.03.2026", "Revolut EUR", "Таксі", "-12,00"],
  ["05.03.2026", "Моно чорна", "Аптека", "-80,00"],
  ["06.03.2026", "Revolut EUR", "Обід", "-9,50"],
];

const wide = [
  ["Дата", "Моно чорна", "Готівка", "Revolut EUR"],
  ["01.03.2026", "-45,00", "", ""],
  ["02.03.2026", "", "-120,50", ""],
  ["03.03.2026", "1 200,00", "", "-12,00"],
  ["04.03.2026", "", "-30,00", "-9,50"],
];

describe("IMP-15@main-flows FR 1: the account of a row", () => {
  it("IMP-15@main-flows AC1: «Готівка» and «готівка » are one account, three rows in all", () => {
    const found = detectSheetAccounts(withColumn);
    expect(found.source).toBe("column");
    expect(found.slices.map((s) => s.name)).toEqual(["Моно чорна", "Готівка", "Revolut EUR"]);
    expect(found.slices.find((s) => s.key === accountKey("Готівка"))?.rows).toEqual([2, 3]);
    expect(found.slices[0]!.period).toEqual({ from: "2026-03-01", to: "2026-03-05" });
  });

  it("IMP-15@main-flows FR 1: inflected header words («Номер рахунку», «Картки») find the account column", () => {
    for (const word of ["Номер рахунку", "Картки", "Номер картки"]) {
      const rows = withColumn.map((r, i) => (i === 0 ? [r[0]!, word, r[2]!, r[3]!] : r));
      expect(findAccountColumn(rows, findHeaderRow(rows, 0), hints)?.column).toBe(1);
    }
  });

  it("IMP-15@main-flows FR 1: the column is found by its header and values, not by a column of dates or of many names", () => {
    const header = findHeaderRow(withColumn, 0);
    expect(findAccountColumn(withColumn, header, hints)?.column).toBe(1);
    // «Опис» is not an account column: its header has no account word.
    const distinct = withColumn.map((r, i) => (i === 0 ? r : [r[0]!, `Рахунок ${i}`, r[2]!, r[3]!]));
    expect(findAccountColumn(distinct, 0, hints)).toBeNull();
  });

  it("IMP-15@main-flows FR 1: a row with no value in the account column is never put into an account", () => {
    const rows = [...withColumn, ["07.03.2026", "", "Без рахунку", "-1,00"]];
    const found = detectSheetAccounts(rows);
    expect(found.unassigned).toEqual([7]);
    expect(found.slices.flatMap((s) => s.rows)).not.toContain(7);
  });

  it("IMP-15@main-flows FR 1: a block per account, each with its identifier in the head line", () => {
    const iban1 = ["UA", "00", "000000", "0000000", "111111", "222222"].join("");
    const rows = [
      [`Рахунок: ${iban1}`],
      ["Дата", "Опис", "Сума"],
      ["01.03.2026", "Кава", "-45,00"],
      [],
      ["Картка: **** 4321"],
      ["Дата", "Опис", "Сума"],
      ["02.03.2026", "Ринок", "-120,50"],
      ["03.03.2026", "Хліб", "-30,00"],
    ];
    const blocks = detectBlocks(rows, hints)!;
    expect(blocks.map((b) => b.source)).toEqual(["block", "block"]);
    expect(blocks[0]!.key).toBe(iban1);
    expect(blocks[0]!.rows).toEqual([2]);
    expect(blocks[1]!.rows).toEqual([6, 7]);
    // One head is no block layout: an ordinary statement with an account line in the preamble.
    expect(detectBlocks(rows.slice(0, 4), hints)).toBeNull();
  });
});

describe("IMP-15@main-flows FR 6: the wide format, accounts as columns", () => {
  it("IMP-15@main-flows AC7: a date column and three amount columns are three accounts from «колонка»", () => {
    const found = detectSheetAccounts(wide);
    expect(found.source).toBe("wide");
    expect(found.slices.map((s) => [s.name, s.source, s.column])).toEqual([
      ["Моно чорна", "wide", 1],
      ["Готівка", "wide", 2],
      ["Revolut EUR", "wide", 3],
    ]);
    expect(found.slices.map((s) => s.rows.length)).toEqual([2, 2, 2]);
    expect(found.slices[2]!.currency).toBe("EUR");
    expect(found.slices[2]!.period).toEqual({ from: "2026-03-03", to: "2026-03-04" });
  });

  it("IMP-15@main-flows FR 6: the proposal only names columns: no rows are read as amounts or accounts created", () => {
    const slices = detectWide(wide, 0, hints)!;
    expect(slices.every((s) => s.rows.every((i) => i > 0))).toBe(true);
    expect(Object.keys(slices[0]!)).not.toContain("accountId");
  });

  it("IMP-15@main-flows FR 6: values are normalised to decimal text — spaces, comma, sign, no floats", () => {
    expect(normalizeAmount("1 200,00", hints)).toBe("1200.00");
    expect(normalizeAmount("(45,10)", hints)).toBe("-45.10");
    expect(normalizeAmount("−3,5", hints)).toBe("-3.5");
    expect(normalizeAmount("1,234.50", { dateOrder: "dmy", decimal: "." })).toBe("1234.50");
    expect(normalizeAmount("abc", hints)).toBeNull();
    expect(normalizeAmount("(0,00)", hints)).toBe("0.00");
    const slices = detectWide(wide, 0, hints)!;
    const entries = wideEntries(wide, slices[0]!, 0, hints);
    expect(entries).toEqual([
      { row: 1, date: "2026-03-01", amount: "-45.00" },
      { row: 3, date: "2026-03-03", amount: "1200.00" },
    ]);
  });

  it("IMP-15@main-flows FR 6: an ordinary statement, running balance or debit and credit columns are not wide", () => {
    const statement = [
      ["Дата", "Опис", "Сума", "Залишок"],
      ["01.03.2026", "Кава", "-45,00", "955,00"],
      ["02.03.2026", "Ринок", "-120,50", "834,50"],
    ];
    expect(detectSheetAccounts(statement).source).toBeNull();
    const debitCredit = [
      ["Дата", "Дебет", "Кредит"],
      ["01.03.2026", "45,00", ""],
      ["02.03.2026", "", "120,50"],
    ];
    expect(detectSheetAccounts(debitCredit).source).toBeNull();
  });

  it("IMP-15@main-flows FR 6: a column of text is not an account; the date order and decimal are read from the sample", () => {
    const rows = wide.map((r, i) => [...r, i === 0 ? "Нотатка" : "так"]);
    expect(detectWide(rows, 0, hints)!.map((s) => s.name)).toEqual(["Моно чорна", "Готівка", "Revolut EUR"]);
    expect(inferHints([["2026-03-01", "1,234.50"]], 0)).toEqual({ dateOrder: "ymd", decimal: "." });
    expect(inferHints(wide, 1)).toEqual({ dateOrder: "dmy", decimal: "," });
  });
});

describe("IMP-15@main-flows FR 8: sheets that are not accounts", () => {
  const body = [
    ["Дата", "Опис", "Сума"],
    ["01.03.2026", "Кава", "-45,00"],
  ];

  it("IMP-15@main-flows AC10: sheets of years with the same columns are one table, the summary sheet is skipped", () => {
    const plan = planSheets([
      { name: "2023", rows: body },
      { name: "2024", rows: body },
      { name: "2025", rows: body },
      { name: "Зведення", rows: [["Всього"], ["Рік", "Разом"]] },
    ]);
    expect(plan.tables).toEqual([{ sheets: ["2023", "2024", "2025"] }]);
    expect(plan.skipped).toEqual([{ sheet: "Зведення", reason: "no-transactions" }]);
  });

  it("IMP-15@main-flows AC2: two sheets with the same columns, named for accounts, are two tables", () => {
    const plan = planSheets([
      { name: "Моно чорна", rows: body },
      { name: "Revolut EUR", rows: body },
    ]);
    expect(plan.tables).toEqual([{ sheets: ["Моно чорна"] }, { sheets: ["Revolut EUR"] }]);
    expect(plan.skipped).toEqual([]);
  });

  it("IMP-15@main-flows FR 8: a sheet that is not a period does not stop the period sheets from joining", () => {
    const plan = planSheets([
      { name: "Моно", rows: body },
      { name: "2024", rows: body },
      { name: "2025", rows: body },
    ]);
    expect(plan.tables).toEqual([{ sheets: ["Моно"] }, { sheets: ["2024", "2025"] }]);
  });

  it("IMP-15@main-flows FR 8: names of periods", () => {
    for (const n of ["2024", "03.2024", "Q1 2024", "Березень", "March 2024"])
      expect(isPeriodName(n)).toBe(true);
    for (const n of ["Моно чорна", "Revolut 2024", "Готівка"]) expect(isPeriodName(n)).toBe(false);
  });
});
