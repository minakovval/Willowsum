// The guards of the lines above the column names that leave the review (ENG-07 FR 2, FR 4, FR 7, FR 9), each with a case
// that fails when the guard is removed. Every file is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { book, num, row, text } from "../../domain/engine/excel/testing.ts";
import { confirmedLines, onlyInforms } from "../../domain/engine/index.ts";
import type { GroupStatus } from "../../domain/engine/index.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineInput } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "a", currency: "UAH", holds: "money" },
};
const AMOUNTS = ["-10.00", "-5.00", "100.00", "-20.00", "-7.50", "-3.00", "40.00", "-8.00"];
const ENDS = ["Opening balance: 1000.00 UAH", "Closing balance: 1086.50 UAH"];
const statement = (line: string, ends: readonly string[] = ENDS) => {
  const rows = AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop ${i};${amount}`);
  const lines = [...ends, line, "Date;Description;Amount", ...rows];
  return readEngineFile(new TextEncoder().encode(lines.join("\n")), input, {}, zlibUnzip);
};
const reference = { origin: "printed", record: 0, column: 1 };
const group = (status: string, check: object) =>
  ({
    status,
    checks: [{ kind: "closing-balance", state: "passed", reference, ...check }],
  }) as unknown as GroupStatus;
const LINE = [["Closing balance", "1086.50"]];

describe("lines that leave the review", () => {
  it.each([
    ["a row that begins with its date", "14.05.2026 Заборгованість на;-50.00"],
    ["the same in English", "2026-05-14 Available funds on;-50.00"],
    ["a number in the shape of a date that is no day", "Available funds on 10.50.500: 1.00"],
    ["a sum the bank's program did not show", "Credit limit;50.00;#####"],
    ["a hidden sum", "Credit limit;50.00;***"],
  ])("ENG-07@engine FR 9: %s stays for the review", (_, line) => {
    const reading = statement(line);
    expect(reading.unplaced).toContain(ENDS.length);
    expect(reading.review).toBe(true);
  });

  it("ENG-07@engine FR 9: a sum not shown beside a confirmed balance stays for the review", () => {
    const reading = statement("Closing balance;1086.50;#####", [ENDS[0]!]);
    expect(reading.status.status).toBe("verified");
    expect(reading.unplaced).toContain(1);
    expect(reading.review).toBe(true);
  });

  it.each([
    ["an unknown word without a date", ["Credit limit fee", "50.00"]],
    ["a number in the label", ["Credit limit 70.00 and", "50.00"]],
    ["two dates", ["Credit limit on 01.05.2026 02.05.2026", "50.00"]],
  ])("ENG-07@engine FR 4: %s is no line that only informs", (_, line) => {
    expect(onlyInforms(line)).toBe(false);
  });

  it("ENG-07@engine FR 4: a limit with a currency sign in its own cell only informs", () => {
    expect(onlyInforms(["Credit limit (as of 01.05.2026)", "50.00", "₴"])).toBe(true);
  });

  it("ENG-07@engine FR 2: only a passed check of a verified group confirms the very number of the line", () => {
    const confirmed = (status: string, check: object = {}, cells = LINE) =>
      confirmedLines(cells, [0], group(status, check)).size;
    expect(confirmed("verified")).toBe(1);
    expect(confirmed("unverified")).toBe(0);
    expect(confirmed("verified", { state: "failed" })).toBe(0);
    expect(confirmed("verified", { kind: "opening-balance" })).toBe(0);
    expect(confirmed("verified", { reference: { ...reference, record: 1 } })).toBe(0);
    expect(confirmed("verified", { reference: { ...reference, column: 2 } })).toBe(0);
    expect(confirmed("verified", { reference: { ...reference, origin: "previous-statement" } })).toBe(0);
  });

  it("ENG-02@engine FR 7: a limit on a skipped summary sheet before the operations is told", () => {
    const sheet = (name: string, lines: readonly (readonly string[])[]) => ({
      name,
      rows: lines
        .map((cells, r) =>
          row(
            r + 1,
            cells
              .map((value, c) => {
                const at = `${"ABCD"[c]}${r + 1}`;
                return /^-?\d+(\.\d+)?$/.test(value) ? num(at, value) : text(at, value);
              })
              .join(""),
          ),
        )
        .join(""),
    });
    const summary = sheet("Summary", [
      ["Total income", "140.00"],
      ["Total expenses", "-53.00"],
      ["Available balance", "5000"],
      ["Opening balance", "1000"],
      ["Closing balance", "1087"],
    ]);
    const operations = sheet("Operations", [
      ["Date", "Description", "Amount", "Balance"],
      ...["-10", "-5", "100", "-20", "-7", "-3", "40", "-8"].map((amount, i) => [
        `${13 + i}.05.2026`,
        `Shop ${i}`,
        amount,
        String([990, 985, 1085, 1065, 1058, 1055, 1095, 1087][i]),
      ]),
    ]);
    const reading = readEngineFile(book({ sheets: [summary, operations] }), input, {}, zlibUnzip);
    expect(reading.skippedSheets.map(({ name }) => name)).toEqual(["Summary"]);
    expect(reading.unplaced).toContain(2);
  });
});
