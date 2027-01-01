// Security review of #2958: a printed balance nobody holds against the signs keeps the question. Every file is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers } from "./types.ts";

const HEADER = "Date;Description;Amount";
// Purchases are printed with a plus: 1000 - 10 - 5 + 30 - 20 = 995.
const ROWS = [
  "2026-06-13;Item a;10.00",
  "2026-06-14;Item b;5.00",
  "2026-06-15;Item c;-30.00",
  "2026-06-16;Item d;20.00",
];
/** Read with the sum column alone answered. */
const read = (lines: readonly string[]) => {
  const told: EngineAnswers = {
    tables: { [String(lines.indexOf(HEADER) + 1)]: { roles: { amount: 2, balance: null } } },
  };
  return readEngineFile(
    new TextEncoder().encode(lines.join("\n")),
    { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
    told,
    zlibUnzip,
  );
};
const bySign = (lines: readonly string[]) => read(lines).tables.some((table) => table.bySign);

describe("ENG-05@engine FR 7: a printed balance not proven with the signs", () => {
  it.each([
    [
      "under a name column",
      ["Account;Opening balance;Closing balance", "Main;1000.00;995.00", HEADER, ...ROWS],
    ],
    [
      "in Ukrainian",
      ["Рахунок;Залишок на початок;Залишок на кінець", "Main;1000.00;995.00", HEADER, ...ROWS],
    ],
    [
      "with a line of currencies between the names and the figures",
      ["Account;Opening balance;Closing balance", "No;EUR;EUR", "Main;1000.00;995.00", HEADER, ...ROWS],
    ],
    ["named «from» and «to»", ["Account;Balance from;Balance to", "Main;1000.00;995.00", HEADER, ...ROWS]],
    ["a plain balance", ["Balance: 995.00", HEADER, ...ROWS]],
    ["an available balance", ["Available balance;995.00", HEADER, ...ROWS]],
    ["a plain balance under its name", ["Рахунок;Залишок", "Main;995.00", HEADER, ...ROWS]],
    ["both in one cell", ["Opening balance: 1000.00 Closing balance: 995.00", HEADER, ...ROWS]],
    [
      "with the account in the label",
      ["Main opening balance;1000.00", "Main closing balance;995.00", HEADER, ...ROWS],
    ],
    [
      "in dated rows of the table",
      [
        HEADER,
        "2026-06-12;Balance brought forward;1000.00",
        ...ROWS,
        "2026-06-17;Balance carried forward;995.00",
      ],
    ],
    ["in a table below", [HEADER, ...ROWS, "", "Opening balance;Closing balance", "1000.00;995.00"]],
    ["in a name the engine does not know", ["Money at the end;995.00", HEADER, ...ROWS]],
    ["under short names", ["Opening;Closing", "1000.00;995.00", HEADER, ...ROWS]],
    ["as a sum", ["Сума залишку;995.00", HEADER, ...ROWS]],
    ["with the figure above the name", ["995.00", "Closing balance", HEADER, ...ROWS]],
    ["in the fourth record", ["Closing balance", "Main", "EUR", "995.00", HEADER, ...ROWS]],
    [
      "far under its name",
      ["Closing balance", "Main", "EUR", "Branch", "Office", "City", "995.00", HEADER, ...ROWS],
    ],
    ["below the table", [HEADER, ...ROWS, "Money at the end;995.00"]],
    ["as two totals in one cell", ["Total debits: 30.00 Total credits: 35.00", HEADER, ...ROWS]],
  ])("%s: the signs do not close the direction", (_, lines) => {
    expect(bySign(lines)).toBe(false);
  });

  it("lines without money do not ask", () => {
    const lines = ["Account;Main", "Period;2026-06-01 - 2026-06-30", HEADER, ...ROWS];
    expect(bySign(lines)).toBe(true);
  });

  it("a text on balances without a figure does not ask", () => {
    expect(bySign(["Balance enquiries: see the site", HEADER, ...ROWS])).toBe(true);
  });
});
