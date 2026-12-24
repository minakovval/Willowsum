import { describe, expect, it } from "vitest";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { accountEvidence } from "./account-evidence.ts";
import { proposalFor, type SpaceAccounts } from "./account-proposals.ts";
import type { FileReview } from "./review.ts";

/** Security review of #2426 (IMP-08@main-flows FR 7): evidence stays with its own account of the file. Synthetic. */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const event = (row: number, account: string): StatementEvent =>
  ({
    row,
    account,
    date: `2026-03-${String(row).padStart(2, "0")}`,
    valueDate: null,
    currency: "EUR",
    legs: [{ amount: `-${row}.00`, currency: "EUR" }],
    fee: null,
    balance: null,
    original: null,
    rate: null,
    description: "Синтетика",
    counterparty: null,
    reference: null,
    currencyMark: null,
    flags: [],
  }) as unknown as StatementEvent;
const events = [1, 2, 3, 4].map((r) => event(r, "a0")).concat([5, 6, 7, 8].map((r) => event(r, "a1")));
const checks = {
  currency: "EUR",
  accounts: { source: "column", accounts: ["a0", "a1"].map((key) => ({ key, currency: "EUR" })) },
  bounds: { start: "2026-03-01", end: null, opening: "10.00", closing: null },
} as unknown as StatementChecks;

const review = (more: Record<string, unknown>): FileReview =>
  ({ batchFileId: "f", checks: { currency: "EUR", ...more } }) as unknown as FileReview;
const space = (active: readonly string[], known: readonly string[]): SpaceAccounts => ({
  candidates: active.map((accountId) => ({ accountId, institution: null, last4: null })),
  currencies: new Map(known.map((id) => [id, ["EUR"]])),
});

describe("sec2426: evidence of one account of a file is not another's", () => {
  it("the operations held are counted for the file's account they belong to", async () => {
    const found = await accountEvidence({
      events,
      checks,
      accountIds: [A],
      operations: async () => [{ accountId: A, from: "2026-03-01", to: "2026-03-31", held: [4, 5, 6] }],
    });
    expect(found).toEqual([{ key: "a1", accountId: A, kind: "operations", matched: 3, checked: 4 }]);
  });

  it("a file with several accounts looks up no statement end by its opening balance", async () => {
    let calls = 0;
    const statementEnds = async () => {
      calls += 1;
      return [{ accountId: A, end: "2026-02-28", closing: "10.00", currency: "EUR" }];
    };
    expect(await accountEvidence({ events, checks, accountIds: [A], statementEnds })).toEqual([]);
    expect(calls).toBe(0);
  });

  it("the row of one account is not offered what was found for the other", () => {
    const kept = [
      review({ accountEvidence: [{ key: "a1", accountId: A, kind: "operations", matched: 6, checked: 6 }] }),
    ];
    expect(proposalFor([{ fileId: "f", key: "a0" }], ["EUR"], kept, space([A], [A]))).toBeNull();
    expect(proposalFor([{ fileId: "f", key: "a1" }], ["EUR"], kept, space([A], [A]))?.accountId).toBe(A);
  });

  it("an account no longer active is not offered, also when the row's currency is not known", () => {
    const kept = [
      review({ accountEvidence: [{ key: "own", accountId: A, kind: "operations", matched: 6, checked: 6 }] }),
    ];
    const parts = [{ fileId: "f", key: null }];
    expect(proposalFor(parts, [], kept, space([A], [A]))?.accountId).toBe(A);
    expect(proposalFor(parts, [], kept, space([B], [A]))).toBeNull();
    expect(proposalFor(parts, [], kept, space([A], []))).toBeNull();
  });
});
