// Security review of the bank's fee (ENG-03 FR 8). All data invented.
import { describe, expect, it } from "vitest";

import { input, lines, search, signed } from "./fixtures.test-helper.ts";
import type { SearchResult, TableAnswers } from "./search.ts";

const file = (header: string, ...rows: string[]) =>
  lines(`Date; Payee; ${header}`, ...rows.map((row, i) => `${20 + i}.03.2026; Shop ${i}; ${row}`));
const answer = (cells: string[][], more: Partial<TableAnswers> = {}) =>
  search(cells, {
    answers: {
      table: input(cells).table.firstRecord,
      roles: { amount: 2, balance: null },
      direction: [{ field: "table", value: "as-marked" }],
      ...more,
    },
  });
/** The rows neither asked about nor marked: their amount is given as sure. */
const sure = (result: SearchResult) => {
  const listed = result.open.flatMap((f) => (f.field === "row-amount" ? f.records : []));
  return result.reading!.operations.flatMap((o) =>
    o.amount && !o.marks.includes("fee-unchecked") && !listed.includes(o.record) ? [o.record] : [],
  );
};
/** The answer «not in the amount» where the fee is asked about, none where it is not. */
const apart = (cells: string[][]) =>
  answer(cells).open.some((f) => f.field === "fee") ? answer(cells, { feeIncluded: false }) : answer(cells);

describe("security: the bank's fee", () => {
  it("ENG-03@engine, FR 8: a fee given back beside fees taken is not taken off silently", () => {
    const cells = file("Amount; Fee", "-200,00; -3,50", "200,00; 3,50", "-20,00; -1,00", "-30,00;");
    expect(sure(apart(cells))).not.toContain(2);
  });

  it("ENG-03@engine, FR 8: a chain does not prove the fee given back in its unchecked first row", () => {
    const rows = ["-12,50; 1,50", "-3,00;", "500,00;", "-42,10; -1,50", "-0,99;", "-150,00;", "25,00;"];
    const more = ["-7,60;", "-33,00;", "-0,45;", "-180,00;", "70,00;"];
    let cents = 100_000;
    const cells = file(
      "Amount; Fee; Balance",
      ...[...rows, ...more].map((row) => {
        for (const cell of row.split(";")) cents += Number(cell.trim().replace(",", ""));
        return `${row}; ${(cents / 100).toFixed(2).replace(".", ",")}`;
      }),
    );
    const result = search(cells);
    // The truth is -11,00.
    expect(result.reading && sure(result).includes(1) ? signed(result)[0] : "-11.00").toBe("-11.00");
  });

  it("ENG-03@engine, FR 8: gross 100,00, a fee of 2,90 given back, net 102,90 is not read as 97,10", () => {
    const cells = file(
      "Gross; Fee; Net",
      "100,00; -2,90; 97,10",
      "100,00; 2,90; 102,90",
      "50,00; -1,00; 49,00",
    );
    expect(sure(apart(cells))).not.toContain(2);
  });

  it.each([
    ["a column of currencies", "Amount; Currency; Fee (USD)", "-200,00; EUR; 3,50", "-50,00; EUR; 1,00"],
    ["codes in the cells", "Amount; Currency; Fee", "-200,00; EUR; 3,50 USD", "-50,00; EUR; 1,00 USD"],
    [
      "the fee's own currency",
      "Amount; Currency; Fee; Fee currency",
      "-200,00; EUR; 3,50; USD",
      "-50,00; EUR; 1,00; USD",
    ],
    ["a sign", "Amount; Currency; Fee", "-200,00; EUR; $3,50", "-50,00; EUR; $1,00"],
    ["a sign beside the amount", "Amount; Fee", "-$200,00; 3,50 EUR", "-$50,00; 1,00 EUR"],
    ["two signs", "Amount; Fee", "-$200,00; £3,50", "-$50,00; £1,00"],
    ["a sign in a column", "Amount; Currency; Fee (EUR)", "-200,00; $; 3,50", "-50,00; $; 1,00"],
    ["a name in a column", "Amount; Currency; Fee (USD)", "-200,00; Euro; 3,50", "-50,00; Euro; 1,00"],
    ["small letters", "Amount; Currency; Fee (USD)", "-200,00; eur; 3,50", "-50,00; eur; 1,00"],
    ["the purchase", "Amount (EUR); Paid (USD); Fee (USD)", "-200,00; -220,00; 3,50", "-50,00; -55,00; 1,00"],
  ])("ENG-03@engine, FR 8: a fee in another currency is not taken off: %s", (_, header, ...rows) => {
    expect(sure(apart(file(header, ...rows)))).toEqual([]);
  });

  it.each([
    ["the same sign", "Amount; Fee", "-$200,00; $3,50", "-$50,00; $1,00"],
    ["a sign of the code", "Amount; Currency; Fee", "-200,00; USD; $3,50", "-50,00; USD; $1,00"],
    ["a name of the code", "Amount; Currency; Fee (EUR)", "-200,00; Euro; 3,50", "-50,00; Euro; 1,00"],
  ])(
    "ENG-03@engine, FR 8: a fee in the money of the amounts is still taken off: %s",
    (_, header, ...rows) => {
      expect(signed(apart(file(header, ...rows)))).toEqual(["-203.50", "-51.00"]);
    },
  );

  it("ENG-03@engine, FR 8: rows where no equality holds are marked also where they are the most", () => {
    const cells = file("Gross; Fee; Net", "100,00; 2,90; 95,00", "100,00; 2,90; 94,00", "50,00; 1,00; 49,00");
    expect(sure(apart(cells))).toEqual([3]);
  });

  it.each([
    ["Комісія, грн", "3,50", "1,00"],
    ["Сума комісії", "3,50", "1,00"],
    ["Transaction fee", "3,50", "1,00"],
    ["Bank charges", "3,50", "1,00"],
    ["Комісійні", "3,50", "1,00"],
    ["Frais bancaires", "3,50", "1,00"],
    ["Fee", "3,50 (1,75%)", "1,00 (2%)"],
  ])("ENG-03@engine, FR 8: a fee column that is not read is not passed over: %s %s", (header, one, two) => {
    const result = answer(file(`Amount; ${header}`, `-200,00; ${one}`, `-50,00; ${two}`, "-20,00;"));
    expect(sure(result)).toEqual([3]);
  });

  it("ENG-03@engine, FR 8: a fee beside a printed zero is not lost", () => {
    const cells = file("Amount; Fee", "-200,00;", "0,00; 5,00", "-20,00;", "0,00; 6,00");
    expect(sure(answer(cells))).toEqual([1, 3]);
  });

  // These pass already: each kills a mutant the tests of the PR let live.
  const LIST = [-1250, 9000, -4210, -99, -15000, 2500, -760, -3300, -45, -18000, 7000];
  const cents = (value: number) => (value / 100).toFixed(2).replace(".", ",");
  const chained = (debt: boolean, before: boolean) => {
    let balance = 1_000_000;
    const rows = LIST.map((amount, i) => {
      const fee = i % 4 === 2 ? 150 : 0;
      const old = balance;
      balance += (debt ? -1 : 1) * (amount - fee);
      return `${cents(amount)}; ${fee ? cents(fee) : ""}; ${cents(before ? old : balance)}`;
    });
    return file("Amount; Fee; Balance", ...rows);
  };
  const TRUE = LIST.map((amount, i) => ((amount - (i % 4 === 2 ? 150 : 0)) / 100).toFixed(2));

  it.each([
    ["a debt", true, false],
    ["a balance printed before its operation", false, true],
  ])("ENG-03@engine, FR 8: the chain takes the fee off under %s", (_, debt, before) => {
    const result = search(chained(debt, before), { balanceMeans: debt ? "debt" : "money" });
    expect(result.feeIncluded).toBe(false);
    expect(signed(result)).toEqual(TRUE);
  });

  it("ENG-03@engine, FR 8: opening and closing balances prove the direction with the fees counted", () => {
    const cells = [
      ...file("Amount; Fee", "-200,00; 3,50", "-50,00;", "70,00;"),
      ["", "Closing balance", "816,50", ""],
    ];
    cells.splice(1, 0, ["", "Opening balance", "1000,00", ""]);
    const table = input(cells).table.firstRecord;
    const result = search(cells, {
      answers: { table, roles: { amount: 2, balance: null }, feeIncluded: false },
    });
    expect(signed(result)).toEqual(["-203.50", "-50.00", "70.00"]);
  });

  it("ENG-03@engine, FR 8: a fee named in another currency than the amount is marked, not asked about", () => {
    const result = answer(file("Amount (EUR); Fee (USD)", "-200,00; 3,50", "-50,00; 1,00", "-20,00;"));
    expect(result.open.map((f) => f.field)).not.toContain("fee");
    expect(sure(result)).toEqual([3]);
  });
});
