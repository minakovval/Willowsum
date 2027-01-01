import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** C11 part 2c: main.ts starts processes, so what it hands to the worker and the rates refresh is read from its text. */
const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

describe("C11 part 2c: the composition root", () => {
  it("C11 part 2c: the worker's snapshots get the loans' carried interest the live summary gets", () => {
    // After it: the directory of the places base (BUD-14@main-flows FR 11) and the accounts the worker sets an import's
    // opening balance in (IMP-08@main-flows FR 8).
    expect(main).toMatch(
      /\.\.\.workerQueues\([\s\S]*?importedAccounts,\s+loanInterest,\s+config\.placesDir,\s+\{\s+\.\.\.createFileAccountCreation\([^;]*?openingBalanceOf: importedAccounts\.openingBalanceOf,\s+\},\s+\),/,
    );
  });

  it("C11 part 2c: a stored rates update marks the reports snapshots", () => {
    expect(main).toMatch(
      /event\.kind === "updated"\) \{[\s\S]{0,200}markReportsRatesChanged\(reportsRates\)/,
    );
  });
});
