/**
 * ENG-12@engine FR 15: the fixed defects of today's engine as tests of the new one, on the invented files of the defect
 * list — the currency of each operation. SYNTHETIC rows.
 */
import { describe, expect, it } from "vitest";

import { expectOperations, reader } from "./defect.test-helper.ts";

describe("ENG-12@engine FR 15: the currency of each operation", () => {
  it("ENG-12@engine FR 15 #2305: a purchase currency abroad becomes the currency of every operation", async () => {
    await expectOperations(
      "defects/d2305-header-currency.csv",
      ["2026-03-02 -21 EUR", "2026-03-03 -9.4 EUR", "2026-03-04 -20 EUR"],
      { asks: ["amount"] },
    );
  });

  it("ENG-05@engine FR 2 #2305: one question tells the column and the direction, both directions offered", async () => {
    const read = await reader("defects/d2305-header-currency.csv");
    const amount = read().reading.open.find(({ field }) => field === "amount")!;
    // The rate (0.94) is not offered as a sum.
    expect(amount.variants.map(({ answers }) => read(answers).rows.at(-1))).toEqual([
      "2026-03-04 -20 EUR",
      "2026-03-04 20 EUR",
      "2026-03-04 18.8 CHF",
      "2026-03-04 -18.8 CHF",
    ]);
  });

  it("ENG-12@engine FR 15 #2336: a converted sum is written with the currency of the purchase", async () => {
    await expectOperations(
      "defects/d2336-converted-sum.csv",
      ["2026-03-02 -8.7 USD", "2026-03-03 -5.1 USD", "2026-03-04 -20 USD"],
      { asks: ["amount"] },
    );
  });

  it("ENG-12@engine FR 15 #2341: the debited sum is written with the currency of the purchase", async () => {
    const { reading } = await expectOperations(
      "defects/d2341-debited-currency.csv",
      ["2026-03-02 900 EUR", "2026-03-03 -27.6 ·", "2026-03-04 -46 ·"],
      { asks: ["amount", "currency", "direction"] },
    );
    // A row whose charged currency is not read carries none, marked; never the currency of the purchase.
    const marks = reading.tables[0]!.operations.map((o) => o.marks.includes("row-code-differs"));
    expect(marks).toEqual([false, true, true]);
  });

  it("ENG-12@engine FR 15 #2408: a history file writes the purchase sum with the currency of the account", async () => {
    await expectOperations("defects/d2408-history-pair.csv", ["2026-03-02 -6.5 USD", "2026-03-03 -2.9 USD"], {
      asks: ["amount", "direction"],
    });
  });

  it("ENG-12@engine FR 15 #2410: a currency written another way in the sum's name is ignored", async () => {
    await expectOperations(
      "defects/d2410-header-sign.csv",
      ["2026-03-02 -6.16 CAD", "2026-03-03 -11.2 CAD"],
      { asks: ["amount"] },
    );
  });

  it("ENG-12@engine FR 15 #2435: «Debit»/«Credit» beside «Transaction Currency» silently take the account's currency", async () => {
    await expectOperations(
      "defects/d2435-debit-credit-currency.csv",
      ["2026-03-02 -180 EUR", "2026-03-03 70 USD"],
      { asks: ["amount", "currency"] },
    );
  });

  it("ENG-12@engine FR 15 #2458: a history file with a «Foreign amount» takes the purchase sum with the account's currency", async () => {
    await expectOperations(
      "defects/d2458-history-foreign-amount.csv",
      ["2026-03-02 -6.5 USD", "2026-03-03 -2.9 USD"],
      { asks: ["amount", "direction"] },
    );
  });

  it("ENG-12@engine FR 15 #2515: a history file with a «Tax amount» takes the purchase sum with the account's currency", async () => {
    await expectOperations(
      "defects/d2515-history-third-sum.csv",
      ["2026-03-02 -6.16 USD", "2026-03-03 -7.4 USD"],
      {
        asks: ["amount", "direction"],
      },
    );
  });

  it("ENG-12@engine FR 15 #2549: a history file mixes the sum and the currency of two sides where a side's name is in no list", async () => {
    await expectOperations(
      "defects/d2549-history-side-name.csv",
      ["2026-03-02 -6.16 USD", "2026-03-03 -7.4 USD"],
      {
        asks: ["amount", "direction"],
      },
    );
  });

  it("ENG-12@engine FR 15 #2459: «Money out»/«Money in» beside «Transaction Currency» take the account's currency", async () => {
    await expectOperations("defects/d2459-money-out-in.csv", ["2026-03-02 -140 EUR", "2026-03-03 65 USD"], {
      asks: ["amount", "currency"],
    });
  });

  it("ENG-12@engine FR 15 #2462: a sign several currencies share gives a row of another currency the account's", async () => {
    await expectOperations(
      "defects/d2462-shared-sign.csv",
      ["2026-03-02 -6.16 USD", "2026-03-03 -7200 COP", "2026-03-04 -12 USD"],
      { asks: ["amount", "currency", "direction"] },
    );
  });

  it("ENG-12@engine FR 15 #2477: a history file with many empty debited sums gives the purchase the debited currency", async () => {
    await expectOperations(
      "defects/d2477-history-many-empty.csv",
      [
        "2026-03-02 -6.5 USD",
        "2026-03-03 -6.5 USD",
        "2026-03-05 -6.5 USD",
        "2026-03-06 -6.5 USD",
        "2026-03-08 -6.5 USD",
      ],
      { asks: ["amount", "direction"] },
    );
  });

  it("ENG-12@engine FR 15 #2491: a statement with several empty charged sums gives the purchase the charged currency", async () => {
    await expectOperations("defects/d2491-empty-charge.csv", ["2026-03-02 -6.5 USD", "2026-03-04 -6.5 USD"], {
      asks: ["amount"],
    });
  });
});
