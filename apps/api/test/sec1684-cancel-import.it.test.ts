import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  createFileAccountCreation,
  createImportedAccountRollback,
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsCategoryUsage,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  createTransactionCategoryUsage,
  createTransactionLookup,
} from "../src/modules/transactions/index.ts";
import {
  createCategorizationCategoryUsage,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import {
  createFileCategoryCreation,
  createImportedCategoryRemoval,
} from "../src/modules/categories/index.ts";
import { createAccountCreationGate, createCategoryCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * «Застосувати» (IMP-01@poc FR 11; IMP-04@poc FR 3, FR 4, FR 7, AC9, AC10; #637) on a real PostgreSQL through the real
 * API, the real parse worker and module transactions: nothing is written before the apply; the apply writes each row
 * once (batch, file, row) under the import lock of the account — also for two applies of one batch, or two batches of
 * one account, at once; a retry after a crash goes on where it stopped and writes nothing twice; another space and a
 * scoped member are «not found». Synthetic data only; the
 * clock is the test's.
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
let accounts: ReturnType<typeof createAccountDirectory>;
let accountsServices: AccountsServices;
let fileAccounts: ReturnType<typeof createFileAccountCreation>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  eur?: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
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

/** 1 000,00 → 1 440,00 EUR, its figures agree: nothing to review with its account. */

/** The client address of the uploads: the per-address upload limit (NFR-14 FR 5) counts a describe apart when it sets one. */

async function batchWith(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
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

/** Runs the space's import queue until nothing is due (the parse jobs, then their audit hand-offs). */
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

/** A batch of these files parsed for the space's EUR account (or for none). */
async function parsedBatch(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[] = [{ name: "berezen.csv", bytes: Buffer.alloc(0) }],
  withAccount = true,
) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({
      fileId,
      ...(withAccount && space.eur !== undefined ? { accountId: space.eur } : {}),
    })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

/** The space's `accounts.manual`: its release flag and its plan feature (the gate of «Створити рахунок», IMP-08 FR 8). */
const manual = { flag: true, plan: true };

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
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  accounts = createAccountDirectory(db.databases.for("accounts"));
  const ledger = createLedger(db.databases.for("ledger"));
  const servicesWith = (l: typeof ledger) =>
    createAccountsServices({
      walletUsage: [],
      pendingPostings: [],
      mergeTransactions: [],
      ledger: l,
      liabilities: createLiabilities(db.databases.for("liabilities"), audit),
      keys,
      fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
      audit,
      clock,
      newId: randomUUID,
    });
  accountsServices = servicesWith(ledger);
  const real = createFileAccountCreation(db.databases.for("accounts"), accountsServices);
  fileAccounts = {
    create: (householdId, actor, input) => real.create(householdId, actor, input),
    setOpeningBalance: (householdId, actor, accountId, balance) =>
      real.setOpeningBalance(householdId, actor, accountId, balance),
  };
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: accountsServices,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          categoryCreation: createCategoryCreationGate({
            flags: { isEnabled: async () => true },
            entitlements: { isEnabled: async () => true },
          }),
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.flag },
            entitlements: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.plan },
          }),
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
            }),
            accounts: fileAccounts,
            categories: createFileCategoryCreation({
              db: db.databases.for("categories"),
              audit,
              newId: randomUUID,
              clock,
            }),
            cleanup: {
              accounts: createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
              categories: createImportedCategoryRemoval({
                db: db.databases.for("categories"),
                audit,
                newId: randomUUID,
                clock,
                usage: [
                  createTransactionCategoryUsage(db.databases.for("transactions")),
                  createCategorizationCategoryUsage(
                    db.databases.for("categorization"),
                    createTransactionLookup(db.databases.for("transactions")),
                  ),
                  createImportSessionsCategoryUsage(db.databases.for("import-sessions")),
                ],
              }),
            },
          },
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/**
 * IMP-16@main-flows FR 1, FR 2, FR 3, FR 4, AC3, AC4 (G4); issue #1653 item 2: «Скасувати імпорт» takes away what the
 * import made — on a real PostgreSQL through the real API, the real accounts, categories, categorization and journal.
 * Synthetic files; the clock is the test's.
 */
const FILE = text(["Дата;Опис;Сума;Валюта", "13.03.2026;Кава;-45.00;EUR", "14.03.2026;Хліб;-30.00;EUR"]);

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const flag = (fileId: string) => ({ kind: "flag", fileId, code: "balance-not-checked" });
const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);
const cancel = (space: Space, batchId: string, mode?: "keep-changed" | "all", scoped = false) =>
  call(space, "POST", `/v1/import/batches/${batchId}/rollback`, mode === undefined ? {} : { mode }, scoped);
const preview = (space: Space, batchId: string, scoped = false) =>
  call(space, "GET", `/v1/import/batches/${batchId}/rollback`, undefined, scoped);

async function accountRows(householdId: string) {
  const { rows } = await db.owner.query<{
    id: string;
    name: string;
    status: string;
    import_removed_at: Date | null;
  }>(
    `SELECT id, name, status, import_removed_at FROM accounts.accounts WHERE household_id = $1 ORDER BY name`,
    [householdId],
  );
  return rows;
}
async function categoryRows(householdId: string) {
  const { rows } = await db.owner.query<{ id: string; name: string; group_id: string }>(
    `SELECT id, name, group_id FROM categories.categories WHERE household_id = $1 AND system_key IS NULL ORDER BY name`,
    [householdId],
  );
  return rows;
}
async function balanceOf(space: Space, accountId: string) {
  const res = await call(space, "GET", `/v1/accounts/${accountId}`);
  expect(res.statusCode, res.body).toBe(200);
  const c = (
    res.json() as { currencies: { currency: string; balance: { amount: string }; balanceSet: boolean }[] }
  ).currencies.find((x) => x.currency === "EUR");
  return c === undefined ? null : { amount: Number(c.balance.amount), set: c.balanceSet };
}
async function txIds(householdId: string): Promise<string[]> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 ORDER BY occurred_on, id`,
    [householdId],
  );
  return rows.map((r) => r.id);
}

/** A batch applied with an account of its own, the category «Кава» in a group of its own, and (optionally) a balance. */
async function appliedBatch(
  space: Space,
  extra: { balance?: string; existing?: string; name?: string; categories?: boolean } = {},
) {
  const batch = await parsedBatch(space, [{ name: `${randomUUID()}.csv`, bytes: FILE }], false);
  const file = batch.fileIds[0]!;
  const account =
    extra.existing !== undefined
      ? {
          kind: "file-account",
          fileId: file,
          account: "own",
          action: "existing",
          accountId: extra.existing,
          ...(extra.balance ? { balances: [{ currency: "EUR", amount: extra.balance }] } : {}),
        }
      : {
          kind: "file-account",
          fileId: file,
          account: "own",
          action: "create",
          name: extra.name ?? "Рахунок файлу",
          ...(extra.balance ? { balances: [{ currency: "EUR", amount: extra.balance }] } : {}),
        };
  const res = await decide(space, batch.batchId, [
    account,
    ...(extra.categories === false
      ? []
      : [
          {
            kind: "file-category",
            fileId: file,
            value: "Кава",
            action: "create",
            newGroup: { name: "Кав'ярні", type: "expense" },
          },
        ]),
    flag(file),
  ]);
  expect(res.statusCode, res.body).toBe(200);
  const done = await apply(space, batch.batchId);
  expect(done.statusCode, done.body).toBe(200);
  return batch.batchId;
}

/**
 * Security review of PR #1684 (G4): the cancel never changes or takes away what the person or a later import made after
 * the batch — an opening balance set since, a manual account — and the dialog says nothing to a scoped member.
 */
const setOpening = (space: Space, accountId: string, amount: string) =>
  call(space, "POST", `/v1/accounts/${accountId}/opening-balance`, { balance: { amount, currency: "EUR" } });

describe("IMP-16@main-flows FR 3, FR 4: the cancel puts back only the batch's own balance", () => {
  it("IMP-16@main-flows FR 4: an opening balance the person set after the import stays after the cancel", async () => {
    const space = await newSpace();
    await appliedBatch(space, { name: "Мій наявний", balance: "100", categories: false });
    const [mine] = await accountRows(space.householdId);
    const batchId = await appliedBatch(space, { existing: mine!.id, balance: "900", categories: false });
    expect(await balanceOf(space, mine!.id)).toEqual({ amount: 900, set: true });
    const set = await setOpening(space, mine!.id, "1200");
    expect(set.statusCode, set.body).toBe(200);
    expect(await balanceOf(space, mine!.id)).toEqual({ amount: 1200, set: true });
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(await balanceOf(space, mine!.id)).toEqual({ amount: 1200, set: true });
  });

  it("IMP-16@main-flows FR 3: cancelling an earlier batch leaves the balance a later batch set on the same account", async () => {
    const space = await newSpace();
    await appliedBatch(space, { name: "Мій наявний", balance: "100", categories: false });
    const [mine] = await accountRows(space.householdId);
    const earlier = await appliedBatch(space, { existing: mine!.id, balance: "900", categories: false });
    await appliedBatch(space, { existing: mine!.id, balance: "1500", categories: false });
    expect(await balanceOf(space, mine!.id)).toEqual({ amount: 1500, set: true });
    const res = await cancel(space, earlier);
    expect(res.statusCode, res.body).toBe(200);
    expect(await balanceOf(space, mine!.id)).toEqual({ amount: 1500, set: true });
  });

  it("IMP-16@main-flows FR 3: an account the import made that stays (a changed transaction holds it) keeps the opening balance the import gave it", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space, { balance: "500" });
    const [acc] = await accountRows(space.householdId);
    const [cat] = await categoryRows(space.householdId);
    const [mine] = await txIds(space.householdId);
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'manual')
       ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = $3, source = 'manual', version = 2`,
      [space.householdId, mine, cat!.id],
    );
    const before = await balanceOf(space, acc!.id);
    const res = await cancel(space, batchId, "keep-changed");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ kept: 1, accountsKept: 1 });
    const after = await balanceOf(space, acc!.id);
    // The rolled-back row (−30.00) leaves; the opening the import set stays.
    expect(after!.amount).toBe(before!.amount + 30);
  });
});

describe("IMP-16@main-flows FR 3: a manual account is never taken away", () => {
  it("IMP-16@main-flows FR 3: a record of the batch naming a manual account leaves that account open and listed", async () => {
    const space = await newSpace();
    const cash = await call(space, "POST", "/v1/accounts", {
      kind: "cash",
      name: "Готівка",
      balance: { amount: "0", currency: "EUR" },
      balanceDate: "2026-03-01",
    });
    expect(cash.statusCode, cash.body).toBe(201);
    const cashId = cash.json().id as string;
    const batchId = await appliedBatch(space, { categories: false });
    const { rows: files } = await db.owner.query<{ file_id: string }>(
      `SELECT file_id FROM import_sessions.batch_created_accounts WHERE household_id = $1 AND batch_id = $2`,
      [space.householdId, batchId],
    );
    await db.owner.query(
      `INSERT INTO import_sessions.batch_created_accounts (household_id, batch_id, file_id, account_key, account_id, created_at)
       VALUES ($1, $2, $3, 'a7', $4, now())`,
      [space.householdId, batchId, files[0]!.file_id, cashId],
    );
    const res = await cancel(space, batchId, "all");
    expect(res.statusCode, res.body).toBe(200);
    const row = (await accountRows(space.householdId)).find((a) => a.id === cashId);
    expect(row).toMatchObject({ status: "active", import_removed_at: null });
  });
});

describe("IMP-16@main-flows FR 3: the closing refuses an account that still holds money", () => {
  it("IMP-16@main-flows FR 3: a balance update the person made on the import's account after the import keeps the account open and listed", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space, { categories: false });
    const [acc] = await accountRows(space.householdId);
    const upd = await call(space, "POST", `/v1/accounts/${acc!.id}/balance`, {
      balance: { amount: "300", currency: "EUR" },
    });
    expect(upd.statusCode, upd.body).toBe(200);
    const res = await cancel(space, batchId, "all");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ accountsKept: 1 });
    expect((await accountRows(space.householdId))[0]).toMatchObject({
      id: acc!.id,
      status: "active",
      import_removed_at: null,
    });
  });
});

describe("IMP-16@main-flows FR 2: a repeated cancel writes nothing to the journal", () => {
  it("IMP-16@main-flows FR 2: the second cancel of a batch that put an existing account's balance back adds no journal entry", async () => {
    const space = await newSpace();
    await appliedBatch(space, { name: "Мій наявний", balance: "100", categories: false });
    const [mine] = await accountRows(space.householdId);
    const batchId = await appliedBatch(space, { existing: mine!.id, balance: "900", categories: false });
    const entries = async () => {
      const { rows } = await db.owner.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM ledger.entries e JOIN accounts.subaccounts s ON s.id = e.source_id
          WHERE s.account_id = $1`,
        [mine!.id],
      );
      return rows[0]!.n;
    };
    expect((await cancel(space, batchId)).statusCode).toBe(200);
    const after = await entries();
    // As a request that ended after the cleanup and before the batch was marked: the retry runs the cleanup again.
    await db.owner.query(
      `UPDATE import_sessions.batches SET state = 'applied' WHERE household_id = $1 AND id = $2`,
      [space.householdId, batchId],
    );
    await db.owner.query(
      `UPDATE import_sessions.batch_applications SET rolled_back_by = NULL, rolled_back_at = NULL, rollback = NULL
        WHERE household_id = $1 AND batch_id = $2`,
      [space.householdId, batchId],
    );
    const again = await cancel(space, batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect(await entries()).toBe(after);
  });
});

describe("IMP-16@main-flows FR 1, FR 6: the dialog for a scoped member", () => {
  it("IMP-16@main-flows FR 6: a scoped member gets 404 for the dialog and no ids of what the import made", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space);
    const res = await preview(space, batchId, true);
    expect(res.statusCode).toBe(404);
    const [acc] = await accountRows(space.householdId);
    expect(leakText(res.body)).not.toContain(acc!.id);
  });
});
