import { describe, expect, it } from "vitest";
import type { StatementAnalysis, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { fileRows } from "./apply.ts";
import { reviewRows } from "./review-rows.ts";
import { readiness, type FilePlan, type FileReview } from "./review.ts";

/**
 * IMP-01@PoC FR 16, AC8: a row the bank marks «в обробці» or «невдалий» has the informational mark «В обробці» /
 * «Невдала»; it blocks no apply and does not make the row «потребує перегляду». Owner decision 2026-11-29: a «Невдала»
 * row creates no transaction and is counted apart; a «В обробці» row is applied with its mark. Synthetic rows only.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const AT = new Date("2026-11-20T10:00:00Z");
const event = (row: number, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount: "-10.00", currency: "EUR" }],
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
const analysis = {
  table: { headerRow: 1, dataRows: 0, evidence: [] },
  columns: [],
  dates: null,
  numbers: null,
  sign: null,
  currency: { mode: "unknown", code: null, evidence: [] },
} as unknown as StatementAnalysis;
const review: FileReview = {
  batchFileId: FILE,
  batchId: "00000000-0000-4000-8000-0000000000b1",
  accountId: "00000000-0000-4000-8000-0000000000a1",
  accountCurrency: "EUR",
  suggestedAccountId: null,
  checks: {
    currency: "EUR",
    figures: {
      opening: null,
      closing: null,
      debitTotal: null,
      creditTotal: null,
      operations: null,
      period: null,
      currency: null,
      rows: [],
    },
    controls: [],
    bounds: { start: null, end: null, opening: null, closing: null, currency: "EUR" },
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [], card: null },
    clarifications: [],
    flags: [],
  } as unknown as StatementChecks,
  history: {
    status: "unknown",
    range: null,
    previousClosing: null,
    newOpening: null,
    difference: null,
    currency: "EUR",
  },
  previousFileId: null,
  recordedAt: AT,
};
const events = [event(2), event(3, { bankStatus: "processing" }), event(4, { bankStatus: "failed" })];

describe("IMP-01@PoC AC8, FR 16: the bank's status marks a row and blocks nothing", () => {
  it("IMP-01@PoC AC8 (marks only): a row the bank marks «в обробці» has the mark processing and the state «гаразд», not «потребує перегляду»", () => {
    const plan = readiness([review], []).files[0]!;
    const rows = reviewRows(events, analysis, review, [], plan);
    expect(rows.map((r) => [r.row, r.bankStatus, r.state])).toEqual([
      [2, null, "ok"],
      [3, "processing", "ok"],
      [4, "failed", "ok"],
    ]);
  });

  it("IMP-01@PoC FR 16 (marks only): the marks do not block the apply — the batch stays ready and no row is refused", () => {
    const decided = readiness([review], []);
    expect(decided.ready).toBe(true);
    const forApply = review as Pick<FileReview, "accountCurrency" | "checks">;
    const plan: FilePlan = { ...decided.files[0]!, fileId: "f" };
    const out = fileRows(events, plan, forApply);
    expect(out.issues).toEqual([]);
    expect(out.rows.map((r) => r.row)).toContain(3);
  });

  it("IMP-01@PoC FR 16 «Невдала» part, IMP-08@main-flows AC19: a row the bank marks «failed» is written as no transaction, a «в обробці» row is written as before", () => {
    const decided = readiness([review], []);
    const forApply = review as Pick<FileReview, "accountCurrency" | "checks">;
    const plan: FilePlan = { ...decided.files[0]!, fileId: "f" };
    const out = fileRows(events, plan, forApply);
    expect(out.rows.map((r) => r.row)).toEqual([2, 3]);
    expect(out.failed).toBe(1);
    expect(out.issues).toEqual([]);
  });

  it("IMP-01@PoC FR 16 «Невдала» part: a «failed» row that cannot be read is no refusal of the apply, and a row left out by the user is not counted as failed", () => {
    const decided = readiness([review], []);
    const forApply = review as Pick<FileReview, "accountCurrency" | "checks">;
    const plan: FilePlan = { ...decided.files[0]!, fileId: "f", excluded: [5] };
    const out = fileRows(
      [
        event(4, { bankStatus: "failed", legs: [], date: null }),
        event(5, { bankStatus: "failed" }),
        event(6),
      ],
      plan,
      forApply,
    );
    expect(out.issues).toEqual([]);
    expect(out.rows.map((r) => r.row)).toEqual([6]);
    expect(out.failed).toBe(1);
    expect(out.excluded).toBe(1);
  });
});
