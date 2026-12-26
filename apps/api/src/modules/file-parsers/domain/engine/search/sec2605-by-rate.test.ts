// Security review of #2605 (ENG-06 FR 9): what the file prints is never replaced by a guess. Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { input, lines } from "./fixtures.test-helper.ts";
import { searchTable, type TableAnswers } from "./search.ts";

const read = (cells: string[][], amount: number | { out: number; in: number }, value?: string) => {
  const own = input(cells, { chosenCurrency: "EUR", lines: ["Account EUR"] });
  const answers: TableAnswers = {
    table: own.table.firstRecord,
    roles: { amount, balance: null },
    currency: { kind: "one", code: "EUR" },
    direction: [{ field: "table", value: "as-marked" }],
    ...(value && { debited: [{ record: 3, value: new Decimal(value), rateDate: "2026-01-15" }] }),
  };
  return searchTable({ ...own, answers });
};
const refused = expect.objectContaining({ code: "ANSWER_INVALID" });

describe("a sum by a rate against what the file prints", () => {
  it.each([
    [
      "a column of words",
      5,
      lines(
        "Date; Type; Text; Original amount; Original currency; Billing amount",
        "13.01.2026; Debit; a; 12,00; EUR; 12,00",
        "14.01.2026; Debit; b; 15,00; EUR; 15,00",
        "15.01.2026; Credit; refund; 20,00; CHF; ",
      ),
    ],
    [
      "words beside the numbers",
      4,
      lines(
        "Date; Text; Original amount; Original currency; Billing amount",
        "13.01.2026; a; 12,00 DR; EUR; 12,00 DR",
        "14.01.2026; b; 15,00 DR; EUR; 15,00 DR",
        "15.01.2026; refund; 20,00 CR; CHF; ",
      ),
    ],
    [
      "a word beside the purchase alone",
      4,
      lines(
        "Date; Text; Original amount; Original currency; Billing amount",
        "13.01.2026; a; 12,00; EUR; 12,00",
        "14.01.2026; b; 15,00; EUR; 15,00",
        "15.01.2026; c; 20,00 DR; CHF; ",
      ),
    ],
  ])("ENG-06@engine FR 9: %s says the direction, the purchase lends no sign", (_, amount, cells) => {
    expect(read(cells, amount).money!.typable).toEqual([3]);
    expect(read(cells, amount).money!.byRate).toEqual([]);
    expect(() => read(cells, amount, "-21.37")).toThrow(refused);
  });

  it.each([
    "Amount incl. fee EUR",
    "Total with commission",
    "Charged incl. fee EUR",
    "Debited with fee",
    "Billed incl. commission",
    "Списано з урахуванням комісії",
  ])("ENG-06@engine FR 9: the debit printed under «%s» is not replaced by a rate", (name) => {
    const cells = lines(
      `Date; Text; Amount; Currency; ${name}`,
      "13.01.2026; a; -12,00; EUR; -12,00",
      "14.01.2026; b; -7,00; EUR; -7,00",
      "15.01.2026; c; -20,00; CHF; -18,40",
    );
    expect(read(cells, 2).money!.byRate).toEqual([]);
    expect(() => read(cells, 2, "-21.37")).toThrow(refused);
  });

  it.each(["Fee", "Commission EUR", "Комісія", "Exchange rate"])(
    "ENG-06@engine FR 9: a figure under «%s» is no sum of the account",
    (name) => {
      const cells = lines(
        `Date; Text; Amount; Currency; ${name}`,
        "13.01.2026; a; -12,00; EUR; ",
        "14.01.2026; b; -7,00; EUR; ",
        "15.01.2026; c; -20,00; CHF; 0,40",
      );
      expect(read(cells, 2).money!.byRate.map(({ record }) => record)).toEqual([3]);
    },
  );

  it.each(["-21.37", "21.37"])("ENG-06@engine FR 9: %s for a row of unknown sign is refused", (value) => {
    const cells = lines(
      "Date; Text; Original amount; Original currency; Billing amount",
      "13.01.2026; a; 12,00; EUR; -12,00",
      "14.01.2026; b; -15,00; EUR; -15,00",
      "15.01.2026; c; 20,00; CHF; ",
    );
    expect(read(cells, 4).money!.byRate).toEqual([]);
    expect(() => read(cells, 4, value)).toThrow(refused);
  });

  it("ENG-06@engine FR 9: beside a debit and a credit column an unsigned purchase lends no sign", () => {
    const cells = lines(
      "Date; Text; Original amount; Original currency; Debit; Credit",
      "13.01.2026; a; 12,00; EUR; 12,00; ",
      "14.01.2026; b; 0,00; EUR; ; 0,00",
      "15.01.2026; c; 20,00; CHF; ; ",
      "16.01.2026; d; 15,00; EUR; 15,00; ",
    );
    const result = read(cells, { out: 4, in: 5 });
    expect(result.money!.typable).toEqual([3]);
    expect(result.money!.byRate).toEqual([]);
  });

  it.each([
    [
      "signs that differ from row to row",
      4,
      lines(
        "Date; Text; Original amount; Original currency; Billing amount",
        "13.01.2026; a; -15,00; EUR; -15,00",
        "14.01.2026; b; 12,00; EUR; -12,00",
        "15.01.2026; c; 20,00; CHF; ",
      ),
    ],
    [
      "a zero in the column of the account",
      4,
      lines(
        "Date; Text; Original amount; Original currency; Billing amount",
        "13.01.2026; a; -15,00; EUR; -15,00",
        "14.01.2026; b; -12,00; EUR; -12,00",
        "15.01.2026; c; -20,00; CHF; 0,00",
      ),
    ],
    [
      "a column that looks like money and is not read",
      2,
      lines(
        "Date; Text; Amount; Currency; Settled",
        "13.01.2026; a; -15,00; EUR; 15,00 (final)",
        "14.01.2026; b; -12,00; EUR; 12,00 (final)",
        "15.01.2026; c; -20,00; CHF; 18,40 (final)",
      ),
    ],
    [
      "a sign of another money beside the number",
      2,
      lines(
        "Date; Text; Amount; Currency",
        "13.01.2026; a; -15,00; EUR",
        "14.01.2026; b; -12,00; EUR",
        "15.01.2026; c; -20,00 $; CHF",
      ),
    ],
  ])("ENG-06@engine FR 9: %s leaves the row to a person", (_, amount, cells) => {
    expect(read(cells, amount).money!.typable).toEqual([3]);
    expect(read(cells, amount).money!.byRate).toEqual([]);
    expect(() => read(cells, amount, "-21.37")).toThrow(refused);
  });
});
