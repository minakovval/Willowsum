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

const event = (row: number, amount: string, currency = "EUR") => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency,
  legs: [{ amount, currency }],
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

/**
 * Module transactions' `restore` and duplicate-matching's plan in memory: a row whose amount a live transaction already
 * has is a duplicate of it, any other is new. `live` are the transactions the accounts hold now.
 */
function memoryTransactions(
  live: { id: string; amount: string; batch: string }[],
  written: { input: unknown; rows: ImportedRowInput[] }[],
  rolledBackLater = false,
): Pick<RestorePorts, "plan" | "restore"> {
  return {
    restore: async (input, plan) => {
      if (rolledBackLater) return { created: 0, written: false };
      const rows: ImportedRowInput[] = [];
      await plan({
        candidates: {
          page: async () => live.map((t) => ({ transactionId: t.id, importBatchId: t.batch }) as never),
        },
        creditCard: () => false,
        create: async (made) => {
          for (const r of made) {
            rows.push(r);
            live.push({
              id: tx(900 + live.length),
              amount: r.amount.toDecimalString(),
              batch: input.batchId,
            });
          }
          return { unlinked: [], held: [] };
        },
      });
      written.push({ input, rows });
      return { created: rows.length, written: true };
    },
    plan: async (deps, request) => {
      const page = await deps.candidates.page("h", {} as never);
      return request.rows.map((r) => {
        const hit = page.find(
          (t) => live.find((l) => l.id === t.transactionId)?.amount === r.amount.toDecimalString(),
        );
        return hit
          ? { row: r.row, occurrence: 1, kind: "duplicate", of: hit.transactionId }
          : { row: r.row, occurrence: 1, kind: "import" };
      }) as never;
    },
  };
}

interface Setup {
  /** Rows of the later batch (file rows 1…n) with their amounts; the skipped ones are `skipped`. */
  readonly amounts: readonly string[];
  readonly skipped: readonly { row: number; of: number | null }[];
  /** Transactions of the earlier batch that are rolled back now. */
  readonly rolledBack: readonly number[];
  readonly laterState?: string;
  readonly laterInProgress?: boolean;
  /** #1802: the currency of the later batch's rows (EUR if absent). */
  readonly currency?: string;
  /** #1802: the wallets the rolled-back batch added (its record), and the currencies the account has now. */
  readonly added?: readonly { accountId: string; currency: string }[];
  readonly have?: readonly string[] | null;
}

function world(setup: Setup) {
  const skipped: (SkippedRow & { batchId: string; restored: boolean })[] = setup.skipped.map((s) => ({
    batchId: LATER,
    batchFileId: FILE,
    row: s.row,
    accountId: ACCOUNT,
    ofTransactionId: s.of === null ? null : tx(s.of),
    ofBatchId: EARLIER,
    restored: false,
  }));
  const audit: { entityId: string; actorAccountId: string | null; changes: unknown[] }[] = [];
  const written: { input: unknown; rows: ImportedRowInput[] }[] = [];
  const sealed = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      analysis: { dates: null },
      events: { events: setup.amounts.map((a, i) => event(i + 1, a, setup.currency)) },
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
            counts: { rolledBack: 0, kept: 0, transfers: 0, restored: 0, pairs: 0 },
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
    repointSkipped: async (
      _b: string,
      file: string,
      row: number,
      of: { ofTransactionId: string; ofBatchId: string },
    ) => {
      const s = skipped.find((x) => x.batchFileId === file && x.row === row && !x.restored);
      if (s) Object.assign(s, of);
    },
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
    addedWallets: async (id: string) => (id === EARLIER ? (setup.added ?? []) : []),
    recordAddedWallets: async (id: string, rows: { accountId: string; currency: string }[]) =>
      void recorded.push({ batchId: id, rows }),
  };
  const recorded: { batchId: string; rows: { accountId: string; currency: string }[] }[] = [];
  const memory = memoryTransactions([], written);
  const ports: RestorePorts = {
    open: async () => sealed,
    rolledBackAmong: async (ids) => new Set(ids.filter((i) => setup.rolledBack.some((n) => tx(n) === i))),
    ...memory,
    ...(setup.have === undefined ? {} : { walletCurrencies: async () => setup.have! }),
  };
  let n = 0;
  const deps = { now: () => new Date("2026-11-21T10:00:00Z"), newId: () => `change-${++n}` } as never;
  const run = () => restoreSkippedRows(deps, db as never, ports, { batchId: EARLIER });
  return { run, written, audit, skipped, recorded };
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

  it("IMP-16@PoC AC3: the rows of a file the rolled-back batch brought in whole («уже імпортовано», no original of their own) are created with its rollback", async () => {
    const w = world({
      amounts: ["-1.50", "-2.50", "-3.50"],
      skipped: [
        { row: 1, of: null },
        { row: 2, of: null },
        { row: 3, of: null },
      ],
      rolledBack: [],
    });
    expect(await w.run()).toEqual({ restored: 3 });
    expect(w.written[0]!.rows.map((r) => r.row)).toEqual([1, 2, 3]);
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

describe("IMP-16@PoC AC3: an operation is written once", () => {
  const A = "00000000-0000-4000-8000-0000000000b1";
  const B = "00000000-0000-4000-8000-0000000000b2";
  const C = "00000000-0000-4000-8000-0000000000b3";
  const T = tx(100);
  const file = (b: string) => b.replace("b", "f");
  const sealed = new TextEncoder().encode(
    JSON.stringify({ v: 1, analysis: { dates: null }, events: { events: [event(1, "-30.00")] } }),
  );
  /** Batches B and C both skipped row 1 as a duplicate of T of batch A; A is rolled back. */
  function overlapping(live: { id: string; amount: string; batch: string }[] = [], laterRolledBack = false) {
    const skipped = [B, C].map((b) => ({
      batchId: b,
      batchFileId: file(b),
      row: 1,
      accountId: ACCOUNT,
      ofTransactionId: T,
      ofBatchId: A,
      restored: false,
    }));
    let current = "";
    const db = {
      rollbackOf: async () => ({
        rolledBackBy: ACTOR,
        rolledBackAt: new Date(),
        mode: "all",
        counts: {},
        kept: [],
      }),
      skippedOf: async (id: string) => skipped.filter((s) => s.ofBatchId === id && !s.restored),
      lockBatch: async (id: string) => ((current = id), { id, state: "applied" }),
      application: async () => ({ inProgress: false }),
      reviews: async () => [
        {
          batchFileId: file(current),
          batchId: current,
          accountId: ACCOUNT,
          accountCurrency: "EUR",
          checks: {
            account: { status: "match" },
            clarifications: [],
            signs: { unconfirmed: [], rows: [] },
            flags: [],
          },
        },
      ],
      decisions: async () => [],
      parses: async () => [
        {
          batchFileId: file(current),
          parseId: file(current),
          state: "parsed",
          rowsSealed: new Uint8Array([1]),
        },
      ],
      repointSkipped: async (
        b: string,
        _f: string,
        _r: number,
        of: { ofTransactionId: string; ofBatchId: string },
      ) => {
        Object.assign(
          skipped.find((s) => s.batchId === b && !s.restored)!,
          of,
        );
      },
      markRestored: async (b: string, rows: { batchFileId: string; row: number }[]) => {
        let n = 0;
        for (const s of skipped)
          if (
            s.batchId === b &&
            !s.restored &&
            rows.some((r) => r.batchFileId === s.batchFileId && r.row === s.row)
          ) {
            s.restored = true;
            n++;
          }
        return n;
      },
      enqueueHandOff: async () => undefined,
    };
    const written: { input: { batchId: string }; rows: ImportedRowInput[] }[] = [];
    const ports: RestorePorts = {
      open: async () => sealed,
      rolledBackAmong: async (ids) => new Set(ids),
      ...memoryTransactions(live, written as never, laterRolledBack),
    };
    const run = () =>
      restoreSkippedRows({ now: () => new Date(), newId: () => "c" } as never, db as never, ports, {
        batchId: A,
      });
    return { run, written, skipped };
  }

  it("IMP-16@PoC AC3: one original skipped by two later batches (overlapping statements) is written once after the rollback, the other batch skips it again against the new transaction (IMP-18@PoC FR 2)", async () => {
    const w = overlapping();
    await w.run();
    expect(w.written.map((x) => [x.input.batchId, x.rows.length])).toEqual([
      [B, 1],
      [C, 0],
    ]);
    // C's row now duplicates B's new transaction: still skipped, so rolling B back writes it into C later.
    expect(w.skipped.find((s) => s.batchId === C)).toMatchObject({ ofBatchId: B, restored: false });
    expect(w.skipped.find((s) => s.batchId === B)).toMatchObject({ restored: true });
  });

  it("IMP-16@PoC AC3: an import that landed between the rollback and the job already brought the operation in — the row is not written again", async () => {
    const w = overlapping([{ id: tx(500), amount: "-30", batch: "00000000-0000-4000-8000-0000000000b9" }]);
    await w.run();
    expect(w.written.flatMap((x) => x.rows)).toEqual([]);
    expect(w.skipped.map((s) => [s.ofTransactionId, s.restored])).toEqual([
      [tx(500), false],
      [tx(500), false],
    ]);
  });

  it("IMP-16@PoC AC3: a later batch rolled back under the lock in module transactions gets nothing and its rows are not marked or audited", async () => {
    const w = overlapping([], true);
    expect(await w.run()).toEqual({ restored: 0 });
    expect(w.skipped.every((s) => !s.restored)).toBe(true);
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
      enqueueStatementRollbacks: async () => undefined,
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
        counts: { rolledBack: 0, kept: 0, transfers: 0, restored: 0, pairs: 0 },
        kept: [],
      },
    );
    return calls;
  };

  it("IMP-16@PoC AC3: the restore job is queued after the batch is «відкочено», with the batch's id", async () => {
    expect(await finish(true)).toEqual(["record", "state", `restore:${EARLIER}`]);
  });
});

describe("IMP-16@main-flows FR 3 (#1802, owner 2026-12-14): the restore makes again the wallet the cancelled import added", () => {
  const GBP = [{ accountId: ACCOUNT, currency: "GBP" }];
  const gbp = (over: Partial<Setup> = {}) =>
    world({
      amounts: ["-1.50", "-2.50"],
      skipped: [
        { row: 1, of: 100 },
        { row: 2, of: 101 },
      ],
      rolledBack: [100, 101],
      currency: "GBP",
      added: GBP,
      have: ["EUR"],
      ...over,
    });

  it("IMP-16@main-flows FR 3: the GBP wallet the cancelled batch added is gone — the rows are written with GBP allowed for the account and the wallet is recorded as added by the later batch", async () => {
    const w = gbp();
    expect(await w.run()).toEqual({ restored: 2 });
    expect(w.written[0]!.input).toMatchObject({ batchId: LATER, addCurrencies: { [ACCOUNT]: ["GBP"] } });
    expect(w.recorded).toEqual([{ batchId: LATER, rows: [{ accountId: ACCOUNT, currency: "GBP" }] }]);
  });

  it("IMP-16@main-flows FR 3: the wallet is still there (the guard kept it) — nothing is added or recorded", async () => {
    const w = gbp({ have: ["EUR", "GBP"] });
    expect(await w.run()).toEqual({ restored: 2 });
    expect(w.written[0]!.input).not.toHaveProperty("addCurrencies");
    expect(w.recorded).toEqual([]);
  });

  it("IMP-16@main-flows FR 3: a currency the cancelled batch did not add, or an account it did not touch, is never made", async () => {
    const other = gbp({ added: [{ accountId: "00000000-0000-4000-8000-0000000000ad", currency: "GBP" }] });
    await other.run();
    expect(other.written[0]!.input).not.toHaveProperty("addCurrencies");
    expect(other.recorded).toEqual([]);
    const usd = gbp({ added: [{ accountId: ACCOUNT, currency: "USD" }] });
    await usd.run();
    expect(usd.recorded).toEqual([]);
  });

  it("IMP-16@main-flows FR 3 (sec1809): a multi-currency account the cancelled batch added GBP to — a CHF row the record does not name is never added or recorded", async () => {
    const w = gbp({ currency: "CHF", have: ["EUR", "USD"] });
    await w.run();
    expect(w.recorded).toEqual([]);
    expect(w.written[0]!.input).not.toHaveProperty("addCurrencies");
  });

  it("IMP-16@main-flows FR 3: an account that is not the space's (no wallets answer) gets no wallet", async () => {
    const w = gbp({ have: null });
    await w.run();
    expect(w.recorded).toEqual([]);
    expect(w.written[0]!.input).not.toHaveProperty("addCurrencies");
  });
});
