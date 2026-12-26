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

  it.each(["Opening balance 500,00 RON on 01.01.2026", "Sold initial 500 RON la 01.01.2026", "RON"])(
    "ENG-05@engine FR 2: a word-like code in «%s» keeps another code from being proven",
    (line) => {
      const input = {
        amounts: [column("Amount", ["-5"])],
        currencies: [{ header: "Currency", cells: ["EUR"] }],
      };
      expect(decideAmounts({ ...input, lines: [line] }).currency.basis).toBe("open");
      const dated = { ...input, lines: ["01.01.2026 - 31.01.2026 ALL ACCOUNTS"] };
      expect(decideAmounts(dated).currency.value).toBe("EUR");
    },
  );

  it("IMP-06@engine AC5 (FR 3): a purchase printed in two equal columns is no debit in another currency", () => {
    const input = {
      amounts: [column("Amount", ["-12"]), column("Total", ["-12"])],
      currencies: [{ header: "Original currency", cells: ["GBP"] }],
      chosenCurrency: "EUR",
    };
    const [row] = answerAmounts(decideAmounts(input), euros).rows;
    expect([row!.amount, row!.original?.currency, row!.marks]).toEqual([null, "GBP", ["no-amount"]]);
  });

  it("ENG-05@engine FR 2: a code that only an unnamed currency column prints is marked until an account is chosen", () => {
    const amounts = [column("Amount", ["-5"])];
    const input = { amounts, currencies: [{ header: "Currency", cells: ["GBP"] }] };
    const marksOf = (more: Partial<AmountsInput>) => decideAmounts({ ...input, ...more }).marks;
    expect(decideAmounts(input)).toMatchObject({ currency: { value: "GBP", basis: "proof" }, review: true });
    expect(marksOf({})).toEqual(["account-currency-unnamed"]);
    expect(marksOf({ chosenCurrency: "GBP" })).toEqual([]);
    expect(marksOf({ chosenCurrency: "EUR" })).toEqual(["account-currency-differs"]);
    expect(marksOf({ lines: ["Account currency: GBP"] })).toEqual([]);
    expect(marksOf({ currencies: [{ header: "Валюта рахунку", cells: ["GBP"] }] })).toEqual([]);
    expect(marksOf({ amounts: [column("Amount", ["-5"], ["GBP"])] })).toEqual([]);
  });

  it("ENG-05@engine FR 4: an only amount the balances prove stays the debit beside a purchase currency", () => {
    const spent = ["-3", "-5", "-7", "-11", "-13", "-17", "-19", "-23"];
    let balance = new Decimal("1000");
    const input = {
      amounts: [column("Amount", spent)],
      currencies: [{ header: "Original currency", cells: spent.map(() => "GBP") }],
      balances: spent.map((amount) => (balance = balance.plus(new Decimal(amount)))),
      dateColumns: [[spent.map((_, i) => `2026-01-0${i + 1}`)]],
    };
    const { column: picked, rows } = answerAmounts(decideAmounts(input), euros);
    expect([picked.because, rows[0]!.amount?.toString(), rows[0]!.marks]).toEqual([
      "balance-chain",
      "-3",
      [],
    ]);
  });
});
