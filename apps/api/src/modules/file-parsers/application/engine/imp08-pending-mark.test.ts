import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";

/** IMP-08@main-flows FR 8: the new reading marks a file with «в обробці» rows. Every file here is invented. */
const boundsOf = (lines: readonly string[]) => {
  const bytes = new TextEncoder().encode(lines.join("\n"));
  const reading = readEngineFile(
    bytes,
    { uploadedOn: "2026-07-01", account: { id: "acc-1", currency: "EUR", holds: "money" } },
    // The person said what the status word means.
    { tables: { "2": { states: [{ value: "Pending", meaning: "pending" }] } } },
    zlibUnzip,
  );
  return statementOfEngine(parseStatement(bytes), reading, "money").parsed.checks.bounds;
};
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const CLOSING = "Closing balance;;;1062.00";
let balance = 100000;
const FILE = [
  "Opening balance;;;1000.00",
  "Date;Description;Amount;Balance;Status",
  ...AMOUNTS.map((amount, at) => {
    balance += amount;
    return `${13 + at}.05.2026;Shop ${at};${(amount / 100).toFixed(2)};${(balance / 100).toFixed(2)};Completed`;
  }),
];

describe("IMP-08@main-flows FR 8: the engine's mark of «в обробці» rows", () => {
  it("IMP-08@main-flows FR 8: the proven closing leaves them out", () => {
    expect(boundsOf([...FILE, "21.05.2026;Taxi;-50.00;;Pending", CLOSING])).toMatchObject({
      closing: "1062",
      end: "2026-05-20",
      pendingRows: "outside",
    });
  });

  it("IMP-08@main-flows FR 8: without them there is no mark", () => {
    expect(boundsOf([...FILE, CLOSING])).not.toHaveProperty("pendingRows");
  });
});
