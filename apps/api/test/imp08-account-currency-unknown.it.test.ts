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
  createFileAccountCreation,
  createWalletProvisioner,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-08@main-flows FR 7, AC45, AC47: a statement whose operations name no currency anywhere — the person says it, and
 * the operations are written in it — through the real API on a real PostgreSQL. Every name and amount is synthetic.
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

async function batchWith(space: Space, ...contents: readonly Buffer[]) {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...contents.flatMap((bytes, i) => [
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="nocurrency${i}.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from("\r\n"),
    ]),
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

async function parsedBatch(space: Space, ...contents: readonly Buffer[]) {
  const batch = await batchWith(space, ...contents);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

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
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts: directory,
              wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
            accounts: createFileAccountCreation(db.databases.for("accounts"), accounts),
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

const SILENT = ["Дата;Сума;Опис", "17.03.2026;-5.00;Kawa Test", "18.03.2026;-1234.56;Pub Test"];
const TWO_ACCOUNTS = [
  "Дата;Рахунок;Опис;Сума",
  "17.03.2026;Тестова картка;Kawa Test;-5.00",
  "18.03.2026;Тестова картка;Pub Test;-6.00",
  "19.03.2026;Тестова картка;Bus Test;-7.00",
  "20.03.2026;Тестова готівка;Kawa Test;-8.00",
  "21.03.2026;Тестова готівка;Pub Test;-9.00",
  "22.03.2026;Тестова готівка;Bus Test;-10.50",
];
const UNKNOWN = {
  currency: null,
  multiCurrency: false,
  currencyBasis: "unknown",
  currencyBasisColumn: null,
};

async function uploaded(...files: readonly (readonly string[])[]) {
  const space = await newSpace();
  const batch = await parsedBatch(space, ...files.map(text));
  return { space, batchId: batch.batchId, fileId: batch.fileIds[0]!, fileIds: batch.fileIds };
}
type Up = Awaited<ReturnType<typeof uploaded>>;

const choose = (up: Up, currency: string, account = "own") => ({
  kind: "account-currency",
  fileId: up.fileId,
  account,
  currency,
  multiCurrency: false,
});
const create = (up: Up, currency?: string, account = "own", name = "Тестовий рахунок") => ({
  kind: "file-account",
  fileId: up.fileId,
  account,
  action: "create",
  name,
  ...(currency ? { currency } : {}),
});
const unchecked = (up: Up) => ({ kind: "flag", fileId: up.fileId, code: "balance-not-checked" });
const decide = (up: Up, decisions: readonly unknown[]) =>
  call(up.space, "POST", `/v1/import/batches/${up.batchId}/decisions`, { decisions });
const accountRows = async (up: Up) =>
  (await call(up.space, "GET", `/v1/import/batches/${up.batchId}/accounts`)).json().accounts as Record<
    string,
    unknown
  >[];
const storedDecisions = async (up: Up) =>
  (await call(up.space, "GET", `/v1/import/batches/${up.batchId}/decisions?limit=100`)).json()
    .decisions as unknown[];
const written = async (householdId: string) =>
  (
    await db.owner.query<{ currency: string; amount: string }>(
      `SELECT currency, trim_scale(amount)::text AS amount FROM transactions.transactions
        WHERE household_id = $1 ORDER BY import_row`,
      [householdId],
    )
  ).rows.map((r) => [r.currency, r.amount]);
async function applied(up: Up) {
  const res = await apply(up.space, up.batchId);
  expect(res.statusCode, res.body).toBe(200);
  await work(up.space.householdId);
  return written(up.space.householdId);
}

describe("IMP-08@main-flows FR 7: a file that names no currency at all", () => {
  it("IMP-08@main-flows AC45, AC47: unknown until chosen; the preview stores nothing; the choice is saved, read back and written exactly", async () => {
    const up = await uploaded(SILENT);
    expect(await accountRows(up)).toMatchObject([UNKNOWN]);

    const shown = await call(up.space, "POST", `/v1/import/batches/${up.batchId}/account-currency/preview`, {
      fileId: up.fileId,
      account: "own",
      currency: "UAH",
      multiCurrency: false,
    });
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json()).toMatchObject({
      previous: UNKNOWN,
      next: { currency: "UAH", multiCurrency: false, currencyBasis: "chosen" },
      rowsChanged: 2,
      rowsToAsk: 0,
    });
    expect(await storedDecisions(up)).toEqual([]);
    expect(await accountRows(up)).toMatchObject([UNKNOWN]);

    const saved = await decide(up, [choose(up, "UAH"), create(up, "UAH"), unchecked(up)]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await accountRows(up)).toMatchObject([
      { currency: "UAH", multiCurrency: false, currencyBasis: "chosen", decision: "create" },
    ]);
    expect(await applied(up)).toEqual([
      ["UAH", "-5"],
      ["UAH", "-1234.56"],
    ]);
  });

  it("IMP-08@main-flows AC46: a row with no date or amount is neither in the count nor among the changed", async () => {
    const up = await uploaded([...SILENT, "немає дати;-7.00;Bus Test", "19.03.2026;;Bus Test"]);
    expect(await accountRows(up)).toMatchObject([{ ...UNKNOWN, rowCount: 2 }]);
    const shown = await call(up.space, "POST", `/v1/import/batches/${up.batchId}/account-currency/preview`, {
      fileId: up.fileId,
      account: "own",
      currency: "UAH",
      multiCurrency: false,
    });
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json()).toMatchObject({ rowsChanged: 2, rowsToAsk: 0 });
  });

  it("IMP-08@main-flows AC45: with no currency said no account is made and nothing is written", async () => {
    const up = await uploaded(SILENT);
    const refused = await decide(up, [create(up)]);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(leakText(refused.body)).toContain("ACCOUNT_CURRENCY_REQUIRED");
    expect(await storedDecisions(up)).toEqual([]);
    expect((await decide(up, [unchecked(up)])).statusCode).toBe(200);
    const res = await apply(up.space, up.batchId);
    expect(res.statusCode, res.body).toBe(409);
    expect(leakText(res.body)).toContain("IMPORT_NOT_READY");
    await work(up.space.householdId);
    expect(await written(up.space.householdId)).toEqual([]);
    expect(await accountRows(up)).toMatchObject([UNKNOWN]);
  });

  it("IMP-08@main-flows AC48: two accounts of one file take their own currencies", async () => {
    const up = await uploaded(TWO_ACCOUNTS);
    expect(await accountRows(up)).toMatchObject([UNKNOWN, UNKNOWN]);
    const saved = await decide(up, [
      choose(up, "UAH", "a0"),
      create(up, "UAH", "a0", "Тестова картка"),
      choose(up, "EUR", "a1"),
      create(up, "EUR", "a1", "Тестова готівка"),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await accountRows(up)).toMatchObject([
      { currency: "UAH", currencyBasis: "chosen" },
      { currency: "EUR", currencyBasis: "chosen" },
    ]);
    expect(await applied(up)).toEqual([
      ["UAH", "-5"],
      ["UAH", "-6"],
      ["UAH", "-7"],
      ["EUR", "-8"],
      ["EUR", "-9"],
      ["EUR", "-10.5"],
    ]);
  });

  it("IMP-08@main-flows FR 7: «Перевірка» judges the rows in the currency of the account the batch is about to make", async () => {
    // No card amount: the row is in the operation's EUR, which says nothing of the account and cannot go into UAH.
    const header = "Дата;Рахунок;Опис;Сума в валюті картки;Сума в валюті операції;Валюта операції";
    const card = (day: number, name: string) => `${day}.03.2026;${name};Kawa Test;-${day}.00;-${day}.00;UAH`;
    const abroad = (day: number, name: string) => `${day}.03.2026;${name};Pub Test;;-5.00;EUR`;
    const up = await uploaded([
      header,
      card(17, "Тестова картка"),
      card(18, "Тестова картка"),
      abroad(19, "Тестова картка"),
      card(20, "Тестова готівка"),
      card(21, "Тестова готівка"),
      abroad(22, "Тестова готівка"),
    ]);
    const saved = await decide(up, [
      create(up, "UAH", "a0", "Тестова картка"),
      create(up, "UAH", "a1", "Тестова готівка"),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    const url = `/v1/import/batches/${up.batchId}/files/${up.fileId}/review/rows`;
    const rows = (await call(up.space, "GET", url)).json().items as { state: string; issue: string }[];
    const ok = ["ok", null];
    const refused = ["error", "currency"];
    expect(rows.map((r) => [r.state, r.issue])).toEqual([ok, ok, refused, ok, ok, refused]);
  });
});
