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
  createAccountsWorkerQueue,
  createImportedAccountRollback,
  createWalletProvisioner,
  createFileAccountCreation,
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createImportedTransactions,
  createTransactionPendingPostings,
  createTransactionWalletUsage,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import {
  createCategoriesServices,
  createCategoryDirectory,
  createImportedCategoryRemoval,
} from "../src/modules/categories/index.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-08@main-flows FR 21 (AC51, AC52, AC55): several statement files of one account over different periods make ONE
 * account at «Застосувати», through the real API, the real parse worker, accounts, transactions, ledger and duplicate
 * matching on a real PostgreSQL. Every bank, name and amount is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let accountsServices: AccountsServices;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}
async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) {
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

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

async function batchWith(space: Space, parts: readonly Buffer[]) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((bytes, i) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="part-${i}.csv"\r\nContent-Type: text/csv\r\n\r\n`,
        ),
        bytes,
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

/** Runs the space's import queue and the accounts queue until nothing is due. */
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
            accounts: createAccountDirectory(db.databases.for("accounts")),
            parser: isolatedStatementParser(),
          },
          now: clock.now,
          newId: randomUUID,
        },
        {
          // IMP-16@poc FR 7: the restore of rows later batches skipped as duplicates (sec1792).
          keys,
          transactions: createImportedTransactions(db.databases.for("transactions"), {
            accounts: createAccountDirectory(db.databases.for("accounts")),
            wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
            ledger,
            categories: createTransactionCategoryRead(db.databases.for("categorization")),
            audit,
            newId: randomUUID,
            now: clock.now,
          }),
          // #1802: the restore makes again the wallet the cancelled import added.
          accounts: createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
          now: clock.now,
          newId: randomUUID,
        },
      ),
      createAccountsWorkerQueue(db.databases.for("accounts"), {
        ledger,
        liabilities: createLiabilities(db.databases.for("liabilities"), audit),
        audit,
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

beforeAll(async () => {
  db = await setupRealModules(3);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    now: () => new Date(clock.now()),
  });
  const directory = createAccountDirectory(db.databases.for("accounts"));
  const accounts = createAccountsServices({
    walletUsage: [createTransactionWalletUsage(db.databases.for("transactions"))],
    pendingPostings: [
      createTransactionPendingPostings(db.databases.for("transactions"), {
        accounts: directory,
        ledger,
        audit,
      }),
    ],
    mergeTransactions: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys,
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    audit,
    clock,
    newId: randomUUID,
  });
  accountsServices = accounts;
  const wallets = createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        // Many uploads of many spaces in one file; the limits are tested elsewhere (NFR-14).
        rateLimits: "off",
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts,
        ...manualRecords(),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          // «+ додати ще валюту» needs the space's accounts.manual, as the accounts route (sec1781): both on here.
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async () => true },
            entitlements: { isEnabled: async () => true },
          }),
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts: directory,
            keys,
            reparse: createImportParsePorts({
              files,
              keys,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              accounts: directory,
              parser: isolatedStatementParser(),
            }),
          },
          history: { keys, accounts: directory },
          apply: {
            accounts: createFileAccountCreation(db.databases.for("accounts"), accounts),
            cleanup: {
              accounts: createImportedAccountRollback(db.databases.for("accounts"), accounts),
              categories: createImportedCategoryRemoval({
                db: db.databases.for("categories"),
                audit,
                newId: randomUUID,
                clock,
                usage: [],
              }),
            },
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts: directory,
              wallets,
              ledger,
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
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

/** The transactions and categories services of the person's own records (a manual GBP record in the wallet). */
function manualRecords() {
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  return {
    transactions: createTransactionsServices({
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger,
      totals: createListTotals({ rates: officialDatedRates(fx), now: clock.now }),
      audit,
      clock,
      newId: randomUUID,
      categories: createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID }),
      flags: { isEnabled: async () => true },
      rates: (requests) => fx.rates(requests),
      duplicates: createDuplicateCheck(),
    }),
    categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
  };
}

const statement = (rows: readonly string[]) =>
  text(["Банк;Приклад Банк", "Дата;Сума;Валюта;Залишок;Опис", ...rows]);
/** The last day of the first file, which the second file prints again: two payments that are really identical. */
const BORDER = ["31.01.2026;-5.25;EUR;84.65;Кава", "31.01.2026;-5.25;EUR;79.40;Кава"];
const JAN = statement(["10.01.2026;-10.10;EUR;89.90;Ринок", ...BORDER]);
const FEB = statement([...BORDER, "15.02.2026;-20.15;EUR;59.25;Аптека"]);
const MAR = statement(["01.03.2026;40.30;EUR;99.55;Повернення", "02.03.2026;-1.01;EUR;98.54;Хліб"]);

const decide = (space: Space, batchId: string, decisions: readonly unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);
const own = (fileId: string, more: object) => ({ kind: "file-account", fileId, account: "own", ...more });
const into = (fileId: string, intoFile: string) => own(fileId, { action: "merge", intoFile });
const create = (fileId: string, name: string) =>
  own(fileId, { action: "create", name, balances: [{ currency: "EUR", amount: "98.54" }] });

interface Row {
  parts: { fileId: string }[];
  decision: string | null;
  period: { from: string; to: string } | null;
  suggestedBalance: { amount: string; date: string } | null;
  suggestedName: string | null;
  joined: { status: string; reasons: string[] } | null;
}
async function rowsOfStep(space: Space, batchId: string): Promise<Row[]> {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/accounts`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accounts as Row[];
}

async function parsed(space: Space, parts: readonly Buffer[]) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

async function uploaded(space: Space) {
  const batch = await parsed(space, [MAR, JAN, FEB]);
  const [mar, jan, feb] = batch.fileIds as [string, string, string];
  return { batchId: batch.batchId, mar, jan, feb };
}

async function accountsOfSpace(householdId: string) {
  const { rows } = await db.owner.query<{ id: string; name: string }>(
    `SELECT id, name FROM accounts.accounts WHERE household_id = $1 ORDER BY name`,
    [householdId],
  );
  return rows;
}
async function written(householdId: string) {
  const { rows } = await db.owner.query<{ account_id: string; amount: string }>(
    `SELECT account_id, trim_scale(amount)::text AS amount FROM transactions.transactions
      WHERE household_id = $1 AND rolled_back_at IS NULL ORDER BY occurred_on, amount`,
    [householdId],
  );
  return rows;
}

/** Queues the requests on the batch's row in the order given: each waits for the lock before the next is sent. */
async function queued(batchId: string, requests: readonly (() => ReturnType<typeof call>)[]) {
  await db.owner.query("BEGIN");
  await db.owner.query("SELECT 1 FROM import_sessions.batches WHERE id = $1 FOR UPDATE", [batchId]);
  const running: Promise<Awaited<ReturnType<typeof call>>>[] = [];
  try {
    for (const [i, request] of requests.entries()) {
      running.push(Promise.resolve(request()));
      const until = performance.now() + 10_000;
      for (;;) {
        // The statistics are a snapshot of the transaction otherwise.
        await db.owner.query("SELECT pg_stat_clear_snapshot()");
        const { rows } = await db.owner.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (rows[0]!.n > i) break;
        if (performance.now() > until) throw new Error(`request ${i} does not wait for the batch`);
        await new Promise((r) => setTimeout(r, 20));
      }
    }
  } finally {
    await db.owner.query("COMMIT");
  }
  return Promise.all(running);
}
const storedDecisions = async (batchId: string) =>
  (
    await db.owner.query<{ slot: string; decision: unknown }>(
      `SELECT slot, decision FROM import_sessions.decisions WHERE batch_id = $1 ORDER BY slot`,
      [batchId],
    )
  ).rows;

describe("IMP-08@main-flows FR 21: security of files leaving a joined row", () => {
  const joinAll = (jan: string, feb: string, mar: string) => [
    create(jan, "Один"),
    into(feb, jan),
    into(mar, jan),
  ];

  it.each(["remove", "move"] as const)(
    "IMP-08@main-flows FR 21: a joined decision and a %s of the middle file at once never leave unproven files together, in either order",
    async (way) => {
      for (const decideFirst of [true, false]) {
        const space = await newSpace();
        const { batchId, jan, feb, mar } = await uploaded(space);
        const save = () => decide(space, batchId, joinAll(jan, feb, mar));
        const leave = () =>
          way === "remove"
            ? call(space, "DELETE", `/v1/import/batches/${batchId}/files/${feb}`)
            : call(space, "POST", `/v1/import/batches/${batchId}/files/${feb}/history-file`);
        const answers = await queued(batchId, decideFirst ? [save, leave] : [leave, save]);
        const [saved, left] = decideFirst ? answers : [answers[1]!, answers[0]!];
        expect(left!.statusCode, left!.body).toBeLessThan(300);
        expect(saved!.statusCode, saved!.body).toBe(decideFirst ? 200 : 422);
        const rows = await rowsOfStep(space, batchId);
        expect(rows.map((r) => r.parts.length)).toEqual([1, 1]);
        expect((await apply(space, batchId)).statusCode).toBe(409);
        expect(await written(space.householdId)).toEqual([]);
        expect(await accountsOfSpace(space.householdId)).toEqual([]);
      }
    },
  );

  it("IMP-08@main-flows FR 21: a removal and an apply at once: the whole proven row is written, or nothing", async () => {
    for (const applyFirst of [true, false]) {
      const space = await newSpace();
      const { batchId, jan, feb, mar } = await uploaded(space);
      expect((await decide(space, batchId, joinAll(jan, feb, mar))).statusCode).toBe(200);
      const remove = () => call(space, "DELETE", `/v1/import/batches/${batchId}/files/${feb}`);
      const run = () => apply(space, batchId);
      const answers = await queued(batchId, applyFirst ? [run, remove] : [remove, run]);
      const [applied, removed] = applyFirst ? answers : [answers[1]!, answers[0]!];
      // The apply may let the removal in between its check and its writing: one of them wins, never both.
      expect([applied!.statusCode, removed!.statusCode].sort()).toEqual([200, 409]);
      await work(space.householdId);
      expect((await written(space.householdId)).map((r) => r.amount)).toEqual(
        applied!.statusCode === 200 ? ["-10.1", "-5.25", "-5.25", "-20.15", "40.3", "-1.01"] : [],
      );
    }
  });

  it("IMP-08@main-flows FR 21: a removal and a move of two files of the row at once leave no unproven pair together", async () => {
    const space = await newSpace();
    const APR = statement(["01.04.2026;-8.54;EUR;90.00;Книга", "02.04.2026;-1.00;EUR;89.00;Хліб"]);
    const batch = await parsed(space, [JAN, FEB, MAR, APR]);
    const [jan, feb, mar, apr] = batch.fileIds as [string, string, string, string];
    const saved = await decide(space, batch.batchId, [...joinAll(jan, feb, mar), into(apr, jan)]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await rowsOfStep(space, batch.batchId)).toMatchObject([{ joined: { status: "proven" } }]);
    const answers = await queued(batch.batchId, [
      () => call(space, "DELETE", `/v1/import/batches/${batch.batchId}/files/${apr}`),
      () => call(space, "POST", `/v1/import/batches/${batch.batchId}/files/${feb}/history-file`),
    ]);
    for (const a of answers) expect(a.statusCode, a.body).toBeLessThan(300);
    expect((await rowsOfStep(space, batch.batchId)).map((r) => r.parts.length)).toEqual([1, 1]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(409);
  });

  it("IMP-08@main-flows FR 21: another space, another member and a scoped one cannot take the row apart or see it", async () => {
    const space = await newSpace();
    const { batchId, jan, feb, mar } = await uploaded(space);
    expect((await decide(space, batchId, joinAll(jan, feb, mar))).statusCode).toBe(200);
    const before = await storedDecisions(batchId);
    const other = await newSpace();
    const second = { accountId: randomUUID(), householdId: space.householdId };
    const callers = [
      { status: 404, who: { userId: other.accountId, householdId: other.householdId } },
      { status: 404, who: { userId: second.accountId, householdId: second.householdId } },
      // The permission layer refuses a scoped member before any batch is looked up.
      { status: 403, who: { userId: space.accountId, householdId: space.householdId, scoped: true } },
    ];
    const base = `/v1/import/batches/${batchId}`;
    for (const { status, who } of callers)
      for (const [method, url] of [
        ["GET", `${base}/accounts`],
        ["DELETE", `${base}/files/${feb}`],
        ["POST", `${base}/files/${feb}/history-file`],
      ] as const) {
        const res = await app.inject({ method, url, headers: { origin: WEB, ...principalHeader(who) } });
        expect(res.statusCode, `${method} ${url} ${res.body}`).toBe(status);
        for (const f of [jan, feb, mar]) expect(leakText(res.body).replaceAll(url, "")).not.toContain(f);
      }
    expect(await storedDecisions(batchId)).toEqual(before);
  });

  it("IMP-08@main-flows FR 21: releasing a row changes neither another batch nor another file's own decision", async () => {
    const space = await newSpace();
    const first = await uploaded(space);
    const second = await uploaded(space);
    for (const b of [first, second])
      expect((await decide(space, b.batchId, joinAll(b.jan, b.feb, b.mar))).statusCode).toBe(200);
    const before = await storedDecisions(second.batchId);
    const removed = await call(space, "DELETE", `/v1/import/batches/${first.batchId}/files/${first.feb}`);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await storedDecisions(second.batchId)).toEqual(before);
    expect((await storedDecisions(first.batchId)).map((d) => d.slot)).toEqual([
      `file-account:${first.jan}:own`,
    ]);
  });
});
