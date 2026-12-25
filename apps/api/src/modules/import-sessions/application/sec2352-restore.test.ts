import { describe, expect, it } from "vitest";
import type { ImportedRowInput } from "../../transactions/index.ts";
import { createdAccountId } from "./account-ids.ts";
import type { FileAccounts } from "../../file-parsers/index.ts";
import { accountParts } from "./apply.ts";
import { restoreSkippedRows, RestoreNotReady, type RestorePorts } from "./restore.ts";

/** Security review of #2352: which account, which currency and which fingerprint a restored row gets. Synthetic. */
const id = (n: string) => `00000000-0000-4000-8000-${n.padStart(12, "0")}`;
const [ACTOR, EARLIER, LATER, FILE, FILE2, A, B] = ["c1", "b1", "b2", "f1", "f2", "aa", "ab"].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];

const checks = (keys?: readonly string[], table = false) => ({
  account: { status: "match", reasons: [] },
  clarifications: [],
  signs: { unconfirmed: [], rows: [] },
  flags: [],
  ...(table ? { card: { kind: "table" } } : {}),
  ...(keys
    ? {
        accounts: {
          source: "column" as const,
          accounts: keys.map((key) => ({ key, name: key, currencies: [] })),
          unassigned: 0,
        },
      }
    : {}),
});
const review = (over: object = {}) => ({
  batchFileId: FILE,
  batchId: LATER,
  accountId: null,
  accountCurrency: "EUR",
  checks: checks(),
  ...over,
});
const decided = (fileId: string, account: string, d: object) => ({
  slot: `file-account:${fileId}:${account}`,
  decision: { kind: "file-account", fileId, account, ...d },
});
const event = (row: number, account?: string, currency: string | null = "EUR") => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency,
  legs: [{ amount: `-${row}.50`, currency }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетичний рядок ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
  ...(account ? { account } : {}),
});

function restore(setup: {
  readonly reviews: readonly object[];
  readonly decisions: readonly object[];
  readonly events: readonly object[];
  readonly skipped: readonly { row: number; accountId: string }[];
}) {
  const written: { accountIds: readonly string[]; rows: ImportedRowInput[] }[] = [];
  const marked: number[] = [];
  const tx = {
    rollbackOf: async () => ({ rolledBackBy: ACTOR }),
    skippedOf: async () =>
      setup.skipped.map((s) => ({
        ...s,
        batchId: LATER,
        batchFileId: FILE,
        ofTransactionId: id(String(900 + s.row)),
        ofBatchId: EARLIER,
      })),
    lockBatch: async (batch: string) => ({ id: batch, state: "applied" }),
    application: async () => ({ inProgress: false }),
    reviews: async () => setup.reviews,
    decisions: async () => setup.decisions,
    parses: async () => [
      { batchFileId: FILE, parseId: FILE, state: "parsed", rowsSealed: new Uint8Array([1]) },
    ],
    markRestored: async (_b: string, rows: { row: number }[]) => void marked.push(...rows.map((r) => r.row)),
    enqueueHandOff: async () => undefined,
  };
  const ports: RestorePorts = {
    open: async () =>
      new TextEncoder().encode(
        JSON.stringify({ v: 1, analysis: { dates: null }, events: { events: setup.events } }),
      ),
    rolledBackAmong: async (ids) => new Set(ids),
    plan: async (_deps, request) =>
      request.rows.map((r) => ({ row: r.row, occurrence: 1, kind: "import" })) as never,
    restore: async (input, plan) => {
      const rows: ImportedRowInput[] = [];
      await plan({
        candidates: { page: async () => [] },
        creditCard: () => false,
        create: async (made) => (rows.push(...made), { unlinked: [], held: [] }),
      });
      written.push({ accountIds: input.accountIds, rows });
      return { created: rows.length, written: true };
    },
  };
  const run = () =>
    restoreSkippedRows({ now: () => new Date(0), newId: () => "c" } as never, tx as never, ports, {
      batchId: EARLIER,
    });
  return { run, written, marked };
}

describe("IMP-16@poc FR 7 (sec2352): the account and the currency of a restored row", () => {
  it("IMP-16@poc FR 7: rows with no currency of their own get the currency of the account the batch made, not the file's", async () => {
    const made = createdAccountId(
      LATER,
      FILE,
      "a1",
      review({ checks: checks(["a0", "a1"]) }).checks.accounts as unknown as FileAccounts,
    );
    const w = restore({
      reviews: [review({ checks: checks(["a0", "a1"]) })],
      decisions: [
        decided(FILE, "a0", { action: "existing", accountId: A }),
        decided(FILE, "a1", { action: "create", name: "Готівка", currency: "USD" }),
      ],
      events: [event(1, "a0", null), event(2, "a1", null)],
      skipped: [
        { row: 1, accountId: A },
        { row: 2, accountId: made },
      ],
    });
    await w.run();
    expect(w.written[0]!.rows.map((r) => [r.row, r.accountId, r.amount.currency])).toEqual([
      [1, A, "EUR"],
      [2, made, "USD"],
    ]);
  });

  it("IMP-16@poc FR 7: a file bound at the upload that turned out to hold several accounts is split by the decisions; the bound account takes no row of another", async () => {
    const w = restore({
      reviews: [review({ accountId: A, checks: checks(["a0", "a1"]) })],
      decisions: [
        decided(FILE, "a0", { action: "skip" }),
        decided(FILE, "a1", { action: "existing", accountId: B }),
      ],
      events: [event(1, "a0"), event(2, "a1")],
      skipped: [{ row: 2, accountId: B }],
    });
    await w.run();
    expect(w.written[0]!.rows.map((r) => [r.row, r.accountId])).toEqual([[2, B]]);
    expect(w.marked).toEqual([2]);
  });

  it("IMP-16@poc FR 7: a table row restored into a decided account carries the fingerprint of that account", async () => {
    const print = async (accountId: string) => {
      const w = restore({
        reviews: [review({ checks: checks(undefined, true) })],
        decisions: [decided(FILE, "own", { action: "existing", accountId })],
        events: [event(1)],
        skipped: [{ row: 1, accountId }],
      });
      await w.run();
      return w.written[0]!.rows[0]!.sheetFingerprint;
    };
    const [a, b] = [await print(A), await print(B)];
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
  });

  it("IMP-16@poc FR 7: the import lock covers the files written from, not the bound account of a file nothing is written from", async () => {
    const w = restore({
      reviews: [review(), review({ batchFileId: FILE2, accountId: B })],
      decisions: [decided(FILE, "own", { action: "existing", accountId: A })],
      events: [event(1)],
      skipped: [{ row: 1, accountId: A }],
    });
    await w.run();
    expect([...w.written[0]!.accountIds].sort()).toEqual([A]);
  });

  it("IMP-16@poc FR 7: a file with no account and no decision — nothing is written or marked, the job is tried again", async () => {
    const w = restore({
      reviews: [review()],
      decisions: [],
      events: [event(1)],
      skipped: [{ row: 1, accountId: A }],
    });
    await expect(w.run()).rejects.toBeInstanceOf(RestoreNotReady);
    expect(w.written).toEqual([]);
    expect(w.marked).toEqual([]);
  });

  it("IMP-16@poc FR 7: accountParts — one part for each account, each account's keys once, one part leads; all skipped is no part, no account is null", () => {
    const parts = (accounts: { key: string; accountId: string | null }[]) =>
      accountParts(review({ checks: checks([]) }) as never, { accounts } as never, new Map());
    expect(
      parts([
        { key: "a0", accountId: A },
        { key: "a1", accountId: B },
        { key: "a2", accountId: A },
        { key: "a3", accountId: null },
      ])!.map((p) => [
        p.review.accountId,
        p.plan.accounts!.map((a) => a.key),
        p.plan.elsewhere,
        p.plan.leader,
      ]),
    ).toEqual([
      [A, ["a0", "a2"], ["a1"], true],
      [B, ["a1"], ["a0", "a2"], false],
    ]);
    expect(parts([{ key: "a0", accountId: null }])).toEqual([]);
    expect(accountParts(review() as never, {} as never, new Map())).toBeNull();
  });
});
