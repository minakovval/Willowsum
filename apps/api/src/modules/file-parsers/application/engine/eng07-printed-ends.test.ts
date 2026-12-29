import { describe, expect, it } from "vitest";
import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineInput } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "a", currency: "EUR", holds: "money" },
};
const AMOUNTS = ["-10.00", "-5.00", "100.00", "-20.00", "-7.50", "-3.00", "40.00", "-8.00"];
const ROWS = AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop ${i};${amount}`);
const HEADER = "Date;Description;Amount";
const OPENING = "Opening balance;;1000.00";
const CLOSING = "Closing balance;;1086.50";

const read = (lines: readonly string[]) =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), input, {}, zlibUnzip);
const amountsOf = (reading: ReturnType<typeof read>) =>
  reading.tables.flatMap((table) => table.operations.map((operation) => operation.amount));
const asksAmount = (reading: ReturnType<typeof read>) => {
  expect(reading.status.status).toBe("unverified");
  expect(reading.open.map((field) => field.field)).toContain("amount");
};

describe("printed ends of a file without a balance column", () => {
  it.each([
    ["above the table", [OPENING, CLOSING, HEADER, ...ROWS]],
    ["below the table", [HEADER, ...ROWS, "", OPENING, CLOSING]],
    ["as rows inside the table", [HEADER, ";Opening balance;1000.00", ...ROWS, ";Closing balance;1086.50"]],
    [
      "as dated rows inside the table",
      [HEADER, "13.05.2026;Opening balance;1000.00", ...ROWS, "20.05.2026;Closing balance;1086.50"],
    ],
    ["in Ukrainian", ["Вхідний залишок;1000.00", "Вихідний залишок;1086.50", "Дата;Опис;Сума", ...ROWS]],
  ])("ENG-07@engine FR 2: opening and closing %s prove the amounts, and are no operations", (_, lines) => {
    const reading = read(lines);
    expect(reading.status.status).toBe("verified");
    expect(amountsOf(reading)).toEqual(["-10", "-5", "100", "-20", "-7.5", "-3", "40", "-8"]);
    expect(reading.open).toEqual([]);
  });

  it("ENG-07@engine FR 4: a closing balance the operations do not reach is told with the difference", () => {
    const reading = read([HEADER, ";Opening balance;1000.00", ...ROWS, ";Closing balance;1087.50"]);
    expect(reading.status.status).toBe("mismatch");
    expect(reading.status.groups[0]).toMatchObject({
      reason: "check-failed",
      difference: { kind: "closing-balance", value: "1" },
    });
  });

  it("ENG-07@engine FR 2: a dated «Opening balance adjustment» stays an operation", () => {
    const rows = [...ROWS.slice(0, 4), "20.05.2026;Opening balance adjustment;5.00"];
    const reading = read([HEADER, ...rows, OPENING, "Closing balance;;1070.00"]);
    expect(amountsOf(reading)).toEqual(["-10", "-5", "100", "-20", "5"]);
    expect(reading.status.status).toBe("verified");
  });

  it.each([
    ["only an opening line", [OPENING, HEADER, ...ROWS]],
    ["only a closing line", [HEADER, ...ROWS, CLOSING]],
    [
      "ends of two balances",
      [OPENING, CLOSING, "Opening balance;;500.00", "Closing balance;;586.50", HEADER, ...ROWS],
    ],
    [
      "ends in two currencies",
      ["Opening balance;;1000.00;USD", "Closing balance;;1086.50;EUR", HEADER, ...ROWS],
    ],
    [
      "rows in two currencies",
      [
        `${HEADER};Currency`,
        ...ROWS.map((row, i) => `${row};${i < 4 ? "EUR" : "USD"}`),
        "Opening balance;;1000.00;EUR",
        "Closing balance;;1086.50;EUR",
      ],
    ],
    ["two figure columns", [OPENING, CLOSING, `${HEADER};Total`, ...ROWS.map((row) => `${row};1.00`)]],
    [
      "a change of zero, which fits both signs",
      [OPENING, "Closing balance;;1000.00", HEADER, "13.05.2026;A;10.00", "14.05.2026;B;-10.00"],
    ],
  ])("ENG-07@engine FR 5: %s prove nothing, and the amount is asked", (_, lines) => {
    asksAmount(read(lines));
  });
});

describe("balance lines under the operations, outside the description column", () => {
  it.each([
    ["right below", []],
    ["after an empty line", [""]],
  ])("ENG-02@engine FR 6: «Anfangssaldo» and «Endsaldo» %s are printed balances", (_, gap) => {
    const ends = ["Anfangssaldo;;1000.00", "Endsaldo;;1086.50"];
    const reading = read([HEADER, ...ROWS, ...gap, ...ends]);
    expect(amountsOf(reading)).toEqual(["-10", "-5", "100", "-20", "-7.5", "-3", "40", "-8"]);
    expect(reading.status.status).toBe("verified");
    expect(reading.open).toEqual([]);
    // ENG-08@engine AC 13: a row in no operation is shown with its words.
    expect(reading.report.filter((line) => line.class === "balance").map((line) => line.text)).toEqual([
      expect.stringContaining("Anfangssaldo"),
      expect.stringContaining("Endsaldo"),
    ]);
  });
});

describe("printed ends and a short currency form", () => {
  it("ENG-07@engine FR 5: rows in «Ft» and «€» prove nothing", () => {
    const rows = ROWS.map((row, i) => `${row}${i % 2 ? " Ft" : " €"}`);
    asksAmount(read([HEADER, ...rows, OPENING, CLOSING]));
  });
});
