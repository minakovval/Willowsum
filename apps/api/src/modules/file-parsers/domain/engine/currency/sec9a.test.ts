// Security review of ENG-05@engine, part 1: a currency is never silent where the file does not prove it. Synthetic data.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { answerAmounts, decideAmounts, type AmountsInput } from "./decide.ts";

const column = (header: string, texts: readonly string[], beside?: readonly string[]) => ({
  header,
  cells: texts.map((text) => {
    const value = new Decimal(text);
    return { value, sign: value.isNegative() ? ("minus" as const) : null, word: null };
  }),
  ...(beside ? { beside } : {}),
});
const rowsOf = (input: AmountsInput, ...answers: Parameters<typeof answerAmounts>[1][]) =>
  answers.reduce(answerAmounts, decideAmounts(input)).rows.map((row) => [row.currency, ...row.marks]);
const euros = { field: "currency", value: "EUR" } as const;

describe("ENG-05@engine security", () => {
  it("ENG-05@engine FR 2: the purchase's currency beside a billing amount proves no debit", () => {
    const input: AmountsInput = {
      amounts: [column("Amount", ["-20", "-6"]), column("Billing amount", ["-23.4", "-7"])],
      currencies: [{ header: "Currency", cells: ["GBP", "GBP"] }],
    };
    const billing = answerAmounts(decideAmounts(input), { field: "column", value: 1 });
    expect(billing.currency.basis).toBe("open");
    expect(answerAmounts(billing, euros).rows.map((row) => row.currency)).toEqual(["EUR", "EUR"]);
    expect(rowsOf(input, { field: "column", value: 0 }, euros)).toEqual([
      [null, "row-code-differs"],
      [null, "row-code-differs"],
    ]);
  });

  it.each(["Merchant currency", "Fremdwährung", "Waluta transakcji", "Валюта транзакції"])(
    "ENG-05@engine FR 2: «%s» beside the only amount proves no debit",
    (header) => {
      const input = {
        amounts: [column("Billing amount", ["-5"])],
        currencies: [{ header, cells: ["GBP"] }],
      };
      expect(decideAmounts(input).currency.basis).toBe("open");
    },
  );

  it.each(["₽", "₺", "руб", "XYZ", "EUR ₽"])(
    "ENG-05@engine FR 3: «%s» beside an amount spoils EUR",
    (text) => {
      const input = {
        amounts: [column("Amount", ["-5", "-6"], ["EUR", text])],
        lines: ["Currency: EUR"],
      };
      expect(decideAmounts(input).currency.basis).toBe("open");
      expect(rowsOf(input, euros)).toEqual([["EUR"], ["EUR", "row-code-differs"]]);
    },
  );

  it.each(["XYZ", "$", "USD EUR", "₽"])(
    "ENG-05@engine FR 2: an answer passes over no row that prints «%s»",
    (text) => {
      const input = {
        amounts: [column("Amount", ["-5", "-6", "-7"])],
        currencies: [{ header: "Currency", cells: ["EUR", text, "GBP"] }],
      };
      expect(rowsOf(input, euros)[1]).toContain("row-code-differs");
    },
  );

  it("ENG-05@engine FR 2: an answer over a row without a code in a file of several is marked", () => {
    const input = {
      amounts: [column("Amount", ["-5", "-6", "-7"])],
      currencies: [{ header: "Currency", cells: ["EUR", "", "GBP"] }],
    };
    expect(rowsOf(input, euros)[1]).toEqual(["EUR", "no-code-in-row"]);
  });

  it("ENG-05@engine FR 2, 4: a purchase amount read as the debit keeps its own printed currency", () => {
    const input = {
      amounts: [column("Сума операції", ["-20", "-35"])],
      currencies: [{ header: "Валюта операції", cells: ["EUR", "GBP"] }],
    };
    expect(rowsOf(input, euros)).toEqual([["EUR"], [null, "row-code-differs"]]);
  });

  it.each([70, 600])(
    "ENG-05@engine FR 2: a second code after %i characters of a line is not lost",
    (length) => {
      const lines = [`Currency: EUR ${"-".repeat(length)} Account currency: CHF`];
      expect(decideAmounts({ amounts: [column("Amount", ["-5"])], lines }).currency.basis).toBe("open");
    },
  );

  it("ENG-05@engine FR 3: a holder's name in capitals is no currency", () => {
    const lines = ["Account holder: ETH ZURICH"];
    expect(decideAmounts({ amounts: [column("Amount", ["-5"])], lines }).currency.basis).toBe("open");
  });

  it("ENG-05@engine FR 4: the rate check compares sizes, and exactly one percent is no mismatch", () => {
    const marked = (debited: string, original: string, rate: string) =>
      answerAmounts(
        decideAmounts({
          amounts: [column("Original amount", [original]), column("Billing amount", [debited])],
          rates: [new Decimal(rate)],
        }),
        { field: "column", value: 1 },
      ).rows[0]!.marks.includes("rate-mismatch");
    expect(marked("-92", "-100", "0.92")).toBe(false);
    expect(marked("-92", "100", "0.92")).toBe(false);
    expect(marked("92", "-100", "0.92")).toBe(false);
    expect(marked("100", "101", "1")).toBe(false);
    expect(marked("100", "101.01", "1")).toBe(true);
  });
});
