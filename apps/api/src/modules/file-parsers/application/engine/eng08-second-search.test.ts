// ENG-08@engine FR 7: the search run again for another meaning of the balance takes nothing over that hangs on it.
// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";

/** A running balance that the amounts, printed without signs, add up to. */
const MOVES = [1000, 500, -900, 2000, 700, -1500, 300, 800];
const lines = () => {
  let balance = 100_000;
  return MOVES.map((move, at) => {
    balance += move;
    return `${13 + at}.05.2026;Shop ${at};${(Math.abs(move) / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
  });
};

describe("ENG-08@engine FR 7: money or debt is not settled", () => {
  it("ENG-08@engine FR 7: no direction proven for money is shown while it may be a debt", () => {
    const file = new TextEncoder().encode(
      ["Credit limit;5000.00", "Date;Description;Amount;Balance", ...lines()].join("\n"),
    );
    const account = { id: "a", currency: "EUR", holds: "money" as const };
    const reading = readEngineFile(file, { uploadedOn: "2026-07-01", account }, {}, zlibUnzip);
    expect(reading.open.map((one) => one.field)).toContain("money-or-debt");
    const amounts = reading.tables.flatMap((table) => table.operations).map((one) => one.amount);
    // With the reads of the money search kept, the balance would prove every amount but the first.
    expect(amounts).toEqual(MOVES.map(() => null));
  });
});
