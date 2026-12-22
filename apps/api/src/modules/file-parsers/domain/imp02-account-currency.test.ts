import { describe, expect, it } from "vitest";
import { accountCurrencies, type CurrencyRow } from "./account-currency.ts";

/** The order of the sources of an account's currency, one row of the table per rule. Invented rows. */
const row = (equalIn: string | null, printed: string | null = null, card = true): CurrencyRow => ({
  account: "",
  card,
  equalIn,
  printed,
});
const times = (n: number, r: CurrencyRow): CurrencyRow[] => Array.from({ length: n }, () => r);
const read = (rows: readonly CurrencyRow[], header: string | null = null, account: string | null = null) => {
  const { code, derived, printedByRow } = accountCurrencies(rows, header, account).get("")!;
  return [code, derived, printedByRow];
};

describe("IMP-02@main-flows FR 1: the sources of an account's currency, in order", () => {
  it.each<[string, readonly CurrencyRow[], string | null, string | null, unknown[]]>([
    ["the full column wins over the header", times(2, row(null, "AED")), "EUR", "UAH", ["AED", false, true]],
    [
      "a full column of two codes names none",
      [row(null, "AED"), row(null, "EUR")],
      null,
      "AED",
      [null, false, true],
    ],
    [
      "a full column against an equal row",
      [row("USD", "AED"), row(null, "AED")],
      null,
      null,
      [null, false, true],
    ],
    [
      "a full column that one of two equal rows denies",
      [row("AED", "AED"), row("USD", "AED")],
      null,
      null,
      [null, false, true],
    ],
    [
      "a row without a card amount needs no code",
      [row(null, "AED"), row(null, null, false)],
      null,
      null,
      ["AED", false, true],
    ],
    [
      "no card amount at all: the printed code is no full column",
      times(2, row(null, "AED", false)),
      "EUR",
      null,
      ["EUR", false, false],
    ],
    [
      "a sparse column against three equal rows",
      [...times(3, row("UAH")), row(null, "EUR")],
      null,
      null,
      [null, false, false],
    ],
    [
      "a sparse column of two codes says nothing",
      [...times(3, row("UAH")), row(null, "EUR"), row(null, "USD")],
      null,
      null,
      ["UAH", true, false],
    ],
    [
      "equal rows in two currencies are not settled by the caller's account",
      [...times(3, row("UAH")), row("EUR")],
      null,
      "UAH",
      [null, false, false],
    ],
    ["no source in the file: the caller's account", [row(null)], null, "UAH", ["UAH", false, false]],
  ])("IMP-02@main-flows FR 1: %s", (_, rows, header, account, expected) => {
    expect(read(rows, header, account)).toEqual(expected);
  });
});
