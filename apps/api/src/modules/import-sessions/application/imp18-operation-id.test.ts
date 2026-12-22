import { describe, expect, it } from "vitest";
import { operationKey } from "../../duplicate-matching/index.ts";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { fileRows, importedRowInput } from "./apply.ts";
import type { FilePlan, FileReview } from "./review.ts";

/** IMP-18@import FR 4: the identifier a reader gives reaches the plan and the transaction. Synthetic rows. */
const event = (row: number, over: Partial<StatementEvent>): StatementEvent => ({
  row,
  date: "2026-06-12",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount: "-3.50", currency: "EUR" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: "Synthetic coffee",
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
const review = {
  accountId: "0b8a2f8e-5c1d-4b7a-9a3e-1f2d3c4b5a69",
  accountCurrency: "EUR",
  checks: { currency: "EUR" },
} as unknown as Pick<FileReview, "accountId" | "accountCurrency" | "checks">;

describe("IMP-18@import FR 4: the operation identifier of a parsed row", () => {
  it("IMP-18@import FR 4: its digest goes with the row into the plan and into the write", () => {
    const out = fileRows([event(1, { operationId: "FITID-000001" })], plan, review);
    expect(out.rows[0]!.operationKey).toBe(operationKey("FITID-000001"));
    expect(importedRowInput("f", "a", out.rows[0]!).operationKey).toBe(operationKey("FITID-000001"));
  });

  it("IMP-18@import FR 4: a CSV reference is not an identifier — none is made of it", () => {
    const out = fileRows([event(1, { reference: "DOC-7" })], plan, review);
    expect(out.rows[0]!.operationKey).toBeUndefined();
    expect(importedRowInput("f", "a", out.rows[0]!)).not.toHaveProperty("operationKey");
  });

  it("IMP-18@import FR 4: a «Невдала» row carries its identifier into the plan", () => {
    const out = fileRows([event(1, { operationId: "FITID-000001", bankStatus: "failed" })], plan, review);
    expect(out.failedRows.map((r) => r.operationKey)).toEqual([operationKey("FITID-000001")]);
  });
});
