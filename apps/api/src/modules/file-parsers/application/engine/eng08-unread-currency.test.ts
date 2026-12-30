// ENG-05@engine FR 5, FR 10, ENG-08@engine FR 4: while the sum is not chosen, the currency column alone says what the
// account is in, and only where it cannot be the purchase's. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";
import type { EngineInput } from "./types.ts";

const INPUT: EngineInput = { uploadedOn: "2026-07-01", account: null };
const HEADER = "Buchungstag;Verwendungszweck;Betrag;Währung;Saldo";
/** Balances that follow no sum, so neither «Betrag» nor «Saldo» is proven. */
const statement = (currency: (at: number) => string = () => "EUR"): Uint8Array =>
  new TextEncoder().encode(
    [
      HEADER,
      ...Array.from({ length: 6 }, (_, at) =>
        [`${13 + at}.05.2026`, `Laden ${at}`, `-${at + 1}0,00`, currency(at), `${500 - at * 7},00`].join(";"),
      ),
    ].join("\n"),
  );
const told = (bytes: Uint8Array) => {
  const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
  expect(reading.open.map((f) => f.field)).toContain("amount");
  expect(reading.tables.flatMap((table) => table.operations)).toEqual([]);
  return statementOfEngine(parseStatement(bytes), reading, null).parsed;
};

describe("ENG-05@engine FR 5: the account's currency of rows not read yet", () => {
  it("is the one code the currency column prints in every row, and no row takes it", () => {
    const { checks, events } = told(statement());
    expect(checks.currency).toBe("EUR");
    expect(checks.currencies).toBeUndefined();
    expect(events.events.every((e) => e.currency === null && e.legs.length === 0)).toBe(true);
  });

  it.each([
    ["one row differs", (at: number) => (at === 3 ? "CHF" : "EUR")],
    ["one row is empty", (at: number) => (at === 3 ? "" : "EUR")],
  ])("is not told where %s", (_, currency) => {
    expect(told(statement(currency)).checks.currency).toBeNull();
  });

  it.each([
    ["the purchase's own column", "Original amount;Original currency;Amount"],
    ["a column beside another money", "Amount;Currency;Charged"],
  ])("is not told of %s", (_, columns) => {
    const bytes = new TextEncoder().encode(
      [
        `Date;Description;${columns}`,
        ...Array.from({ length: 6 }, (_, at) =>
          [`${13 + at}.05.2026`, `Shop ${at}`, `-${at + 1}0.00`, "USD", `-${at + 1}7.35`].join(";"),
        ),
      ].join("\n"),
    );
    expect(told(bytes).checks.currency).toBeNull();
  });
});
