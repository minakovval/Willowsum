import { describe, expect, it } from "vitest";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { leaveOutSummaryOf } from "./leave-out.ts";
import { readiness, slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

/**
 * Security review of #2437 (IMP-01@PoC FR 11): the sums of the rows to leave out are the amounts the apply would move,
 * and bringing a row back never changes its sign. Synthetic rows only.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const CARD = "00000000-0000-4000-8000-0000000000a2";

const event = (row: number, amount: string | null, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: null,
  valueDate: null,
  currency: "EUR",
  legs: amount === null ? [] : [{ amount, currency: "EUR" }],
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

const review = (rows: readonly number[], unconfirmed: readonly number[], clarifications: unknown[] = []) =>
  ({
    batchFileId: FILE,
    batchId: BATCH,
    accountId: CARD,
    accountCurrency: "EUR",
    suggestedAccountId: null,
    checks: {
      currency: "EUR",
      account: { status: "match", reasons: [] },
      signs: {
        rows: rows.map((row) => ({ row, basis: "majority", confidence: 0.5, confirmed: false })),
        unconfirmed,
      },
      clarifications,
      flags: [],
    },
  }) as unknown as FileReview;

const decided = (inputs: readonly DecisionInput[]): Decided[] =>
  inputs.map((d) => ({
    slot: slotOf(d),
    fileId: d.fileId,
    decision: d as Decided["decision"],
    decidedBy: "u",
    decidedAt: new Date("2026-11-20T10:00:00Z"),
  }));

const summary = (events: readonly StatementEvent[], r: FileReview, decisions: readonly Decided[]) =>
  leaveOutSummaryOf(
    {
      findBatch: async () => ({ id: BATCH, state: "parsed" }),
      reviews: async () => [r],
      decisions: async () => decisions,
      parses: async () => [
        { batchFileId: FILE, parseId: "p", state: "parsed", rowsSealed: new Uint8Array() },
      ],
    } as unknown as Parameters<typeof leaveOutSummaryOf>[0],
    async () => new TextEncoder().encode(JSON.stringify({ events: { events }, analysis: { columns: [] } })),
    BATCH,
  );

const FLIP: DecisionInput = { kind: "group", fileId: FILE, group: "review", action: "flip-sign" };

describe("sec #2437: the sums of the rows to leave out", () => {
  it("IMP-01@poc FR 11: a flipped row is summed with the sign the apply writes", async () => {
    const out = await summary([event(2, "-10.00")], review([2], [2]), decided([FLIP]));
    expect(out.accounts[0]!.sums).toEqual([{ currency: "EUR", income: "10", expense: "0" }]);
  });

  it("IMP-01@poc FR 11: the chosen reading is summed, and a fee apart from the amount is in the sum", async () => {
    const question = {
      kind: "amount",
      row: 2,
      cell: "1.25",
      readings: [
        { decimal: ".", value: "1.25" },
        { decimal: ",", value: "125" },
      ],
    };
    const chosen = decided([
      {
        kind: "reading",
        fileId: FILE,
        row: 2,
        value: "125",
        decimal: ",",
        applyToFile: false,
      } as DecisionInput,
      { kind: "row", fileId: FILE, row: 2, action: "accept" },
    ]);
    const fee = { fee: { amount: "2.00", currency: "EUR" }, feeIncluded: false } as Partial<StatementEvent>;
    const out = await summary(
      [event(2, "-1.25"), event(3, "-5.00", fee)],
      review([2, 3], [], [question]),
      chosen,
    );
    expect(out.accounts[0]!.sums).toEqual([{ currency: "EUR", income: "0", expense: "-132" }]);
  });

  it("IMP-01@poc FR 11: a row with no amount, or one that is no number, is unknown, never zero", async () => {
    const out = await summary([event(2, null), event(3, "abc")], review([], []), []);
    expect(out.accounts[0]).toMatchObject({
      rows: 2,
      sums: [],
      unknownAmountRows: 2,
      unknownCurrencyRows: 0,
    });
  });
});

describe("sec #2437: a row brought back", () => {
  // Fails until fix.patch of the review is applied; then `it`.
  it("IMP-05@poc FR 10: «повернути» after «виключити» keeps the sign flipped for its group", () => {
    const back = decided([FLIP, { kind: "row", fileId: FILE, row: 2, action: "include" }]);
    expect(readiness([review([2, 3], [2, 3])], back).files[0]).toMatchObject({
      excluded: [],
      flipped: [2, 3],
    });
  });

  it("IMP-05@poc FR 10: «повернути» still wins over a group «виключити»", () => {
    const back = decided([
      { kind: "group", fileId: FILE, group: "review", action: "exclude" },
      { kind: "row", fileId: FILE, row: 2, action: "include" },
    ]);
    expect(readiness([review([2, 3], [2, 3])], back).files[0]).toMatchObject({ excluded: [3], flipped: [] });
  });
});
