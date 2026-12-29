// ENG-08@engine FR 11: the words of a whole row — a table's line that is no operation, a record outside every
// table — are masked before the reading is kept, not only in the answer. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineReading } from "./types.ts";

/** Invented numbers, put together here so that no file holds one whole. */
const CARD = ["4000", "1234", "5678", "9010"].join(" ");
const IBAN = ["UA21", "3223", "1300", "0002", "6007", "2335", "6600", "1"].join("");

/** The reading with every field that holds the file answered by the first variant offered. */
function read(lines: readonly string[]): EngineReading {
  const bytes = new TextEncoder().encode(lines.join("\n"));
  let answers: EngineAnswers = {};
  for (;;) {
    const got = readEngineFile(bytes, { uploadedOn: "2026-07-01", account: null }, answers, zlibUnzip);
    const next = got.open.find((open) => open.blocks)?.variants[0]?.answers;
    if (!next) return got;
    answers = { ...answers, ...next, tables: { ...answers.tables, ...next.tables } };
  }
}

describe("ENG-08@engine FR 11: the kept text of a whole row", () => {
  it("ENG-08@engine FR 11: a long number in a skipped line or a record outside the table is not kept whole", () => {
    const { report } = read([
      `Opening balance ${CARD} / ${IBAN}: 100.00`,
      "Date;Description;Amount;Balance",
      "13.04.2026;A;-10.00;90.00",
      `;to ${IBAN};;`,
      "15.04.2026;B;-5.00;85.00",
      `;card ${CARD};;`,
      "17.04.2026;C;40.00;125.00",
      "18.04.2026;D;-0.50;124.50",
    ]);
    const shown = report.filter((line) => line.text?.includes("…")).map((line) => line.class);
    expect(shown).toEqual(expect.arrayContaining(["continuation", "unplaced"]));
    expect(JSON.stringify(report)).not.toContain(CARD);
    expect(JSON.stringify(report)).not.toContain(IBAN);
  });
});
