/**
 * ENG-12@engine FR 15: the fixed defects of today's engine as tests of the new one, on the invented files of the defect
 * list — the sign, the sides and the rows that are operations. SYNTHETIC rows.
 */
import { describe, it } from "vitest";

import { expectOperations } from "./defect.test-helper.ts";

describe("ENG-12@engine FR 15: the sign, the sides and the rows that are operations", () => {
  it("ENG-12@engine FR 15 #1125: rows of the state REVERTED are imported as expenses", async () => {
    await expectOperations("defects/d1125-reverted-rows.csv", ["2026-03-02 -12 EUR", "2026-03-04 100 EUR"], {
      asks: ["amount", "direction", "money-or-debt", "primary-date", "state"],
    });
  });

  it("ENG-12@engine FR 15 #2283: payouts vanish under columns named NET_CREDIT_AMOUNT and NET_DEBIT_AMOUNT", async () => {
    await expectOperations(
      "defects/d2283-credit-debit-amount.csv",
      ["2026-03-02 1900 ·", "2026-03-03 -5000 ·", "2026-03-04 3800 ·"],
      { asks: ["amount", "direction"] },
    );
  });

  it("ENG-12@engine FR 15 #2292: on an account of the kind credit-card, purchases of a file without a type column become income with no mark", async () => {
    await expectOperations(
      "defects/d2292-card-no-type.csv",
      ["2026-03-02 -19.9 ·", "2026-03-05 -210.4 ·", "2026-03-09 230.3 ·"],
      { holds: "debt", asks: ["amount"] },
    );
  });

  it("ENG-12@engine FR 15 #2470: a pair with an empty receipts column is not read", async () => {
    await expectOperations("defects/d2470-empty-side.csv", ["2026-03-02 -45 EUR", "2026-03-03 -3.2 EUR"], {
      asks: ["date-order"],
    });
  });

  it("ENG-12@engine FR 15 #2487: a balance that is a debt or a running total proves the opposite sign", async () => {
    const truth = [
      "2025-10-28 1990.89 ·",
      "2025-10-30 -32.23 ·",
      "2025-11-03 -12.64 ·",
      "2025-11-03 -39.25 ·",
      "2025-11-07 -832.37 ·",
      "2025-11-12 -27.5 ·",
      "2025-11-14 -155.3 ·",
      "2025-11-18 416.98 ·",
      "2025-11-21 -9.4 ·",
      "2025-11-25 5.68 ·",
      "2025-11-30 -4.11 ·",
      "2025-12-04 -16.65 ·",
    ];
    await expectOperations("files/gb-card-debt.csv", truth, { holds: "debt", asks: ["balance-sign"] });
    await expectOperations("files/gb-card-debt.csv", truth, { holds: "money", asks: ["money-or-debt"] });
  });

  it("ENG-12@engine FR 15 #1124: summary rows «Обороти» and «Вихідний залишок» are read as operations", async () => {
    await expectOperations(
      "defects/d1124-turnover-rows.csv",
      ["2026-03-02 -150 \u00b7", "2026-03-03 2000 \u00b7", "2026-03-04 -90 \u00b7"],
      {
        asks: ["amount", "date-order", "direction", "money-or-debt"],
      },
    );
  });

  it("ENG-12@engine FR 15 #2291: «Debit» beside a positive sum is ignored and spending becomes income", async () => {
    await expectOperations(
      "defects/d2291-debit-word.csv",
      ["2026-03-02 -64.2 \u00b7", "2026-03-03 -18.75 \u00b7", "2026-03-04 150 \u00b7"],
      { asks: ["date-order", "direction"] },
    );
  });

  it("ENG-12@engine FR 15 #2293: a second table silently displaces every operation of the first", async () => {
    await expectOperations(
      "defects/d2293-second-table.csv",
      ["2026-03-02 500 \u00b7", "2026-03-05 -42.1 \u00b7"],
      {
        // «Data contabile» holds dates, so it names no account (ENG-05 FR 8): the file does not ask about accounts.
        asks: ["amount", "date-order", "direction", "primary-date"],
      },
    );
  });

  it("ENG-12@engine FR 15 #2432: one row with sums on both sides switches the pair off for the whole file", async () => {
    await expectOperations(
      "defects/d2432-both-sides-row.csv",
      ["2026-03-02 -310 \u00b7", "2026-03-03 1500 \u00b7", "2026-03-04 \u00b7 \u00b7"],
      {
        asks: ["amount", "direction"],
      },
    );
  });
});
