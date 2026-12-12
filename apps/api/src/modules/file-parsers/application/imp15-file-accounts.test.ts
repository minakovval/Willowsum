import { describe, expect, it } from "vitest";
import { accountDisplayName, readFileAccounts } from "../domain/index.ts";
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

  it("IMP-15@main-flows FR 3: a row with no account cell is counted, not given to an account", () => {
    expect(parse(TWO).checks.accounts?.unassigned).toBe(1);
  });

  it("IMP-15@main-flows FR 2: a file with one account has no summary and no tags (it goes as before)", () => {
    const one = TWO.filter((l) => !l.includes("Готівка") && !l.includes("готівка"));
    const out = parse(one);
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
    expect(out.events.events.every((e) => e.account === undefined)).toBe(true);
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
