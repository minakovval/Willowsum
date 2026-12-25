import { describe, expect, it } from "vitest";
import type { ImportedRowInput } from "../../transactions/index.ts";
import { createdAccountId } from "./account-ids.ts";
import type { SkippedRow } from "./applications.ts";
import { restoreSkippedRows, RestoreNotReady, type RestorePorts } from "./restore.ts";
import { finishRollback } from "./rollback.ts";

/**
 * IMP-16@poc AC3, the restore half of FR 7 (lead decision 2026-11-29, docs/decisions/log/2026-11-29-imp16-gaps.md): after a batch is rolled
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
  /** #2347: how the file got its account (absent — bound at the upload). */
  readonly placed?: {
    readonly checks: object;
    readonly decisions: readonly object[];
    /** The account each skipped row was bound to at the apply, by row. */
    readonly accountOf: (row: number) => string;
    readonly columns?: readonly string[];
  };
  /** #1802: the wallets the rolled-back batch added (its record), and the currencies the account has now. */
  readonly added?: readonly { accountId: string; currency: string }[];
  readonly have?: readonly string[] | null;
}

function world(setup: Setup) {
  const skipped: (SkippedRow & { batchId: string; restored: boolean })[] = setup.skipped.map((s) => ({
    batchId: LATER,
    batchFileId: FILE,
    row: s.row,
    accountId: setup.placed?.accountOf(s.row) ?? ACCOUNT,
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
      events: {
        events: setup.amounts.map((a, i) => ({
          ...event(i + 1, a, setup.currency),
          ...(setup.placed?.columns ? { account: setup.placed.columns[i] } : {}),
        })),
      },
    }),
  );
  const review = {
    batchFileId: FILE,
    batchId: LATER,
    accountId: setup.placed ? null : ACCOUNT,
    accountCurrency: setup.placed ? null : "EUR",
    checks: setup.placed?.checks ?? {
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
    decisions: async () => setup.placed?.decisions ?? [],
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

describe("IMP-16@poc AC3: rows a later batch skipped as duplicates are written after the rollback", () => {
  it("IMP-16@poc AC3: 10 rows the later batch skipped as duplicates of the rolled-back batch are created as its transactions, from its own parse, by the rolled-back batch's actor", async () => {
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

  it("IMP-16@poc AC3: a skipped row whose original the person kept («Залишити змінені вручну») stays skipped — one operation, never two", async () => {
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

  it("IMP-16@poc AC3: the rows of a file the rolled-back batch brought in whole («уже імпортовано», no original of their own) are created with its rollback", async () => {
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

  it("IMP-16@poc AC3: no original is rolled back — nothing is written", async () => {
    const w = world({ amounts: ["-1.50"], skipped: [{ row: 1, of: 100 }], rolledBack: [] });
    expect(await w.run()).toEqual({ restored: 0 });
    expect(w.written).toEqual([]);
  });

  it("IMP-16@poc AC3: a later batch that is rolled back or deleted gets nothing; one whose apply is not finished is tried again", async () => {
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

  it("IMP-16@poc AC3: the job again (a retry, the recovery) writes nothing more and no second audit entry", async () => {
    const w = world({ amounts: ["-1.50"], skipped: [{ row: 1, of: 100 }], rolledBack: [100] });
    expect(await w.run()).toEqual({ restored: 1 });
    expect(await w.run()).toEqual({ restored: 0 });
    expect(w.written).toHaveLength(1);
    expect(w.audit).toHaveLength(1);
  });
});

describe("IMP-16@poc AC3: an operation is written once", () => {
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

  it("IMP-16@poc AC3: one original skipped by two later batches (overlapping statements) is written once after the rollback, the other batch skips it again against the new transaction (IMP-18@poc FR 2)", async () => {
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

  it("IMP-16@poc AC3: an import that landed between the rollback and the job already brought the operation in — the row is not written again", async () => {
    const w = overlapping([{ id: tx(500), amount: "-30", batch: "00000000-0000-4000-8000-0000000000b9" }]);
    await w.run();
    expect(w.written.flatMap((x) => x.rows)).toEqual([]);
    expect(w.skipped.map((s) => [s.ofTransactionId, s.restored])).toEqual([
      [tx(500), false],
      [tx(500), false],
    ]);
  });

  it("IMP-16@poc AC3: a later batch rolled back under the lock in module transactions gets nothing and its rows are not marked or audited", async () => {
    const w = overlapping([], true);
    expect(await w.run()).toEqual({ restored: 0 });
    expect(w.skipped.every((s) => !s.restored)).toBe(true);
  });
});

describe("IMP-16@poc AC3: the rollback queues the restore in the transaction that finishes it", () => {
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

  it("IMP-16@poc AC3: the restore job is queued after the batch is «відкочено», with the batch's id", async () => {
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

describe("IMP-16@main-flows FR 3 (sec1809, round 3): a restore refused for one account makes no wallet for another", () => {
  it("IMP-16@main-flows FR 3, IMP-16@poc FR 7: account A's USD row has no record, account B's GBP wallet has one — nothing is added or recorded for either (the write is refused for A, so B's wallet would outlive it)", async () => {
    const A = "00000000-0000-4000-8000-0000000000a1";
    const B = "00000000-0000-4000-8000-0000000000a3";
    const FILE_A = "00000000-0000-4000-8000-0000000000f3";
    const FILE_B = "00000000-0000-4000-8000-0000000000f4";
    const fileOf: Record<string, { account: string; currency: string; seal: number }> = {
      [FILE_A]: { account: A, currency: "USD", seal: 1 },
      [FILE_B]: { account: B, currency: "GBP", seal: 2 },
    };
    const sealedFor = (currency: string) =>
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          analysis: { dates: null },
          events: { events: [event(1, "-1.50", currency)] },
        }),
      );
    const review = (fileId: string) => ({
      batchFileId: fileId,
      batchId: LATER,
      accountId: fileOf[fileId]!.account,
      accountCurrency: "EUR",
      checks: {
        account: { status: "match" },
        clarifications: [],
        signs: { unconfirmed: [], rows: [] },
        flags: [],
      },
    });
    const skipped = [FILE_A, FILE_B].map((fileId, i) => ({
      batchId: LATER,
      batchFileId: fileId,
      row: 1,
      accountId: fileOf[fileId]!.account,
      ofTransactionId: tx(100 + i),
      ofBatchId: EARLIER,
      restored: false,
    }));
    const recorded: unknown[] = [];
    const written: { input: unknown; rows: ImportedRowInput[] }[] = [];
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
      lockBatch: async (id: string) => (id === LATER ? { id, state: "applied" } : null),
      application: async () => ({ inProgress: false }),
      reviews: async () => [review(FILE_A), review(FILE_B)],
      decisions: async () => [],
      parses: async () =>
        [FILE_A, FILE_B].map((fileId) => ({
          batchFileId: fileId,
          parseId: PARSE,
          state: "parsed",
          rowsSealed: new Uint8Array([fileOf[fileId]!.seal]),
        })),
      repointSkipped: async () => {},
      markRestored: async () => 0,
      enqueueHandOff: async () => {},
      addedWallets: async (id: string) => (id === EARLIER ? [{ accountId: B, currency: "GBP" }] : []),
      recordAddedWallets: async (id: string, rows: unknown) => void recorded.push({ batchId: id, rows }),
    };
    const ports: RestorePorts = {
      open: async (_purpose, sealed) => sealedFor(sealed[0] === 1 ? "USD" : "GBP"),
      rolledBackAmong: async (ids) => new Set(ids),
      ...memoryTransactions([], written),
      walletCurrencies: async () => ["EUR"],
    };
    const deps = { now: () => new Date("2026-11-21T10:00:00Z"), newId: () => "change-1" } as never;
    await restoreSkippedRows(deps, db as never, ports, { batchId: EARLIER });
    expect(recorded).toEqual([]);
    expect(written[0]!.input).not.toHaveProperty("addCurrencies");
  });
});

describe("IMP-16@main-flows FR 3 (#1814): a write that fails after the restore made a wallet takes the wallet back", () => {
  const gbpRun = (removeWallet: RestorePorts["removeWallet"], failWith = new Error("write down")) => {
    const A = "00000000-0000-4000-8000-0000000000a1";
    const FILE_A = "00000000-0000-4000-8000-0000000000f3";
    const review = {
      batchFileId: FILE_A,
      batchId: LATER,
      accountId: A,
      accountCurrency: "EUR",
      checks: {
        account: { status: "match" },
        clarifications: [],
        signs: { unconfirmed: [], rows: [] },
        flags: [],
      },
    };
    const recorded: unknown[] = [];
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
      skippedOf: async () => [
        {
          batchId: LATER,
          batchFileId: FILE_A,
          row: 1,
          accountId: A,
          ofTransactionId: tx(100),
          ofBatchId: EARLIER,
          restored: false,
        },
      ],
      lockBatch: async (id: string) => (id === LATER ? { id, state: "applied" } : null),
      application: async () => ({ inProgress: false }),
      reviews: async () => [review],
      decisions: async () => [],
      parses: async () => [
        { batchFileId: FILE_A, parseId: PARSE, state: "parsed", rowsSealed: new Uint8Array([1]) },
      ],
      addedWallets: async () => [{ accountId: A, currency: "GBP" }],
      recordAddedWallets: async (_id: string, rows: unknown) => void recorded.push(rows),
    };
    const ports: RestorePorts = {
      open: async () =>
        new TextEncoder().encode(
          JSON.stringify({ v: 1, analysis: { dates: null }, events: { events: [event(1, "-1.50", "GBP")] } }),
        ),
      rolledBackAmong: async (ids) => new Set(ids),
      plan: async () => [],
      walletCurrencies: async () => ["EUR"],
      restore: async () => {
        throw failWith;
      },
      ...(removeWallet ? { removeWallet } : {}),
    };
    const deps = { now: () => new Date("2026-11-21T10:00:00Z"), newId: () => "change-1" } as never;
    return { run: () => restoreSkippedRows(deps, db as never, ports, { batchId: EARLIER }), recorded };
  };

  it("IMP-16@main-flows FR 3 (#1814): the write fails — the wallet the restore was to make is taken back for the actor of the rollback, and the failure goes on (the job is retried)", async () => {
    const removed: unknown[][] = [];
    const w = gbpRun(async (...args) => void removed.push(args));
    await expect(w.run()).rejects.toThrow("write down");
    expect(removed).toEqual([[ACTOR, "00000000-0000-4000-8000-0000000000a1", "GBP"]]);
  });

  it("IMP-16@main-flows FR 3 (#1814): taking the wallet back fails too — the write's failure is the one that comes out, not the take-back's", async () => {
    const w = gbpRun(async () => {
      throw new Error("accounts down");
    });
    await expect(w.run()).rejects.toThrow("write down");
  });

  it("IMP-16@main-flows FR 3 (#1814): no port to take a wallet back — the write's failure still comes out", async () => {
    await expect(gbpRun(undefined).run()).rejects.toThrow("write down");
  });
});

describe("IMP-16@poc AC3: the file got its account by a decision, not at the upload (#2347)", () => {
  const OTHER = "00000000-0000-4000-8000-0000000000ad";
  const checks = (accounts?: object) => ({
    account: { status: accounts ? "match" : "needs-confirmation", reasons: [] },
    clarifications: [],
    signs: { unconfirmed: [], rows: [] },
    flags: [],
    ...(accounts ? { accounts } : {}),
  });
  const decision = (account: string, d: object) => ({
    slot: `file-account:${FILE}:${account}`,
    decision: { kind: "file-account", fileId: FILE, account, ...d },
  });
  const skipped = [
    { row: 1, of: 100 },
    { row: 2, of: 101 },
  ];
  const run = async (placed: NonNullable<Setup["placed"]>) => {
    const w = world({ amounts: ["-1.50", "-2.50"], skipped, rolledBack: [100, 101], placed });
    expect(await w.run()).toEqual({ restored: 2 });
    expect(w.skipped.every((s) => s.restored)).toBe(true);
    return {
      accountIds: (w.written[0]!.input as { accountIds: string[] }).accountIds,
      rows: w.written[0]!.rows.map((r) => [r.row, r.accountId]),
    };
  };

  it("IMP-16@poc AC3: «Це мій наявний» — the rows go to the account decided", async () => {
    expect(
      await run({
        checks: checks(),
        decisions: [decision("own", { action: "existing", accountId: OTHER })],
        accountOf: () => OTHER,
      }),
    ).toEqual({
      accountIds: [OTHER],
      rows: [
        [1, OTHER],
        [2, OTHER],
      ],
    });
  });

  it("IMP-16@poc AC3: «Створити рахунок» — the rows go to the account the batch made, in the currency it was made in", async () => {
    const made = createdAccountId(LATER, FILE, "own", undefined);
    expect(
      await run({
        checks: checks(),
        decisions: [decision("own", { action: "create", name: "Нова картка", currency: "EUR" })],
        accountOf: () => made,
      }),
    ).toEqual({
      accountIds: [made],
      rows: [
        [1, made],
        [2, made],
      ],
    });
  });

  const several = {
    source: "pdf",
    accounts: ["a0", "a1"].map((key) => ({ key, currencies: ["EUR"] })),
  };
  const two = {
    checks: checks(several),
    columns: ["a0", "a1"],
    decisions: [
      decision("a0", { action: "existing", accountId: ACCOUNT }),
      decision("a1", { action: "existing", accountId: OTHER }),
    ],
  };

  it("IMP-16@poc AC3: a file with several accounts — each part's rows go to their own account", async () => {
    expect(await run({ ...two, accountOf: (row) => (row === 1 ? ACCOUNT : OTHER) })).toEqual({
      accountIds: [ACCOUNT, OTHER],
      rows: [
        [1, ACCOUNT],
        [2, OTHER],
      ],
    });
  });

  it("IMP-16@poc AC3: a skipped row the parse does not give for its account is not marked restored", async () => {
    const w = world({
      amounts: ["-1.50", "-2.50"],
      skipped,
      rolledBack: [100, 101],
      // Row 2 is bound to the first account, the file's column says the second: it cannot be written there.
      placed: { ...two, accountOf: () => ACCOUNT },
    });
    expect(await w.run()).toEqual({ restored: 1 });
    expect(w.written[0]!.rows.map((r) => [r.row, r.accountId])).toEqual([[1, ACCOUNT]]);
    expect(w.skipped.map((s) => s.restored)).toEqual([true, false]);
  });
});
