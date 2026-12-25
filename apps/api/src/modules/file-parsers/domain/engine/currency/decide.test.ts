// Which column changed the account and in which currency (ENG-05@engine, IMP-06@engine). Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import type { DirectionCell } from "../direction/decide.ts";
import { decideNumberColumn, readNumberCell } from "../numbers/column.ts";
import {
  amountQuestions,
  AmountsError,
  answerAmounts,
  decideAmounts,
  MAX_AMOUNT_COLUMNS,
  type AmountsInput,
} from "./decide.ts";
import { headerKind, mentionOf, minorDigits } from "./mention.ts";

const cell = (text: string | null): DirectionCell | null => {
  if (text === null || text === "") return null;
  const value = new Decimal(text);
  return { value, sign: value.isNegative() ? "minus" : null, word: null };
};
const column = (header: string, texts: readonly (string | null)[], beside?: string | null) => ({
  header,
  cells: texts.map(cell),
  ...(beside === undefined ? {} : { beside: texts.map(() => beside) }),
});
const texts = (header: string, cells: readonly string[]) => ({ header, cells });
const shown = (value: Decimal | null | undefined) => value?.toFixed() ?? null;
/** The person says which column changed the account. */
const answered = (input: AmountsInput, value = 1) =>
  answerAmounts(decideAmounts(input), { field: "column", value });

/** Spent amounts and the balances they give, oldest first. */
const SPENT = ["18.4", "5", "7.25", "31", "2.5", "11", "9", "40"];
function balancesOf(spent: readonly string[]): Decimal[] {
  let balance = new Decimal("1000");
  return spent.map((amount) => (balance = balance.minus(new Decimal(amount))));
}
const negated = SPENT.map((amount) => `-${amount}`);
const PURCHASE = ["20", "6", "8", "33", "3", "12", "10", "44"].map((amount) => `-${amount}`);

/** One date column, a day per row, oldest first. */
const dates = (count: number) => [
  [Array.from({ length: count }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10))],
];

/** IMP-06 AC4: a card statement with the purchase, the card amount and a conversion. */
const card: AmountsInput = {
  amounts: [
    column("Сума операції", ["20", "35"]),
    column("Сума в валюті картки", ["1000", "1750"]),
    column("SUM in EUR", ["20.1", "35.2"]),
  ],
  currencies: [texts("Валюта операції", ["EUR", "EUR"]), texts("Валюта картки", ["UAH", "UAH"])],
};

/** Issue #2505: Date,Description,Original amount,Original currency,Billing amount. */
function billing(empty: number): AmountsInput {
  const rows = Array.from({ length: 20 }, (_, i) => i);
  return {
    amounts: [
      column(
        "Original amount",
        rows.map((i) => `${i + 10}.5`),
      ),
      column(
        "Billing amount",
        rows.map((i) => (i < empty ? null : `${i + 9}`)),
      ),
    ],
    currencies: [
      texts(
        "Original currency",
        rows.map(() => "GBP"),
      ),
    ],
    chosenCurrency: "EUR",
  };
}

describe("ENG-05@engine", () => {
  it("ENG-05@engine AC1 (FR 1): the decimals come from the ISO 4217 table and the values are kept exactly", () => {
    expect([minorDigits("JPY"), minorDigits("KWD"), minorDigits("EUR")]).toEqual([0, 3, 2]);
    const read = (code: string, cells: string[], at: number) => {
      const decided = decideNumberColumn({
        cells,
        currency: { fractionDigits: minorDigits(code), provenByFile: true },
      });
      const { reading } = readNumberCell(decided, cells[at]!);
      return reading.kind === "value" ? reading.value : null;
    };
    const values = [read("JPY", ["1500"], 0), read("KWD", ["1,234", "0,5"], 0), read("EUR", ["10,50"], 0)];
    expect(values.map(shown)).toEqual(["1500", "1.234", "10.5"]);
    const reading = decideAmounts({ amounts: [column("Amount", ["1500", "0.5"])], lines: ["Currency: JPY"] });
    expect(reading.rows.map((row) => [row.fractionDigits, row.marks])).toEqual([
      [0, []],
      [0, ["beyond-currency-digits"]],
    ]);
  });

  it("ENG-05@engine AC3 (FR 2, 3): with a dollar sign only, the currency is one question, asked with the account", () => {
    const reading = decideAmounts({ amounts: [column("Amount", ["-5", "-6"], "$")] });
    expect(reading.currency).toMatchObject({ basis: "open", value: null });
    expect(reading.rows.map((row) => [row.currency, row.marks])).toEqual([
      [null, ["currency-open"]],
      [null, ["currency-open"]],
    ]);
    expect(amountQuestions(reading)).toEqual([
      expect.objectContaining({ field: "currency", withAccount: true, prefill: null }),
    ]);
    expect(amountQuestions(reading)[0]!.variants).toContain("USD");
  });

  it("ENG-05@engine AC4 (FR 2, 4): the chain picks the account column, the purchase stays beside it", () => {
    const reading = decideAmounts({
      amounts: [column("Сума операції", PURCHASE, "CHF"), column("Сума у валюті рахунку", negated, "EUR")],
      balances: balancesOf(SPENT),
      dateColumns: dates(8),
    });
    expect(reading.column).toMatchObject({ value: "1", basis: "proof", because: "balance-chain" });
    expect(reading.currency).toMatchObject({ value: "EUR", basis: "proof", because: "balance-chain" });
    const [first] = reading.rows;
    expect([shown(first!.amount), first!.currency]).toEqual(["-18.4", "EUR"]);
    expect([shown(first!.original!.amount), first!.original!.currency]).toEqual(["-20", "CHF"]);
    expect(amountQuestions(reading)).toEqual([]);
  });

  it("ENG-05@engine AC8 (FR 2): a purchase code beside the column the chain picked asks nothing", () => {
    const reading = decideAmounts({
      amounts: [column("Amount", negated), column("Сума операції", PURCHASE)],
      currencies: [
        texts(
          "Валюта рахунку",
          SPENT.map(() => "EUR"),
        ),
        texts(
          "Валюта покупки",
          SPENT.map(() => "CHF"),
        ),
      ],
      lines: ["Currency: EUR"],
      balances: balancesOf(SPENT),
      dateColumns: dates(8),
    });
    expect(reading.currency).toMatchObject({ value: "EUR", basis: "proof" });
    expect(reading.rows[0]!.original!.currency).toBe("CHF");
    expect(reading.rows.every((row) => row.currency === "EUR")).toBe(true);
    expect(amountQuestions(reading)).toEqual([]);
  });

  it("ENG-05@engine AC9 (FR 2, 4): a card in hryvnias keeps the euros beside the debited amount once confirmed", () => {
    const input: AmountsInput = {
      amounts: [column("Сума операції", ["20"]), column("Сума у валюті картки", ["1000.00"])],
      currencies: [texts("Валюта операції", ["EUR"]), texts("Валюта картки", ["UAH"])],
      chosenCurrency: "UAH",
    };
    const reading = decideAmounts(input);
    // The names put the card's amount first; they do not choose it.
    expect(reading.column).toMatchObject({ value: null, basis: "open", alive: ["1", "0"] });
    expect(amountQuestions(reading)).toEqual([
      expect.objectContaining({ field: "column", variants: ["1", "0"] }),
      expect.objectContaining({ field: "currency", prefill: "UAH" }),
    ]);
    const done = answerAmounts(answered(input), { field: "currency", value: "UAH" });
    expect(done.currency.basis).toBe("person");
    const [row] = done.rows;
    expect([shown(row!.amount), row!.currency]).toEqual(["1000", "UAH"]);
    expect([shown(row!.original!.amount), row!.original!.currency]).toEqual(["20", "EUR"]);
  });

  it("ENG-05@engine AC12 (FR 4): an amount the printed rate does not give is marked and reviewed", () => {
    const input: AmountsInput = {
      amounts: [column("Сума", ["20"], "CHF"), column("Сума в EUR", ["81.40"])],
      rates: [new Decimal("0.92")],
    };
    const reading = decideAmounts(input);
    expect(reading.column.basis).toBe("open");
    const chosen = answerAmounts(reading, { field: "column", value: 1 });
    expect(shown(chosen.rows[0]!.amount)).toBe("81.4");
    expect(chosen.rows[0]!.marks).toContain("rate-mismatch");
    expect(chosen.review).toBe(true);
  });

  it("ENG-05@engine FR 2, 3, edge case 6: a chosen dollar account fills the currency, the person confirms it", () => {
    const reading = decideAmounts({
      amounts: [column("Amount", ["-5"], "$")],
      chosenCurrency: "USD",
      country: "US",
    });
    expect(reading.currency.basis).toBe("open");
    expect(amountQuestions(reading)).toEqual([
      expect.objectContaining({ prefill: "USD", withAccount: true }),
    ]);
  });

  it("ENG-05@engine FR 3, edge case 7: a Canadian bank only puts CAD first, nothing is chosen", () => {
    const reading = decideAmounts({ amounts: [column("Amount", ["-5"], "$")], country: "CA" });
    const questions = amountQuestions(reading);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ prefill: null, field: "currency" });
    expect(questions[0]!.variants[0]).toBe("CAD");
    expect(reading.currency.value).toBeNull();
  });

  it("ENG-05@engine FR 2: a chosen account against the file's code is shown and never wins", () => {
    const reading = decideAmounts({
      amounts: [column("Amount", ["-5", "-6"])],
      currencies: [texts("Currency", ["EUR", "EUR"])],
      chosenCurrency: "CHF",
    });
    expect(reading.currency).toMatchObject({ value: "EUR", basis: "proof" });
    expect(reading.contradiction).toEqual({ chosen: "CHF", file: ["EUR"], example: 0 });
    expect(reading.marks).toEqual(["account-currency-differs"]);
    expect(reading.review).toBe(true);
    expect(() => answerAmounts(reading, { field: "currency", value: "CHF" })).toThrow(AmountsError);
    expect(answerAmounts(reading, { field: "currency", value: "EUR" })).toBe(reading);
  });

  it("ENG-05@engine FR 2: different codes without a chain leave the currency open", () => {
    const amounts = [column("Amount", ["-5", "-6"])];
    for (const input of [
      { amounts, currencies: [texts("Currency", ["EUR", "CHF"])] },
      { amounts, currencies: [texts("Currency", ["EUR", "EUR"])], lines: ["Account currency: CHF"] },
      { amounts, currencies: [texts("Currency", ["EUR", "doubloons"])] },
      { amounts: [column("Amount", ["-5", "-6"], "$")], lines: ["Currency: EUR"] },
      { amounts, currencies: [texts("Original currency", ["EUR", "EUR"])] },
      { amounts: [column("Amount", ["-5", "-6"]), column("SUM in EUR", ["-5", "-6"])] },
    ]) {
      expect(decideAmounts(input).currency.basis).toBe("open");
    }
    const answered = answerAmounts(
      decideAmounts({ amounts, currencies: [texts("Currency", ["EUR", "CHF"])] }),
      { field: "currency", value: "EUR" },
    );
    expect(answered.rows.map((row) => [row.currency, row.marks])).toEqual([
      ["EUR", []],
      [null, ["row-code-differs"]],
    ]);
  });

  it("ENG-05@engine FR 2: a row without a code is not proven by the codes of other rows", () => {
    const amounts = [column("Amount", ["-5", "-6"])];
    const currencies = [texts("Currency", ["EUR", ""])];
    const reading = decideAmounts({ amounts, currencies });
    expect(reading.rows.map((row) => [row.currency, row.marks])).toEqual([
      ["EUR", []],
      [null, ["no-code-in-row"]],
    ]);
    const headed = decideAmounts({ amounts, currencies, lines: ["Currency: EUR"] });
    expect(headed.rows.map((row) => row.currency)).toEqual(["EUR", "EUR"]);
  });

  it("ENG-05@engine FR 3: only a code or a name proves, never a sign or a shared name", () => {
    const of = (line: string) => decideAmounts({ amounts: [column("Amount", ["-5"])], lines: [line] });
    for (const line of ["Currency: Swiss franc", "Валюта: гривня", "CHF account", "(euro)"]) {
      expect(of(line).currency.basis).toBe("proof");
    }
    for (const line of [
      "Currency: $",
      "Currency: kr",
      "¥",
      "£ account",
      "Currency: €",
      "Currency: dollar",
      "Currency: krona",
      "Euro Parking Ltd",
      "ALL TRANSACTIONS",
      "TOP 10",
      "IBAN GB29EUR1234",
    ]) {
      expect(of(line).currency.basis, line).toBe("open");
    }
    expect(mentionOf("Amount in ALL", "header").codes).toEqual(["ALL"]);
    expect(mentionOf("US dollar", "cell")).toEqual({ codes: ["USD"], shared: [] });
  });

  it("ENG-05@engine FR 4: columns that differ in one row and are not proven are asked about", () => {
    const amounts = [column("Amount", ["-5", "-6", "-7"]), column("Amount 2", ["-5", "-6", "-8"])];
    const reading = decideAmounts({ amounts });
    expect(reading.column).toMatchObject({ basis: "open", alive: ["0", "1"] });
    expect(reading.rows.map((row) => [row.amount, row.marks[0]])).toEqual([
      [null, "amount-column-open"],
      [null, "amount-column-open"],
      [null, "amount-column-open"],
    ]);
    expect(amountQuestions(reading)[0]).toMatchObject({ field: "column", example: 2, withAccount: false });
    const equal = decideAmounts({ amounts: [amounts[0]!, { ...amounts[0]!, header: "Total" }] });
    expect(equal.column).toMatchObject({ basis: "proof", because: "same-in-all-rows" });
  });

  it("ENG-05@engine FR 4: the chain does not pick between columns that differ only where no link looks", () => {
    const other = ["-999", ...negated.slice(1)];
    const input = {
      amounts: [column("A", negated), column("B", other)],
      balances: balancesOf(SPENT),
      dateColumns: dates(8),
    };
    expect(decideAmounts(input).column.basis).toBe("open");
    // Nor when the other column lacks the very cell that sets them apart.
    const gap = { ...input, amounts: [column("A", [null, ...negated.slice(1)]), column("B", other)] };
    expect(decideAmounts(gap).column.basis).toBe("open");
  });

  it("ENG-05@engine FR 2: equal columns the chain cannot tell apart prove no code that only one of them says", () => {
    const twins = (first: string, second: string) =>
      decideAmounts({
        amounts: [column(first, negated), column(second, negated), column("Fee", PURCHASE)],
        balances: balancesOf(SPENT),
        dateColumns: dates(SPENT.length),
      });
    const reading = twins("Original amount", "SUM in EUR");
    expect([reading.column.because, reading.currency.value]).toEqual(["balance-chain", null]);
    expect(twins("SUM in EUR", "Total in EUR").currency.value).toBe("EUR");
  });

  it("ENG-05@engine FR 4: of equal columns the account's is named, and two account columns that differ are asked", () => {
    const named = decideAmounts({ amounts: [column("Total", ["1"]), column("Billing amount", ["1"])] });
    expect(named.column.value).toBe("1");
    const two = decideAmounts({ amounts: [column("Billing amount", ["1"]), column("Card currency", ["2"])] });
    expect([two.column.basis, two.column.value]).toEqual(["open", null]);
  });

  it("ENG-05@engine FR 3: a sign that does not fit spoils the code of the column the chain picked", () => {
    const reading = decideAmounts({
      amounts: [column("Amount (EUR)", negated), column("Fee", PURCHASE)],
      currencies: [
        texts(
          "Currency",
          negated.map(() => "$"),
        ),
      ],
      balances: balancesOf(SPENT),
      dateColumns: dates(SPENT.length),
    });
    expect([reading.column.because, reading.currency.value]).toEqual(["balance-chain", null]);
  });

  it("ENG-05@engine FR 3: variants go the chosen account first, the sign narrows them", () => {
    const variants = (chosenCurrency: string | null, country: string) =>
      decideAmounts({ amounts: [column("Amount", ["1"], "$")], chosenCurrency, country }).currency.alive;
    expect(variants("USD", "CA").slice(0, 2)).toEqual(["USD", "CAD"]);
    expect(variants(null, "DE")).not.toContain("EUR");
  });

  it("ENG-05@engine FR 2: an unknown code and a chosen account against all the file's codes are marked", () => {
    const reading = decideAmounts({
      amounts: [column("Amount", ["1", "2", "3"])],
      currencies: [texts("Currency", ["EUR", "GBP", "XYZ"])],
      chosenCurrency: "USD",
    });
    expect(reading.marks).toEqual(["codes-differ", "unknown-currency", "account-currency-differs"]);
  });

  it("ENG-05@engine FR 2, 4: two purchases or two purchase currencies are not guessed between", () => {
    const two = decideAmounts({
      amounts: [
        column("Billing amount", ["9"]),
        column("Original amount", ["1"]),
        column("Сума операції", ["2"]),
      ],
    });
    expect(two.rows[0]!.original).toBeNull();
    const split = decideAmounts({
      amounts: [column("Billing amount", ["9"]), column("Original amount", ["1"])],
      currencies: [texts("Original currency", ["GBP"]), texts("Валюта операції", ["USD"])],
    });
    expect(split.rows[0]!.original?.currency).toBeNull();
  });

  it("ENG-05@engine FR 4: a zero amount is not checked by a rate; another column drops the typed amounts", () => {
    const zero = decideAmounts({
      amounts: [column("Billing amount", ["0"]), column("Original amount", ["5"])],
      rates: [new Decimal("1.1")],
    });
    expect(zero.rows[0]!.marks).not.toContain("rate-mismatch");
    const open = decideAmounts({ amounts: [column("Amount", [null, "1"]), column("Total", [null, "2"])] });
    const typed = answerAmounts(answerAmounts(open, { field: "column", value: 0 }), {
      field: "amount",
      row: 0,
      value: new Decimal("7"),
    });
    expect(shown(typed.rows[0]!.amount)).toBe("7");
    expect(answerAmounts(typed, { field: "column", value: 1 }).rows[0]!.amount).toBeNull();
  });

  it("ENG-05@engine FR 4: a proof of the column refuses an answer against it", () => {
    const reading = decideAmounts({
      amounts: [column("A", PURCHASE), column("B", negated)],
      balances: balancesOf(SPENT),
      dateColumns: dates(8),
    });
    expect(() => answerAmounts(reading, { field: "column", value: 0 })).toThrow(AmountsError);
    expect(answerAmounts(reading, { field: "column", value: 1 })).toBe(reading);
  });

  it("ENG-05@engine FR 4: the rate is tried both ways with a tolerance of one percent", () => {
    const marked = (debited: string, rate: string) =>
      answered({
        amounts: [column("Original amount", ["100"]), column("Billing amount", [debited])],
        rates: [new Decimal(rate)],
      }).rows[0]!.marks.includes("rate-mismatch");
    expect([marked("92", "0.92"), marked("108.7", "0.92"), marked("92.9", "0.92")]).toEqual([
      false,
      false,
      false,
    ]);
    expect([marked("93", "0.92"), marked("110", "0.92")]).toEqual([true, true]);
  });

  it("refuses misaligned columns and an answer without a field; results are frozen", () => {
    expect(() => decideAmounts({ amounts: [] })).toThrow(AmountsError);
    expect(() => decideAmounts({ amounts: [column("A", ["1"])], balances: [] })).toThrow(AmountsError);
    const reading = decideAmounts({ amounts: [column("A", ["1"]), column("B", ["2"])] });
    expect(() => answerAmounts(reading, { field: "column", value: 2 })).toThrow(AmountsError);
    expect(() => answerAmounts(reading, { field: "currency", value: "ABC" })).toThrow(AmountsError);
    expect(
      Object.isFrozen(reading) && Object.isFrozen(reading.rows) && Object.isFrozen(reading.rows[0]),
    ).toBe(true);
  });

  it("IMP-06@engine AC5 (FR 3): the only amount beside a purchase currency is no debit in another currency", () => {
    const input: AmountsInput = {
      amounts: [column("Сума операції", ["12"])],
      currencies: [texts("Валюта операції", ["GBP"])],
      lines: ["Currency: EUR"],
      chosenCurrency: "EUR",
    };
    const answeredIn = (value: string) => answerAmounts(decideAmounts(input), { field: "currency", value });
    const [row] = answeredIn("EUR").rows;
    expect([row!.amount, shown(row!.original!.amount), row!.original!.currency, row!.marks]).toEqual([
      null,
      "12",
      "GBP",
      ["no-amount"],
    ]);
    const typed = answerAmounts(answeredIn("EUR"), { field: "amount", row: 0, value: new Decimal("14.02") });
    expect(shown(typed.rows[0]!.amount)).toBe("14.02");
    expect(shown(answeredIn("GBP").rows[0]!.amount)).toBe("12");
  });

  it("ENG-05@engine FR 2: a currency column not named as the account's never beats another code of the file", () => {
    const currency = (amounts: AmountsInput["amounts"]) =>
      decideAmounts({
        amounts,
        currencies: [
          texts(
            "Currency",
            SPENT.map(() => "USD"),
          ),
        ],
        lines: ["Account currency: UAH"],
        balances: balancesOf(SPENT),
        dateColumns: dates(8),
      }).currency.value;
    expect(currency([column("Amount", negated)])).toBeNull();
    expect(currency([column("Amount", negated), column("Amount 2", PURCHASE)])).toBeNull();
  });

  it("ENG-05@engine FR 4: with the balance before each operation a repeated amount picks no column", () => {
    const decide = (first: string, second: string, missing: number | null) => {
      const [a, b] = [first, second].map((list) => list.split(" ").map((amount) => `-${amount}`));
      let balance = new Decimal("1000");
      const balances = a!.map((amount, i) => {
        const printed = balance;
        balance = balance.plus(new Decimal(amount));
        return i === missing ? null : printed;
      });
      const amounts = [column("A", a!), column("B", b!)];
      return decideAmounts({ amounts, balances, dateColumns: dates(a!.length) }).column.basis;
    };
    expect(decide("18.4 5 7.25 31 2.5 11 9 40", "18.4 5 7.25 31 2.5 11 9 9", null)).toBe("open");
    // Each column has its own accidental witness.
    expect(decide("3 5 5 4 7 11 2 9 6 20", "3 5 6 3 7 11 2 9 6 6", 3)).toBe("open");
  });

  it("ENG-05@engine FR 3: a word that is also a code, or a sign of another currency, proves nothing", () => {
    const of = (line: string, beside?: string) =>
      decideAmounts({ amounts: [column("Amount", ["-5"], beside)], lines: [line] }).currency.value;
    for (const line of ["01.01.2026 - 31.01.2026 ALL ACCOUNTS", "Page 1 TRY AGAIN", "MONTHLY SVC FEE", "ALL"])
      expect(of(line), line).toBeNull();
    expect(of("Balance: 1 000,00 TRY")).toBe("TRY");
    expect(of("Currency: EUR", "₺")).toBeNull();
  });

  it("ENG-05@engine FR 2: another column opens the currency again", () => {
    const first = answerAmounts(answered(card), { field: "currency", value: "UAH" });
    expect(answerAmounts(first, { field: "column", value: 0 }).currency.basis).toBe("open");
    expect(answerAmounts(first, { field: "column", value: 1 }).currency.value).toBe("UAH");
  });

  it("ENG-05@engine FR 4: a purchase amount under another name is kept beside the billing amount", () => {
    for (const header of ["Transaction amount", "Purchase amount", "Сума покупки"]) {
      const [row] = answered({
        amounts: [column(header, ["20"]), column("Billing amount", ["23"])],
        currencies: [texts("Transaction currency", ["GBP"])],
      }).rows;
      expect([shown(row!.original?.amount), row!.original?.currency], header).toEqual(["20", "GBP"]);
    }
  });

  it("ENG-05@engine FR 2: a typed amount is corrected by a new answer, and another currency drops it", () => {
    const empty = decideAmounts({ amounts: [column("Amount", [null, "1"])] });
    const type = (reading: typeof empty, value: string) =>
      answerAmounts(reading, { field: "amount", row: 0, value: new Decimal(value) });
    const inEuros = answerAmounts(empty, { field: "currency", value: "EUR" });
    const corrected = type(type(inEuros, "7"), "8");
    expect(shown(corrected.rows[0]!.amount)).toBe("8");
    expect(answerAmounts(corrected, { field: "currency", value: "EUR" }).rows[0]!.amount).not.toBeNull();
    expect(answerAmounts(corrected, { field: "currency", value: "CHF" }).rows[0]!.amount).toBeNull();
    expect(() => answerAmounts(corrected, { field: "amount", row: 1, value: new Decimal("2") })).toThrow(
      AmountsError,
    );
  });

  it("IMP-06@engine FR 3: the purchase's currency says nothing against the chosen account", () => {
    const reading = decideAmounts({
      amounts: [column("Billing amount", ["9"])],
      currencies: [texts("Original currency", ["GBP"])],
      chosenCurrency: "EUR",
    });
    expect([reading.marks, reading.contradiction]).toEqual([[], null]);
  });

  it("IMP-06@engine FR 3: a purchase column taken from two amounts keeps a row of another currency open", () => {
    const amounts = [column("Сума операції", ["20", "35"]), column("Total", ["21", "36"])];
    const currencies = [texts("Валюта операції", ["EUR", "GBP"])];
    const chosen = answered({ amounts, currencies, lines: ["Currency: EUR"] }, 0);
    const { rows } = answerAmounts(chosen, { field: "currency", value: "EUR" });
    expect(rows.map((row) => [row.currency, ...row.marks])).toEqual([["EUR"], [null, "row-code-differs"]]);
  });

  it("IMP-06@engine FR 3: the only amount named as a conversion is asked, not proven", () => {
    const reading = decideAmounts({ amounts: [column("SUM in EUR", ["9"])] });
    expect(reading.column).toMatchObject({ basis: "open", alive: ["0"] });
    expect(reading.rows[0]!.amount).toBeNull();
  });

  it("ENG-05@engine FR 3: a chosen code outside ISO 4217 is never filled in", () => {
    const reading = decideAmounts({ amounts: [column("Amount", ["-5"])], chosenCurrency: "QQQ" });
    expect(amountQuestions(reading)).toEqual([expect.objectContaining({ prefill: null })]);
    expect(reading.currency.alive).not.toContain("QQQ");
  });

  it("tries no chain over more than the allowed number of columns", () => {
    const amounts = Array.from({ length: MAX_AMOUNT_COLUMNS + 1 }, (_, i) =>
      column(`C${i}`, i === 0 ? negated : PURCHASE),
    );
    expect(decideAmounts({ amounts, balances: balancesOf(SPENT), dateColumns: dates(8) }).column.basis).toBe(
      "open",
    );
  });

  it("reads the most columns a chain tries over 20 000 rows in bounded time", () => {
    const rows = Array.from({ length: 20_000 }, (_, i) => String((i % 97) + 1));
    const amounts = Array.from({ length: MAX_AMOUNT_COLUMNS }, (_, c) =>
      column(
        `C${c}`,
        rows.map((v, i) => (c === 0 ? `-${v}` : `-${((i + c) % 89) + 100}`)),
      ),
    );
    const input = { amounts, balances: balancesOf(rows), dateColumns: dates(rows.length) };
    const started = performance.now();
    expect(decideAmounts(input).column).toMatchObject({ value: "0", because: "balance-chain" });
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 60_000);

  it("reads 100 000 rows in linear time", () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => String((i % 97) + 1));
    const spent = balancesOf(rows);
    const started = performance.now();
    const reading = decideAmounts({
      amounts: [
        column(
          "Original amount",
          rows.map((_, i) => String((i % 97) + 2)),
        ),
        column(
          "Billing amount",
          rows.map((v) => `-${v}`),
        ),
      ],
      currencies: [
        texts(
          "Currency",
          rows.map(() => "EUR"),
        ),
      ],
      balances: spent,
      dateColumns: dates(rows.length),
      rates: rows.map(() => new Decimal("1")),
    });
    expect(reading.column).toMatchObject({ value: "1", because: "balance-chain" });
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 60_000);
});

describe("IMP-06@engine", () => {
  it("IMP-06@engine FR 3: the account amount is the row's amount, the purchase is kept beside it", () => {
    expect(headerKind("Billing amount")).toBe("account");
    expect(headerKind("Original amount")).toBe("original");
    expect(headerKind("SUM in EUR")).toBe("converted");
    const [row] = answered(card).rows;
    expect([shown(row!.amount), shown(row!.original!.amount), row!.original!.currency]).toEqual([
      "1000",
      "20",
      "EUR",
    ]);
  });

  it("IMP-06@engine AC4 (FR 3): the card amount is the amount, the conversion only checks it", () => {
    expect(decideAmounts(card).column).toMatchObject({ basis: "open", alive: ["1", "0", "2"] });
    const reading = answered(card);
    expect(reading.rows.map((row) => shown(row.amount))).toEqual(["1000", "1750"]);
    const inEuros = answered(
      {
        amounts: [column("Billing amount", ["100", "100"]), column("SUM in EUR", ["100.5", "120"])],
        lines: ["Currency: EUR"],
      },
      0,
    );
    expect(inEuros.rows.map((row) => row.marks.includes("rate-mismatch"))).toEqual([false, true]);
    // A conversion into a third currency is no check of an amount in another one.
    expect(reading.rows.flatMap((row) => row.marks)).not.toContain("rate-mismatch");
  });

  it("IMP-06@engine AC5 (FR 3): a purchase without an account amount is no operation until the person types it", () => {
    const input: AmountsInput = {
      amounts: [column("Original amount", ["12"]), column("Billing amount", [null])],
      currencies: [texts("Original currency", ["GBP"])],
      lines: ["Currency: EUR"],
    };
    const reading = answered(input);
    expect(reading.rows[0]!.amount).toBeNull();
    expect(reading.rows[0]!.marks).toContain("no-amount");
    expect(reading.rows[0]!.original!.currency).toBe("GBP");
    const typed = answerAmounts(reading, { field: "amount", row: 0, value: new Decimal("14.02") });
    expect(shown(typed.rows[0]!.amount)).toBe("14.02");
    const only = decideAmounts({ amounts: [column("Original amount", ["12"])] });
    expect(only.column.basis).toBe("open");
    expect(only.rows[0]!.amount).toBeNull();
  });

  it.each([5, 19])("IMP-06@engine FR 3: issue #2505, billing empty in %i of 20 rows stays empty", (empty) => {
    expect(decideAmounts(billing(empty)).column).toMatchObject({ basis: "open", alive: ["1", "0"] });
    // An answer given on a row with a billing amount extends to no row where it is empty.
    const reading = answered(billing(empty));
    expect(reading.rows.filter((row) => row.amount === null)).toHaveLength(empty);
    reading.rows.forEach((row, i) => {
      expect(shown(row.amount)).toBe(i < empty ? null : `${i + 9}`);
      expect(row.marks.includes("no-amount")).toBe(i < empty);
      expect(shown(row.original!.amount)).toBe(`${i + 10}.5`);
    });
    const inEuros = answerAmounts(reading, { field: "currency", value: "EUR" });
    expect(inEuros.rows.filter((row) => row.amount === null)).toHaveLength(empty);
    expect(() => answerAmounts(inEuros, { field: "amount", row: 19, value: new Decimal("1") })).toThrow(
      AmountsError,
    );
    const typed = answerAmounts(inEuros, { field: "amount", row: 0, value: new Decimal("3") });
    expect(typed.rows.filter((row) => row.amount === null)).toHaveLength(empty - 1);
  });
});
