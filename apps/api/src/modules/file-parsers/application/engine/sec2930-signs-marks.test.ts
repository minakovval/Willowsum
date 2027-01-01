// Security review of #2930: marks of a side beside signed sums keep the question. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { engineChecksOf } from "./review-rule.ts";
import type { EngineTableAnswers } from "./types.ts";

const read = (header: string, rows: readonly string[], own: EngineTableAnswers) =>
  readEngineFile(
    new TextEncoder().encode([header, ...rows.map((row, i) => `2026-06-${13 + i};${row}`)].join("\n")),
    { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
    { tables: { "1": own } },
    zlibUnzip,
  );

describe("ENG-03@engine FR 5: a direction taken from the two signs", () => {
  it.each([
    ["D", "C"],
    ["DR", "CR"],
    ["D.", "C."],
  ])("ENG-05@engine FR 7: a plus marked %s and a minus marked %s: the question stays", (out, into) => {
    const reading = read(
      "Date;Description;Amount;D/C",
      [`Shop a;10.00;${out}`, `Pay;-30.00;${into}`, `Shop b;5.00;${out}`],
      { roles: { amount: 2, balance: null } },
    );
    expect(reading.tables[0]!.bySign).toBeUndefined();
    expect(reading.open.map(({ field }) => field)).toContain("direction");
  });

  it("ENG-07@engine FR 9: an answered sum column beside too few balances does not waive the look", () => {
    const reading = read("Date;Description;Amount;Balance", ["Shop a;-10.00;990.00", "Pay;30.00;1020.00"], {
      roles: { amount: 2, balance: 3 },
    });
    expect(reading.tables[0]!.bySign).toBe(true);
    expect(reading.open).toEqual([]);
    expect(engineChecksOf(reading, true).review).not.toBeNull();
  });
});
