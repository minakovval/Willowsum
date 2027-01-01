// Security review of #2958: each guard of a direction taken from the two signs, alone. Every file is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { findTables, searchTable } from "../../domain/engine/index.ts";
import { balanceTarget } from "./entered.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineTableAnswers } from "./types.ts";

const ROWS = ["Item a;-10.00", "Item b;-5.00", "Item c;30.00", "Item d;-20.00"];
const read = (header: string, rows: readonly string[], own: EngineTableAnswers = {}) =>
  readEngineFile(
    new TextEncoder().encode([header, ...rows.map((row, i) => `2026-06-${13 + i};${row}`)].join("\n")),
    { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
    { tables: { "1": { roles: { amount: 2, balance: null }, ...own } } },
    zlibUnzip,
  );
const bySign = (reading: ReturnType<typeof read>) => reading.tables.some((table) => table.bySign);

describe("ENG-05@engine FR 7: what keeps the question of the sign", () => {
  it("the base file is closed by its signs", () => {
    expect(bySign(read("Date;Description;Amount", ROWS))).toBe(true);
  });

  it("the person says the balance is a debt", () => {
    const rows = ROWS.map((row, i) => `${row};${["10.00", "15.00", "-15.00", "5.00"][i]}`);
    expect(bySign(read("Date;Description;Amount;Balance", rows, { moneyOrDebt: "debt" }))).toBe(false);
  });

  it("the header names a quantity", () => {
    expect(bySign(read("Date;Description;Quantity", ROWS))).toBe(false);
  });

  it("two columns of sums", () => {
    const rows = ["Item a;-10.00;", "Item b;;-5.00", "Item c;30.00;", "Item d;;20.00"];
    const roles = { amount: { out: 2, in: 3 }, balance: null };
    const reading = read("Date;Description;Debit;Credit", rows, { roles });
    expect(reading.rejected).toEqual([]);
    expect(bySign(reading)).toBe(false);
  });

  it("a sum that is not read", () => {
    expect(bySign(read("Date;Description;Amount", [...ROWS, "Item e;1?0.00"]))).toBe(false);
  });

  it("a neutral word beside a sum", () => {
    expect(bySign(read("Date;Description;Amount", [...ROWS, "Item e;10.00 reversal"]))).toBe(false);
  });

  it("ENG-03@engine FR 5: a sum of zero takes no typed balance", () => {
    const account = { id: "a", holds: "money" as const, currencies: ["EUR"] };
    expect(balanceTarget(read("Date;Description;Amount", ROWS), account)).not.toBeNull();
    const even = read("Date;Description;Amount", ["Item a;-10.00", "Item b;-5.00", "Item c;15.00"]);
    expect(bySign(even)).toBe(true);
    expect(balanceTarget(even, account)).toBeNull();
  });

  it("the one account of the file is another one than the person chose", () => {
    const lines = [
      "Date;Description;Amount;Account",
      ...ROWS.map((row, i) => `2026-06-${13 + i};${row};UA111`),
    ];
    const of = (owners: Record<string, string>) =>
      readEngineFile(
        new TextEncoder().encode(lines.join("\n")),
        { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
        { accounts: { owners }, tables: { "1": { roles: { amount: 2, balance: null } } } },
        zlibUnzip,
      );
    const block = String(of({}).blocks[0]?.id);
    expect(bySign(of({ [block]: "b" }))).toBe(false);
  });

  it.each([
    [[], "as-marked"],
    [[2], null],
  ])("ENG-13@engine FR 7: a number format that cannot be told, columns %j", (unknown, value) => {
    const cells = [
      ["Date", "Description", "Amount"],
      ...ROWS.map((row, i) => [`2026-06-${13 + i}`, ...row.split(";")]),
    ];
    const table = findTables(cells)[0]!;
    const { direction } = searchTable({
      cells,
      table,
      uploadedOn: "2026-07-01",
      balanceMeans: "money",
      signCloses: true,
      formats: { word: () => null, marked: new Set(), unknown: new Set(unknown), formatTexts: () => [] },
      answers: { table: table.firstRecord, roles: { amount: 2, balance: null } },
    });
    expect(direction!.rule!.value).toBe(value);
  });
});
