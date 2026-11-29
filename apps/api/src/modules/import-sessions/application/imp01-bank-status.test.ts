import { describe, expect, it } from "vitest";
import type { StatementAnalysis, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { fileRows } from "./apply.ts";
import { reviewRows } from "./review-rows.ts";
import { readiness, type FilePlan, type FileReview } from "./review.ts";

/**
 * IMP-01@PoC FR 16, AC8: a row the bank marks «в обробці» or «невдалий» has the informational mark «В обробці» /
 * «Невдала»; it blocks no apply and does not make the row «потребує перегляду». What a «Невдала» row does in the ledger
 * is an open owner question: nothing here asserts it. Synthetic rows only.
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
  it("IMP-01@PoC AC8 (marks only; the ledger behaviour of a failed row is an open owner question): a row the bank marks «в обробці» has the mark processing and the state «гаразд», not «потребує перегляду»", () => {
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
});
