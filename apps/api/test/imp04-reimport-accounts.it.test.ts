import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountCandidates, AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  createSheetFingerprintAccounts,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * #1761, acceptance scenario 5 of `main-flows` («Оновлена таблиця через місяць») on a real PostgreSQL through the real
 * API, the real parse worker and module transactions: a table with an account column applied to one of two EUR accounts,
 * uploaded again, has the «Рахунки» row of that column pointing at the same account (IMP-04@main-flows FR 3); another
 * space's table and a rolled-back import point nowhere. The accounts module is the test's port. Synthetic data only.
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
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

/** The space's open accounts, as the accounts module offers them to the parse worker. */
const spaceAccounts = new Map<string, string[]>();
const candidates: AccountCandidates = {
  candidates: async (householdId) =>
    (spaceAccounts.get(householdId) ?? []).map((accountId) => ({
      accountId,
      institution: null,
      last4: null,
    })),
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
  readonly other: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const [eur, other] = [randomUUID(), randomUUID()];
  for (const id of [eur, other]) {
    accountsOf.set(`${householdId}/${id}`, {
      accountId: id,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
    });
    spaceAccounts.set(householdId, [...(spaceAccounts.get(householdId) ?? []), id]);
  }
  return { accountId, householdId, eur, other };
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
          candidates,
          sheetAccounts: createSheetFingerprintAccounts(db.databases.for("transactions")),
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
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
              // The rollback of a batch reads the categories, as the app wires it.
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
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

const TABLE = [
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "16.03.2026;Моно;Аптека;-80.00;EUR",
  "18.03.2026;Моно;Ринок;-120.50;EUR",
];
/** A month later: one amount changed, one row added (the scenario's «Змінені» and «Нові»). */
const UPDATED = [
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "16.03.2026;Моно;Аптека;-82.00;EUR",
  "18.03.2026;Моно;Ринок;-120.50;EUR",
  "20.03.2026;Моно;Хліб;-30.00;EUR",
];

/** A batch of the table parsed with no account chosen: its account column goes through «Рахунки». */
async function parsedTable(space: Space, lines: readonly string[], name: string) {
  const batch = await batchWith(space, [{ name, bytes: text(lines) }]);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

/** The table goes to the space's first EUR account through «Рахунки» (IMP-15 FR 3) and is applied. */
async function appliedTable(space: Space, lines: readonly string[], name = "tablytsia.csv") {
  const batch = await parsedTable(space, lines, name);
  const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: [
      {
        kind: "file-account",
        fileId: batch.fileIds[0]!,
        account: "a0",
        action: "existing",
        accountId: space.eur,
      },
    ],
  });
  expect(decided.statusCode, decided.body).toBe(200);
  const done = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`);
  expect(done.statusCode, done.body).toBe(200);
  return batch.batchId;
}

/** The «Рахунки» rows of the table uploaded again. */
async function stepRows(space: Space, lines: readonly string[], name = "tablytsia-kviten.csv") {
  const batch = await parsedTable(space, lines, name);
  const res = await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accounts as { name: string; previousAccountId: string | null }[];
}

describe("#1761 scenario 5: the accounts of an updated table", () => {
  it("IMP-04@main-flows FR 3: the updated table's account column points at the account its rows went to last time", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    expect(await stepRows(space, UPDATED)).toMatchObject([{ name: "Моно", previousAccountId: space.eur }]);
    // The same file again points there too.
    expect(await stepRows(space, TABLE, "tablytsia-znovu.csv")).toMatchObject([
      { previousAccountId: space.eur },
    ]);
  });

  it("IMP-04@main-flows FR 3: another space's table is not an earlier import", async () => {
    const other = await newSpace();
    await appliedTable(other, TABLE);
    const space = await newSpace();
    expect(await stepRows(space, TABLE)).toMatchObject([{ name: "Моно", previousAccountId: null }]);
  });

  it("IMP-04@main-flows FR 3: a rolled-back import is not an earlier import", async () => {
    const space = await newSpace();
    const batchId = await appliedTable(space, TABLE);
    const rolled = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
    expect(rolled.statusCode, rolled.body).toBe(200);
    await work(space.householdId);
    expect(await stepRows(space, TABLE)).toMatchObject([{ previousAccountId: null }]);
  });

  it("IMP-04@main-flows FR 3: the fingerprint read answers only the asking space's rows, never another space's account", async () => {
    const owner = await newSpace();
    await appliedTable(owner, TABLE);
    const { rows } = await db.owner.query<{ sheet_fingerprint: string }>(
      "SELECT sheet_fingerprint FROM transactions.transactions WHERE household_id = $1 AND sheet_fingerprint IS NOT NULL",
      [owner.householdId],
    );
    const prints = rows.map((r) => r.sheet_fingerprint);
    expect(prints.length).toBeGreaterThan(0);
    const read = createSheetFingerprintAccounts(db.databases.for("transactions"));
    // The owner's own space holds them, in the account the table was applied to.
    expect([...(await read.accountsOf(owner.householdId, prints)).values()]).toEqual(
      prints.map(() => owner.eur),
    );
    // Another space asking the very same fingerprints learns nothing: no fingerprint, no account id.
    const stranger = await newSpace();
    expect((await read.accountsOf(stranger.householdId, prints)).size).toBe(0);
  });
});
