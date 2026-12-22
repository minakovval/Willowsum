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
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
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
      createImportSessionsWorkerQueue(
        db.databases.for("import-sessions"),
        audit,
        {
          modules: {
            files,
            keys,
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            parser: isolatedStatementParser(),
          },
          now: clock.now,
          newId: randomUUID,
        },
        {
          keys,
          transactions: createImportedTransactions(db.databases.for("transactions"), {
            accounts,
            ledger: createLedger(db.databases.for("ledger")),
            audit,
            newId: randomUUID,
            now: clock.now,
            categories: createTransactionCategoryRead(db.databases.for("categorization")),
          }),
          accounts: createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
          now: clock.now,
          newId: randomUUID,
        },
      ),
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
async function groupRows(householdId: string) {
  const { rows } = await db.owner.query<{ id: string; name: string }>(
    `SELECT id, name FROM categories.category_groups WHERE household_id = $1 AND system_key IS NULL ORDER BY name`,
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
async function auditActions(householdId: string): Promise<string[]> {
  const { rows } = await db.owner.query<{ entity_type: string; action: string }>(
    `SELECT entity_type, action FROM audit.entries WHERE household_id = $1 ORDER BY occurred_at, id`,
    [householdId],
  );
  return rows.map((r) => `${r.entity_type}:${r.action}`);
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

describe("IMP-16@main-flows FR 3, AC3: the account and the categories the import made go when nothing else holds them", () => {
  it("IMP-16@main-flows FR 3: the cancel closes the account the import made (off the list, marked as removed by the import), removes its category and its group, and the transactions are reversed (FR 2)", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space, { balance: "500" });
    expect((await accountRows(space.householdId)).map((a) => [a.name, a.status])).toEqual([
      ["Рахунок файлу", "active"],
    ]);
    expect(await categoryRows(space.householdId)).toHaveLength(1);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({
      rolledBack: 2,
      kept: 0,
      accountsRemoved: 1,
      categoriesRemoved: 1,
      groupsRemoved: 1,
    });
    const [gone] = await accountRows(space.householdId);
    expect(gone).toMatchObject({ name: "Рахунок файлу", status: "closed" });
    expect(gone!.import_removed_at).not.toBeNull();
    expect(await categoryRows(space.householdId)).toEqual([]);
    expect(await groupRows(space.householdId)).toEqual([]);
    const list = await call(space, "GET", "/v1/accounts");
    expect(list.statusCode, list.body).toBe(200);
    expect(JSON.stringify(list.json())).not.toContain(gone!.id);
  });

  it("IMP-16@main-flows FR 3: after the cancel the same file can be imported again — the account and the category are made anew", async () => {
    const space = await newSpace();
    const first = await appliedBatch(space);
    expect((await cancel(space, first)).statusCode).toBe(200);
    const second = await appliedBatch(space);
    expect(second).not.toBe(first);
    expect((await accountRows(space.householdId)).filter((a) => a.import_removed_at === null)).toHaveLength(
      1,
    );
    expect(await categoryRows(space.householdId)).toHaveLength(1);
  });

  it("IMP-16@poc FR 7, AC3 (sec2352): the account the cancelled import made stays while a later import's skipped rows are to be written into it", async () => {
    const space = await newSpace();
    const first = await appliedBatch(space, { categories: false });
    const made = (await accountRows(space.householdId))[0]!;
    const later = await appliedBatch(space, { existing: made.id, categories: false });
    const live = async (batchId: string) =>
      (
        await db.owner.query<{ account_id: string }>(
          `SELECT account_id FROM transactions.transactions
            WHERE household_id = $1 AND import_batch_id = $2 AND rolled_back_at IS NULL`,
          [space.householdId, batchId],
        )
      ).rows.map((r) => r.account_id);
    expect(await live(later)).toEqual([]);
    const plan = (await preview(space, first)).json().rollback.removal.all.accounts;
    expect(plan).toEqual({ remove: [], keep: [{ id: made.id, reasons: ["elsewhere"] }] });
    expect((await cancel(space, first, "all")).statusCode).toBe(200);
    await work(space.householdId);
    expect((await accountRows(space.householdId)).map((a) => a.status)).toEqual(["active"]);
    expect(await live(first)).toEqual([]);
    expect(await live(later)).toEqual([made.id, made.id]);
  });

  const statuses = async (householdId: string) => (await accountRows(householdId)).map((a) => a.status);

  it("IMP-16@poc AC3 (#2357): the opening balance the cancelled import gave the account it made stays with it — the balance after the rows come back is the one before the cancel", async () => {
    const space = await newSpace();
    const first = await appliedBatch(space, { categories: false, balance: "500.00" });
    const made = (await accountRows(space.householdId))[0]!;
    await appliedBatch(space, { existing: made.id, categories: false });
    const before = await balanceOf(space, made.id);
    expect(before).toEqual({ amount: 500, set: true });
    const res = await cancel(space, first, "all");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ accountsKept: 1 });
    await work(space.householdId);
    expect(await balanceOf(space, made.id)).toEqual(before);
  });

  it("IMP-16@poc AC3 (#2357): the account made with a second currency stays with both wallets, and both rows come back into them", async () => {
    const space = await newSpace();
    const bytes = text(["Дата;Опис;Сума;Валюта", "13.03.2026;Кава;-45.00;EUR", "14.03.2026;Хліб;-30.00;USD"]);
    const run = async (account: object) => {
      const batch = await parsedBatch(space, [{ name: `${randomUUID()}.csv`, bytes }], false);
      const file = batch.fileIds[0]!;
      const res = await decide(space, batch.batchId, [
        { kind: "file-account", fileId: file, account: "own", ...account },
        flag(file),
      ]);
      expect(res.statusCode, res.body).toBe(200);
      const done = await apply(space, batch.batchId);
      expect(done.statusCode, done.body).toBe(200);
      return batch.batchId;
    };
    const first = await run({ action: "create", name: "Дві валюти", currency: "EUR" });
    const made = (await accountRows(space.householdId))[0]!;
    const later = await run({ action: "existing", accountId: made.id });
    expect((await cancel(space, first, "all")).statusCode).toBe(200);
    await work(space.householdId);
    const { rows } = await db.owner.query<{ account_id: string; currency: string }>(
      `SELECT account_id, currency FROM transactions.transactions
        WHERE household_id = $1 AND import_batch_id = $2 AND rolled_back_at IS NULL ORDER BY currency`,
      [space.householdId, later],
    );
    expect(rows.map((r) => [r.account_id, r.currency])).toEqual([
      [made.id, "EUR"],
      [made.id, "USD"],
    ]);
    expect(await statuses(space.householdId)).toEqual(["active"]);
  });

  it("IMP-16@poc AC3 (#2357): the later import was cancelled first — nothing is to come back, the made account goes as before", async () => {
    const space = await newSpace();
    const first = await appliedBatch(space, { categories: false });
    const made = (await accountRows(space.householdId))[0]!;
    const later = await appliedBatch(space, { existing: made.id, categories: false });
    expect((await cancel(space, later, "all")).statusCode).toBe(200);
    const plan = (await preview(space, first)).json().rollback.removal.all.accounts;
    expect(plan).toEqual({ remove: [made.id], keep: [] });
    const res = await cancel(space, first, "all");
    expect(res.json().rollback.counts).toMatchObject({ accountsRemoved: 1 });
    expect(await statuses(space.householdId)).not.toContain("active");
  });

  it("IMP-16@main-flows FR 3: the cancel is audit-logged (the audit entry of the rollback and of the removed category)", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space);
    expect((await cancel(space, batchId)).statusCode).toBe(200);
    const actions = await auditActions(space.householdId);
    expect(actions).toContain("import-sessions.batch:update");
    expect(actions.some((a) => a.startsWith("categories.") && a.endsWith(":delete"))).toBe(true);
    expect(actions.some((a) => a.startsWith("accounts.") && a.endsWith(":update"))).toBe(true);
  });
});

describe("IMP-16@main-flows AC1: the cancel takes the import's own and leaves the person's own", () => {
  it("IMP-16@main-flows AC1: the transactions, the account and the category of the import go (the scale of 2 rows, 1 account, 1 category, not 2828) and the manual transaction on another account stays", async () => {
    const space = await newSpace();
    const cash = await call(space, "POST", "/v1/accounts", {
      kind: "cash",
      name: "Готівка",
      balance: { amount: "50", currency: "EUR" },
      balanceDate: "2026-03-01",
    });
    expect(cash.statusCode, cash.body).toBe(201);
    const cashId = cash.json().id as string;
    const batchId = await appliedBatch(space, { balance: "500" });
    const mineBefore = await balanceOf(space, cashId);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({
      rolledBack: 2,
      kept: 0,
      accountsRemoved: 1,
      categoriesRemoved: 1,
    });
    expect(await balanceOf(space, cashId)).toEqual(mineBefore);
    const names = (await accountRows(space.householdId))
      .filter((a) => a.import_removed_at === null)
      .map((a) => a.name);
    expect(names).toEqual(["Готівка"]);
  });
});

describe("IMP-16@main-flows AC1 (dialog and storno): a person's own transaction on an account of the import", () => {
  it("IMP-16@main-flows AC1: «Що зникне» counts the import's transactions, account and category, «Що лишиться» names the account the person's own transaction holds (reason «elsewhere»); after the cancel the import's rows are reversed, none deleted, the own one stays", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space, { balance: "500" });
    const [acc] = await accountRows(space.householdId);
    const [first] = await txIds(space.householdId);
    const copy = {
      id: randomUUID(),
      source: "manual",
      import_batch_id: null,
      import_file_id: null,
      import_row: null,
      bank_date: null,
      bank_amount: null,
      bank_currency: null,
    };
    const { rows: cols } = await db.owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'transactions' AND table_name = 'transactions' AND is_generated = 'NEVER'`,
    );
    const list = cols.map((c) => `"${c.column_name}"`).join(", ");
    await db.owner.query(
      `INSERT INTO transactions.transactions (${list})
       SELECT ${list} FROM jsonb_populate_record(NULL::transactions.transactions, (
         SELECT to_jsonb(t) || $3::jsonb FROM transactions.transactions t WHERE t.household_id = $1 AND t.id = $2))`,
      [space.householdId, first, JSON.stringify(copy)],
    );
    const rowsBefore = (await txIds(space.householdId)).length;
    const shown = (await preview(space, batchId)).json().rollback;
    expect(shown).toMatchObject({ transactions: 2, changed: 0, pairs: 0 });
    expect(shown.removal.keepChanged.accounts.remove).toEqual([]);
    expect(shown.removal.keepChanged.accounts.keep).toEqual([{ id: acc!.id, reasons: ["elsewhere"] }]);
    expect(shown.removal.keepChanged.categories.remove).toHaveLength(1);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({
      rolledBack: 2,
      accountsKept: 1,
      categoriesRemoved: 1,
    });
    expect(await txIds(space.householdId)).toHaveLength(rowsBefore);
    const { rows } = await db.owner.query<{ rolled_back_at: Date | null; source: string }>(
      `SELECT rolled_back_at, source FROM transactions.transactions WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows.filter((r) => r.rolled_back_at !== null)).toHaveLength(2);
    expect(rows.filter((r) => r.source === "manual" && r.rolled_back_at === null)).toHaveLength(1);
    expect((await accountRows(space.householdId))[0]).toMatchObject({
      status: "active",
      import_removed_at: null,
    });
  });
});

describe("IMP-16@main-flows FR 3, AC4: what is used elsewhere stays, with the reason", () => {
  it("IMP-16@main-flows AC4: a category a rule points at stays (reason «rule»), and its group stays with it", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space);
    const [cat] = await categoryRows(space.householdId);
    await db.owner.query(
      `INSERT INTO categorization.rules (household_id, id, position, conditions, category_id, condition_key)
       VALUES ($1, $2, 1, '[]'::jsonb, $3, 'k')`,
      [space.householdId, randomUUID(), cat!.id],
    );
    const shown = await preview(space, batchId);
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json().rollback.removal.keepChanged.categories.keep).toEqual([
      { id: cat!.id, reasons: ["rule"] },
    ]);
    const res = await cancel(space, batchId);
    expect(res.json().rollback.counts).toMatchObject({ categoriesKept: 1, groupsKept: 1 });
    expect(res.json().rollback.counts.categoriesRemoved).toBeUndefined();
    expect(await categoryRows(space.householdId)).toHaveLength(1);
    expect(await groupRows(space.householdId)).toHaveLength(1);
  });

  it("IMP-16@main-flows FR 3, FR 4, AC4: «Залишити змінені вручну» keeps a changed transaction, so the account and the category it holds stay («змінені вручну»); «Відкотити все» removes them", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space);
    const [cat] = await categoryRows(space.householdId);
    const [mine] = await txIds(space.householdId);
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'manual')
       ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = $3, source = 'manual', version = 2`,
      [space.householdId, mine, cat!.id],
    );
    const shown = (await preview(space, batchId)).json().rollback;
    expect(shown.removal.keepChanged.accounts.keep).toHaveLength(1);
    expect(shown.removal.keepChanged.accounts.keep[0].reasons).toEqual(["changed"]);
    expect(shown.removal.keepChanged.categories.keep).toEqual([{ id: cat!.id, reasons: ["changed"] }]);
    expect(shown.removal.all.accounts.keep).toEqual([]);
    expect(shown.removal.all.categories.keep).toEqual([]);
    const res = await cancel(space, batchId, "keep-changed");
    expect(res.json().rollback.counts).toMatchObject({ kept: 1, accountsKept: 1, categoriesKept: 1 });
    const [acc] = await accountRows(space.householdId);
    expect(acc).toMatchObject({ status: "active", import_removed_at: null });
    expect(await categoryRows(space.householdId)).toHaveLength(1);
  });

  it("IMP-16@main-flows FR 3: a transaction that is not the import's holds the made account — it stays open with the transactions on it, nothing of the person's is lost", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space);
    const [acc] = await accountRows(space.householdId);
    const [first] = await txIds(space.householdId);
    const copy = {
      id: randomUUID(),
      source: "manual",
      import_batch_id: null,
      import_file_id: null,
      import_row: null,
      bank_date: null,
      bank_amount: null,
      bank_currency: null,
    };
    const { rows: cols } = await db.owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'transactions' AND table_name = 'transactions' AND is_generated = 'NEVER'`,
    );
    const list = cols.map((c) => `"${c.column_name}"`).join(", ");
    await db.owner.query(
      `INSERT INTO transactions.transactions (${list})
       SELECT ${list} FROM jsonb_populate_record(NULL::transactions.transactions, (
         SELECT to_jsonb(t) || $3::jsonb FROM transactions.transactions t WHERE t.household_id = $1 AND t.id = $2))`,
      [space.householdId, first, JSON.stringify(copy)],
    );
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

describe("IMP-16@main-flows FR 2, FR 3, issue #1653 item 2: the opening balance written onto an existing account", () => {
  it("IMP-16@main-flows FR 3: the balance a later batch wrote onto an account of an earlier import («Це мій наявний») is put back, and the account stays; a repeated cancel changes nothing", async () => {
    const space = await newSpace();
    await appliedBatch(space, { name: "Мій наявний", balance: "100", categories: false });
    const [mine] = await accountRows(space.householdId);
    const before = await balanceOf(space, mine!.id);
    expect(before).toEqual({ amount: 100, set: true });
    const batchId = await appliedBatch(space, { existing: mine!.id, balance: "900", categories: false });
    expect(await balanceOf(space, mine!.id)).toEqual({ amount: 900, set: true });
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(await balanceOf(space, mine!.id)).toEqual(before);
    expect((await accountRows(space.householdId))[0]).toMatchObject({
      status: "active",
      import_removed_at: null,
    });
    const again = await cancel(space, batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect(await balanceOf(space, mine!.id)).toEqual(before);
  });

  it("IMP-16@main-flows FR 3: the account the import made with a balance goes with it — its opening entry is reversed in the journal (storno, not a delete)", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space, { balance: "500", categories: false });
    const [acc] = await accountRows(space.householdId);
    expect((await cancel(space, batchId)).statusCode).toBe(200);
    const { rows } = await db.owner.query<{ n: string; reversed: string }>(
      `SELECT count(*)::text AS n,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id AND r.reverses_entry_id = e.id))::text AS reversed
         FROM ledger.entries e JOIN accounts.subaccounts s ON s.id = e.source_id
        WHERE s.account_id = $1 AND e.event_type = 'opening-balance'`,
      [acc!.id],
    );
    expect(rows[0]).toEqual({ n: "1", reversed: "1" });
  });
});

describe("IMP-16@main-flows FR 1, FR 3: who may cancel, and twice", () => {
  it("IMP-16@main-flows FR 1: another space's batch is 404 like a random id and nothing changes; a scoped member and an Editor who is not the author are refused (403; IMP-16@import AC10)", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space);
    const other = await newSpace();
    expect((await cancel(other, batchId)).statusCode).toBe(404);
    expect((await preview(other, batchId)).statusCode).toBe(404);
    expect((await cancel(space, batchId, undefined, true)).statusCode).toBe(403);
    const viewer = await app.inject({
      method: "POST",
      url: `/v1/import/batches/${batchId}/rollback`,
      headers: {
        origin: WEB,
        "content-type": "application/json",
        ...principalHeader({ userId: randomUUID(), householdId: space.householdId, role: "editor" }),
      },
      payload: "{}",
    });
    expect(viewer.statusCode).toBe(403);
    expect((await accountRows(space.householdId))[0]).toMatchObject({ status: "active" });
    expect(await categoryRows(space.householdId)).toHaveLength(1);
  });

  it("IMP-16@main-flows FR 3: two cancels at once and a cancel again give one result — the account and category go once, the same counts come back", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space, { balance: "500" });
    const both = await Promise.all([cancel(space, batchId), cancel(space, batchId)]);
    for (const r of both) expect([200, 409], r.body).toContain(r.statusCode);
    expect(both.some((r) => r.statusCode === 200)).toBe(true);
    const again = await cancel(space, batchId);
    expect(again.statusCode, again.body).toBe(200);
    const winner = both.find((r) => r.statusCode === 200)!;
    expect(again.json().rollback.counts).toEqual(winner.json().rollback.counts);
    expect(await categoryRows(space.householdId)).toEqual([]);
    expect((await accountRows(space.householdId)).filter((a) => a.import_removed_at !== null)).toHaveLength(
      1,
    );
    const { rows } = await db.owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM categories.categories WHERE household_id = $1 AND system_key IS NULL`,
      [space.householdId],
    );
    expect(rows[0]!.n).toBe("0");
  });

  it("IMP-16@main-flows FR 6: the dialog's counts without a cancel: what disappears and what stays, nothing is written by reading", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space);
    const before = await auditActions(space.householdId);
    const res = await preview(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    const { removal } = res.json().rollback;
    expect(removal.keepChanged.accounts.remove).toHaveLength(1);
    expect(removal.keepChanged.categories.remove).toHaveLength(1);
    expect(removal.keepChanged.groups.remove).toHaveLength(1);
    expect(JSON.stringify(res.json())).not.toContain("rolling");
    expect(await auditActions(space.householdId)).toEqual(before);
    expect((await accountRows(space.householdId))[0]).toMatchObject({ status: "active" });
  });
});

describe("BUD-21@main-flows AC3 (main-flows PR 2): the cancel leaves the rules taken from the history", () => {
  it("BUD-21@main-flows AC3: 37 rules accepted from a history table — the cancel of the import removes its transactions and all 37 rules stay", async () => {
    const space = await newSpace();
    const batchId = await appliedBatch(space);
    const { rows: seeded } = await db.owner.query<{ id: string }>(
      `SELECT id FROM categories.categories WHERE household_id = $1 AND name = 'Продукти'`,
      [space.householdId],
    );
    expect(seeded).toHaveLength(1);
    // As the acceptance of the history's rules writes them (origin «history»), not tied to any batch of statements.
    await db.owner.query(
      `INSERT INTO categorization.rules (household_id, id, position, conditions, category_id, condition_key, origin)
       SELECT $1, gen_random_uuid(), n, '[]'::jsonb, $2, 'k' || n, 'history' FROM generate_series(1, 37) AS n`,
      [space.householdId, seeded[0]!.id],
    );
    const rulesOf = async () =>
      Number(
        (
          await db.owner.query<{ n: string }>(
            `SELECT count(*) AS n FROM categorization.rules WHERE household_id = $1`,
            [space.householdId],
          )
        ).rows[0]!.n,
      );
    const importedLive = async () =>
      Number(
        (
          await db.owner.query<{ n: string }>(
            `SELECT count(*) AS n FROM transactions.transactions
              WHERE household_id = $1 AND import_batch_id = $2 AND NOT hidden AND status = 'posted'`,
            [space.householdId, batchId],
          )
        ).rows[0]!.n,
      );
    expect(await importedLive()).toBe(2);
    const res = await cancel(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ rolledBack: 2 });
    expect(await importedLive()).toBe(0);
    expect(await rulesOf()).toBe(37);
  });
});

describe("IMP-08@main-flows AC8: «Застосувати» writes the accounts, the categories and the transactions in one operation", () => {
  const NAMES = ["Кава", "Пекарня", "Ліки", "Таксі", "Ринок", "Книги"];
  const ACCOUNTS = ["Моно", "Готівка", "Приват", "Запаси"];
  const ROWS = 2828;
  const big = (lastAmount = "-1.00") =>
    text([
      "Дата;Рахунок;Опис;Сума;Категорія;Валюта",
      ...Array.from({ length: ROWS }, (_, i) => {
        const day = String((i % 28) + 1).padStart(2, "0");
        const amount = i === ROWS - 1 ? lastAmount : `-${(i % 97) + 1}.${String(i % 100).padStart(2, "0")}`;
        return `${day}.03.2026;${ACCOUNTS[i % 4]};Покупка ${i};${amount};${NAMES[i % 6]};EUR`;
      }),
    ]);
  const decisions = (file: string) => [
    ...[0, 1, 2, 3].map((n) => ({ kind: "file-account", fileId: file, account: `a${n}`, action: "create" })),
    ...NAMES.map((value) => ({
      kind: "file-category",
      fileId: file,
      value,
      action: "create",
      newGroup: { name: `Група ${value}`, type: "expense" },
    })),
  ];
  const counts = async (householdId: string) => ({
    accounts: (await accountRows(householdId)).length,
    categories: (await categoryRows(householdId)).length,
    transactions: (await txIds(householdId)).length,
  });

  it("IMP-08@main-flows AC8: a draft of 4 new accounts, 6 new categories and 2 828 transactions is written together and «Готово» opens", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "velyka.csv", bytes: big() }], false);
    const res = await decide(space, batch.batchId, decisions(batch.fileIds[0]!));
    expect(res.statusCode, res.body).toBe(200);
    const done = await apply(space, batch.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await counts(space.householdId)).toEqual({ accounts: 4, categories: 6, transactions: ROWS });
  }, 240_000);

  it("IMP-08@main-flows AC8: when the write is interrupted by an error (one row refused), nothing is written — no account, no category, no transaction", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "pohana.csv", bytes: big("-1.5555") }], false);
    const res = await decide(space, batch.batchId, decisions(batch.fileIds[0]!));
    expect(res.statusCode, res.body).toBe(200);
    const refused = await apply(space, batch.batchId);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(await counts(space.householdId)).toEqual({ accounts: 0, categories: 0, transactions: 0 });
  }, 240_000);
});
