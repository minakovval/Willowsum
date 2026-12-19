import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
import type { FileChecks } from "./account-balances.ts";
import { maskedChecks } from "./decisions.ts";
import type { FileReview } from "./review.ts";

/**
 * IMP-04@main-flows FR 3: the earlier accounts of a re-imported table reach the «Рахунки» step (`previousAccountId`)
 * only for the file's own account keys, and only as well-formed ids. Pure; synthetic checks.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const MINE = "00000000-0000-4000-8000-0000000000a1";
const CASH = "00000000-0000-4000-8000-0000000000a2";

const acc = (key: string, name: string) => ({
  key,
  name,
  source: "column",
  currency: "UAH",
  period: { from: "2026-03-01", to: "2026-03-31" },
  rowCount: 2,
});

function review(previousAccounts: unknown, accounts = true): FileReview {
  const checks = {
    currency: "UAH",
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
    bounds: { start: null, end: null, opening: null, closing: null, currency: "UAH" },
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [], card: null },
    clarifications: [],
    flags: [],
    ...(accounts
      ? {
          accounts: {
            source: "column",
            accounts: [acc("a0", "Картка"), acc("a1", "Готівка")],
            unassigned: 0,
          },
        }
      : {}),
    ...(previousAccounts === undefined ? {} : { previousAccounts }),
  } as unknown as StatementChecks;
  return {
    batchFileId: FILE,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId: null,
    accountCurrency: "UAH",
    suggestedAccountId: null,
    checks,
    history: {
      status: "unknown",
      range: null,
      previousClosing: null,
      newOpening: null,
      difference: null,
      currency: "UAH",
    },
    previousFileId: null,
    recordedAt: new Date("2026-11-20T10:00:00Z"),
  } as unknown as FileReview;
}

describe("IMP-04@main-flows FR 3: the earlier accounts in the «Рахунки» step", () => {
  it("IMP-04@main-flows FR 3: each account row carries the account its rows went to last time, or none", () => {
    const rows = accountRows([review([{ key: "a0", accountId: MINE }])], []);
    expect(rows.map((r) => r.previousAccountId)).toEqual([MINE, null]);
    // A file with no earlier import, and a bank statement (one account, no columns), carry none.
    expect(accountRows([review(undefined)], []).map((r) => r.previousAccountId)).toEqual([null, null]);
    expect(
      accountRows([{ ...review(undefined, false), accountId: MINE }], [])[0]!.previousAccountId,
    ).toBeNull();
  });

  it("IMP-04@main-flows FR 3: at the boundary only the file's own keys with a well-formed id are kept", () => {
    const kept = (value: unknown) =>
      (maskedChecks(review(value).checks) as FileChecks).previousAccounts ?? null;
    expect(
      kept([
        { key: "a0", accountId: MINE.toUpperCase() },
        { key: "a0", accountId: CASH },
        { key: "a7", accountId: CASH },
        { key: "x1", accountId: CASH },
        { key: "a1", accountId: "not-an-id" },
        { key: "a1" },
        null,
      ]),
    ).toEqual([{ key: "a0", accountId: MINE }]);
    expect(kept("a0")).toBeNull();
    expect(kept([])).toBeNull();
    // A file with no accounts list keeps none, whatever the worker gave.
    expect(
      (maskedChecks(review([{ key: "a0", accountId: MINE }], false).checks) as FileChecks).previousAccounts,
    ).toBeUndefined();
  });
});
