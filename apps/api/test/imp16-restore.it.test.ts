import { randomBytes, randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createImportMerchants, type ImportMerchants } from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoryDirectory, createFileCategoryCreation } from "../src/modules/categories/index.ts";
import { createAccountCreationGate, createCategoryCreationGate } from "../src/account-creation-gate.ts";
import { createRefundCategories } from "../src/modules/categorization/index.ts";
import { createRefundPairLookup } from "../src/modules/transfer-matching/index.ts";
import { rollbackPairRelease, schedulerDailyTasks, workerQueues } from "../src/wiring.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  ImportWriteRefused,
  type ImportedRowInput,
  type ImportedTransactions,
  type ImportPlanContext,
  createHoldSettlement,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { principalHeader } from "./http.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { leakText } from "./leak-text.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * IMP-16@poc AC3, the restore half of FR 7 (lead decision 2026-11-29, docs/decisions/log/2026-11-29-imp16-gaps.md) on a real PostgreSQL through
 * the real API, the worker queue of import-sessions, modules transactions and ledger: rows a later batch skipped as
 * duplicates of the rolled-back batch's transactions are written as the later batch's own, so the balance agrees with its
 * statement; once; a dead job and its daily recovery (ARC-04 FR 4, #249); the rows kept with «Залишити змінені»; another
 * space; ids only in the stored rows and in the job. The accounts module is the test's port (an EUR account). Synthetic data only.
 */
const WEB = "http://localhost:5173";
const start = Date.parse("2026-11-20T10:00:00Z");
let nowMs = start;
const clock = { now: () => nowMs };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;
let pairs: ReturnType<typeof rollbackPairRelease>;
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
  readonly subaccountId: string;
  readonly ledgerAccountId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = randomUUID();
  const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
  const posting: PostingAccount = { accountId: eur, kind: "current", status: "active", subaccounts: [sub] };
  accountsOf.set(`${householdId}/${eur}`, posting);
  // The worker as src/wiring.ts wires it reads module accounts' own tables for the transactions hand-off (#1026).
  await seedPostingAccount(db.owner, householdId, posting);
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
  );
  return {
    accountId,
    householdId,
    eur,
    subaccountId: sub.subaccountId,
    ledgerAccountId: sub.ledgerAccountId,
  };
}

/** One more EUR account of the space, as the test's accounts port and the accounts tables hold it. */
async function addAccount(householdId: string, accountId: string = randomUUID()): Promise<string> {
  const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
  const posting: PostingAccount = { accountId, kind: "current", status: "active", subaccounts: [sub] };
  accountsOf.set(`${householdId}/${accountId}`, posting);
  await seedPostingAccount(db.owner, householdId, posting);
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
  );
  return accountId;
}

function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

interface Line {
  readonly date: string;
  readonly amount: string;
  readonly description: string;
}

/** A statement whose figures agree (opening 1 000,00 EUR, its rows, the closing balance); a day past 12 fixes the order. */
function statement(lines: readonly Line[]): Buffer {
  const closing = lines.reduce((sum, l) => sum.plus(l.amount), new Decimal("1000.00"));
  return Buffer.from(
    [
      "Вхідний залишок:;1000.00 EUR",
      "Дата;Сума;Опис",
      ...lines.map((l) => `${l.date};${l.amount};${l.description}`),
      `Кінцевий залишок:;${closing.toFixed(2)} EUR`,
    ].join("\r\n") + "\r\n",
    "utf8",
  );
}

async function parsedBatch(
  space: Space,
  name: string,
  bytes: Buffer,
  bound = true,
  second?: { bytes: Buffer; accountId: string },
): Promise<string> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
    ),
    bytes,
    ...(second
      ? [
          Buffer.from(
            `\r\n--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="second.csv"\r\nContent-Type: text/csv\r\n\r\n`,
          ),
          second.bytes,
        ]
      : []),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const fileIds = (uploaded.json().files as { id: string }[]).map((f) => f.id);
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId, i) => ({
      fileId,
      ...(bound ? { accountId: i === 1 && second ? second.accountId : space.eur } : {}),
    })),
  });
  expect(started.statusCode, started.body).toBe(200);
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
    households: async () => [space.householdId],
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
  return batchId;
}

async function applied(space: Space, name: string, lines: readonly Line[]): Promise<string> {
  const batchId = await parsedBatch(space, name, statement(lines));
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return batchId;
}

const rollback = (space: Space, batchId: string, mode?: "keep-changed" | "all") =>
  call(space, "POST", `/v1/import/batches/${batchId}/rollback`, mode === undefined ? {} : { mode });

/** The account's balance in the journal (all dates). */
async function balance(space: Space): Promise<string> {
  const money = await ledger.balanceAt(space.householdId, space.ledgerAccountId, "2026-12-31");
  return new Decimal(money.toDecimalString()).toFixed(2);
}

/** Module transactions as the app wires it: a crash after its step leaves module import-sessions behind. */
const transactionsPort = (withPairs = true) =>
  createImportedTransactions(db.databases.for("transactions"), {
    accounts,
    ledger,
    audit,
    newId: randomUUID,
    now: clock.now,
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
    ...(withPairs ? { pairs } : {}),
  });

/** While `refuseWrites` is set, the apply's write plans (the rows are recorded) and is then refused, as a closed account would. */
let refuseWrites = false;
/** Runs once before the next apply's write (module transactions' import lock): what a concurrent request does then. */
let beforeWrite: (() => Promise<void>) | null = null;
/**
 * IMP-04@main-flows FR 4 (#1798): while set, the apply's rows go to the write with this table fingerprint (undefined —
 * none), as a table import gives them: the write's check of a fingerprint another row holds is reached by the real apply.
 */
let fingerprintOf: ((row: ImportedRowInput) => string | undefined) | null = null;
/** Runs once after the next `create` of the apply that hands back a held row: what a concurrent rollback does then. */
let afterHeld: (() => Promise<void>) | null = null;
const withFingerprints = (context: ImportPlanContext): ImportPlanContext => {
  const of = fingerprintOf;
  if (of === null) return context;
  return {
    ...context,
    create: async (rows) => {
      const out = await context.create(
        rows.map((r) => {
          const key = of(r);
          return key === undefined ? r : { ...r, sheetFingerprint: key };
        }),
      );
      const hook = afterHeld;
      if (hook && out.held.length > 0) {
        afterHeld = null;
        await hook();
      }
      return out;
    },
  };
};
const refusingWrites = (real: ImportedTransactions): ImportedTransactions => ({
  ...real,
  write: async (householdId, input, plan) => {
    const hook = beforeWrite;
    beforeWrite = null;
    if (hook) await hook();
    return refuseWrites
      ? real.write(householdId, input, async (context) => {
          await plan(withFingerprints(context));
          throw new ImportWriteRefused("account-closed", { accountId: input.accountIds[0] ?? "" });
        })
      : real.write(householdId, input, (context) => plan(withFingerprints(context)));
  },
});

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  pairs = rollbackPairRelease(audit, db.databases);
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    now: () => new Date(clock.now()),
  });
  const parts = testParts(db, { clock, audit, categoryDirectory: directory, ledger });
  app = testServer(db, {
    // Many uploads of many spaces in one file; the limits are tested elsewhere (NFR-14).
    rateLimits: "off",
    transferMatching: parts.transferMatching({
      candidates,
      rates: async (requests) => requests.map(() => null),
      paired: lookup.pairedIds,
      holds: {
        audit,
        sides: candidates,
        settlement: createHoldSettlement(db.databases.for("transactions"), { accounts, ledger, audit }),
      },
      refunds: {
        audit,
        sides: candidates,
        categories: createRefundCategories(db.databases.for("categorization"), directory),
      },
    }),
    categories: parts.categories(),
    categorization: parts.categorization(),
    transactions: parts.transactions({
      inRefundPair: lookup.inPair,
      accounts: accounts as AccountDirectory,
    }),
    importSessions: parts.importSessions({
      files,
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      accountCreation: createAccountCreationGate({
        flags: { isEnabled: async () => true },
        entitlements: { isEnabled: async () => true },
      }),
      categoryCreation: createCategoryCreationGate({
        flags: { isEnabled: async () => true },
        entitlements: { isEnabled: async () => true },
      }),
      apply: {
        accounts: {
          create: async (householdId, _actor, input) => {
            if (!accountsOf.has(`${householdId}/${input.id}`)) await addAccount(householdId, input.id);
            return { kind: "created", accountId: input.id };
          },
          setOpeningBalance: async () => ({ kind: "not-found" }) as never,
        },
        categories: createFileCategoryCreation({
          db: db.databases.for("categories"),
          audit,
          newId: randomUUID,
          clock,
        }),
        transactions: refusingWrites(
          createImportedTransactions(db.databases.for("transactions"), {
            accounts,
            ledger,
            audit,
            newId: randomUUID,
            now: clock.now,
            merged: createImportCategoryCarry(db.databases.for("categorization")),
            categories: createTransactionCategoryRead(db.databases.for("categorization")),
            pairs,
          }),
        ),
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const DESCRIPTION = "Синтетична кав'ярня";

/** Rows of a statement as the person's bank prints them: day, amount, the same description in every file. */
const lines = (...amounts: string[]): Line[] =>
  amounts.map((amount, i) => ({ date: `${13 + i}.04.2026`, amount, description: `${DESCRIPTION} ${i + 1}` }));

interface TxRow {
  id: string;
  amount: string;
  occurred_on: string;
  account_id: string;
  rolled_back: boolean;
  import_batch_id: string | null;
  import_row: number | null;
}

async function transactions(householdId: string): Promise<TxRow[]> {
  const { rows } = await db.owner.query<TxRow>(
    `SELECT id, trim_scale(amount)::text AS amount, occurred_on::text AS occurred_on, account_id::text AS account_id,
            rolled_back_at IS NOT NULL AS rolled_back, import_batch_id, import_row
       FROM transactions.transactions WHERE household_id = $1 ORDER BY import_batch_id, import_row`,
    [householdId],
  );
  return rows;
}

const ofBatch = async (space: Space, batchId: string) =>
  (await transactions(space.householdId)).filter((t) => t.import_batch_id === batchId && !t.rolled_back);

async function skippedRows(householdId: string) {
  const { rows } = await db.owner.query<{
    batch_id: string;
    row_number: number;
    of_batch_id: string;
    restored: boolean;
  }>(
    `SELECT batch_id, row_number, of_batch_id, restored_at IS NOT NULL AS restored
       FROM import_sessions.skipped_rows WHERE household_id = $1 ORDER BY batch_id, row_number`,
    [householdId],
  );
  return rows;
}

const restoreJobs = async (householdId: string) =>
  (
    await db.owner.query<{ state: string; payload: unknown }>(
      `SELECT state, payload FROM import_sessions.jobs
        WHERE household_id = $1 AND name = 'import-sessions.restore-skipped' ORDER BY created_at`,
      [householdId],
    )
  ).rows;

/** The restore's rows with the fingerprints of `fingerprintOf` too, as a table import's restore gives them. */
const withRestoreFingerprints = (real: ImportedTransactions): ImportedTransactions => ({
  ...real,
  restore: (householdId, input, plan) =>
    real.restore(householdId, input, (context) => plan(withFingerprints(context))),
});

/** The import-sessions worker with the restore step, as src/wiring.ts gives it (the same ports, the test's accounts). */
async function drain(space: Space, merchants?: ImportMerchants): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, undefined, {
        keys,
        transactions: withRestoreFingerprints(transactionsPort()),
        categories: createFileCategoryCreation({
          db: db.databases.for("categories"),
          audit,
          newId: randomUUID,
          clock,
        }),
        ...(merchants ? { merchants } : {}),
        now: clock.now,
        newId: randomUUID,
      }),
    ],
    households: async () => [space.householdId],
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

/** An earlier batch (`first` rows) and a later one that repeats the first two rows of it and adds one. */
async function twoBatches(space: Space) {
  const first = await applied(space, "kviten.csv", lines("-10.00", "-20.00", "-5.00"));
  // The later file has the same first two rows (the same date, amount and text) and a third of its own.
  const rows: Line[] = [
    ...lines("-10.00", "-20.00"),
    { date: "20.04.2026", amount: "-7.00", description: "Нова" },
  ];
  const later = await parsedBatch(space, "kviten-2.csv", statement(rows));
  const res = await call(space, "POST", `/v1/import/batches/${later}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return { first, later, counts: res.json().result?.counts ?? res.json().counts };
}

describe("IMP-16@poc AC3: rows a later batch skipped as duplicates are created after the rollback", () => {
  it("IMP-16@poc AC3: the later batch skipped 2 rows as duplicates of this one; after the rollback they are created as the later batch's transactions and the balance agrees with its statement", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later, counts } = await twoBatches(space);
    expect(counts).toMatchObject({ duplicate: 2 });
    expect(await balance(space)).toBe("-42.00");
    expect(await skippedRows(space.householdId)).toEqual([
      { batch_id: later, row_number: 3, of_batch_id: first, restored: false },
      { batch_id: later, row_number: 4, of_batch_id: first, restored: false },
    ]);

    const res = await rollback(space, first, "all");
    expect(res.statusCode, res.body).toBe(200);
    // The rollback is its own step: the balance lacks the skipped rows until the job has run (the lead's decision).
    expect(await balance(space)).toBe("-7.00");
    expect((await restoreJobs(space.householdId)).map((j) => j.state)).toEqual(["queued"]);

    await drain(space);
    expect((await restoreJobs(space.householdId)).map((j) => j.state)).toEqual(["done"]);
    const rows = await ofBatch(space, later);
    expect(rows.map((t) => [t.import_row, t.amount])).toEqual([
      [3, "-10"],
      [4, "-20"],
      [5, "-7"],
    ]);
    // The recreated rows keep the statement's date and account.
    expect(rows.map((t) => [t.occurred_on, t.account_id])).toEqual([
      ["2026-04-13", space.eur],
      ["2026-04-14", space.eur],
      ["2026-04-20", space.eur],
    ]);
    // The later batch's statement: 1 000,00 − 10 − 20 − 7, the journal agrees with the rows.
    expect(await balance(space)).toBe("-37.00");
    expect((await skippedRows(space.householdId)).every((s) => s.restored)).toBe(true);
    // The audit entry of the later batch counts the rows written.
    const entries = await db.owner.query<{ changes: { field: string; after: string }[] }>(
      `SELECT changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND entity_id = $2`,
      [space.householdId, later],
    );
    expect(entries.rows.flatMap((e) => e.changes).find((c) => c.field === "rows.restored")?.after).toBe("2");
    // Nothing of a file's text is kept in the table or the job (ids only).
    const stored = JSON.stringify([
      await skippedRows(space.householdId),
      await restoreJobs(space.householdId),
    ]);
    expect(leakText(stored)).not.toContain(DESCRIPTION);
    expect(leakText(stored)).not.toContain("10.00");
  });

  it("IMP-16@poc AC3: the job again and a repeated «Відкотити» create nothing more", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twoBatches(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'queued', attempts = 0 WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
      [space.householdId],
    );
    await drain(space);
    expect(await ofBatch(space, later)).toHaveLength(3);
    expect(await balance(space)).toBe("-37.00");
  });

  it("ARC-04@poc FR 4: a restore job in state dead goes back to the queue with the daily recovery and the rows are written once", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twoBatches(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'dead', attempts = 8
        WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
      [space.householdId],
    );
    await drain(space);
    expect((await restoreJobs(space.householdId)).map((j) => j.state)).toEqual(["dead"]);
    expect(await ofBatch(space, later)).toHaveLength(1);

    const tasks = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: clock.now,
    });
    const names = tasks.map((t) => t.name);
    expect(names.indexOf("import-sessions.hand-off-recovery")).toBeLessThan(
      names.indexOf("queue.retention-cleanup"),
    );
    await tasks.find((t) => t.name === "import-sessions.hand-off-recovery")!.run();
    expect((await restoreJobs(space.householdId)).map((j) => j.state)).toEqual(["queued"]);
    await drain(space);
    expect((await restoreJobs(space.householdId)).map((j) => j.state)).toEqual(["done"]);
    expect(await ofBatch(space, later)).toHaveLength(3);
    expect(await balance(space)).toBe("-37.00");
  });

  it("IMP-16@poc AC3: «Залишити змінені вручну» keeps the changed original — its duplicate is not created, the operation stays one", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twoBatches(space);
    const original = (await transactions(space.householdId)).find(
      (t) => t.import_batch_id === first && t.import_row === 3,
    )!;
    await db.owner.query(
      `UPDATE transactions.transactions SET note = 'Своя' WHERE household_id = $1 AND id = $2`,
      [space.householdId, original.id],
    );
    expect((await rollback(space, first, "keep-changed")).statusCode).toBe(200);
    await drain(space);
    // The first skipped row of the later batch stays skipped (its original is kept), the second is written.
    expect((await ofBatch(space, later)).map((t) => t.import_row)).toEqual([4, 5]);
    expect(await balance(space)).toBe("-37.00");
    expect((await skippedRows(space.householdId)).map((s) => s.restored)).toEqual([false, true]);
  });

  it("IMP-16@poc AC3: a later batch that was rolled back first gets nothing", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twoBatches(space);
    expect((await rollback(space, later, "all")).statusCode).toBe(200);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect(await ofBatch(space, later)).toEqual([]);
    expect(await balance(space)).toBe("0.00");
  });

  it("IMP-16@poc AC3: a later batch whose rollback is recorded in module transactions but not finished here gets nothing", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twoBatches(space);
    // The later batch's rollback stopped after its step B (module transactions): its batch is still «застосовано» here.
    await transactionsPort().rollback(space.householdId, {
      batchId: later,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode: "all",
    });
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect(await ofBatch(space, later)).toEqual([]);
    expect(await balance(space)).toBe("0.00");
  });

  it("IMP-16@poc AC3: two later batches skipped the same original — after its rollback every operation exists once and the next rollback keeps it (IMP-18@poc FR 2)", async () => {
    nowMs = start;
    const space = await newSpace();
    const a = await applied(space, "a.csv", lines("-10.00", "-20.00"));
    const b = await applied(space, "b.csv", lines("-10.00", "-20.00", "-5.00"));
    const c = await applied(space, "c.csv", lines("-10.00", "-20.00", "-5.00", "-3.00"));
    expect(await balance(space)).toBe("-38.00");
    expect((await rollback(space, a, "all")).statusCode).toBe(200);
    await drain(space);
    const live = async () => (await transactions(space.householdId)).filter((t) => !t.rolled_back);
    expect((await live()).map((t) => t.amount).sort()).toEqual(["-10", "-20", "-3", "-5"]);
    expect(await balance(space)).toBe("-38.00");
    // The skipped rows that were not written are still bound to a live original: rolling it back restores them.
    expect((await rollback(space, b, "all")).statusCode).toBe(200);
    await drain(space);
    expect((await live()).map((t) => t.amount).sort()).toEqual(["-10", "-20", "-3", "-5"]);
    expect(await ofBatch(space, b)).toEqual([]);
    expect((await ofBatch(space, c)).length).toBe(4);
    expect(await balance(space)).toBe("-38.00");
  });

  it("IMP-16@poc AC3: the same rows imported between the rollback and the job are not doubled by the job", async () => {
    nowMs = start;
    const space = await newSpace();
    const a = await applied(space, "a.csv", lines("-10.00", "-20.00"));
    const b = await applied(space, "b.csv", lines("-10.00", "-20.00", "-5.00"));
    expect((await rollback(space, a, "all")).statusCode).toBe(200);
    // Nothing live matches the two rows now, so a new import writes them.
    const d = await applied(space, "d.csv", lines("-10.00", "-20.00"));
    expect((await ofBatch(space, d)).map((t) => t.amount)).toEqual(["-10", "-20"]);
    await drain(space);
    expect((await ofBatch(space, b)).map((t) => t.amount)).toEqual(["-5"]);
    const live = (await transactions(space.householdId)).filter((t) => !t.rolled_back);
    expect(live.map((t) => t.amount).sort()).toEqual(["-10", "-20", "-5"]);
    expect(await balance(space)).toBe("-35.00");
  });

  it("IMP-16@poc AC3: the batch a row is skipped again against, rolled back while the job runs, still gets the row restored", async () => {
    nowMs = start;
    const space = await newSpace();
    const a = await applied(space, "a.csv", lines("-10.00", "-20.00"));
    const b = await applied(space, "b.csv", lines("-10.00", "-20.00", "-5.00"));
    expect((await rollback(space, a, "all")).statusCode).toBe(200);
    const d = await applied(space, "d.csv", lines("-10.00", "-20.00"));
    // The job skips B's two rows again against D's transactions; D is rolled back in full before the job commits.
    const real = transactionsPort();
    let rolledBackD = false;
    const worker = createWorker({
      queues: [
        createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, undefined, {
          keys,
          transactions: {
            rolledBackAmong: (h, ids) => real.rolledBackAmong(h, ids),
            restore: async (h, input, plan) => {
              const out = await real.restore(h, input, plan);
              if (!rolledBackD) {
                rolledBackD = true;
                expect((await rollback(space, d, "all")).statusCode).toBe(200);
              }
              return out;
            },
          },
          now: clock.now,
          newId: randomUUID,
        }),
      ],
      households: async () => [space.householdId],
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
    expect(rolledBackD).toBe(true);
    await drain(space);
    // A and D are rolled back: B's statement holds, every operation once.
    expect((await ofBatch(space, b)).map((t) => t.amount)).toEqual(["-10", "-20", "-5"]);
    expect(await balance(space)).toBe("-35.00");
  });

  it("IMP-16@poc AC3: a later batch whose write is refused leaves no skipped rows, and the next attempt records them again", async () => {
    nowMs = start;
    const space = await newSpace();
    const first = await applied(space, "kviten.csv", lines("-10.00", "-20.00", "-5.00"));
    const later = await parsedBatch(space, "kviten-2.csv", statement(lines("-10.00", "-20.00")));
    refuseWrites = true;
    try {
      const refused = await call(space, "POST", `/v1/import/batches/${later}/apply`);
      expect(refused.statusCode, refused.body).not.toBe(200);
    } finally {
      refuseWrites = false;
    }
    // The attempt was given up: its plan's skipped rows were never written, so none stay behind.
    expect(await skippedRows(space.householdId)).toEqual([]);
    const retry = await call(space, "POST", `/v1/import/batches/${later}/apply`);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(
      (await skippedRows(space.householdId)).map((s) => [s.batch_id, s.row_number, s.of_batch_id]),
    ).toEqual([
      [later, 3, first],
      [later, 4, first],
    ]);
  });

  it("IMP-16@poc AC3: another space's skipped rows and transactions are not touched by this space's rollback", async () => {
    nowMs = start;
    const mine = await newSpace();
    const theirs = await newSpace();
    const a = await twoBatches(mine);
    const b = await twoBatches(theirs);
    const before = await transactions(theirs.householdId);
    expect((await rollback(mine, a.first, "all")).statusCode).toBe(200);
    await drain(mine);
    await drain(theirs);
    expect(await transactions(theirs.householdId)).toEqual(before);
    expect((await skippedRows(theirs.householdId)).every((s) => !s.restored)).toBe(true);
    expect(await restoreJobs(theirs.householdId)).toEqual([]);
    expect(await balance(theirs)).toBe("-42.00");
    expect(b.later).not.toBe(a.later);
  });
});

describe("IMP-04@main-flows FR 4 (#1798): a row the write skips because another batch's row holds its fingerprint", () => {
  /** The first batch's row and the later batch's first row stand for one line of a table (one fingerprint). */
  const KEY = "sec1808:the-same-table-line";
  const holderAndLater = async (space: Space) => {
    fingerprintOf = (r) =>
      new Decimal(r.amount.toDecimalString()).toFixed(2) === "-10.00" ? KEY : undefined;
    try {
      const first = await applied(space, "kviten.csv", [
        { date: "13.04.2026", amount: "-10.00", description: `${DESCRIPTION} 1` },
      ]);
      // Another date and text: the duplicate plan (by key) does not match it, so it plans the row as written.
      const later = await parsedBatch(
        space,
        "kviten-2.csv",
        statement([
          { date: "25.04.2026", amount: "-10.00", description: "Інший опис" },
          { date: "26.04.2026", amount: "-3.00", description: "Нова" },
        ]),
      );
      const res = await call(space, "POST", `/v1/import/batches/${later}/apply`);
      expect(res.statusCode, res.body).toBe(200);
      return {
        first,
        later,
        counts: (res.json().result?.counts ?? res.json().counts) as Record<string, number>,
      };
    } finally {
      fingerprintOf = null;
    }
  };

  it("IMP-04@main-flows FR 4: the skipped row is counted as a duplicate of the holder, never as imported, and is kept with the batch's skipped rows (IMP-16@poc FR 7)", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later, counts } = await holderAndLater(space);
    expect(counts).toMatchObject({ duplicate: 1, import: 1 });
    expect((await ofBatch(space, later)).map((t) => t.amount)).toEqual(["-3"]);
    expect(await balance(space)).toBe("-13.00");
    expect(await skippedRows(space.householdId)).toEqual([
      { batch_id: later, row_number: 3, of_batch_id: first, restored: false },
    ]);
  });

  it("IMP-16@poc AC3: the holder's batch rolled back — the skipped row is created in the later batch, once", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await holderAndLater(space);
    const res = await rollback(space, first, "all");
    expect(res.statusCode, res.body).toBe(200);
    expect(await balance(space)).toBe("-3.00");
    await drain(space);
    expect((await ofBatch(space, later)).map((t) => [t.import_row, t.amount])).toEqual([
      [3, "-10"],
      [4, "-3"],
    ]);
    expect(await balance(space)).toBe("-13.00");
    expect((await skippedRows(space.householdId)).every((s) => s.restored)).toBe(true);
  });

  it("IMP-16@poc AC3: a third batch took the fingerprint between the rollback and the restore — the row is skipped again against that batch, never written twice, and comes back with its rollback", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await holderAndLater(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    // The third batch's line is the same table line (the fingerprint) under another amount: the plan (by key) never
    // matches the restored row with it, only the write's check of the fingerprint does.
    fingerprintOf = (r) =>
      ["-10.00", "-99.00"].includes(new Decimal(r.amount.toDecimalString()).toFixed(2)) ? KEY : undefined;
    try {
      const third = await applied(space, "kviten-3.csv", [
        { date: "10.05.2026", amount: "-99.00", description: "Третій опис" },
      ]);
      await drain(space);
      expect((await ofBatch(space, later)).map((t) => t.amount)).toEqual(["-3"]);
      expect(await balance(space)).toBe("-102.00");
      expect(await skippedRows(space.householdId)).toEqual([
        { batch_id: later, row_number: 3, of_batch_id: third, restored: false },
      ]);
      expect((await rollback(space, third, "all")).statusCode).toBe(200);
      await drain(space);
      expect((await ofBatch(space, later)).map((t) => t.amount)).toEqual(["-10", "-3"]);
      expect(await balance(space)).toBe("-13.00");
    } finally {
      fingerprintOf = null;
    }
  });

  it("IMP-04@main-flows FR 4: the holder's batch rolled back while the later apply binds the held row — the row is written, not lost as a skipped row of a rolled-back batch", async () => {
    nowMs = start;
    const space = await newSpace();
    fingerprintOf = (r) =>
      new Decimal(r.amount.toDecimalString()).toFixed(2) === "-10.00" ? KEY : undefined;
    try {
      const first = await applied(space, "kviten.csv", [
        { date: "13.04.2026", amount: "-10.00", description: `${DESCRIPTION} 1` },
      ]);
      const later = await parsedBatch(
        space,
        "kviten-2.csv",
        statement([{ date: "25.04.2026", amount: "-10.00", description: "Інший опис" }]),
      );
      // The rollback's steps commit after the write found the holder and before the row is bound to its batch.
      afterHeld = async () => {
        await db.owner.query(
          `UPDATE transactions.transactions SET rolled_back_at = now() WHERE household_id = $1 AND import_batch_id = $2`,
          [space.householdId, first],
        );
        await db.owner.query(`UPDATE import_sessions.batches SET state = 'rolled-back' WHERE id = $1`, [
          first,
        ]);
      };
      const res = await call(space, "POST", `/v1/import/batches/${later}/apply`);
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json().result?.counts ?? res.json().counts) as Record<string, number>).toMatchObject({
        import: 1,
        duplicate: 0,
      });
      expect((await ofBatch(space, later)).map((t) => t.amount)).toEqual(["-10"]);
      expect(await skippedRows(space.householdId)).toEqual([]);
    } finally {
      fingerprintOf = null;
      afterHeld = null;
    }
  });
});

describe("IMP-04@main-flows FR 4 (#1798): the holder of the fingerprint is a row kept by a rollback", () => {
  const KEY = "sec1808:a-kept-table-line";
  it("IMP-04@main-flows FR 4: a row held by a kept row of a rolled-back batch is a duplicate of it, never counted as imported", async () => {
    nowMs = start;
    const space = await newSpace();
    fingerprintOf = (r) =>
      new Decimal(r.amount.toDecimalString()).toFixed(2) === "-10.00" ? KEY : undefined;
    try {
      const first = await applied(space, "kviten.csv", [
        { date: "13.04.2026", amount: "-10.00", description: `${DESCRIPTION} 1` },
      ]);
      const original = (await transactions(space.householdId)).find((t) => t.import_batch_id === first)!;
      await db.owner.query(
        `UPDATE transactions.transactions SET note = 'Своя' WHERE household_id = $1 AND id = $2`,
        [space.householdId, original.id],
      );
      expect((await rollback(space, first, "keep-changed")).statusCode).toBe(200);
      await drain(space);
      const later = await parsedBatch(
        space,
        "kviten-2.csv",
        statement([
          { date: "25.04.2026", amount: "-10.00", description: "Інший опис" },
          { date: "26.04.2026", amount: "-3.00", description: "Нова" },
        ]),
      );
      const res = await call(space, "POST", `/v1/import/batches/${later}/apply`);
      expect(res.statusCode, res.body).toBe(200);
      const counts = (res.json().result?.counts ?? res.json().counts) as Record<string, number>;
      const written = (await ofBatch(space, later)).map((t) => t.amount);
      expect(written).toEqual(["-3"]);
      expect(counts).toMatchObject({ import: 1, duplicate: 1 });
      // Bound only to a batch that stands: the rolled-back batch restores nothing, so no skipped row of the later batch.
      expect((await skippedRows(space.householdId)).filter((s) => s.batch_id === later)).toEqual([]);
    } finally {
      fingerprintOf = null;
    }
  });
});

const preview = async (space: Space, batchId: string) =>
  (await call(space, "GET", `/v1/import/batches/${batchId}/rollback`)).json().rollback;

describe("IMP-16@poc AC3: the later file got its account by a decision, not at the upload (#2347)", () => {
  const decide = async (space: Space, batchId: string, decisions: (fileId: string) => object[]) => {
    const { rows } = await db.owner.query<{ id: string }>(
      `SELECT id FROM import_sessions.batch_files WHERE household_id = $1 AND batch_id = $2`,
      [space.householdId, batchId],
    );
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, {
      decisions: decisions(rows[0]!.id),
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const applyNow = (space: Space, batchId: string) =>
    call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  const own = (fileId: string, extra: object) => [{ kind: "file-account", fileId, account: "own", ...extra }];
  const states = async (space: Space) => (await restoreJobs(space.householdId)).map((j) => j.state);
  const inAccount = async (space: Space, batchId: string) =>
    (await ofBatch(space, batchId)).map((t) => [t.amount, t.account_id]);
  const rows: Line[] = [
    ...lines("-10.00", "-20.00"),
    { date: "20.04.2026", amount: "-7.00", description: "Нова" },
  ];

  async function existingOwn(space: Space) {
    const first = await applied(space, "a.csv", lines("-10.00", "-20.00", "-5.00"));
    const later = await parsedBatch(space, "b.csv", statement(rows), false);
    await decide(space, later, (f) => own(f, { action: "existing", accountId: space.eur }));
    const res = await applyNow(space, later);
    expect(res.statusCode, res.body).toBe(200);
    expect(await ofBatch(space, later)).toHaveLength(1);
    return { first, later };
  }

  it("IMP-16@poc AC3: «Це мій наявний» — the skipped rows are in the account after the rollback, the balance is right, the job is done and writes nothing more", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await existingOwn(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect(await states(space)).toEqual(["done"]);
    expect(await inAccount(space, later)).toEqual([
      ["-10", space.eur],
      ["-20", space.eur],
      ["-7", space.eur],
    ]);
    expect(await balance(space)).toBe("-37.00");
    await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'queued', attempts = 0 WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
      [space.householdId],
    );
    await drain(space);
    expect(await ofBatch(space, later)).toHaveLength(3);
    expect(await balance(space)).toBe("-37.00");
  });

  it("IMP-16@poc FR 7 (sec2352): the job ends after the rows are written and before they are marked — the second run writes nothing twice", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await existingOwn(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    const once = await transactions(space.householdId);
    await db.owner.query(
      `UPDATE import_sessions.skipped_rows SET restored_at = NULL WHERE household_id = $1`,
      [space.householdId],
    );
    await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'queued', attempts = 0
        WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
      [space.householdId],
    );
    await drain(space);
    expect(await states(space)).toEqual(["done"]);
    expect(await transactions(space.householdId)).toEqual(once);
    expect(await ofBatch(space, later)).toHaveLength(3);
    expect(await balance(space)).toBe("-37.00");
    expect((await skippedRows(space.householdId)).every((r) => r.restored)).toBe(true);
  });

  it("IMP-16@poc FR 7, AC5 (sec2352): a decision that names another space's account — nothing is written in either space, the rows stay skipped", async () => {
    nowMs = start;
    const [space, other] = [await newSpace(), await newSpace()];
    const { first, later } = await existingOwn(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    const changed = await db.owner.query(
      `UPDATE import_sessions.decisions SET decision = jsonb_set(decision, '{accountId}', to_jsonb($3::text))
        WHERE household_id = $1 AND batch_id = $2 AND decision->>'kind' = 'file-account'`,
      [space.householdId, later, other.eur],
    );
    expect(changed.rowCount).toBe(1);
    await db.owner.query(`UPDATE import_sessions.skipped_rows SET account_id = $2 WHERE household_id = $1`, [
      space.householdId,
      other.eur,
    ]);
    await drain(space);
    expect(await states(space)).not.toEqual(["done"]);
    expect(await ofBatch(space, later)).toHaveLength(1);
    expect(await transactions(other.householdId)).toEqual([]);
    expect(await balance(other)).toBe("0.00");
    expect((await skippedRows(space.householdId)).some((r) => r.restored)).toBe(false);
  });

  it("IMP-16@poc AC3: a job left dead from before the fix is picked up by the daily recovery and writes the rows", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await existingOwn(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'dead', attempts = 8
        WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
      [space.householdId],
    );
    const tasks = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: clock.now,
    });
    await tasks.find((t) => t.name === "import-sessions.hand-off-recovery")!.run();
    await drain(space);
    expect(await states(space)).toEqual(["done"]);
    expect(await ofBatch(space, later)).toHaveLength(3);
    expect(await balance(space)).toBe("-37.00");
  });

  it("IMP-16@poc AC3: an account «Створити рахунок» made (left by a refused apply, then imported into) gets its skipped rows", async () => {
    nowMs = start;
    const space = await newSpace();
    const later = await parsedBatch(space, "b.csv", statement(rows), false);
    await decide(space, later, (f) => own(f, { action: "create", name: "Нова картка", currency: "EUR" }));
    refuseWrites = true;
    try {
      expect((await applyNow(space, later)).statusCode).not.toBe(200);
    } finally {
      refuseWrites = false;
    }
    const made = [...accountsOf.keys()]
      .filter((k) => k.startsWith(`${space.householdId}/`))
      .map((k) => k.split("/")[1]!)
      .find((id) => id !== space.eur)!;
    const first = await applied({ ...space, eur: made }, "a.csv", lines("-10.00", "-20.00", "-5.00"));
    const res = await applyNow(space, later);
    expect(res.statusCode, res.body).toBe(200);
    expect(await inAccount(space, later)).toEqual([["-7", made]]);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect(await states(space)).toEqual(["done"]);
    expect(await inAccount(space, later)).toEqual([
      ["-10", made],
      ["-20", made],
      ["-7", made],
    ]);
  });

  // #2379: without a currency column the restore reads the rows in the chosen accounts' currencies, as the apply does.
  it.each([
    ["", true],
    [", also with no currency column (IMP-08@main-flows FR 8)", false],
  ] as const)(
    "IMP-16@poc AC3: a file with several accounts — each account's skipped rows are written into that account%s",
    async (_title, named) => {
      nowMs = start;
      const space = await newSpace();
      const cash = await addAccount(space.householdId);
      const table = (...more: string[]) =>
        Buffer.from(
          [
            "Дата;Рахунок;Опис;Сума;Валюта",
            "13.04.2026;Картка;Кава;-10.00;EUR",
            "14.04.2026;Готівка;Ринок;-20.00;EUR",
            "17.04.2026;Картка;Аптека;-30.00;EUR",
            "18.04.2026;Готівка;Квиток;-40.00;EUR",
            ...more,
          ]
            .map((line) => (named ? line : line.slice(0, line.lastIndexOf(";"))))
            .join("\r\n") + "\r\n",
          "utf8",
        );
      const applyTable = async (name: string, bytes: Buffer) => {
        const batchId = await parsedBatch(space, name, bytes, false);
        await decide(space, batchId, (fileId) => [
          { kind: "file-account", fileId, account: "a0", action: "existing", accountId: space.eur },
          { kind: "file-account", fileId, account: "a1", action: "existing", accountId: cash },
        ]);
        const res = await applyNow(space, batchId);
        expect(res.statusCode, res.body).toBe(200);
        return batchId;
      };
      const first = await applyTable("a.csv", table());
      const later = await applyTable(
        "b.csv",
        table("15.04.2026;Картка;Хліб;-3.00;EUR", "16.04.2026;Готівка;Сік;-4.00;EUR"),
      );
      expect(await inAccount(space, later)).toEqual([
        ["-3", space.eur],
        ["-4", cash],
      ]);
      expect((await rollback(space, first, "all")).statusCode).toBe(200);
      await drain(space);
      expect(await states(space)).toEqual(["done"]);
      expect(await inAccount(space, later)).toEqual([
        ["-10", space.eur],
        ["-20", cash],
        ["-30", space.eur],
        ["-40", cash],
        ["-3", space.eur],
        ["-4", cash],
      ]);
      expect((await skippedRows(space.householdId)).every((r) => r.restored)).toBe(true);
    },
  );
});

describe("IMP-16@poc FR 7: the rollback dialog counts the rows later batches skipped", () => {
  it("IMP-16@poc FR 7: GET …/rollback gives skippedLater — the rows of later batches skipped as duplicates of this batch; the later batch itself and a batch nobody skipped against give 0", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twoBatches(space);
    expect(await preview(space, first)).toMatchObject({ transactions: 3, skippedLater: 2 });
    expect(await preview(space, later)).toMatchObject({ transactions: 1, skippedLater: 0 });
    const alone = await applied(space, "traven.csv", lines("-3.00"));
    expect(await preview(space, alone)).toMatchObject({ skippedLater: 0 });
  });

  it("IMP-16@poc FR 7: a later batch that was rolled back is not counted, and another space's rows are not either", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twoBatches(space);
    expect((await rollback(space, later, "all")).statusCode).toBe(200);
    expect(await preview(space, first)).toMatchObject({ skippedLater: 0 });
    const other = await newSpace();
    const b = await twoBatches(other);
    // Another space's skipped rows add nothing to this space's counter and the other way round.
    expect(await preview(other, b.first)).toMatchObject({ skippedLater: 2 });
    expect(await preview(space, first)).toMatchObject({ skippedLater: 0 });
  });

  it("IMP-16@poc FR 7: the counter is the same with «Залишити змінені вручну» on and off, and the dialog's read writes nothing", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first } = await twoBatches(space);
    const before = await skippedRows(space.householdId);
    expect(await preview(space, first)).toMatchObject({ skippedLater: 2 });
    expect(await skippedRows(space.householdId)).toEqual(before);
    expect(await restoreJobs(space.householdId)).toEqual([]);
  });
});

describe("IMP-16@poc FR 7, AC3: «уже імпортовано» rows of a later batch", () => {
  const sameFile = lines("-10.00", "-20.00", "-5.00");

  async function twice(space: Space) {
    const first = await applied(space, "kviten.csv", sameFile);
    const later = await parsedBatch(space, "kviten-kopiia.csv", statement(sameFile));
    const res = await call(space, "POST", `/v1/import/batches/${later}/apply`);
    expect(res.statusCode, res.body).toBe(200);
    return { first, later };
  }

  it("IMP-16@poc AC3: the same file applied again writes nothing, records its rows, and after the rollback of the first batch they are created in the later one — the balance is the file's, once", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twice(space);
    expect(await ofBatch(space, later)).toEqual([]);
    expect(
      (await skippedRows(space.householdId)).map((s) => [s.batch_id, s.row_number, s.of_batch_id]),
    ).toEqual([
      [later, 3, first],
      [later, 4, first],
      [later, 5, first],
    ]);
    expect(await preview(space, first)).toMatchObject({ skippedLater: 3 });
    expect(await balance(space)).toBe("-35.00");

    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect((await ofBatch(space, later)).map((t) => [t.import_row, t.amount])).toEqual([
      [3, "-10"],
      [4, "-20"],
      [5, "-5"],
    ]);
    expect(await balance(space)).toBe("-35.00");
    // Once: the job again, and a repeated rollback, add nothing.
    await drain(space);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect(await ofBatch(space, later)).toHaveLength(3);
    expect(await balance(space)).toBe("-35.00");
  });

  it("IMP-16@poc AC3: with «Залишити змінені вручну» the changed original stays and its row is not created again", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twice(space);
    const original = (await transactions(space.householdId)).find(
      (t) => t.import_batch_id === first && t.import_row === 3,
    )!;
    await db.owner.query(
      `UPDATE transactions.transactions SET note = 'Своя' WHERE household_id = $1 AND id = $2`,
      [space.householdId, original.id],
    );
    expect((await rollback(space, first, "keep-changed")).statusCode).toBe(200);
    await drain(space);
    expect((await ofBatch(space, later)).map((t) => t.import_row)).toEqual([4, 5]);
    expect(await balance(space)).toBe("-35.00");
    // Nothing is left to retry: the job is done, no endless retries against the kept original.
    expect((await restoreJobs(space.householdId)).map((j) => j.state)).toEqual(["done"]);
    expect((await skippedRows(space.householdId)).every((s) => s.restored)).toBe(true);
  });

  it("IMP-16@poc AC3: the first batch rolled back (and its restore done) while the later apply of the same file is between its checks and its write — the later batch's rows are written, not lost as «уже імпортовано» of a rolled-back batch", async () => {
    nowMs = start;
    const space = await newSpace();
    const first = await applied(space, "kviten.csv", sameFile);
    const later = await parsedBatch(space, "kviten-kopiia.csv", statement(sameFile));
    beforeWrite = async () => {
      expect((await rollback(space, first, "all")).statusCode).toBe(200);
      await drain(space);
    };
    const res = await call(space, "POST", `/v1/import/batches/${later}/apply`);
    expect(res.statusCode, res.body).toBe(200);
    await drain(space);
    // The statement's operations exist once: as the later batch's own, or (refused and applied again) with no row lost.
    expect(await balance(space)).toBe("-35.00");
  });

  it("IMP-16@poc AC3: a later batch of the same file that was rolled back first gets nothing", async () => {
    nowMs = start;
    const space = await newSpace();
    const { first, later } = await twice(space);
    expect((await rollback(space, later, "all")).statusCode).toBe(200);
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect(await ofBatch(space, later)).toEqual([]);
    expect(await balance(space)).toBe("0.00");
  });
});

describe("IMP-16@poc AC3: the restore is wired in the worker", () => {
  it("IMP-16@poc AC3: the worker's queues (wiring.ts) take the job «import-sessions.restore-skipped» when the process has the file storage", () => {
    const names = (parse: boolean) =>
      workerQueues(db.databases, undefined, parse ? { files, keys } : undefined).queues.flatMap((q) =>
        q.handlers.map((h) => h.job.name),
      );
    expect(names(true)).toContain("import-sessions.restore-skipped");
  });
});

describe("BUD-01@main-flows FR 4 (#1724): the category from the file after a rollback and the restore", () => {
  it("BUD-01@main-flows FR 4: the rows a rollback brings back (restored) get the category the file named for them, as before the rollback", async () => {
    nowMs = start;
    const space = await newSpace();
    const first = await applied(space, "kviten.csv", lines("-10.00", "-20.00"));
    const table = (rows: readonly string[]) =>
      Buffer.from(
        ["Дата;Опис;Сума;Валюта;Категорія", ...rows.map((r) => `${r};EUR;Кава з файлу`)].join("\r\n") +
          "\r\n",
        "utf8",
      );
    const later = await parsedBatch(
      space,
      "kviten-3.csv",
      table([
        `13.04.2026;${DESCRIPTION} 1;-10.00`,
        `14.04.2026;${DESCRIPTION} 2;-20.00`,
        `20.04.2026;Нова;-7.00`,
      ]),
    );
    const fileId = (
      await db.owner.query<{ id: string }>(
        `SELECT id FROM import_sessions.batch_files WHERE household_id = $1 AND batch_id = $2`,
        [space.householdId, later],
      )
    ).rows[0]!.id;
    const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
      id: string;
      kind: string;
    }[];
    const decided = await call(space, "POST", `/v1/import/batches/${later}/decisions`, {
      decisions: [
        {
          kind: "file-category",
          fileId,
          value: "Кава з файлу",
          action: "create",
          groupId: groups.find((g) => g.kind === "expense")!.id,
        },
      ],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await call(space, "POST", `/v1/import/batches/${later}/apply`);
    expect(res.statusCode, res.body).toBe(200);
    expect((await ofBatch(space, later)).map((t) => t.amount)).toEqual(["-7"]);
    expect((await rollback(space, first)).statusCode).toBe(200);
    await drain(space);
    const settle = async () => {
      for (let pass = 0; pass < 6; pass++) {
        const worker = createWorker({
          ...workerQueues(db.databases, { isEnabled: async () => true }),
          households: async () => [space.householdId],
          concurrency: 20,
        });
        try {
          await worker.tick();
          await worker.idle();
        } finally {
          await worker.stop();
        }
      }
    };
    await settle();
    const made = (
      await db.owner.query<{ id: string }>(
        `SELECT id FROM categories.categories WHERE household_id = $1 AND name = 'Кава з файлу'`,
        [space.householdId],
      )
    ).rows[0]!.id;
    const categoryOf = async () =>
      (
        await db.owner.query<{ amount: string; category_id: string | null; source: string | null }>(
          `SELECT t.amount::text AS amount, c.category_id, c.source FROM transactions.transactions t
             LEFT JOIN categorization.transaction_categories c
               ON c.household_id = t.household_id AND c.transaction_id = t.id
            WHERE t.household_id = $1 AND t.import_batch_id = $2 ORDER BY t.amount`,
          [space.householdId, later],
        )
      ).rows;
    const rows = await categoryOf();
    expect(rows.map((r) => new Decimal(r.amount).toFixed(0))).toEqual(["-20", "-10", "-7"]);
    expect(rows.map((r) => r.category_id)).toEqual([made, made, made]);
    expect(new Set(rows.map((r) => r.source))).toEqual(new Set([rows[0]!.source]));
  });
});

describe("IMP-16@poc AC3: a closed account of another file of the later batch", () => {
  it("IMP-16@poc AC3: the later batch's other file is bound to an account closed since — the skipped rows are still written", async () => {
    nowMs = start;
    const space = await newSpace();
    const other = await addAccount(space.householdId);
    const first = await applied(space, "a.csv", lines("-10.00", "-20.00", "-5.00"));
    const later = await parsedBatch(space, "b.csv", statement(lines("-10.00", "-20.00")), true, {
      bytes: statement([{ date: "21.04.2026", amount: "-8.00", description: "Інша" }]),
      accountId: other,
    });
    const res = await call(space, "POST", `/v1/import/batches/${later}/apply`);
    expect(res.statusCode, res.body).toBe(200);
    const key = `${space.householdId}/${other}`;
    accountsOf.set(key, { ...accountsOf.get(key)!, status: "closed" });
    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    await drain(space);
    expect((await restoreJobs(space.householdId)).map((j) => j.state)).toEqual(["done"]);
    expect((await skippedRows(space.householdId)).every((r) => r.restored)).toBe(true);
    expect(await balance(space)).toBe("-30.00");
  });
});

describe("IMP-16@poc FR 7, AC3: the restored rows get the counterparty the apply gives them", () => {
  const LINES = [
    { date: "13.04.2026", amount: "-10.00", description: "Пекарня Синтетична" },
    { date: "14.04.2026", amount: "-20.00", description: "Книгарня Вигадана" },
  ];
  /** Two batches of the same rows, the first rolled back: the later one's rows were all skipped. */
  async function skippedThenRolledBack() {
    nowMs = start;
    const space = await newSpace();
    const first = await applied(space, "persha.csv", LINES);
    const later = await applied(space, "druha.csv", [
      ...LINES,
      { date: "20.04.2026", amount: "-7.00", description: "Нова аптека" },
    ]);
    expect((await rollback(space, first)).statusCode).toBe(200);
    return { space, later };
  }
  const counterparties = async (space: Space, batchId: string) =>
    (
      await db.owner.query<{ counterparty: string | null }>(
        `SELECT counterparty FROM transactions.transactions
          WHERE household_id = $1 AND import_batch_id = $2 ORDER BY amount`,
        [space.householdId, batchId],
      )
    ).rows.map((r) => r.counterparty);

  it("IMP-16@poc AC3: the worker's queues (wiring.ts) read the merchant of a restored row from its description", async () => {
    const { space, later } = await skippedThenRolledBack();
    for (let pass = 0; pass < 6; pass++) {
      const worker = createWorker({
        ...workerQueues(db.databases, { isEnabled: async () => true }, { files, keys }),
        households: async () => [space.householdId],
        concurrency: 20,
      });
      try {
        await worker.tick();
        await worker.idle();
      } finally {
        await worker.stop();
      }
    }
    const expected = await createImportMerchants(
      createMerchantDirectory(db.databases.for("merchants")),
    ).merchantsOf(space.householdId, [
      // By amount: -20, -10 (the restored ones); -7 is the later batch's own.
      "Книгарня Вигадана",
      "Пекарня Синтетична",
    ]);
    expect(expected).not.toContain(null);
    // The third row is the later batch's own, applied by the test's app, which has no merchants port.
    expect(await counterparties(space, later)).toEqual([...expected, null]);
  });

  it("IMP-16@poc AC3: the merchants are read for the space of the job only", async () => {
    const { space, later } = await skippedThenRolledBack();
    const asked: string[] = [];
    await drain(space, {
      merchantsOf: async (householdId, descriptions) => {
        asked.push(householdId);
        return descriptions.map(() => "Синтетичний продавець");
      },
    });
    expect([...new Set(asked)]).toEqual([space.householdId]);
    expect(await counterparties(space, later)).toEqual([
      "Синтетичний продавець",
      "Синтетичний продавець",
      null,
    ]);
  });

  it("IMP-16@poc AC3 (security): a restored row keeps its filled counterparty cell; an empty one is read from the description, as the apply does (BUD-14@poc AC21)", async () => {
    nowMs = start;
    const space = await newSpace();
    const file = (...more: string[]) =>
      Buffer.from(
        [
          "Дата;Контрагент;Опис;Сума;Валюта",
          "13.04.2026;Пекарня Синтетична;Оплата хліба;-10.00;EUR",
          "14.04.2026;;Книгарня Вигадана;-20.00;EUR",
          "15.04.2026;Аптека Умовна;Оплата ліків;-30.00;EUR",
          ...more,
        ].join("\r\n") + "\r\n",
        "utf8",
      );
    const batches: string[] = [];
    for (const bytes of [file(), file("20.04.2026;Кіно Умовне;Квиток;-7.00;EUR")]) {
      const id = await parsedBatch(space, `f${batches.length}.csv`, bytes);
      const res = await call(space, "POST", `/v1/import/batches/${id}/apply`);
      expect(res.statusCode, res.body).toBe(200);
      batches.push(id);
    }
    expect((await rollback(space, batches[0]!)).statusCode).toBe(200);
    await drain(space, { merchantsOf: async (_household, texts) => texts.map(() => "Чужий продавець") });
    expect(await counterparties(space, batches[1]!)).toEqual([
      "Аптека Умовна",
      "Чужий продавець",
      "Пекарня Синтетична",
      "Кіно Умовне",
    ]);
  });

  it("IMP-16@poc AC3: a bank's general phrase gives a restored row with an empty cell no merchant, as the apply does (BUD-14@poc FR 19)", async () => {
    nowMs = start;
    const space = await newSpace();
    const file = (...more: string[]) =>
      Buffer.from(
        [
          "Дата;Контрагент;Опис;Сума;Валюта",
          ...Array.from(
            { length: 10 },
            (_, i) => `13.04.2026;Крамниця ${"АБВГДЕЖЗИК"[i]};Оплата карткою;-${i + 1}.00;EUR`,
          ),
          "14.04.2026;;Оплата карткою;-200.00;EUR",
          ...more,
        ].join("\r\n") + "\r\n",
        "utf8",
      );
    const batches: string[] = [];
    for (const bytes of [file(), file("20.04.2026;Кіно Умовне;Квиток;-0.50;EUR")]) {
      const id = await parsedBatch(space, `z${batches.length}.csv`, bytes);
      const res = await call(space, "POST", `/v1/import/batches/${id}/apply`);
      expect(res.statusCode, res.body).toBe(200);
      batches.push(id);
    }
    expect((await rollback(space, batches[0]!)).statusCode).toBe(200);
    await drain(space, createImportMerchants(createMerchantDirectory(db.databases.for("merchants"))));
    const restored = await counterparties(space, batches[1]!);
    expect(restored).toHaveLength(12);
    // By amount: -200 first — the row with the empty cell.
    expect(restored[0]).toBeNull();
    expect(restored.slice(1)).not.toContain(null);
  });
});
