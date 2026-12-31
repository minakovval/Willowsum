// ENG-05@engine FR 4: the amount column proven by the printed rate, read from a file's bytes. Every file is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { engineChecksOf } from "./review-rule.ts";
import type { EngineAnswers, EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-12-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const read = (lines: readonly string[], answers: EngineAnswers = {}): EngineReading =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), INPUT, answers, zlibUnzip);

/** The balances do not add up with any column: only the rate tells which sum changed the account. */
const FILE = [
  "Date and time;Description;MCC;Card currency amount (UAH);Operation amount;Operation currency;Exchange rate;Commission;Balance",
  "13.11.2026 09:12:00;Grocery;5411;-46.75;-46.75;UAH;—;—;1000.00",
  "14.11.2026 10:00:00;Books;5942;-412.50;-10.00;EUR;41.2500;—;3000.00",
  "15.11.2026 11:30:00;Hotel;7011;-1031.66;-25.01;EUR;41.2500;—;5000.00",
  "16.11.2026 12:45:00;Cloud;5817;-310.43;-7.50;USD;41.3900;—;4000.00",
  "17.11.2026 13:00:00;Transfer;4829;500.00;500.00;UAH;—;—;9000.00",
];

describe("ENG-05 the sum proven by the rate, from bytes", () => {
  it("ENG-05@engine AC16: a file with both sums and a rate asks nothing about the column", () => {
    const reading = read(FILE);
    // Only the direction is left to say (FR 7): the column is proven, the meaning of its signs is not.
    expect(reading.open.map((field) => field.field)).toEqual(["direction"]);
    const answered = read(FILE, reading.open[0]!.variants[0]!.answers);
    expect(answered.tables.flatMap((one) => one.operations.map((own) => own.amount))).toEqual([
      "-46.75",
      "-412.5",
      "-1031.66",
      "-310.43",
      "500",
    ]);
  });

  it("ENG-05@engine FR 4: balances that fit the other column ask, also where one second leaves their order open", () => {
    // Shops 0 and 1 share a second: the balances follow the operation amount, listed so or the other way round.
    const reading = read([
      "Date and time;Description;Card currency amount (UAH);Operation amount;Operation currency;Exchange rate;Balance",
      "13.11.2026 10:01:01;Shop 0;1237.50;30.00;EUR;41.2500;10030.00",
      "13.11.2026 10:01:01;Shop 1;1237.50;30.00;EUR;41.2500;10060.00",
      "14.11.2026 10:02:02;Shop 2;2475.00;60.00;EUR;41.2500;10000.00",
      "15.11.2026 10:03:03;Shop 3;120.00;60.00;EUR;2.0000;9940.00",
      "16.11.2026 10:04:04;Shop 4;412.50;10.00;EUR;41.2500;9950.00",
      "16.11.2026 10:05:04;Shop 5;60.00;60.00;UAH;—;9890.00",
    ]);
    expect(reading.open.map((field) => field.field)).toContain("amount");
  });

  it.each(["", "-2.675.00"])(
    "ENG-05@engine FR 4: a sum «%s» unreadable beside equal columns asks for a look, not an error",
    (first) => {
      const reading = read(
        [
          "Date;Text;Amount;Currency;Card currency amount (UAH)",
          "13.05.2026;Shop 0;-10.00;EUR;-10.00",
          "14.05.2026;Shop 1;-20.00;UAH;-20.00",
          `15.05.2026;Shop 2;${first};EUR;-2.675.00`,
          "16.05.2026;Shop 3;-40.00;UAH;-40.00",
        ],
        { accounts: { split: "one" } },
      );
      expect(reading.review).toBe(true);
      expect(engineChecksOf(reading, true).review).not.toBeNull();
    },
  );
});
