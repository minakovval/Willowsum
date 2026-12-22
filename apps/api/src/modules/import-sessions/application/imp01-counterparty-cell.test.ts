import { describe, expect, it } from "vitest";
import type { StatementAnalysis, StatementEvent } from "../../file-parsers/index.ts";
import { fileRows, importedRowInput } from "./apply.ts";
import { maskCounterparty } from "./counterparty-cell.ts";
import { errorRowsOf } from "./error-file.ts";
import { maskedAnalysis } from "./review-rows.ts";
import type { FilePlan, FileReview } from "./review.ts";

/** IMP-01@import FR 24, IMP-14@import FR 1: identifiers a file's rows bring. Every value is synthetic. */
const IBAN = "GB82 WEST 1234 5698 7654 32";

const event = (row: number, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount: "-22.50", currency: "EUR" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетичний рядок ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
  ...over,
});
const plan: FilePlan = {
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};
const review = (bankInDirectory?: boolean) =>
  ({
    accountCurrency: "EUR",
    checks: {
      currency: "EUR",
      ...(bankInDirectory === undefined ? {} : { detected: { bank: "Синтетичний банк", bankInDirectory } }),
    },
  }) as unknown as FileReview;
const cells = (values: readonly (string | null)[], bankInDirectory?: boolean) =>
  fileRows(
    values.map((counterparty, i) => event(i + 1, { counterparty })),
    plan,
    review(bankInDirectory),
  ).rows.map((r) => {
    const { counterparty, identifiers } = importedRowInput("f", "a", r);
    return { counterparty, identifiers };
  });

describe("IMP-01@import FR 24: a counterparty cell that is an identifier", () => {
  it("IMP-01@import AC22: an IBAN goes on whole for sealing, and as its last 4 characters in the text", () => {
    expect(cells([IBAN])).toEqual([
      { counterparty: "…5432", identifiers: { iban: "GB82WEST12345698765432" } },
    ]);
  });

  it("IMP-01@import AC23: in a Ukrainian bank's file a ЄДРПОУ stays in full, a 10-digit code of a person does not", () => {
    expect(cells(["12345678", "1234567890"], true)).toEqual([
      { counterparty: "12345678", identifiers: { code: { value: "12345678", edrpou: true } } },
      { counterparty: "…7890", identifiers: { code: { value: "1234567890", edrpou: true } } },
    ]);
  });

  it("IMP-01@import AC27: a DNI and 8 digits with a wrong check digit are masked even in a Ukrainian bank's file", () => {
    expect(cells(["00000000T", "12345679"], true).map((r) => r.counterparty)).toEqual(["…000T", "…5679"]);
  });

  it("IMP-01@import AC28: 8 digits that satisfy the check digit are masked in another bank's file, and without a bank", () => {
    for (const bank of [false, undefined])
      expect(cells(["12345678"], bank)).toEqual([
        { counterparty: "…5678", identifiers: { code: { value: "12345678", edrpou: false } } },
      ]);
  });

  it("IMP-01@import FR 24: a name, also one with digits in it, brings no identifier and is untouched", () => {
    expect(cells(["ТОВ Ромашка", "SYNTH CAFE 12345678", null])).toEqual([
      { counterparty: "ТОВ Ромашка", identifiers: undefined },
      { counterparty: "SYNTH CAFE 12345678", identifiers: undefined },
      { counterparty: null, identifiers: undefined },
    ]);
  });

  it("IMP-01@import FR 24: the examples of the counterparty column are masked, those of another column are not", () => {
    const column = (value: string) => ({
      index: 0,
      header: "Колонка",
      role: {
        chosen: { value, examples: [{ cell: "1234567890", reads: "1234567890" }] },
        alternatives: [],
        evidence: [{ example: "1234567890" }],
      },
    });
    const masked = maskedAnalysis({
      table: { evidence: [] },
      columns: [column("counterparty"), column("amount")],
      currency: { evidence: [] },
    } as unknown as StatementAnalysis);
    expect(JSON.stringify(masked.columns[0])).not.toContain("1234567890");
    expect(masked.columns[0]!.role.chosen.examples).toEqual([{ cell: "…7890", reads: "…7890" }]);
    expect(masked.columns[1]!.role.chosen.examples).toEqual([{ cell: "1234567890", reads: "1234567890" }]);
    expect(maskCounterparty(null)).toBeNull();
  });
});

describe("IMP-14@import FR 1: the error file's free text", () => {
  it("IMP-14@import AC7: an IBAN or an account number in the description, category and tags keeps its last 4 characters", () => {
    const [row] = errorRowsOf(
      [
        event(1, {
          legs: [],
          flags: ["amount-unreadable"],
          counterparty: IBAN,
          description: `Переказ на ${IBAN}`,
          category: `Рахунок ${IBAN}`,
          tags: "26001234567890",
        }),
      ],
      plan,
      review(),
    );
    expect(row).toMatchObject({
      description: "Переказ на …5432",
      category: "Рахунок …5432",
      tags: "…7890",
    });
    // No column for the counterparty's IBAN or code.
    expect(Object.keys(row!).filter((k) => /counterparty|iban|code/i.test(k))).toEqual([]);
    expect(JSON.stringify(row)).not.toMatch(/WEST|26001234/);
  });
});
