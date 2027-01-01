import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  createAccountsWorkerQueue,
  createFileAccountCreation,
  createImportedAccountRollback,
  createWalletProvisioner,
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createImportedCategoryRemoval } from "../src/modules/categories/index.ts";
import { createTransactionCategoryUsage } from "../src/modules/transactions/index.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  createTransactionPendingPostings,
  createTransactionsWorkerQueue,
} from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { principalHeader } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * IMP-08@main-flows FR 8, FIN-01@main-flows FR 2, IMP-16@main-flows FR 3 (issue #2687): after a large file the journal has
 * not taken the rows when the apply ends, so the balance the person said is set by a job once it has. A real PostgreSQL,
 * the real API, accounts module, journal and queues. Synthetic data only.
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
let app: ReturnType<typeof buildServer>;
let accounts: ReturnType<typeof createAccountDirectory>;
let accountsServices: AccountsServices;
let fileAccounts: ReturnType<typeof createFileAccountCreation>;
let jobSets: ReturnType<typeof createFileAccountCreation>["setOpeningBalance"];
let imported: ReturnType<typeof createImportedTransactions>;
let rollbackAccounts: ReturnType<typeof createImportedAccountRollback>;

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

const parser = isolatedStatementParser();
type Ports = Parameters<typeof createImportParsePorts>[0];

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser,
  newEngine: () => Promise.resolve(false),
  readEngine: (...[bytes, input, answers]: Parameters<NonNullable<Ports["readEngine"]>>) =>
    parser.readEngine(() => Promise.resolve(bytes), input, answers),
  readBoth: (...[bytes, statement, input, answers]: Parameters<NonNullable<Ports["readBoth"]>>) =>
    parser.readBoth(() => Promise.resolve(bytes), statement, input, answers),
});

/** Module accounts refuses the job's write: the account was closed in between. */
/** The job ends between module accounts' write and its own commit, this many times. */
let crashes = 0;
/** Runs once, before the apply's own first try to set a balance (its earlier figure is recorded by then). */
let beforeApplySets: (() => Promise<void>) | undefined;

const ledgerOf = () => createLedger(db.databases.for("ledger"));

const importQueue = () =>
  createImportSessionsWorkerQueue(
    db.databases.for("import-sessions"),
    audit,
    { modules: parseModules(), now: clock.now, newId: randomUUID },
    undefined,
    undefined,
    {
      accounts: {
        ...fileAccounts,
        openingBalanceOf: rollbackAccounts.openingBalanceOf,
        setOpeningBalance: async (...args) => {
          const outcome = await jobSets(...args);
          if (outcome.kind === "set" && crashes > 0) {
            crashes -= 1;
            throw new Error("the worker ended here");
          }
          return outcome;
        },
      },
      now: clock.now,
      newId: randomUUID,
    },
  );

/** The journal's side of the apply: the rows' postings and the accounts' hand-offs, not the opening balance's job. */
const journalQueues = () => [
  createTransactionsWorkerQueue(db.databases.for("transactions"), {
    accounts,
    ledger: ledgerOf(),
    audit,
  }),
  createAccountsWorkerQueue(db.databases.for("accounts"), {
    ledger: ledgerOf(),
    liabilities: accountsServices.deps.liabilities,
    audit,
  }),
];

/** Runs these queues of the space until nothing is due. */
async function work(householdId: string, queues = [importQueue()]): Promise<void> {
  const worker = createWorker({
    queues,
    households: async () => [householdId],
    retryDelayMs: () => 0,
    deferDelayMs: 0,
  });
  try {
    for (let i = 0; i < 600; i++) {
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
  const serverParts = testParts(db, { clock, audit, keys });
  accountsServices = serverParts.accounts({
    mergeTransactions: [],
    ledger,
    pendingPostings: [
      createTransactionPendingPostings(db.databases.for("transactions"), {
        accounts: createAccountDirectory(db.databases.for("accounts")),
        ledger,
        audit,
      }),
    ],
  });
  fileAccounts = createFileAccountCreation(db.databases.for("accounts"), accountsServices);
  jobSets = fileAccounts.setOpeningBalance;
  fileAccounts = {
    ...fileAccounts,
    setOpeningBalance: async (...args) => {
      const hook = beforeApplySets;
      beforeApplySets = undefined;
      await hook?.();
      return jobSets(...args);
    },
  };
  rollbackAccounts = createImportedAccountRollback(db.databases.for("accounts"), accountsServices);
  app = testServer(db, {
    accounts: accountsServices,
    importSessions: serverParts.importSessions({
      files,
      accountCreation: createAccountCreationGate({
        flags: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.flag },
        entitlements: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.plan },
      }),
      parse: {
        recipes: createImportRecipesReader(db.databases.for("import-recipes")),
        accounts,
        keys,
        reparse: createImportParsePorts(parseModules()),
      },
      apply: {
        transactions: (imported = createImportedTransactions(db.databases.for("transactions"), {
          accounts,
          wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
          ledger,
          audit,
          newId: randomUUID,
          now: clock.now,
          categories: createTransactionCategoryRead(db.databases.for("categorization")),
        })),
        accounts: fileAccounts,
        cleanup: {
          accounts: rollbackAccounts,
          categories: createImportedCategoryRemoval({
            db: db.databases.for("categories"),
            audit,
            newId: randomUUID,
            clock,
            usage: [createTransactionCategoryUsage(db.databases.for("transactions"))],
          }),
        },
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const ROWS = 380;
const ASKED = "1000.25";

/** `rows` payments of 1,00 EUR, every one its own: more than the apply posts at once. */
const large = (rows: number, month = "03", who = "Покупка") =>
  text([
    "Дата;Опис;Сума;Валюта",
    ...Array.from(
      { length: rows },
      (_, i) => `${String(13 + (i % 15)).padStart(2, "0")}.${month}.2026;${who} ${i + 1};-1.00;EUR`,
    ),
  ]);

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const flag = (fileId: string) => ({ kind: "flag", fileId, code: "balance-not-checked" });
const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);
const cancel = (space: Space, batchId: string) =>
  call(space, "POST", `/v1/import/batches/${batchId}/rollback`, { mode: "all" });

/** A large file applied into a new account with «Залишок на сьогодні»: the figure is left to the job. */
async function appliedLarge(space: Space, amount: string | null = ASKED) {
  const batch = await parsedBatch(space, [{ name: "velykyi.csv", bytes: large(ROWS) }], false);
  const file = batch.fileIds[0]!;
  const decided = await decide(space, batch.batchId, [
    {
      kind: "file-account",
      fileId: file,
      account: "own",
      action: "create",
      name: "Мій рахунок",
      ...(amount === null ? {} : { balances: [{ currency: "EUR", amount }] }),
    },
    flag(file),
  ]);
  expect(decided.statusCode, decided.body).toBe(200);
  const res = await apply(space, batch.batchId);
  expect(res.statusCode, res.body).toBe(200);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM accounts.accounts WHERE household_id = $1`,
    [space.householdId],
  );
  return {
    batchId: batch.batchId,
    accountId: rows[0]!.id,
    counts: (res.json() as { result: { counts: Record<string, number> } }).result.counts,
  };
}

/** Another file into the same account, with or without its own figure. */
/** The opening balance's jobs wait (the parse of a later file runs the same queue) until released. */
async function hold(space: Space, held = true) {
  await db.owner.query(
    `UPDATE import_sessions.jobs SET run_after = now() + ($2::int * interval '1 hour')
      WHERE household_id = $1 AND name = 'import-sessions.opening-balance' AND state = 'queued'`,
    [space.householdId, held ? 1 : 0],
  );
}

async function appliedInto(
  space: Space,
  accountId: string,
  rows: number,
  amount: string | null,
  bytes = large(rows, "04", "Оплата"),
) {
  await hold(space);
  const batch = await parsedBatch(space, [{ name: "druhyi.csv", bytes }], false);
  const file = batch.fileIds[0]!;
  const decided = await decide(space, batch.batchId, [
    {
      kind: "file-account",
      fileId: file,
      account: "own",
      action: "existing",
      accountId,
      ...(amount === null ? {} : { balances: [{ currency: "EUR", amount }] }),
    },
    flag(file),
  ]);
  expect(decided.statusCode, decided.body).toBe(200);
  const res = await apply(space, batch.batchId);
  expect(res.statusCode, res.body).toBe(200);
  await hold(space, false);
  return batch.batchId;
}

async function balanceOf(space: Space, accountId: string) {
  const res = await call(space, "GET", `/v1/accounts/${accountId}`);
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as { currencies: { balance: { amount: string }; balanceSet: boolean }[] };
  const [eur] = body.currencies;
  return { amount: eur!.balance.amount, set: eur!.balanceSet };
}

async function steps(space: Space) {
  const { rows } = await db.owner.query<{ batch_id: string; state: string; refusal: string | null }>(
    `SELECT batch_id, state, refusal FROM import_sessions.opening_balance_steps
      WHERE household_id = $1 ORDER BY said_at, batch_id`,
    [space.householdId],
  );
  return rows;
}
const statesOf = async (space: Space) => (await steps(space)).map((s) => s.state);

/** The opening events of the account still in force. */
async function openingAmounts(accountId: string): Promise<number> {
  const { rows } = await db.owner.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM ledger.entries e
       JOIN accounts.subaccounts s ON s.id = e.source_id
      WHERE s.account_id = $1 AND e.event_type = 'opening-balance' AND e.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id AND r.reverses_entry_id = e.id)`,
    [accountId],
  );
  return Number(rows[0]!.n);
}

const runAll = (space: Space) => work(space.householdId, [...journalQueues(), importQueue()]);
const runJournal = (space: Space) => work(space.householdId, journalQueues());

/** «Скасувати імпорт», repeated while the reversals of a large file wait for the journal (409). */
async function cancelled(space: Space, batchId: string) {
  let res = await cancel(space, batchId);
  for (let i = 0; i < 4 && res.statusCode === 409; i++) {
    await runJournal(space);
    res = await cancel(space, batchId);
  }
  expect(res.statusCode, res.body).toBe(200);
  await runAll(space);
}

describe(
  "IMP-16@main-flows FR 3, IMP-08@main-flows FR 8: the balance step between module accounts and its own commit",
  { timeout: 180_000 },
  () => {
    beforeEach(() => {
      nowMs = start;
      crashes = 0;
      beforeApplySets = undefined;
    });

    it("IMP-16@main-flows FR 3: the job ended after the account's write, then «Скасувати імпорт» — the opening balance goes back", async () => {
      const space = await newSpace();
      const first = await appliedLarge(space, null);
      await runJournal(space);
      const second = await appliedInto(space, first.accountId, ROWS, "500");
      crashes = 100;
      await runAll(space);
      expect(await statesOf(space)).toEqual(["pending"]);
      expect(await balanceOf(space, first.accountId)).toEqual({ amount: "500", set: true });
      await cancelled(space, second);
      expect(await statesOf(space)).toEqual(["cancelled"]);
      expect((await balanceOf(space, first.accountId)).amount).toBe("-380");
      expect(await openingAmounts(first.accountId)).toBe(0);
    });

    it("IMP-16@main-flows FR 3: the job ended after the account's write, another import came before its repeat — the cancel still puts the opening balance back", async () => {
      const space = await newSpace();
      const first = await appliedLarge(space, null);
      await runJournal(space);
      const second = await appliedInto(space, first.accountId, ROWS, "500");
      crashes = 100;
      await runAll(space);
      crashes = 0;
      await appliedInto(space, first.accountId, 3, null, large(3, "05", "Інше"));
      await db.owner.query(
        `UPDATE import_sessions.jobs SET state = 'queued', attempts = 0, run_after = now(), finished_at = NULL
        WHERE household_id = $1 AND name = 'import-sessions.opening-balance'`,
        [space.householdId],
      );
      await runAll(space);
      expect(await statesOf(space)).toEqual(["superseded"]);
      await cancelled(space, second);
      expect(await openingAmounts(first.accountId)).toBe(0);
    });

    it("IMP-08@main-flows FR 8: the older step's job runs between the newer batch's record and its own figure — the newer figure stands", async () => {
      const space = await newSpace();
      const { accountId } = await appliedLarge(space);
      await runJournal(space);
      nowMs = start + 60_000;
      beforeApplySets = async () => {
        await hold(space, false);
        await runAll(space);
      };
      await appliedInto(space, accountId, ROWS, "500");
      await runAll(space);
      // The newer rows had reached the journal: the older figure is not set over them.
      expect(await steps(space)).toMatchObject([{ state: "refused", refusal: "changed-since" }]);
      expect(await balanceOf(space, accountId)).toEqual({ amount: "500", set: true });
      expect(await openingAmounts(accountId)).toBe(1);
    });

    it("IMP-08@main-flows FR 8: a file with rows imported before (duplicates) and «Оновити залишок» before it — the figure is still set", async () => {
      const space = await newSpace();
      const first = await appliedLarge(space, null);
      await runJournal(space);
      const adjusted = await call(space, "POST", `/v1/accounts/${first.accountId}/balance`, {
        balance: { amount: "50", currency: "EUR" },
      });
      expect(adjusted.statusCode, adjusted.body).toBe(200);
      // 380 new rows and 20 of the first file again.
      const again = large(20).toString("utf8").split("\r\n").slice(1).join("\r\n");
      await appliedInto(
        space,
        first.accountId,
        ROWS,
        "500",
        Buffer.concat([large(ROWS, "04", "Оплата"), Buffer.from(again, "utf8")]),
      );
      await runAll(space);
      expect(await steps(space)).toMatchObject([{ state: "done", refusal: null }]);
      expect(await balanceOf(space, first.accountId)).toEqual({ amount: "500", set: true });
    });

    it("IMP-08@main-flows FR 8: a newer apply supersedes the waiting step at once, before any job", async () => {
      const space = await newSpace();
      const { accountId } = await appliedLarge(space);
      await runJournal(space);
      nowMs = start + 60_000;
      await appliedInto(space, accountId, ROWS, "500");
      expect(await statesOf(space)).toEqual(["superseded", "pending"]);
    });

    it("IMP-08@main-flows FR 8: an older apply that ends after the newer one — its step is superseded, the newer figure set", async () => {
      const space = await newSpace();
      const { accountId } = await appliedLarge(space, null);
      await runJournal(space);
      nowMs = start + 60_000;
      await appliedInto(space, accountId, ROWS, "500");
      nowMs = start;
      await appliedInto(space, accountId, ROWS, "900", large(ROWS, "05", "Інше"));
      expect(await statesOf(space)).toEqual(["superseded", "pending"]);
    });

    it("IMP-08@main-flows FR 8: the older step ended after the newer batch looked at the account — a machine's word does not stop the newer figure", async () => {
      const space = await newSpace();
      const { accountId } = await appliedLarge(space);
      await runAll(space);
      nowMs = start + 60_000;
      const newer = await appliedInto(space, accountId, ROWS, "500");
      // The mark the newer apply would have read a moment earlier, before the older step was done.
      await db.owner.query(
        `UPDATE import_sessions.opening_balance_steps n SET expected_state = o.expected_state
           FROM import_sessions.opening_balance_steps o
          WHERE n.household_id = $1 AND n.batch_id = $2 AND o.household_id = $1 AND o.batch_id <> $2`,
        [space.householdId, newer],
      );
      await runAll(space);
      expect(await statesOf(space)).toEqual(["done", "done"]);
      expect(await balanceOf(space, accountId)).toEqual({ amount: "500", set: true });
    });

    it("IMP-08@main-flows FR 8: the sum of the operations the figure was said over — only the journal's, only those of then", async () => {
      const space = await newSpace();
      const { accountId, batchId } = await appliedLarge(space, null);
      const total = (batch: string, ageMs: number) =>
        imported.walletTotal(space.householdId, {
          accountId,
          currency: "EUR",
          batchId: batch,
          day: "2026-11-20",
          ageMs,
        });
      expect(Number(await total(batchId, 3_600_000))).toBe(-380);
      // The rows of another import that came after the apply started are not part of it.
      expect(Number(await total(randomUUID(), 3_600_000))).toBe(0);
      expect(Number(await total(randomUUID(), 0))).toBe(-380);
      for (const set of [
        "status = 'pending'",
        "hidden = true, source = 'manual', import_batch_id = NULL, import_file_id = NULL, import_row = NULL, operation_key = NULL, sheet_fingerprint = NULL, bank_date = NULL, bank_amount = NULL, bank_currency = NULL, value_date = NULL, bank_reference = NULL",
        "rolled_back_at = now()",
        "merged_into = (SELECT id FROM transactions.transactions WHERE household_id = $1 AND status <> 'pending' ORDER BY id DESC LIMIT 1)",
      ]) {
        const was = Number(await total(batchId, 0));
        await db.owner.query(
          `UPDATE transactions.transactions SET ${set}
            WHERE household_id = $1 AND id = (
              SELECT id FROM transactions.transactions
               WHERE household_id = $1 AND status <> 'pending' AND NOT hidden AND rolled_back_at IS NULL
                 AND merged_into IS NULL ORDER BY id LIMIT 1)`,
          [space.householdId],
        );
        expect(Number(await total(batchId, 0)), set).toBe(was + 1);
      }
    });

    it("IMP-08@main-flows FR 8: two currencies in one file — each has its own step and its own figure, the cancel takes both back", async () => {
      const space = await newSpace();
      const dollars = text(
        Array.from({ length: 5 }, (_, i) => `${String(13 + i)}.03.2026;Долари ${i + 1};-2.00;USD`),
      );
      const batch = await parsedBatch(
        space,
        [{ name: "dvi.csv", bytes: Buffer.concat([large(ROWS), dollars]) }],
        false,
      );
      const file = batch.fileIds[0]!;
      const decided = await decide(space, batch.batchId, [
        {
          kind: "file-account",
          fileId: file,
          account: "own",
          action: "create",
          name: "Мій рахунок",
          currency: "EUR",
          balances: [
            { currency: "EUR", amount: "500" },
            { currency: "USD", amount: "70" },
          ],
        },
        flag(file),
      ]);
      expect(decided.statusCode, decided.body).toBe(200);
      const res = await apply(space, batch.batchId);
      expect(res.statusCode, res.body).toBe(200);
      await runAll(space);
      expect(await statesOf(space)).toEqual(["done", "done"]);
      const { rows } = await db.owner.query<{ id: string }>(
        `SELECT id FROM accounts.accounts WHERE household_id = $1`,
        [space.householdId],
      );
      const read = await call(space, "GET", `/v1/accounts/${rows[0]!.id}`);
      const { currencies } = read.json() as {
        currencies: { balance: { amount: string; currency: string } }[];
      };
      expect(Object.fromEntries(currencies.map((c) => [c.balance.currency, c.balance.amount]))).toEqual({
        EUR: "500",
        USD: "70",
      });
      await cancelled(space, batch.batchId);
      expect(await openingAmounts(rows[0]!.id)).toBe(0);
    });

    it("IMP-08@main-flows FR 8: «Оновити залишок» before the job — the person's figure stays", async () => {
      const space = await newSpace();
      const { accountId } = await appliedLarge(space);
      await runJournal(space);
      const res = await call(space, "POST", `/v1/accounts/${accountId}/balance`, {
        balance: { amount: "700", currency: "EUR" },
      });
      expect(res.statusCode, res.body).toBe(200);
      await runAll(space);
      expect(await statesOf(space)).toEqual(["superseded"]);
      expect((await balanceOf(space, accountId)).amount).toBe("700");
    });

    it("IMP-08@main-flows FR 8: the job runs the next day over a row dated that day — the figure is the apply day's", async () => {
      const space = await newSpace();
      const first = await appliedLarge(space, null);
      await runJournal(space);
      const later = Buffer.from("21.11.2026;Завтра;-7.00;EUR\r\n", "utf8");
      await appliedInto(
        space,
        first.accountId,
        ROWS,
        "500",
        Buffer.concat([large(ROWS, "04", "Оплата"), later]),
      );
      nowMs = start + 30 * 3_600_000;
      await runAll(space);
      expect(await steps(space)).toMatchObject([{ state: "done", refusal: null }]);
      expect((await balanceOf(space, first.accountId)).amount).toBe("493");
    });
  },
);
