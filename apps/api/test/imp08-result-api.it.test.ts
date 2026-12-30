import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createTransactionCategories,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import type { createImportSessionsServices } from "../src/modules/import-sessions/index.ts";
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import { TRANSACTION_CREATED_JOB } from "../src/modules/categorization/index.ts";
import { enqueueJob } from "../src/platform/queue/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportBatchTransactions,
  createImportedTransactions,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import {
  IMPORT_BATCH_TRANSACTIONS_SQL,
  IMPORT_WRITTEN_SQL,
  importBatchTransactionsParams,
} from "../src/modules/transactions/adapters/db/import-batch-reads.ts";
import { createImportBatchProposals, type ObviousPairs } from "../src/modules/transfer-matching/index.ts";
import { principalHeader } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * The wizard's step «Результат» (IMP-08@poc FR 11, FR 12, AC7; plan row 138, the server part) on a real PostgreSQL
 * through the real API, the real parse worker, the apply, and modules transactions, categorization and
 * transfer-matching through their public interfaces: `GET /v1/import/batches/{batchId}/result` gives the stored result
 * of the apply again (the step is reopened) and what is left after it — the proposals of transfers with a side of this
 * batch, the batch's transactions without a category, the card payments recorded as transfers — as the space is now,
 * never another batch's. Another space's batch and a scoped member are «not found». The accounts module is the test's
 * port (EUR accounts). Synthetic data only; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
/** Calls of the result's module ports (transactions, categorization, transfer-matching) so far. */
let portCalls = 0;
/** A test's own answer of which of these transactions have a category; null — module categorization says. */
let categorized: ((ids: readonly string[]) => ReadonlyMap<string, string>) | null = null;
/** Calls of module transactions' `reversalsPending` (#976): asked only for a rolled-back batch of the caller's space. */
let pendingCalls = 0;
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  /** Four EUR accounts: current, savings and two more for a second batch. */
  readonly eur: readonly [string, string, string, string];
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
  for (const id of eur)
    accountsOf.set(`${householdId}/${id}`, {
      accountId: id,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
    });
  return { accountId, householdId, eur };
}

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(scoped ? { role: "editor", scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** A clean statement: opening, rows, closing — its figures agree. */
function statement(opening: string, rows: readonly [string, string, string][], closing: string): Buffer {
  return text([
    `Вхідний залишок:;${opening} EUR`,
    "Дата;Сума;Опис",
    ...rows.map((r) => r.join(";")),
    `Кінцевий залишок:;${closing} EUR`,
  ]);
}

async function upload(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((p) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: text/csv\r\n\r\n`,
        ),
        p.bytes,
        Buffer.from("\r\n"),
      ]),
    ),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileIds: (res.json().files as { id: string }[]).map((f) => f.id) };
}

async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts,
          parser: isolatedStatementParser(),
        },
        now: clock.now,
        newId: randomUUID,
      }),
    ],
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 8; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

/** A batch of these files, each parsed for its account. */
async function parsedBatch(space: Space, parts: readonly { name: string; bytes: Buffer; account: string }[]) {
  const batch = await upload(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId, i) => ({ fileId, accountId: parts[i]!.account })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);
/** «Очевидна пара» as the result step sees it: its flag and the count of what it joined for the batch. */
let obviousOn = false;
let joinedReads = 0;
const obvious: ObviousPairs = {
  enabled: async () => obviousOn,
  join: async () => 0,
  joinedCount: async () => (joinedReads++, 2),
};

const result = (space: Space, batchId: string, scoped = false) =>
  call(space, "GET", `/v1/import/batches/${batchId}/result`, undefined, scoped);

/**
 * Batch 1: the current account pays 60,00 to the savings account (−60,00 on the 20th, +60,00 on the 21st: one proposal
 * of a transfer), and a salary of 500,00 comes in. Three transactions of the batch, none with a category.
 */
async function appliedPair(space: Space, a = space.eur[0], b = space.eur[1], move = 60) {
  const salary = "500.00";
  const opening = "1000.00";
  const closing = (1000 + 500 - move).toFixed(2);
  const batch = await parsedBatch(space, [
    {
      name: "potochnyi.csv",
      account: a,
      bytes: statement(
        opening,
        [
          ["15.03.2026", salary, "Зарплата ТОВ «Вигадка»"],
          ["20.03.2026", `-${move}.00`, "На ощадний"],
        ],
        closing,
      ),
    },
    {
      name: "oshchadnyi.csv",
      account: b,
      bytes: statement("100.00", [["21.03.2026", `${move}.00`, "Поповнення"]], `${100 + move}.00`),
    },
  ]);
  const applied = await apply(space, batch.batchId);
  expect(applied.statusCode, applied.body).toBe(200);
  return { ...batch, applied: applied.json() as { result: unknown; appliedAt: string } };
}

/** By date (each of the three has its own): the file ids are random. */
const batchTransactions = async (householdId: string, batchId: string) =>
  (
    await db.owner.query<{ id: string; amount: string }>(
      `SELECT id, trim_scale(amount)::text AS amount FROM transactions.transactions
        WHERE household_id = $1 AND import_batch_id = $2 ORDER BY occurred_on`,
      [householdId, batchId],
    )
  ).rows;

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    now: () => new Date(clock.now()),
  });
  app = testServer(db, {
    // the suite sends more uploads a minute than one address may
    rateLimits: "off",
    importSessions: testParts(db, { clock, audit }).importSessions({
      files,
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      apply: {
        transactions: createImportedTransactions(db.databases.for("transactions"), {
          accounts,
          ledger: createLedger(db.databases.for("ledger")),
          audit,
          newId: randomUUID,
          now: clock.now,
          // IMP-16 FR 4: the rollback reads the categories set by hand.
          categories: createTransactionCategoryRead(db.databases.for("categorization")),
        }),
      },
      result: ((): NonNullable<Parameters<typeof createImportSessionsServices>[0]["result"]> => {
        const transactions = createImportBatchTransactions(db.databases.for("transactions"));
        const categories = createTransactionCategories(db.databases.for("categorization"));
        // One currency only in these batches: no rate is asked.
        const proposals = createImportBatchProposals({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: async (requests) => requests.map(() => null),
          obvious,
        });
        // Every call of a module port is counted: a refused read reaches none (П-5).
        return {
          transactions: {
            page: (h, q) => (portCalls++, transactions.page(h, q)),
            createdUndispatched: (h, ids) => (portCalls++, transactions.createdUndispatched(h, ids)),
            reversalsPending: (h, b) => (pendingCalls++, transactions.reversalsPending(h, b)),
            newest: (h, q) => (portCalls++, transactions.newest(h, q)),
            written: (h, b) => (portCalls++, transactions.written(h, b)),
          },
          categories: {
            categoriesOf: async (h, ids) => (
              portCalls++,
              categorized ? categorized(ids) : categories.categoriesOf(h, ids)
            ),
            queued: (h, ids) => (portCalls++, categories.queued(h, ids)),
          },
          proposals: {
            countFor: (h, b) => (portCalls++, proposals.countFor(h, b)),
            listFor: (h, b) => (portCalls++, proposals.listFor(h, b)),
            joinedFor: (h, b) => proposals.joinedFor!(h, b),
          },
        };
      })(),
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("IMP-08@poc FR 11: the step «Результат» reads the apply's result and what is left after it", () => {
  it("IMP-08@poc AC7: an applied batch with a proposal of a transfer and transactions without a category — the stored counts, «1 пара переказів», «3 без категорії», no confirm action in it", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const res = await result(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toEqual({
      batch: expect.objectContaining({ id: batch.batchId, state: "applied" }),
      // The same stored counts as the apply's response: created, replaced, skipped rows.
      result: batch.applied.result,
      appliedAt: batch.applied.appliedAt,
      followUp: {
        cardPaymentTransfers: 0,
        transferProposals: { count: 1, more: false },
        uncategorized: 3,
        // Their «Нова транзакція» is still in the outbox: no worker of categorization runs here.
        categorizing: 3,
        pairingFailed: false,
      },
      // #674: an applied batch has no rollback.
      rollback: null,
    });
    expect(body.result.counts).toMatchObject({ import: 3, replace: 0, duplicate: 0, files: 2 });
    // FR 12: only counts — no pair, no transaction, no amount, no text of a row in the step.
    expect(leakText(res.body)).not.toContain("Зарплата");
    expect(leakText(res.body)).not.toContain("60.00");
    for (const t of await batchTransactions(space.householdId, batch.batchId))
      expect(leakText(res.body)).not.toContain(t.id);
  });

  it("IMP-03@poc FR 17 AC58: with «Очевидна пара» on the result says how many pairs it joined; off — no field and no count read", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const before = joinedReads;
    expect((await result(space, batch.batchId)).json().followUp).not.toHaveProperty("joinedPairs");
    expect(joinedReads).toBe(before);
    obviousOn = true;
    try {
      expect((await result(space, batch.batchId)).json().followUp.joinedPairs).toBe(2);
    } finally {
      obviousOn = false;
    }
  });

  it("IMP-08@poc FR 11: «без категорії» counts only the batch's transactions without one, as they are now; a confirmed transfer leaves both counts", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const [salary, out, inflow] = await batchTransactions(space.householdId, batch.batchId);
    // The salary gets a category (module categorization's own row, as the person's «Змінити категорію» leaves it).
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, gen_random_uuid(), 'manual')`,
      [space.householdId, salary!.id],
    );
    let res = await result(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().followUp).toMatchObject({ uncategorized: 2, transferProposals: { count: 1 } });

    // The pair confirmed («Підтвердити» on «Пари»): a transfer is no proposal and its sides ask no category.
    const transferId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transfers (household_id, id, outflow_id, inflow_id) VALUES ($1, $2, $3, $4)`,
      [space.householdId, transferId, out!.id, inflow!.id],
    );
    await db.owner.query(
      `UPDATE transactions.transactions SET transfer_id = $2 WHERE household_id = $1 AND id = ANY($3::uuid[])`,
      [space.householdId, transferId, [out!.id, inflow!.id]],
    );
    res = await result(space, batch.batchId);
    expect(res.json().followUp).toEqual({
      cardPaymentTransfers: 0,
      transferProposals: { count: 0, more: false },
      uncategorized: 0,
      categorizing: 0,
      pairingFailed: false,
    });
  });

  it("IMP-08@poc FR 11: a hidden transaction of the batch asks no category", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const all = await batchTransactions(space.householdId, batch.batchId);
    const salary = all.find((t) => t.amount === "500");
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true WHERE household_id = $1 AND id = $2`,
      [space.householdId, salary!.id],
    );
    const res = await result(space, batch.batchId);
    expect(res.json().followUp.uncategorized).toBe(2);
  });

  it("IMP-08@poc FR 11, FR 12: the counts are the batch's own — another batch of the space with its own pair is not in them", async () => {
    const space = await newSpace();
    const first = await appliedPair(space);
    // Another amount: no side of one batch pairs with a side of the other.
    const second = await appliedPair(space, space.eur[2], space.eur[3], 75);
    const one = await result(space, first.batchId);
    const two = await result(space, second.batchId);
    expect(one.json().followUp).toMatchObject({ transferProposals: { count: 1 }, uncategorized: 3 });
    expect(two.json().followUp).toMatchObject({ transferProposals: { count: 1 }, uncategorized: 3 });
    expect(one.json().result).toEqual(first.applied.result);
    expect(two.json().result).toEqual(second.applied.result);
  });

  it("IMP-08@poc FR 1, AC8: the step reopened by its address gives the same result again and writes nothing", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const a = await result(space, batch.batchId);
    const b = await result(space, batch.batchId);
    expect(b.statusCode).toBe(200);
    expect(b.json()).toEqual(a.json());
    expect(await batchTransactions(space.householdId, batch.batchId)).toHaveLength(3);
  });

  it("IMP-08@poc FR 11: a batch not applied has no result — 409 BATCH_STATE_CONFLICT", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [
      {
        name: "potochnyi.csv",
        account: space.eur[0],
        bytes: statement("1000.00", [["15.03.2026", "500.00", "Зарплата"]], "1500.00"),
      },
    ]);
    const res = await result(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: "BATCH_STATE_CONFLICT" });
  });
});

describe("IMP-08@main-flows FR 14, AC (categorizing): what the automatic categorisation has not looked at yet", () => {
  const followUp = async (space: Space, batchId: string) => (await result(space, batchId)).json().followUp;

  /** The worker's hand-over, by hand: the events are dispatched, one job per transaction in `state`. */
  async function handOver(householdId: string, ids: readonly string[], state: string) {
    await db.databases.for("categorization").inHousehold(householdId, async (q) => {
      for (const id of ids) await enqueueJob(q, TRANSACTION_CREATED_JOB, randomUUID(), { transactionId: id });
    });
    await db.owner.query(
      `UPDATE categorization.jobs SET state = $2 WHERE household_id = $1 AND payload->>'transactionId' = ANY($3::text[])`,
      [householdId, state, ids],
    );
    await db.owner.query(
      `UPDATE transactions.outbox_events SET dispatched_at = now()
        WHERE household_id = $1 AND payload->>'transactionId' = ANY($2::text[])`,
      [householdId, ids],
    );
  }

  it.each([
    ["queued", 3],
    ["running", 3],
    ["done", 0],
    ["dead", 0],
  ])(
    "IMP-08@main-flows FR 14: the event handed over, the job «%s» — %i still categorising",
    async (state, waiting) => {
      const space = await newSpace();
      const batch = await appliedPair(space);
      const ids = (await batchTransactions(space.householdId, batch.batchId)).map((t) => t.id);
      await handOver(space.householdId, ids, state);
      expect(await followUp(space, batch.batchId)).toMatchObject({ uncategorized: 3, categorizing: waiting });
    },
  );

  it("IMP-08@main-flows FR 14: some events in the outbox, some jobs queued — the union, each transaction once", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const [first, second] = (await batchTransactions(space.householdId, batch.batchId)).map((t) => t.id);
    await handOver(space.householdId, [first!], "done");
    await handOver(space.householdId, [second!], "queued");
    // The second's event is read as pending too (a crash before «dispatched»): still one.
    await db.owner.query(
      `UPDATE transactions.outbox_events SET dispatched_at = NULL
        WHERE household_id = $1 AND payload->>'transactionId' = $2`,
      [space.householdId, second],
    );
    expect(await followUp(space, batch.batchId)).toMatchObject({ uncategorized: 3, categorizing: 2 });
  });

  it("IMP-08@main-flows FR 14: a transaction a person has given a category is neither «Без категорії» nor categorising", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const [salary] = await batchTransactions(space.householdId, batch.batchId);
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, gen_random_uuid(), 'manual')`,
      [space.householdId, salary!.id],
    );
    expect(await followUp(space, batch.batchId)).toMatchObject({ uncategorized: 2, categorizing: 2 });
  });

  it("IMP-08@main-flows FR 14, П-5: the reads are bound to the space — another space's ids answer nothing; a scoped member gets 404", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await appliedPair(space);
    const ids = (await batchTransactions(space.householdId, batch.batchId)).map((t) => t.id);
    const transactions = createImportBatchTransactions(db.databases.for("transactions"));
    const categories = createTransactionCategories(db.databases.for("categorization"));
    expect((await transactions.createdUndispatched(other.householdId, ids)).size).toBe(0);
    // Only the ids asked for, not every one the space has waiting.
    expect([...(await transactions.createdUndispatched(space.householdId, [ids[0]!]))]).toEqual([ids[0]]);
    await handOver(space.householdId, ids, "queued");
    expect((await categories.queued(space.householdId, ids)).size).toBe(3);
    expect((await categories.queued(other.householdId, ids)).size).toBe(0);
    expect([...(await categories.queued(space.householdId, [ids[0]!]))]).toEqual([ids[0]]);
    expect((await result(space, batch.batchId, true)).statusCode).toBe(404);
  });
});

describe("IMP-08@poc FR 11: a batch rolled back or still being applied (#673)", () => {
  it("IMP-08@poc FR 11, IMP-16@poc FR 9: a rolled-back batch is shown «відкочено» — the record of its apply, the counts of its rollback (#674), no follow-up counts, no module asked", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const rolled = await call(space, "POST", `/v1/import/batches/${batch.batchId}/rollback`, {});
    expect(rolled.statusCode, rolled.body).toBe(200);
    const before = portCalls;
    const res = await result(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      batch: expect.objectContaining({ id: batch.batchId, state: "rolled-back", rollbackUntil: null }),
      result: batch.applied.result,
      appliedAt: batch.applied.appliedAt,
      followUp: null,
      // #674: the counts that are current for the batch — its rollback's, the same as the rollback's response.
      rollback: {
        mode: "keep-changed",
        counts: { rolledBack: 3, kept: 0, transfers: 0, restored: 0, pairs: 0 },
        kept: [],
        rolledBackAt: rolled.json().rollback.rolledBackAt,
        // #976: the hand-offs of the reversals are queued; until the worker has run them the batch is «відкочується».
        reversalsPending: 3,
      },
    });
    expect(res.json().rollback).toEqual({ ...rolled.json().rollback, reversalsPending: 3 });
    expect(portCalls).toBe(before);
  });

  it("IMP-16@poc FR 9: the result of a batch rolled back with «Відкотити все» names that mode and counts every row rolled back (#674)", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const rolled = await call(space, "POST", `/v1/import/batches/${batch.batchId}/rollback`, { mode: "all" });
    expect(rolled.statusCode, rolled.body).toBe(200);
    const res = await result(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback).toEqual({
      mode: "all",
      counts: { rolledBack: 3, kept: 0, transfers: 0, restored: 0, pairs: 0 },
      kept: [],
      rolledBackAt: rolled.json().rollback.rolledBackAt,
      reversalsPending: 3,
    });
  });

  it("IMP-16@poc FR 3: a rollback whose reversal hand-offs are not all done is «відкочується» — `reversalsPending` counts the rolled-back transactions still waiting (queued or dead), 0 once the worker has run them all (#674, #976)", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const rolled = await call(space, "POST", `/v1/import/batches/${batch.batchId}/rollback`, {});
    expect(rolled.statusCode, rolled.body).toBe(200);
    const before = pendingCalls;
    const rolling = await result(space, batch.batchId);
    expect(rolling.statusCode, rolling.body).toBe(200);
    // The three hand-offs (reversal and audit entry) wait for the worker: «відкочується».
    expect(rolling.json().rollback).toMatchObject({ counts: { rolledBack: 3 }, reversalsPending: 3 });
    expect(pendingCalls).toBe(before + 1);
    // The worker ran two; the third failed eight times and waits for the daily recovery (dead): still one.
    const ids = (await batchTransactions(space.householdId, batch.batchId)).map((t) => t.id);
    await db.owner.query(
      `UPDATE transactions.jobs SET state = CASE WHEN lower(payload->>'transactionId') = $2 THEN 'dead' ELSE 'done' END
        WHERE household_id = $1 AND name = 'transactions.hand-off'`,
      [space.householdId, ids[0]],
    );
    expect((await result(space, batch.batchId)).json().rollback.reversalsPending).toBe(1);
    // The recovery put it back and the worker ran it: «відкочено».
    await db.owner.query(
      `UPDATE transactions.jobs SET state = 'done' WHERE household_id = $1 AND name = 'transactions.hand-off'`,
      [space.householdId],
    );
    expect((await result(space, batch.batchId)).json().rollback.reversalsPending).toBe(0);
  });

  it("IMP-08@poc FR 11: an apply still «in progress» has no result yet — 409 BATCH_STATE_CONFLICT, no module asked", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    // The state a request that ended between the apply's steps leaves (apply.ts step A done, C not yet).
    await db.owner.query(
      `UPDATE import_sessions.batch_applications SET in_progress = true WHERE household_id = $1 AND batch_id = $2`,
      [space.householdId, batch.batchId],
    );
    const before = portCalls;
    const res = await result(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: "BATCH_STATE_CONFLICT" });
    expect(leakText(res.body)).not.toContain("followUp");
    expect(portCalls).toBe(before);
  });
});

describe("IMP-08@poc FR 11: scope of the result (П-5)", () => {
  it("IMP-08@poc FR 11: another space's batch is «not found» — no counts of it", async () => {
    const owner = await newSpace();
    const other = await newSpace();
    const batch = await appliedPair(owner);
    const before = portCalls;
    const res = await result(other, batch.batchId);
    expect(res.statusCode, res.body).toBe(404);
    expect(leakText(res.body)).not.toContain("followUp");
    expect(leakText(res.body)).not.toContain("counts");
    const unknown = await result(owner, randomUUID());
    expect(unknown.statusCode).toBe(404);
    // No module is asked about a batch the caller may not see.
    expect(portCalls).toBe(before);
  });

  it("IMP-08@poc FR 11, IMP-16@poc FR 9: another space's rolled-back batch is «not found» — no counts of its apply or its rollback (#674)", async () => {
    const owner = await newSpace();
    const other = await newSpace();
    const batch = await appliedPair(owner);
    const rolled = await call(owner, "POST", `/v1/import/batches/${batch.batchId}/rollback`, {});
    expect(rolled.statusCode, rolled.body).toBe(200);
    const before = portCalls;
    const pendingBefore = pendingCalls;
    const res = await result(other, batch.batchId);
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toMatchObject({ code: "NOT_FOUND" });
    expect(leakText(res.body)).not.toContain("counts");
    expect(leakText(res.body)).not.toContain("rolledBackAt");
    expect(leakText(res.body)).not.toContain(batch.batchId);
    expect(portCalls).toBe(before);
    expect(pendingCalls).toBe(pendingBefore);
  });

  it("IMP-08@poc FR 11: a scoped member sees no batch — 404, no counts", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const before = portCalls;
    const res = await result(space, batch.batchId, true);
    expect(res.statusCode, res.body).toBe(404);
    expect(leakText(res.body)).not.toContain("followUp");
    expect(portCalls).toBe(before);
  });
});

describe("IMP-08@poc FR 11: the read of the batch's transactions is bounded and indexed", () => {
  it("IMP-08@poc FR 11: a page of the batch's transactions is served by the index by batch and row", async () => {
    const space = await newSpace();
    const account = randomUUID();
    const batchId = randomUUID();
    const fileId = randomUUID();
    // 10 batches of 400 rows: the page reads only its own batch's, from the cursor on.
    for (let b = 0; b < 10; b++) {
      await db.owner.query(
        `INSERT INTO transactions.transactions
           (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, description, status, source,
            import_batch_id, import_file_id, import_row)
         SELECT $1, gen_random_uuid(), $2, $2, -((i % 50) + 1)::numeric, 'EUR', DATE '2025-01-01' + (i / 8),
                'SHOP ' || (i % 37), 'posted', 'imported', $3, $4, i + 1
           FROM generate_series(0, 399) AS i`,
        [space.householdId, account, b === 0 ? batchId : randomUUID(), b === 0 ? fileId : randomUUID()],
      );
    }
    await db.owner.query(`ANALYZE transactions.transactions`);
    const plan = await db.databases.for("transactions").inHousehold(space.householdId, async (q) => {
      const { rows } = await q.query<{ "QUERY PLAN": unknown }>(
        `EXPLAIN (FORMAT JSON) ${IMPORT_BATCH_TRANSACTIONS_SQL}`,
        importBatchTransactionsParams(space.householdId, {
          batchId,
          limit: 1_000,
          after: { fileId, row: 100 },
        }),
      );
      return JSON.stringify(rows[0]!["QUERY PLAN"]);
    });
    expect(plan).toMatch(/"Index Name":"transactions_import_row"/u);
    expect(plan).not.toMatch(/"Seq Scan"/u);
    const page = await createImportBatchTransactions(db.databases.for("transactions")).page(
      space.householdId,
      {
        batchId,
        limit: 1_000,
        after: { fileId, row: 100 },
      },
    );
    expect(page).toHaveLength(300);
    expect(page[0]).toMatchObject({ fileId, row: 101 });
  });
});

const written = (space: Space, batchId: string, query = "", scoped = false) =>
  call(space, "GET", `/v1/import/batches/${batchId}/transactions${query}`, undefined, scoped);
const pairs = (space: Space, batchId: string, scoped = false) =>
  call(space, "GET", `/v1/import/batches/${batchId}/pairs`, undefined, scoped);

describe("IMP-08@main-flows FR 14: what «Готово» lists of this import — its transactions and its waiting pairs", () => {
  it("IMP-08@main-flows FR 14: the transactions the import wrote, newest first, a page at a time, with their number, the period and the count of each account", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const first = await written(space, batch.batchId, "?limit=2");
    expect(first.statusCode, first.body).toBe(200);
    const head = first.json();
    expect(head).toMatchObject({ count: 3, from: "2026-03-15", to: "2026-03-21", categories: [] });
    expect(head.items).toEqual([
      {
        id: expect.any(String),
        date: "2026-03-21",
        description: "Поповнення",
        accountId: space.eur[1],
        categoryId: null,
        kind: "plain",
        amount: { amount: "60", currency: "EUR" },
      },
      expect.objectContaining({ date: "2026-03-20", amount: { amount: "-60", currency: "EUR" } }),
    ]);
    expect(head.accounts).toEqual(
      expect.arrayContaining([
        { accountId: space.eur[0], count: 2 },
        { accountId: space.eur[1], count: 1 },
      ]),
    );
    const rest = (await written(space, batch.batchId, `?limit=2&cursor=${head.nextCursor}`)).json();
    expect(rest.items.map((i: { date: string }) => i.date)).toEqual(["2026-03-15"]);
    expect(rest).toMatchObject({ nextCursor: null, count: 3, from: "2026-03-15", to: "2026-03-21" });
    // The counts of accounts and categories come once, with the first page.
    expect(rest).not.toHaveProperty("accounts");
    expect(rest).not.toHaveProperty("categories");
    expect((await written(space, batch.batchId, "?limit=101")).statusCode).toBe(400);
    expect((await written(space, batch.batchId, "?cursor=abc")).json()).toMatchObject({
      code: "INVALID_CURSOR",
    });
  });

  it("IMP-08@main-flows FR 14: each category the import's transactions have is counted", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const food = randomUUID();
    categorized = (ids) => new Map(ids.slice(0, 2).map((id) => [id, food]));
    try {
      const body = (await written(space, batch.batchId)).json();
      expect(body.categories).toEqual([{ categoryId: food, count: 2 }]);
      expect(body.items.filter((i: { categoryId: string | null }) => i.categoryId === food)).toHaveLength(2);
    } finally {
      categorized = null;
    }
  });

  it("IMP-08@main-flows FR 14: a transaction deleted after the import is not listed nor counted", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const all = await batchTransactions(space.householdId, batch.batchId);
    const salary = all.find((t) => t.amount === "500");
    const gone = await db.owner.query(`DELETE FROM transactions.transactions WHERE id = $1`, [salary!.id]);
    expect(gone.rowCount).toBe(1);
    const body = (await written(space, batch.batchId)).json();
    expect(body).toMatchObject({ count: 2, from: "2026-03-20", to: "2026-03-21" });
    expect(body.items.map((i: { id: string }) => i.id)).not.toContain(salary!.id);
  });

  it("IMP-08@main-flows FR 14: a transfer side and a split transaction keep their stored category, but are neither shown nor counted with it — on every page", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const [salary, out, inflow] = await batchTransactions(space.householdId, batch.batchId);
    const food = randomUUID();
    // «З файлу» for all three; afterwards two become a transfer and one is split: the rows of categorization stay.
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       SELECT $1, id, $2, 'file' FROM unnest($3::uuid[]) AS id`,
      [space.householdId, food, [salary!.id, out!.id, inflow!.id]],
    );
    expect((await written(space, batch.batchId)).json().categories).toEqual([{ categoryId: food, count: 3 }]);
    const transferId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transfers (household_id, id, outflow_id, inflow_id) VALUES ($1, $2, $3, $4)`,
      [space.householdId, transferId, out!.id, inflow!.id],
    );
    await db.owner.query(
      `UPDATE transactions.transactions SET transfer_id = $2 WHERE household_id = $1 AND id = ANY($3::uuid[])`,
      [space.householdId, transferId, [out!.id, inflow!.id]],
    );
    let body = (await written(space, batch.batchId)).json();
    expect(body).toMatchObject({ count: 3, categories: [{ categoryId: food, count: 1 }] });
    expect(
      body.items.map((i: { kind: string; categoryId: string | null }) => [i.kind, i.categoryId]),
    ).toEqual([
      ["transfer", null],
      ["transfer", null],
      ["plain", food],
    ]);
    await db.owner.query(
      `UPDATE transactions.transactions SET split_mode = 'categories' WHERE household_id = $1 AND id = $2`,
      [space.householdId, salary!.id],
    );
    body = (await written(space, batch.batchId, "?limit=1")).json();
    expect(body).toMatchObject({ count: 3, categories: [], items: [{ kind: "transfer", categoryId: null }] });
    const last = (await written(space, batch.batchId, `?limit=2&cursor=${body.nextCursor}`)).json();
    expect(last.items).toMatchObject([
      { kind: "transfer", categoryId: null },
      { kind: "split", categoryId: null },
    ]);
  });

  it("IMP-08@main-flows FR 14: many transactions of equal dates — each listed once over the pages, exact amounts, only this batch's shown ones, read by the batch's index", async () => {
    const space = await newSpace();
    const { batchId } = await appliedPair(space);
    const insert = (batch: string, n: number, extra = "") =>
      db.owner.query(
        `INSERT INTO transactions.transactions
           (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, description, status, source,
            import_batch_id, import_file_id, import_row${extra && ", " + extra.split("=")[0]})
         SELECT $1, gen_random_uuid(), $2, $2, -12345678901234567890.123456789012345678, 'EUR',
                DATE '2025-01-01' + (i / 100), 'SHOP', 'posted', 'imported', $3, $4, i + 1${extra && ", " + extra.split("=")[1]}
           FROM generate_series(0, $5::int - 1) AS i`,
        [space.householdId, space.eur[0], batch, randomUUID(), n],
      );
    await insert(batchId, 250);
    await insert(batchId, 5, "hidden=true");
    await insert(batchId, 5, "rolled_back_at=now()");
    for (let b = 0; b < 10; b++) await insert(randomUUID(), 400);
    await db.owner.query(`ANALYZE transactions.transactions`);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const body: {
        items: { id: string; amount: unknown }[];
        nextCursor: string | null;
      } = (await written(space, batchId, `?limit=30${cursor ? `&cursor=${cursor}` : ""}`)).json();
      expect(body).toMatchObject({ count: 253, from: "2025-01-01", to: "2026-03-21" });
      seen.push(...body.items.map((i) => i.id));
      if (body.nextCursor === null)
        expect(body.items.at(-1)!.amount).toEqual({
          amount: "-12345678901234567890.123456789012345678",
          currency: "EUR",
        });
      cursor = body.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(253);
    expect(new Set(seen).size).toBe(253);
    const plan = await db.databases.for("transactions").inHousehold(space.householdId, async (q) => {
      const { rows } = await q.query<{ "QUERY PLAN": unknown }>(
        `EXPLAIN (FORMAT JSON) ${IMPORT_WRITTEN_SQL}`,
        [space.householdId, batchId],
      );
      return JSON.stringify(rows[0]!["QUERY PLAN"]);
    });
    expect(plan).toMatch(/"Index Name":"transactions_import_row"/u);
  });

  it("IMP-08@main-flows FR 14: a cursor with a date the database does not have is INVALID_CURSOR, not a failure", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const cursor = Buffer.from(JSON.stringify({ d: "0000-01-01", i: randomUUID() })).toString("base64url");
    const res = await written(space, batch.batchId, `?cursor=${cursor}`);
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ code: "INVALID_CURSOR" });
  });

  it("IMP-08@main-flows FR 13: the pairs of this import still waiting — both sides with account, date and amount; another batch's pair is not among them", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    await appliedPair(space, space.eur[2], space.eur[3], 75);
    const res = await pairs(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      items: [
        {
          outflow: {
            transactionId: expect.any(String),
            accountId: space.eur[0],
            date: "2026-03-20",
            amount: { amount: "-60", currency: "EUR" },
          },
          inflow: {
            transactionId: expect.any(String),
            accountId: space.eur[1],
            date: "2026-03-21",
            amount: { amount: "60", currency: "EUR" },
          },
        },
      ],
      more: false,
    });
  });

  it("IMP-08@main-flows FR 14, IMP-16@poc FR 9: a batch with nothing written — not applied or cancelled — lists no transaction and no pair", async () => {
    const space = await newSpace();
    const cancelled = await appliedPair(space, space.eur[2], space.eur[3]);
    const rolled = await call(space, "POST", `/v1/import/batches/${cancelled.batchId}/rollback`, {
      mode: "all",
    });
    expect(rolled.statusCode, rolled.body).toBe(200);
    // The draft comes after: a space holds one at a time.
    const parsed = await parsedBatch(space, [
      {
        name: "potochnyi.csv",
        account: space.eur[0],
        bytes: statement("1000.00", [["15.03.2026", "500.00", "Зарплата"]], "1500.00"),
      },
    ]);
    for (const { batchId } of [parsed, cancelled]) {
      expect((await written(space, batchId)).json()).toEqual({
        items: [],
        nextCursor: null,
        count: 0,
        from: null,
        to: null,
        accounts: [],
        categories: [],
      });
      expect((await pairs(space, batchId)).json()).toEqual({ items: [], more: false });
    }
  });

  it("IMP-08@main-flows FR 14: another space's batch, an unknown one and a scoped member are «not found», and no module is asked", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const other = await newSpace();
    const before = portCalls;
    for (const read of [written, pairs]) {
      for (const res of [
        await read(other, batch.batchId),
        await read(space, randomUUID()),
        await (read === written
          ? written(space, batch.batchId, "", true)
          : pairs(space, batch.batchId, true)),
      ]) {
        expect(res.statusCode, res.body).toBe(404);
        expect(res.json()).toMatchObject({ code: "NOT_FOUND" });
      }
    }
    expect(portCalls).toBe(before);
  });
});

describe("IMP-08@main-flows FR 13, FR 14: security of the lists of «Готово» (security review of #2495)", () => {
  it("IMP-08@main-flows FR 13, FR 14: another member's draft is «not found», as on every route of a batch", async () => {
    const space = await newSpace();
    const draft = await parsedBatch(space, [
      {
        name: "potochnyi.csv",
        account: space.eur[0],
        bytes: statement("1000.00", [["15.03.2026", "500.00", "Зарплата"]], "1500.00"),
      },
    ]);
    const before = portCalls;
    for (const what of ["transactions", "pairs"]) {
      const res = await app.inject({
        method: "GET",
        url: `/v1/import/batches/${draft.batchId}/${what}`,
        headers: {
          origin: WEB,
          ...principalHeader({ userId: randomUUID(), householdId: space.householdId, role: "viewer" }),
        },
      });
      expect(res.statusCode, res.body).toBe(404);
    }
    expect(portCalls).toBe(before);
  });

  it("IMP-08@main-flows FR 14: a hidden and a rolled-back transaction are neither listed nor counted", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const all = await batchTransactions(space.householdId, batch.batchId);
    await db.owner.query(`UPDATE transactions.transactions SET hidden = true WHERE id = $1`, [all[0]!.id]);
    await db.owner.query(`UPDATE transactions.transactions SET rolled_back_at = now() WHERE id = $1`, [
      all[1]!.id,
    ]);
    const body = (await written(space, batch.batchId)).json();
    expect(body.count).toBe(1);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([all[2]!.id]);
  });

  it("IMP-08@main-flows FR 14: another import's transactions of the same space are neither listed nor counted", async () => {
    const space = await newSpace();
    const batch = await appliedPair(space);
    const second = await appliedPair(space, space.eur[2], space.eur[3], 75);
    for (const { batchId } of [batch, second]) {
      const own = (await batchTransactions(space.householdId, batchId)).map((t) => t.id).sort();
      const body = (await written(space, batchId)).json();
      expect(body.count).toBe(3);
      expect(body.items.map((i: { id: string }) => i.id).sort()).toEqual(own);
    }
  });

  it("IMP-08@main-flows FR 14: a card number of the file shows only its last 4 digits", async () => {
    const space = await newSpace();
    const card = ["4111", "1111", "2222", "3334"].join("");
    const batch = await parsedBatch(space, [
      {
        name: "potochnyi.csv",
        account: space.eur[0],
        bytes: statement("1000.00", [["15.03.2026", "500.00", `Картка ${card}`]], "1500.00"),
      },
    ]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const res = await written(space, batch.batchId);
    expect(res.json().items).toHaveLength(1);
    expect(res.json().items[0].description).toContain("3334");
    expect(leakText(res.body)).not.toContain(card.slice(0, 12));
  });

  it("IMP-08@main-flows FR 13, FR 14: the reads write nothing — no row of any module's table changes", async () => {
    // `platform_context` holds the space binding every transaction sets, reads too.
    const space = await newSpace();
    const batch = await appliedPair(space);
    const writes = async () => {
      const { rows } = await db.owner.query<{ t: string }>(
        `SELECT format('%I.%I', schemaname, tablename) AS t FROM pg_tables
          WHERE schemaname NOT IN ('pg_catalog', 'information_schema', 'platform_context') ORDER BY 1`,
      );
      const seen: Record<string, string> = {};
      for (const { t } of rows) {
        const r = await db.owner.query<{ s: string }>(
          `SELECT count(*) || '/' || coalesce(max(xmin::text::bigint), 0) AS s FROM ${t}`,
        );
        seen[t] = r.rows[0]!.s;
      }
      return seen;
    };
    const before = await writes();
    expect((await written(space, batch.batchId)).statusCode).toBe(200);
    expect((await pairs(space, batch.batchId)).statusCode).toBe(200);
    expect(await writes()).toEqual(before);
  });
});
