import { describe, expect, it } from "vitest";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { leaveOutSummaryOf } from "./leave-out.ts";
import { fileRows } from "./apply.ts";
import type { Decided, FilePlan, FileReview } from "./review.ts";

/**
 * IMP-01@PoC FR 11: what «виключити всі рядки з помилкою» takes from each account — a file with several accounts, an
 * amount with no known currency, a row with neither date nor amount. Synthetic rows only.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const CARD = "00000000-0000-4000-8000-0000000000a2";

const event = (row: number, account: string, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  account,
  date: null,
  valueDate: null,
  currency: "USD",
  legs: [{ amount: "-10.00", currency: "USD" }],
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

const review = {
  batchFileId: FILE,
  batchId: BATCH,
  accountId: null,
  accountCurrency: null,
  suggestedAccountId: null,
  checks: {
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [] },
    clarifications: [],
    flags: [],
    accounts: {
      source: "column",
      unassigned: 0,
      accounts: [
        { key: "a0", name: "Вигадана картка", source: "column", currency: "USD", period: null, rowCount: 2 },
        { key: "a1", name: "Вигадана готівка", source: "column", currency: null, period: null, rowCount: 2 },
      ],
    },
  } as unknown as StatementChecks,
} as unknown as FileReview;

const events = [
  event(2, "a0"),
  event(3, "a0", { legs: [{ amount: "25.50", currency: "USD" }] }),
  // The file says nothing: the currency of the account the import makes is lent. The next row's must be asked.
  event(4, "a1", { currency: null, legs: [{ amount: "-1.00", currency: null }] }),
  event(5, "a1", { currency: null, legs: [{ amount: "-2.00", currency: null }], currencyAbsent: true }),
];

const decisions = [
  ["a0", { action: "existing", accountId: CARD }],
  ["a1", { action: "create", name: "Нова готівка", currency: "USD" }],
].map(([account, over]) => ({
  slot: `file-account:${FILE}:${account as string}`,
  fileId: FILE,
  decision: { kind: "file-account", fileId: FILE, account, ...(over as object) },
  decidedBy: "u",
  decidedAt: new Date("2026-11-20T10:00:00Z"),
})) as unknown as Decided[];

const tx = {
  findBatch: async () => ({ id: BATCH, state: "parsed" }),
  reviews: async () => [review],
  decisions: async () => decisions,
  parses: async () => [{ batchFileId: FILE, parseId: "p", state: "parsed", rowsSealed: new Uint8Array() }],
} as unknown as Parameters<typeof leaveOutSummaryOf>[0];

const open = async () => new TextEncoder().encode(JSON.stringify({ events: { events }, analysis: {} }));

describe("IMP-01@poc FR 11: the summary of the rows to leave out", () => {
  it("IMP-01@poc FR 11: each account is named with its own sums, money in apart from money out; an amount with no currency is counted, not summed", async () => {
    const summary = await leaveOutSummaryOf(tx, open, BATCH);
    expect(summary.rowCount).toBe(4);
    expect(summary.accounts).toEqual([
      {
        fileId: FILE,
        accountId: CARD,
        name: "Вигадана картка",
        rows: 2,
        sums: [{ currency: "USD", income: "25.5", expense: "-10" }],
        unknownAmountRows: 0,
        unknownCurrencyRows: 0,
      },
      {
        fileId: FILE,
        accountId: expect.any(String),
        name: "Нова готівка",
        rows: 2,
        sums: [{ currency: "USD", income: "0", expense: "-1" }],
        unknownAmountRows: 0,
        unknownCurrencyRows: 1,
      },
    ]);
  });

  it("IMP-01@poc FR 11: a row with neither a date nor a readable amount says both are missing", () => {
    const plan = { excluded: [], flipped: [], readings: [] } as unknown as FilePlan;
    expect(fileRows([{ ...events[0]!, legs: [] }], plan, review).issues).toEqual([
      { row: 2, issue: "unreadable", detail: "no-date-amount" },
    ]);
  });
});
