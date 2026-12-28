// Every file text here is invented.
import { describe, expect, it } from "vitest";

import { printedPeriod } from "./period.ts";

const find = (...rows: (string | string[])[]) => {
  const cells = rows.map((row) => (typeof row === "string" ? [row] : row));
  return printedPeriod(
    cells,
    cells.map((_, i) => i),
  );
};
const APRIL = ["01.04.2026", "30.04.2026"];

describe("ENG-04@engine FR 1, FR 5: the printed period, shapes", () => {
  it.each([
    ["a bare range", "01.04.2026-30.04.2026"],
    ["an en dash", "01.04.2026 – 30.04.2026"],
    ["an em dash", "01.04.2026—30.04.2026"],
    ["a tilde", "01.04.2026 ~ 30.04.2026"],
    ["with a label", "Statement period: 01.04.2026 - 30.04.2026"],
    ["Ukrainian", "Виписка за період з 01.04.2026 по 30.04.2026"],
    ["Ukrainian «до»", "з 01.04.2026 до 30.04.2026"],
    ["English «to»", "From 01.04.2026 to 30.04.2026"],
    ["German", "Zeitraum: 01.04.2026 bis 30.04.2026"],
    ["French", "Période du 01.04.2026 au 30.04.2026"],
    ["Spanish", "Periodo del 01.04.2026 al 30.04.2026"],
    ["Portuguese", "Período de 01.04.2026 a 30.04.2026"],
    ["Dutch", "Periode: 01.04.2026 t/m 30.04.2026"],
    ["Polish", "Wyciąg za okres od 01.04.2026 do 30.04.2026"],
    ["start and end in one text", "Start date: 01.04.2026 End date: 30.04.2026"],
  ])("%s", (_, line) => {
    expect(find(line)).toEqual(APRIL);
  });

  it.each([
    ["ISO dates with a dash", "2026-04-01-2026-04-30", ["2026-04-01", "2026-04-30"]],
    ["compact digits", "20260401 - 20260430", ["20260401", "20260430"]],
    ["month names", "1 April 2026 – 30 April 2026", ["1 April 2026", "30 April 2026"]],
    ["month names and no space", "1 April-30 April 2026", ["1 April", "30 April 2026"]],
    ["month first", "April 1, 2026 to April 30, 2026", ["April 1, 2026", "April 30, 2026"]],
    [
      "Ukrainian month names",
      "з 1 квітня 2026 р. по 30 квітня 2026 р.",
      ["1 квітня 2026 р.", "30 квітня 2026 р."],
    ],
    ["ends without a year", "01.04 - 30.04", ["01.04", "30.04"]],
    ["times", "01.04.2026 00:00 - 30.04.2026 23:59", ["01.04.2026 00:00", "30.04.2026 23:59"]],
  ])("%s", (_, line, ends) => {
    expect(find(line)).toEqual(ends);
  });

  it.each([
    ["a label and the range beside it", [["Period", "01.04.2026 - 30.04.2026"]]],
    ["label, date, label, date", [["From", "01.04.2026", "To", "30.04.2026"]]],
    ["a label and two dates", [["Період:", "01.04.2026", "30.04.2026"]]],
    ["a label that starts with «#»", [["#Za okres:", "01.04.2026", "30.04.2026"]]],
    ["next to an account number", [["UA00 1234 5678 9000", "01.04.2026 - 30.04.2026"]]],
    ["a named period after an unrelated cell", [["Jane Invented", "Period: 01.04.2026 - 30.04.2026"]]],
    [
      "two rows",
      [
        ["Start date", "01.04.2026"],
        ["End date", "30.04.2026"],
      ],
    ],
    ["two rows of one cell", ["З: 01.04.2026", "По: 30.04.2026"]],
    ["twice the same", ["01.04.2026 – 30.04.2026", "Period: 01.04.2026-30.04.2026"]],
    ["beside a range without years", ["01.04.2026 - 30.04.2026", "1.1 - 2.2"]],
  ])("%s", (_, rows) => {
    expect(find(...rows)).toEqual(APRIL);
  });
});

describe("ENG-04@engine FR 1: what is no period", () => {
  it.each([
    ["a creation date", ["Created: 01.05.2026"]],
    ["a print date", ["Дата формування: 01.05.2026"]],
    ["a single «as of» date", ["Balance as of 30.04.2026"]],
    ["one date alone", ["30.04.2026"]],
    ["a filter line", ["Filter: from 01.04.2026 to 30.04.2026"]],
    ["a filter label in its own cell", [["Filter", "01.04.2026 - 30.04.2026"]]],
    ["a filter before from and to", [["Filter", "From", "01.04.2026", "To", "30.04.2026"]]],
    ["an interest range", ["Interest period: 01.04.2026 - 30.04.2026"]],
    ["a promotion beside its range", [["Promo offer 5%", "01.04.2026 - 30.04.2026"]]],
    ["a label in the line above", ["Interest period:", "01.04.2026 - 30.04.2026"]],
    [
      "a column head above the range",
      [
        ["Interest period", "Rate"],
        ["01.04.2026 - 15.04.2026", "5%"],
      ],
    ],
    ["two ranges under one label", ["Promo:", "01.03.2025 - 31.03.2025", "01.04.2025 - 30.04.2025"]],
    [
      "two ranges under a column head",
      [
        ["Interest period", "Rate"],
        ["01.03.2025 - 31.03.2025", "5%"],
        ["01.04.2025 - 30.04.2025", "6%"],
      ],
    ],
    [
      "balances with dates in the label",
      [
        ["Opening balance 01.04.2026", "100.00"],
        ["Closing balance 30.04.2026", "90.00"],
      ],
    ],
    ["two dates with nothing between", [["01.04.2026", "30.04.2026"]]],
    ["a start row alone", [["Start date", "01.04.2026"]]],
    [
      "two starts",
      [
        ["From", "01.04.2026"],
        ["From", "30.04.2026"],
      ],
    ],
    ["rows that are not adjacent", [["From", "01.04.2026"], "Note", ["To", "30.04.2026"]]],
    ["two different periods", ["01.04.2026 - 30.04.2026", "01.05.2026 - 31.05.2026"]],
  ])("%s", (_, rows) => {
    expect(find(...rows)).toBeNull();
  });

  // Рішення ведучого (2026-12-28): a billing month may differ from the calendar month.
  it.each(["April 2026", "Statement for April 2026", "за квітень 2026", "04.2026 - 05.2026"])(
    "a month and a year only: «%s»",
    (line) => {
      expect(find(line)).toBeNull();
    },
  );
});

describe("ENG-04@engine FR 1: hostile text stays cheap", () => {
  it("a large file of long, date-like cells", () => {
    const cells = [
      `${"1.".repeat(100)}`,
      `${"1 ".repeat(20)}`,
      `from ${"01.04.2026-".repeat(3)}`,
      "-".repeat(30_000),
      "from ".repeat(39),
      `${" ".repeat(199)}x`,
    ];
    const rows = Array.from({ length: 20_000 }, () => Array.from({ length: 64 }, (_, i) => cells[i % 6]!));
    const started = performance.now();
    expect(
      printedPeriod(
        rows,
        rows.map((_, i) => i),
      ),
    ).toBeNull();
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
