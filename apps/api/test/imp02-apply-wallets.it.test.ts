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
  createWalletProvisioner,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-02@poc FR 2, AC1: the apply of an import batch binds each row to the pair «рахунок, валюта» and makes the wallet
 * of a new currency (module accounts, in its own transaction; its journal account and audit entry by the hand-off),
 * through the real API on a real PostgreSQL with the real accounts directory. A single-currency account is not made
 * multi-currency by a file (FR 3). Every name and amount is synthetic; the clock is the test's.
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

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown) {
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

async function createAccount(space: Space, extra: readonly string[]): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Wise Мультивалютний",
    balanceDate: "2026-01-01",
    balance: { amount: "0", currency: "EUR" },
    ...(extra.length > 0
      ? { extraCurrencies: extra.map((currency) => ({ amount: "0", currency, date: "2026-01-01" })) }
      : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function batchWith(space: Space, bytes: Buffer) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="wise.csv"\r\nContent-Type: text/csv\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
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
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts: createAccountDirectory(db.databases.for("accounts")),
          parser: isolatedStatementParser(),
        },
        now: clock.now,
        newId: randomUUID,
      }),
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

async function parsedBatch(space: Space, accountId: string, bytes: Buffer, confirm = true) {
  const batch = await batchWith(space, bytes);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  // A file in several currencies has no one sum to check (IMP-05): the user confirms «Залишки не перевірено».
  if (!confirm) return batch;
  const confirmed = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: batch.fileIds.map((fileId) => ({ kind: "flag", fileId, code: "balance-not-checked" })),
  });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  return batch;
}

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

async function wallets(householdId: string, accountId: string) {
  const { rows } = await db.owner.query<{ id: string; currency: string; ledger_account_id: string }>(
    `SELECT id, currency, ledger_account_id FROM accounts.subaccounts
      WHERE household_id = $1 AND account_id = $2 ORDER BY currency`,
    [householdId, accountId],
  );
  return rows;
}

async function written(householdId: string, accountId: string) {
  const { rows } = await db.owner.query<{ currency: string; amount: string; subaccount_id: string }>(
    `SELECT t.currency, trim_scale(t.amount)::text AS amount, t.subaccount_id FROM transactions.transactions t
      WHERE t.household_id = $1 AND t.account_id = $2 ORDER BY t.import_batch_id, t.import_row`,
    [householdId, accountId],
  );
  return rows;
}

const HEADER = "Дата;Сума;Валюта;Залишок;Опис";
const FILE = text([
  HEADER,
  "15.03.2026;500.00;EUR;500.00;Зарплата Тест",
  "16.03.2026;-10.00;EUR;490.00;Кава Тест",
  "15.03.2026;1000.00;UAH;1000.00;Каса Тест",
  "16.03.2026;-200.00;UAH;800.00;Ринок Тест",
  "15.03.2026;100.00;PLN;100.00;Внесок Тест",
  "16.03.2026;-30.00;PLN;70.00;Хліб Тест",
]);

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
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  const accounts = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys,
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    audit,
    clock,
    newId: randomUUID,
  });
  const directory = createAccountDirectory(db.databases.for("accounts"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts: directory,
            keys,
          },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts: directory,
              wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
              ledger,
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

describe("IMP-02@poc FR 2: a row binds to the pair «рахунок, валюта»; the wallet of a new currency is made when the batch is applied", () => {
  it("IMP-02@poc AC1: a file with EUR, UAH and PLN on a multi-currency account (EUR, UAH) — the rows go to three wallets and the PLN wallet is made", async () => {
    const space = await newSpace();
    const account = await createAccount(space, ["UAH"]);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR", "UAH"]);
    const batch = await parsedBatch(space, account, FILE);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ result: { counts: { import: 6 } } });

    const after = await wallets(space.householdId, account);
    expect(after.map((w) => w.currency)).toEqual(["EUR", "PLN", "UAH"]);
    const rows = await written(space.householdId, account);
    expect(rows.map((r) => [r.currency, r.amount])).toEqual([
      ["EUR", "500"],
      ["EUR", "-10"],
      ["UAH", "1000"],
      ["UAH", "-200"],
      ["PLN", "100"],
      ["PLN", "-30"],
    ]);
    // Each row is on the wallet of its own currency.
    for (const r of rows) expect(after.find((w) => w.id === r.subaccount_id)?.currency).toBe(r.currency);
    // The journal account of the PLN wallet comes by the accounts hand-off.
    await work(space.householdId);
    const pln = after.find((w) => w.currency === "PLN")!;
    const { rows: opened } = await db.owner.query(
      `SELECT 1 FROM ledger.accounts WHERE household_id = $1 AND id = $2`,
      [space.householdId, pln.ledger_account_id],
    );
    expect(opened).toHaveLength(1);
  });

  it("IMP-02@poc FR 2: a second batch with PLN rows, a retry of the first apply and the provisioner called again — the PLN wallet is made once", async () => {
    const space = await newSpace();
    const account = await createAccount(space, ["UAH"]);
    const first = await parsedBatch(space, account, FILE);
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    const more = text([
      HEADER,
      "17.03.2026;-12.00;PLN;58.00;Молоко Тест",
      "17.03.2026;-3.00;EUR;487.00;Чай Тест",
    ]);
    const second = await parsedBatch(space, account, more);
    expect((await apply(space, second.batchId)).statusCode).toBe(200);
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    const provisioner = createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID });
    await provisioner.ensureWallets(space.householdId, space.accountId, account, ["PLN", "EUR"]);
    const after = await wallets(space.householdId, account);
    expect(after.map((w) => w.currency)).toEqual(["EUR", "PLN", "UAH"]);
    const pln = after.find((w) => w.currency === "PLN")!;
    const onPln = (await written(space.householdId, account)).filter((r) => r.subaccount_id === pln.id);
    expect(onPln.map((r) => r.amount).sort()).toEqual(["-12", "-30", "100"]);
  });

  it("IMP-02@poc FR 2: two batches with PLN rows applied at the same time — one PLN wallet", async () => {
    const space = await newSpace();
    const account = await createAccount(space, ["UAH"]);
    const a = await parsedBatch(
      space,
      account,
      text([HEADER, "17.03.2026;-5.00;PLN;95.00;Каса А Тест"]),
      false,
    );
    const b = await parsedBatch(
      space,
      account,
      text([HEADER, "18.03.2026;-6.00;PLN;89.00;Каса Б Тест"]),
      false,
    );
    const results = await Promise.all([apply(space, a.batchId), apply(space, b.batchId)]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
    const after = await wallets(space.householdId, account);
    expect(after.filter((w) => w.currency === "PLN")).toHaveLength(1);
    expect(await written(space.householdId, account)).toHaveLength(2);
  });

  it("IMP-02@poc FR 3: a single-currency account (one wallet) and a PLN row — no wallet is made and nothing is written", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await parsedBatch(space, account, FILE);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).not.toBe(200);
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
    expect(await written(space.householdId, account)).toEqual([]);
  });

  it("IMP-02@poc FR 3: a single-currency account confirmed as the file's own despite its currency — the apply refuses the PLN and UAH rows, no wallet is made", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const batch = await parsedBatch(space, account, FILE);
    const confirmed = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: batch.fileIds.map((fileId) => ({ kind: "account", fileId })),
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: "IMPORT_ROWS_REFUSED", errors: [{ issue: "currency" }] });
    expect((await wallets(space.householdId, account)).map((w) => w.currency)).toEqual(["EUR"]);
    expect(await written(space.householdId, account)).toEqual([]);
  });
});
