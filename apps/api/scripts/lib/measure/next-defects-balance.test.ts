/** ENG-12@engine FR 15: a fixed defect about the balance, as a test of the new engine. SYNTHETIC rows. */
import { describe, expect, it } from "vitest";

import { parseStatement, statementOfEngine } from "../../../src/modules/file-parsers/application/index.ts";
import { bytesOf, everyReading, reader, UPLOADED } from "./defect.test-helper.ts";

describe("ENG-12@engine FR 15: the balance of the account", () => {
  it("ENG-12@engine FR 15 #2492: a running total or a card's debt is offered as the account's balance", async () => {
    // The property is the balance alone: with no sign printed the sums themselves are not reachable by answers.
    const file = "files/ua-own-running-total.csv";
    const old = await parseStatement(bytesOf(file), {}, { today: UPLOADED });
    for (const holds of ["money", "debt"] as const) {
      const readings = everyReading(await reader(file, holds));
      expect(readings.length).toBeGreaterThan(1);
      for (const { reading } of readings) {
        expect(reading.status.status.startsWith("verified")).toBe(false);
        // What the product takes from the reading for the account's balance.
        expect(statementOfEngine(old, reading, holds, true)!.parsed.checks.bounds?.closing).toBeNull();
      }
    }
  });
});
