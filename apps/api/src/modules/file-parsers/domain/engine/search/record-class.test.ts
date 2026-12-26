// A record that may be the opening balance printed as an amount (#2577): it stays an operation and the person is asked.
// Synthetic rows only.
import { describe, expect, it } from "vitest";

import { lines, search, signed } from "./fixtures.test-helper.ts";
import { SearchError, type RecordClassAnswer, type SearchResult, type TableAnswers } from "./search.ts";

const HEADER = "Date; Text; Amount; Balance";
const REST = [
  "14.03.2026; Cafe; -10; 90",
  "15.03.2026; Book; -5; 85",
  "16.03.2026; Refund; 20; 105",
  "17.03.2026; Taxi; -7; 98",
  "18.03.2026; Bakery; -3; 95",
  "19.03.2026; Gift; 30; 125",
  "20.03.2026; Metro; -2; 123",
];
const file = (first: string) => lines(HEADER, first, ...REST);

const asked = (result: SearchResult) => result.open.filter((open) => open.field === "record-class");
const question = (record: number, ...variants: string[]) => ({ field: "record-class", record, variants });
const answered = (cells: string[][], ...recordClasses: RecordClassAnswer[]) =>
  search(cells, { answers: { table: 1, recordClasses } });
const marksOf = (result: SearchResult, record: number) =>
  result.reading!.ledger.records.find((own) => own.index === record)!.marks;
const records = (result: SearchResult) => result.reading!.operations.map((operation) => operation.record);

describe("a record that may be the opening balance", () => {
  it("ENG-02@engine FR 6: a balance word alone is a balance and nothing is asked", () => {
    const result = search(file("13.03.2026; Opening balance; ; 100"));
    expect(asked(result)).toEqual([]);
    expect(records(result)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it("ENG-02@engine FR 4: a text without an amount stays unrecognised and visible", () => {
    const result = search(file("13.03.2026; Zzz yyy; ; 100"));
    expect(result.report.find((row) => row.record === 1)).toMatchObject({ class: "unrecognised" });
  });

  it("ENG-07@engine FR 4: a balance word with a date, the amount its own balance: asked, balance first", () => {
    const result = search(file("13.03.2026; Opening balance 01.03; 100; 100"));
    expect(asked(result)).toEqual([question(1, "balance", "operation")]);
    expect(records(result)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(marksOf(result, 1)).toContain("possible-balance");
    expect(result.amount).toBe(2);
  });

  it("ENG-08@engine FR 8: unknown words, the amount its own balance: asked, operation first", () => {
    const result = search(file("13.03.2026; Zzz yyy; 100; 100"));
    expect(asked(result)).toEqual([question(1, "operation", "balance")]);
    expect(marksOf(result, 1)).toContain("possible-balance");
  });

  it("ENG-02@engine FR 6: a balance word inside a longer name does not put the balance first", () => {
    const result = search(file("13.03.2026; Balance Fitness; 100; 100"));
    expect(asked(result)).toEqual([question(1, "operation", "balance")]);
  });

  it("ENG-08@engine FR 8: a true first deposit keeps the date, amounts and direction of the other rows", () => {
    const result = search(file("13.03.2026; Salary; 100; 100"));
    expect(result.open.map((open) => open.field)).toEqual(["record-class"]);
    expect(signed(result)).toEqual([
      "100.00",
      "-10.00",
      "-5.00",
      "20.00",
      "-7.00",
      "-3.00",
      "30.00",
      "-2.00",
    ]);
    expect(result.reading!.chronological).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("ENG-02@engine FR 11: newest first, the last row of the file is the one asked", () => {
    const [head, ...body] = file("13.03.2026; Zzz yyy; 100; 100");
    const result = search([head!, ...body.reverse()]);
    expect(asked(result)).toEqual([question(8, "operation", "balance")]);
  });

  it("ENG-07@engine FR 4: without an order of dates both ends are looked at", () => {
    const day = (row: string) => row.replace(/^\d\d\.\d\d/, "01.03");
    const cells = lines(HEADER, ...["13.03.2026; Cafe; -10; 90", "13.03.2026; Zzz; 45; 45"].map(day));
    expect(asked(search(cells)).map((open) => open.record)).toContain(2);
  });

  it("ENG-08@engine FR 8: an operation in the middle that equals its balance is not asked", () => {
    const result = search(
      lines(HEADER, ...["13.03.2026; A; -10; 50", "14.03.2026; B; 50; 100", "15.03.2026; C; -5; 95"]),
    );
    expect(asked(result)).toEqual([]);
  });

  it("ENG-07@engine FR 4: a balance of nothing printed before it proves the first operation", () => {
    const result = search(
      lines(HEADER, "13.03.2026; Opening balance; ; 0", "13.03.2026; Salary; 100; 100", ...REST),
    );
    expect(asked(result)).toEqual([]);
  });

  it("ENG-02@engine FR 6: a debit and a credit column, the opening in the credit one", () => {
    const cells = lines(
      "Date; Text; Debit; Credit; Balance",
      "13.03.2026; Zzz yyy; ; 100; 100",
      "14.03.2026; Cafe; 10; ; 90",
      "15.03.2026; Book; 5; ; 85",
      "16.03.2026; Refund; ; 20; 105",
      "17.03.2026; Taxi; 7; ; 98",
      "18.03.2026; Bakery; 3; ; 95",
      "19.03.2026; Gift; ; 30; 125",
      "20.03.2026; Metro; 2; ; 123",
    );
    expect(asked(search(cells))).toEqual([question(1, "operation", "balance")]);
    const after = answered(cells, { record: 1, value: "balance" });
    expect(asked(after)).toEqual([]);
    expect(records(after)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  const roles: TableAnswers = { table: 1, roles: { amount: 2, balance: null } };
  const plain = (first: string) =>
    lines("Date; Text; Amount", first, "14.03.2026; Cafe; -10", "15.03.2026; Book; -5");

  it("ENG-02@engine FR 6: without a balance column a balance word with a date is asked", () => {
    for (const text of [
      "Opening balance 01.03",
      "Balance brought forward 1 March 2026",
      "Solde initial EUR",
      "Opening balance as of 01.03.2026",
      "Вхідний залишок станом на 01.03.2026",
      "Залишок на початок 01.03.2026 р.",
      "Solde initial au 01/03/2026",
      "Saldo anterior a 01/03",
    ]) {
      const result = search(plain(`13.03.2026; ${text}; 100`), { answers: roles });
      expect(asked(result)).toEqual([question(1, "balance", "operation")]);
    }
  });

  it("ENG-02@engine FR 6: without a balance column a longer name or unknown words ask nothing", () => {
    for (const text of ["Balance Fitness", "Opening balance Fitness club", "Zzz yyy 01.03"]) {
      const result = search(plain(`13.03.2026; ${text}; 100`), { answers: roles });
      expect(records(result)).toEqual([1, 2, 3]);
      expect(asked(result)).toEqual([]);
    }
  });

  it("ENG-08@engine FR 8: without a balance column the answer «balance» is no operation either", () => {
    const cells = plain("13.03.2026; Opening balance 13.03; 100");
    const after = search(cells, { answers: { ...roles, recordClasses: [{ record: 1, value: "balance" }] } });
    expect(asked(after)).toEqual([]);
    expect(records(after)).toEqual([2, 3]);
    expect(after.reading!.ledger.balances.map((own) => own.record)).toEqual([1]);
  });

  it("ENG-08@engine FR 8: the answer «balance» reads the file again without that operation", () => {
    const result = answered(file("13.03.2026; Zzz yyy; 100; 100"), { record: 1, value: "balance" });
    expect(result.open).toEqual([]);
    expect(records(result)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(result.reading!.ledger.balances.map((own) => own.record)).toEqual([1]);
    expect(result.report).toContainEqual(expect.objectContaining({ record: 1, class: "balance" }));
  });

  it("ENG-08@engine FR 8: the answer «operation» closes the question and its mark", () => {
    const result = answered(file("13.03.2026; Opening balance 01.03; 100; 100"), {
      record: 1,
      value: "operation",
    });
    expect(result.open).toEqual([]);
    expect(records(result)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(marksOf(result, 1)).not.toContain("possible-balance");
  });

  it("ENG-08@engine FR 8: an answer about a record that is not asked is refused", () => {
    const cells = file("13.03.2026; Zzz yyy; 100; 100");
    const refuse = (...recordClasses: RecordClassAnswer[]) =>
      expect(() => answered(cells, ...recordClasses)).toThrow(SearchError);
    refuse({ record: 2, value: "balance" });
    refuse({ record: 1, value: "total" });
    refuse({ record: 9, value: "operation" });
    refuse({ record: 1, value: "balance" }, { record: 1, value: "operation" });
  });

  const totals = lines(
    "Date; Text; Amount",
    "13.03.2026; Cafe; -10",
    "14.03.2026; Book; -5",
    "15.03.2026; Total; -15",
    "16.03.2026; Taxi; -7",
  );

  it("ENG-02@engine FR 6: a total or an operation is asked by the same field and answered both ways", () => {
    const before = search(totals, { answers: roles });
    expect(asked(before)).toEqual([question(3, "total", "operation")]);
    for (const [value, left] of [
      ["total", [1, 2, 4]],
      ["operation", [1, 2, 3, 4]],
    ] as const) {
      const after = search(totals, { answers: { ...roles, recordClasses: [{ record: 3, value }] } });
      expect(asked(after)).toEqual([]);
      expect(records(after)).toEqual(left);
    }
  });

  it("ENG-02@engine FR 6: «New balance» takes the same answer", () => {
    const cells = lines("Date; Text; Amount", "13.03.2026; Cafe; -10", "14.03.2026; New balance; -5");
    expect(asked(search(cells, { answers: roles }))).toEqual([question(2, "balance", "operation")]);
    const after = search(cells, {
      answers: { ...roles, recordClasses: [{ record: 2, value: "operation" }] },
    });
    expect(asked(after)).toEqual([]);
    expect(records(after)).toEqual([1, 2]);
  });
});
