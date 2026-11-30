import { describe, expect, it } from "vitest";
import type { ImportedRowInput } from "../../transactions/index.ts";
import type { SkippedRow } from "./applications.ts";
import { restoreSkippedRows, RestoreNotReady, type RestorePorts } from "./restore.ts";
import { finishRollback } from "./rollback.ts";

/**
 * IMP-16@PoC AC3, the restore half of FR 7 (lead decision 2026-11-29, docs/decisions/log/2026-11-29-imp16-gaps.md): after a batch is rolled
 * back, the rows a later batch skipped as duplicates of its transactions are written from the later batch's sealed parse.
 * In memory; synthetic ids and rows.
 */
const ACTOR = "00000000-0000-4000-8000-0000000000c1";
const EARLIER = "00000000-0000-4000-8000-0000000000b1";
const LATER = "00000000-0000-4000-8000-0000000000b2";
const FILE = "00000000-0000-4000-8000-0000000000f2";
const PARSE = "00000000-0000-4000-8000-0000000000a2";
const ACCOUNT = "00000000-0000-4000-8000-0000000000ac";
const tx = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const event = (row: number, amount: string) => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount, currency: "EUR" }],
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

interface Setup {
  /** Rows of the later batch (file rows 1…n) with their amounts; the skipped ones are `skipped`. */
  readonly amounts: readonly string[];
  readonly skipped: readonly { row: number; of: number }[];
  /** Transactions of the earlier batch that are rolled back now. */
  readonly rolledBack: readonly number[];
  readonly laterState?: string;
  readonly laterInProgress?: boolean;
}

function world(setup: Setup) {
  const skipped: (SkippedRow & { batchId: string; restored: boolean })[] = setup.skipped.map((s) => ({
    batchId: LATER,
    batchFileId: FILE,
    row: s.row,
    accountId: ACCOUNT,
    ofTransactionId: tx(s.of),
    ofBatchId: EARLIER,
    restored: false,
  }));
  const audit: { entityId: string; actorAccountId: string | null; changes: unknown[] }[] = [];
  const written: { input: unknown; rows: ImportedRowInput[] }[] = [];
  const sealed = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      analysis: { dates: null },
      events: { events: setup.amounts.map((a, i) => event(i + 1, a)) },
    }),
  );
  const review = {
    batchFileId: FILE,
    batchId: LATER,
    accountId: ACCOUNT,
    accountCurrency: "EUR",
    checks: {
      account: { status: "match" },
      clarifications: [],
      signs: { unconfirmed: [], rows: [] },
      flags: [],
    },
  };
  const db = {
    rollbackOf: async (id: string) =>
      id === EARLIER
        ? {
            rolledBackBy: ACTOR,
            rolledBackAt: new Date(),
            mode: "all",
            counts: { rolledBack: 0, kept: 0, transfers: 0, restored: 0 },
            kept: [],
          }
        : null,
    skippedOf: async (id: string) => skipped.filter((s) => s.ofBatchId === id && !s.restored),
    lockBatch: async (id: string) => (id === LATER ? { id, state: setup.laterState ?? "applied" } : null),
    application: async () => ({ inProgress: setup.laterInProgress ?? false }),
    reviews: async () => [review],
    decisions: async () => [],
    parses: async () => [
      { batchFileId: FILE, parseId: PARSE, state: "parsed", rowsSealed: new Uint8Array([1]) },
    ],
    markRestored: async (_b: string, rows: { batchFileId: string; row: number }[]) => {
      let n = 0;
      for (const r of rows)
        for (const s of skipped)
          if (s.batchFileId === r.batchFileId && s.row === r.row && !s.restored) {
            s.restored = true;
            n++;
          }
      return n;
    },
    enqueueHandOff: async (h: (typeof audit)[number]) => void audit.push(h),
  };
  const ports: RestorePorts = {
    open: async () => sealed,
    rolledBackAmong: async (ids) => new Set(ids.filter((i) => setup.rolledBack.some((n) => tx(n) === i))),
    restore: async (input, rows) => (written.push({ input, rows: [...rows] }), { created: rows.length }),
  };
  let n = 0;
  const deps = { now: () => new Date("2026-11-21T10:00:00Z"), newId: () => `change-${++n}` } as never;
  const run = () => restoreSkippedRows(deps, db as never, ports, { batchId: EARLIER });
  return { run, written, audit, skipped };
}

describe("IMP-16@PoC AC3: rows a later batch skipped as duplicates are written after the rollback", () => {
  it("IMP-16@PoC AC3: 10 rows the later batch skipped as duplicates of the rolled-back batch are created as its transactions, from its own parse, by the rolled-back batch's actor", async () => {
    const amounts = Array.from({ length: 12 }, (_, i) => `-${i + 1}.50`);
    const w = world({
      amounts,
      skipped: Array.from({ length: 10 }, (_, i) => ({ row: i + 1, of: 100 + i })),
      rolledBack: Array.from({ length: 10 }, (_, i) => 100 + i),
    });
    expect(await w.run()).toEqual({ restored: 10 });
    expect(w.written).toHaveLength(1);
    expect(w.written[0]!.input).toEqual({
      batchId: LATER,
      actorId: ACTOR,
      accountIds: [ACCOUNT],
      fileIds: [FILE],
    });
    const rows = w.written[0]!.rows;
    expect(rows.map((r) => r.row)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // The row as the apply writes it: exact amount with its sign, no link to another transaction.
    expect(rows[0]).toMatchObject({ fileId: FILE, accountId: ACCOUNT, date: "2026-03-15" });
    expect(rows[0]!.amount.toDecimalString()).toBe("-1.5");
    expect(rows.every((r) => r.mergeInto === undefined && r.replaces === undefined)).toBe(true);
    // The audit entry of the later batch counts the rows.
    expect(w.audit).toEqual([
      {
        entityId: LATER,
        actorAccountId: ACTOR,
        action: "update",
        changeId: "change-1",
        changes: [{ field: "rows.restored", before: null, after: "10" }],
      },
    ]);
  });

  it("IMP-16@PoC AC3: a skipped row whose original the person kept («Залишити змінені вручну») stays skipped — one operation, never two", async () => {
    const w = world({
      amounts: ["-1.50", "-2.50"],
      skipped: [
        { row: 1, of: 100 },
        { row: 2, of: 101 },
      ],
      rolledBack: [100],
    });
    expect(await w.run()).toEqual({ restored: 1 });
    expect(w.written[0]!.rows.map((r) => r.row)).toEqual([1]);
  });

  it("IMP-16@PoC AC3: no original is rolled back — nothing is written", async () => {
    const w = world({ amounts: ["-1.50"], skipped: [{ row: 1, of: 100 }], rolledBack: [] });
    expect(await w.run()).toEqual({ restored: 0 });
    expect(w.written).toEqual([]);
  });

  it("IMP-16@PoC AC3: a later batch that is rolled back or deleted gets nothing; one whose apply is not finished is tried again", async () => {
    for (const laterState of ["rolled-back", "uploaded"]) {
      const w = world({ amounts: ["-1.50"], skipped: [{ row: 1, of: 100 }], rolledBack: [100], laterState });
      expect(await w.run()).toEqual({ restored: 0 });
      expect(w.written).toEqual([]);
    }
    const open = world({
      amounts: ["-1.50"],
      skipped: [{ row: 1, of: 100 }],
      rolledBack: [100],
      laterInProgress: true,
    });
    await expect(open.run()).rejects.toBeInstanceOf(RestoreNotReady);
  });

  it("IMP-16@PoC AC3: the job again (a retry, the recovery) writes nothing more and no second audit entry", async () => {
    const w = world({ amounts: ["-1.50"], skipped: [{ row: 1, of: 100 }], rolledBack: [100] });
    expect(await w.run()).toEqual({ restored: 1 });
    expect(await w.run()).toEqual({ restored: 0 });
    expect(w.written).toHaveLength(1);
    expect(w.audit).toHaveLength(1);
  });
});

describe("IMP-16@PoC AC3: the rollback queues the restore in the transaction that finishes it", () => {
  const finish = async (queued: boolean) => {
    const calls: string[] = [];
    const db = {
      lockBatch: async () => ({ id: EARLIER, state: "applied" }),
      rollbackOf: async () => null,
      recordRollback: async () => void calls.push("record"),
      updateBatch: async () => void calls.push("state"),
      enqueueRestoreIfSkipped: async (id: string) => (calls.push(`restore:${id}`), queued),
      enqueueHandOff: async () => undefined,
    };
    await finishRollback(
      { now: () => new Date(), newId: () => "c" } as never,
      (work) => work(db as never),
      EARLIER,
      {
        mode: "all",
        rolledBackBy: ACTOR,
        rolledBackAt: new Date(),
        counts: { rolledBack: 0, kept: 0, transfers: 0, restored: 0 },
        kept: [],
      },
    );
    return calls;
  };

  it("IMP-16@PoC AC3: the restore job is queued after the batch is «відкочено», with the batch's id", async () => {
    expect(await finish(true)).toEqual(["record", "state", `restore:${EARLIER}`]);
  });
});
