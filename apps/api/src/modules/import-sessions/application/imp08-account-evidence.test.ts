import { describe, expect, it } from "vitest";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { accountEvidenceOf, type SampledOperation, type StatementEnd } from "./account-evidence-of.ts";
import { accountEvidence, OPERATIONS_ACCOUNTS_MAX } from "./account-evidence.ts";
import { namedAccounts, proposalFor, proposalOfRow, type SpaceAccounts } from "./account-proposals.ts";
import type { Decided, FileReview } from "./review.ts";

/** IMP-08@main-flows FR 7: what the parse keeps about the space's accounts and what of it a row is offered. Synthetic. */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}`;
const event = (row: number): StatementEvent => ({
  row,
  date: day(row),
  valueDate: null,
  currency: "EUR",
  legs: [{ amount: `-${row}.00`, currency: "EUR" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетичний рядок ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
});
const events = Array.from({ length: 30 }, (_, i) => event(i + 1));

const checks = (bounds: Record<string, unknown> = {}): StatementChecks =>
  ({
    currency: "EUR",
    bounds: { start: null, end: null, opening: null, closing: null, ...bounds },
  }) as unknown as StatementChecks;

const review = (more: Record<string, unknown>): FileReview =>
  ({ batchFileId: "f", checks: { currency: "EUR", ...more } }) as unknown as FileReview;

const space = (currencies: Record<string, readonly string[]>): SpaceAccounts => ({
  candidates: Object.keys(currencies).map((accountId) => ({ accountId, institution: null, last4: null })),
  currencies: new Map(Object.entries(currencies)),
});

describe("IMP-08@main-flows FR 7: the evidence a parse looks up", () => {
  it("IMP-08@main-flows FR 7: at most 20 operations from the first to the last are asked, and the counts are of those", async () => {
    let asked: readonly SampledOperation[] = [];
    const found = await accountEvidence({
      events,
      checks: checks(),
      accountIds: [A],
      operations: async (_ids, operations) => {
        asked = operations;
        return [{ accountId: A, from: day(1), to: day(30), held: operations.map((_, i) => i) }];
      },
    });
    expect(asked).toHaveLength(20);
    expect([asked[0]!.date, asked[19]!.date]).toEqual([day(1), day(30)]);
    expect(asked[0]).toEqual({ date: day(1), amount: "-1", currency: "EUR" });
    expect(found).toEqual([{ key: "own", accountId: A, kind: "operations", matched: 20, checked: 20 }]);
  });

  it("IMP-08@main-flows FR 7: nothing is looked up over the bound of the space's accounts", async () => {
    let calls = 0;
    const found = await accountEvidence({
      events,
      checks: checks(),
      accountIds: Array.from({ length: OPERATIONS_ACCOUNTS_MAX + 1 }, () => A),
      operations: async () => {
        calls += 1;
        return [];
      },
    });
    expect([calls, found]).toEqual([0, []]);
  });

  it("IMP-08@main-flows AC58: the balance names each active account whose last statement ends with the opening balance", async () => {
    const end: StatementEnd = { accountId: A, end: "2026-02-28", closing: "10.00", currency: "EUR" };
    const found = await accountEvidence({
      events,
      checks: checks({ start: "2026-03-01", opening: "10.00" }),
      accountIds: [A],
      statementEnds: async () => [end, { ...end, accountId: B }],
    });
    expect(found).toEqual([{ key: "own", accountId: A, kind: "balance", date: "2026-02-28" }]);
  });
});

describe("IMP-08@main-flows FR 7: what the checks keep of the evidence", () => {
  const operations = { key: "own", accountId: A, kind: "operations", matched: 3, checked: 5 };

  it("IMP-08@main-flows FR 7: only ids, known kinds, counts and dates of the file's accounts are kept", () => {
    const kept = accountEvidenceOf(
      [
        { ...operations, amount: "12.00", description: "Кава" },
        { key: "own", accountId: B, kind: "balance", date: "2026-02-28", number: "UA00" },
        { ...operations, key: "a9" },
        { ...operations, accountId: "not-an-id" },
        { ...operations, accountId: B, matched: 2 },
        { ...operations, accountId: B, matched: 6, checked: 5 },
        { ...operations, accountId: B, checked: 21 },
        { key: "own", accountId: A, kind: "number" },
        { key: "own", accountId: A, kind: "balance", date: "yesterday" },
        null,
      ],
      new Set(["own"]),
    );
    expect(kept).toEqual({
      accountEvidence: [operations, { key: "own", accountId: B, kind: "balance", date: "2026-02-28" }],
    });
  });

  it("IMP-08@main-flows FR 7: at most 5 accounts of a kind, one entry each; nothing kept is no key", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      ...operations,
      accountId: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`,
    }));
    const kept = accountEvidenceOf([many[0], ...many], new Set(["own"]));
    expect("accountEvidence" in kept && kept.accountEvidence).toHaveLength(5);
    expect(accountEvidenceOf("x", new Set(["own"]))).toEqual({});
    expect(accountEvidenceOf([], new Set(["own"]))).toEqual({});
  });
});

describe("IMP-08@main-flows FR 7: what a row is offered of it", () => {
  const reviews = [
    review({ accountEvidence: [{ key: "own", accountId: A, kind: "operations", matched: 6, checked: 6 }] }),
  ];
  const parts = [{ fileId: "f", key: null }];

  it("IMP-08@main-flows AC60: an account that is closed or not the person's to see, or in another currency, is not offered", () => {
    expect(proposalFor(parts, ["EUR"], reviews, space({ [A]: ["EUR"] }))?.accountId).toBe(A);
    expect(proposalFor(parts, ["EUR"], reviews, space({ [B]: ["EUR"] }))).toBeNull();
    expect(proposalFor(parts, ["USD"], reviews, space({ [A]: ["EUR"] }))).toBeNull();
    expect(namedAccounts(reviews, space({ [B]: ["EUR"] }).candidates)).toEqual([]);
    expect(namedAccounts(reviews, space({ [A]: ["EUR"] }).candidates)).toEqual([A]);
  });

  it("IMP-08@main-flows FR 7: an account that holds only some of the row's currencies is a guess", () => {
    expect(proposalFor(parts, ["EUR", "USD"], reviews, space({ [A]: ["EUR"] }))).toMatchObject({
      accountId: A,
      sure: false,
    });
  });

  it("IMP-08@main-flows FR 7: an earlier import of the table is a sure reason", () => {
    const earlier = [review({ previousAccounts: [{ key: "own", accountId: A }] })];
    expect(proposalFor(parts, [], earlier, space({ [A]: ["EUR"] }))).toEqual({
      accountId: A,
      sure: true,
      reasons: [{ kind: "earlier-import" }],
    });
  });

  it("IMP-08@main-flows FR 7: the currency the person chose for the row goes before the one read from its operations", () => {
    const bound = [
      review({ previousAccounts: [{ key: "own", accountId: A }] } as unknown as Partial<
        FileReview["checks"]
      >),
    ];
    const row = { parts: [{ fileId: "f", key: null }], currencies: ["EUR"] };
    const chosen = {
      slot: "account-currency:f:own",
      decision: {
        kind: "account-currency",
        fileId: "f",
        account: "own",
        currency: "UAH",
        multiCurrency: false,
      },
    } as unknown as Decided;
    expect(proposalOfRow(row, bound, [], space({ [A]: ["UAH"] }))).toBeNull();
    expect(proposalOfRow(row, bound, [chosen], space({ [A]: ["UAH"] }))).toMatchObject({
      accountId: A,
      sure: true,
    });
    expect(proposalOfRow(row, bound, [chosen], space({ [A]: ["EUR"] }))).toBeNull();
  });

  it("IMP-08@main-flows FR 7: in a file with several accounts the chosen currency counts only for the row of its own account", () => {
    const bound = [review({ previousAccounts: [{ key: "a1", accountId: A }] })];
    const row = { parts: [{ fileId: "f", key: "a1" }], currencies: ["EUR"] };
    const chosenFor = (account: string) =>
      ({
        slot: `account-currency:f:${account}`,
        decision: { kind: "account-currency", fileId: "f", account, currency: "UAH", multiCurrency: false },
      }) as unknown as Decided;
    const held = space({ [A]: ["EUR"] });
    expect(proposalOfRow(row, bound, [chosenFor("a0")], held)).toMatchObject({ accountId: A, sure: true });
    expect(proposalOfRow(row, bound, [chosenFor("a1")], held)).toBeNull();
  });
});
