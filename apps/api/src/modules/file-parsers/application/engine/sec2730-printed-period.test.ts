// ===== FILE: apps/api/src/modules/file-parsers/application/engine/sec2730-printed-period.test.ts =====
// ENG-04@engine FR 1, FR 5: the bounds of the period search and what it must not take. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { printedPeriod } from "../../domain/engine/index.ts";
import { readEngineFile } from "./read-engine-file.ts";

const RANGE = "01.04.2026 - 30.04.2026";
const find = (rows: readonly (readonly string[])[]) =>
  printedPeriod(
    rows,
    rows.map((_, record) => record),
  );

describe("ENG-04@engine FR 1: the bounds of the period search", () => {
  it("ENG-04@engine FR 1: a cell over the bound of characters names no period", () => {
    expect(find([[`Period ${RANGE}`]])).not.toBeNull();
    expect(find([[`Period${" ".repeat(200)}${RANGE}`]])).toBeNull();
  });

  it("ENG-04@engine FR 1: a cell over the bound of words names no period", () => {
    expect(find([[`Period ${"of ".repeat(45)}${RANGE}`]])).toBeNull();
  });

  it("ENG-04@engine FR 1: a cell past the bound of cells is not read", () => {
    expect(find([[...Array<string>(32).fill("x"), `Period ${RANGE}`]])).toBeNull();
  });

  it("ENG-04@engine FR 1: a search cut short names no period", () => {
    const flood = Array.from({ length: 180 }, () => Array<string>(32).fill("01.04.2026"));
    expect(find([[`Period ${RANGE}`], ...flood])).toBeNull();
  });
});

describe("ENG-04@engine FR 5: a range of something else gives no year", () => {
  it("ENG-04@engine FR 5: the year stays asked under a label in the line above", () => {
    const lines = [
      "Promo:",
      "01.04.2025 - 30.04.2025",
      "Opening balance;;;1000.00",
      "Date;Description;Amount;Balance",
      "02/04;Shop A;-10.00;990.00",
      "05/04;Shop B;-5.00;985.00",
      "09/04;Shop C;100.00;1085.00",
      "13/04;Shop D;-20.00;1065.00",
      "24/04;Shop E;-7.00;1058.00",
    ];
    const reading = readEngineFile(
      new TextEncoder().encode(lines.join("\n")),
      { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
      {},
      zlibUnzip,
    );
    expect(reading.open.map(({ field }) => field)).toContain("year");
  });
});
