/**
 * ENG-12@engine FR 15: the fixed defects of today's engine as tests of the new one, on the invented files of the defect
 * list — which column and which number is the sum. SYNTHETIC rows.
 */
import { describe, it } from "vitest";

import { expectOperations } from "./defect.test-helper.ts";

describe("ENG-12@engine FR 15: which column and which number is the sum", () => {
  it("ENG-12@engine FR 15 #694: a zero commission makes the MCC code the amount", async () => {
    await expectOperations(
      "defects/d694-mono-mcc.csv",
      ["2026-03-02 -120 UAH", "2026-03-03 -80 UAH", "2026-03-04 500 UAH"],
      { asks: ["amount", "date-order", "direction", "money-or-debt"] },
    );
  });

  it("ENG-12@engine FR 15 #2278: three decimals with a comma beside balances with a dot are read 1000 times larger", async () => {
    await expectOperations(
      "defects/d2278-three-decimals.csv",
      ["2026-03-02 -2.345 TND", "2026-03-03 -104.12 TND", "2026-03-04 310.5 TND", "2026-03-05 -1.5 TND"],
      { asks: ["amount", "money-or-debt", "number"] },
    );
  });

  it("ENG-12@engine FR 15 #2282: a fee is taken off an amount that is already net", async () => {
    await expectOperations("defects/d2282-net-amount-fee.csv", ["2026-03-02 97 USD", "2026-03-03 194 USD"], {
      asks: ["amount"],
    });
  });

  it("ENG-12@engine FR 15 #2287: an amount with Indian digit grouping becomes 0.00 with no mark", async () => {
    await expectOperations(
      "defects/d2287-indian-grouping.tsv",
      ["2026-03-02 210000 ·", "2026-03-05 -750 ·", "2026-03-09 300 ·"],
      { asks: ["amount", "date-order", "direction", "money-or-debt"] },
    );
  });

  it("ENG-12@engine FR 15 #2290: «₹ 450» is not read and an operation number becomes the sum", async () => {
    // «₹» is not read as a currency: the operations carry none, and the product gives them the account's.
    await expectOperations("defects/d2290-rupee-sign.csv", ["2026-03-02 -320 ·", "2026-03-03 900 ·"], {
      asks: ["amount"],
    });
  });

  it("ENG-12@engine FR 15 #2303: a cheque number 203 is read as the currency CZK", async () => {
    await expectOperations(
      "defects/d2303-cheque-number.csv",
      ["2026-03-02 -30 CAD", "2026-03-03 -500 CAD", "2026-03-04 800 CAD"],
      { asks: ["amount"] },
    );
  });

  it("ENG-12@engine FR 15 #2310: a fee is taken twice off a net sum named in one word", async () => {
    // The currency in the column name is not read: the operations carry none.
    await expectOperations("defects/d2310-net-one-word.csv", ["2026-03-02 485 ·", "2026-03-03 970 ·"], {
      asks: ["amount"],
    });
  });

  it("ENG-12@engine FR 15 #2318: «13.300» EUR is read as 13300 with no mark", async () => {
    await expectOperations(
      "defects/d2318-trailing-zero.csv",
      ["2026-03-02 -21.4 EUR", "2026-03-05 -6.2 EUR", "2026-03-09 -132.75 EUR"],
      { asks: ["number"] },
    );
  });

  it("ENG-12@engine FR 15 #2327: every sum is 0 beside a column «Intl.Amount» of zeros", async () => {
    await expectOperations(
      "defects/d2327-zero-column.csv",
      ["2026-03-02 -215.4 ·", "2026-03-03 -1980 ·", "2026-03-04 -350 ·"],
      { asks: ["amount", "date-order", "direction"] },
    );
  });

  it("ENG-12@engine FR 15 #2375: a fee is taken twice off a net sum whose name hides «net» inside one word", async () => {
    await expectOperations("defects/d2375-net-inside-word.csv", ["2026-03-02 97 ·", "2026-03-03 194 ·"], {
      asks: ["amount"],
    });
  });

  it("ENG-12@engine FR 15 #2378: a balance chain of rows in reverse order proves thousands and the sum is read 1000 times larger", async () => {
    await expectOperations(
      "defects/d2378-chain-reversed-thousands.csv",
      ["2026-04-10 0.5 EUR", "2026-04-11 -500 EUR"],
      { asks: ["amount", "money-or-debt"] },
    );
  });

  it("ENG-12@engine FR 15 #2391: a sum of the operation column alone is not asked about and becomes -8400", async () => {
    await expectOperations(
      "defects/d2391-operation-column.csv",
      ["2026-03-10 -13.3 EUR", "2026-03-11 -8.4 EUR", "2026-03-12 -156.96 EUR"],
      { asks: ["amount", "number"] },
    );
  });

  it("ENG-12@engine FR 15 #2392: accepting the signs also closes the question about the sum of the same row", async () => {
    await expectOperations(
      "defects/d2392-sign-and-sum.csv",
      ["2026-03-02 -13.3 EUR", "2026-03-03 -8.4 EUR", "2026-03-04 -42.75 EUR"],
      { asks: ["number"] },
    );
  });

  it("ENG-12@engine FR 15 #2427: an unread sum is replaced by a transfer number", async () => {
    // «฿» is not read as a currency: the operations carry none.
    await expectOperations("defects/d2427-unread-sum.csv", ["2026-03-02 -450 ·", "2026-03-03 900 ·"], {
      asks: ["amount", "direction"],
    });
  });

  it("ENG-12@engine FR 15 #2446: a sum of the operation column is 1000 times larger when the card column proved the mark", async () => {
    await expectOperations(
      "defects/d2446-operation-mark.csv",
      ["2026-03-10 -720 EUR", "2026-03-11 -6.2 EUR"],
      { asks: ["amount", "number"] },
    );
  });

  it("ENG-12@engine FR 15 #2464: a fee named in another currency is taken off the sum", async () => {
    await expectOperations("defects/d2464-fee-currency.csv", ["2026-03-02 -5 UAH", "2026-03-03 -8 UAH"], {
      asks: ["amount"],
    });
  });

  it("ENG-12@engine FR 15 #2465: with one side only an operation number becomes the sum", async () => {
    await expectOperations("defects/d2465-one-side-number.csv", ["2026-03-02 -275 ·", "2026-03-03 -640 ·"], {
      asks: ["amount"],
    });
  });

  it("ENG-12@engine FR 15 #2472: a cheque number beside one side becomes the sum", async () => {
    await expectOperations("defects/d2472-cheque-one-side.csv", ["2026-03-02 -275 ·", "2026-03-03 -1640 ·"], {
      asks: ["amount"],
    });
  });

  it("ENG-12@engine FR 15 #2510: an unnamed column of numbers becomes the sum beside a column of expenses", async () => {
    await expectOperations(
      "defects/d2510-running-total-beside-expenses.csv",
      ["2026-10-01 -10 ·", "2026-10-02 -20 ·", "2026-10-03 -5 ·"],
      { asks: ["amount", "date-order", "money-or-debt", "record-class"] },
    );
  });

  it("ENG-12@engine FR 15 #2471: the card column's comma makes a sum of the operation column 1000 times larger", async () => {
    await expectOperations(
      "defects/d2471-operation-comma.csv",
      ["2026-03-10 -950.5 EUR", "2026-03-11 -8.4 EUR", "2026-03-12 -12.5 EUR"],
      { asks: ["amount", "direction", "number"] },
    );
  });

  it("ENG-12@engine FR 15 #2494: a history file with words in several charged sums gives the purchase the charged currency", async () => {
    await expectOperations("defects/d2494-text-charge.csv", ["2026-03-02 -6.5 USD", "2026-03-04 -6.5 USD"], {
      asks: ["amount"],
    });
  });
});
