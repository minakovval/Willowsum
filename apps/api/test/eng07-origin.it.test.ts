import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser, PARSE_ENGINE_VERSION } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesReader,
  createImportRecipesServices,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
  createOriginalService,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * The checks of an applied import in the history (ENG-07@engine FR 6) and what a new version of the engine leaves alone
 * (FR 15, AC18, AC19), through the real API on a real PostgreSQL with the real parse worker. «A previous version» is a
 * parse whose stored version is set to an older one, as a batch read before a release holds. Synthetic data only; the
 * clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
const OLD_VERSION = "1";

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

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = randomUUID();
  accountsOf.set(`${householdId}/${eur}`, {
    accountId: eur,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return { accountId, householdId, eur };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PUT",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

const OTHER_TEMPLATE = {
  schemaVersion: 1,
  file: { delimiter: ";" },
  columns: [{ column: 4, role: "ignore" }],
} as const;

const FILE = text([
  "Дата;Сума;Опис;Примітка",
  "15.03.2026;-12.50;Синтетична кав'ярня;",
  "16.03.2026;-60.00;Синтетичний переказ;",
]);

async function batchWith(
  space: Space,
  bytes: Buffer,
  name = "berezen.csv",
): Promise<{ batchId: string; fileId: string }> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileId: (res.json().files as { id: string }[])[0]!.id };
}

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser: isolatedStatementParser(),
});

async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: parseModules(),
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

const url = (b: { batchId: string; fileId: string }, tail: string) =>
  `/v1/import/batches/${b.batchId}/files/${b.fileId}/${tail}`;

async function parsed(space: Space, bytes: Buffer = FILE, recipeId?: string, name?: string) {
  const batch = await batchWith(space, bytes, name);
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: [{ fileId: batch.fileId, accountId: space.eur, ...(recipeId ? { recipeId } : {}) }],
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  return batch;
}

async function applied(space: Space, bytes: Buffer = FILE) {
  return apply(space, await parsed(space, bytes));
}

async function apply(space: Space, batch: { batchId: string; fileId: string }) {
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  const { rows } = await db.owner.query<{ id: string; import_row: number }>(
    `SELECT id, import_row FROM transactions.transactions WHERE household_id = $1 AND import_batch_id = $2
      ORDER BY import_row`,
    [space.householdId, batch.batchId],
  );
  return { ...batch, ids: rows.map((r) => r.id), rows: rows.map((r) => r.import_row) };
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
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
            original: createOriginalService({
              files,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              reader: isolatedStatementParser(),
            }),
            reparse: createImportParsePorts(parseModules()),
          },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
          },
        }),
        importRecipes: createImportRecipesServices({ keys, audit, clock, newId: randomUUID, accounts }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ENG-07@engine FR 6: the checks in the import history", () => {
  it("ENG-07@engine FR 6: the batch's record holds the version and the checks, each passed, failed or impossible", async () => {
    const space = await newSpace();
    const batch = await parsed(
      space,
      text([
        "Вхідний залишок:;100.00 EUR",
        "Дата;Сума;Опис",
        "15.03.2026;5.00;Покупка",
        "Кінцевий залишок:;999.00 EUR",
      ]),
    );
    const chosen = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [{ kind: "balance", fileId: batch.fileId, choice: "keep" }],
    });
    expect(chosen.statusCode, chosen.body).toBe(200);
    const done = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`);
    expect(done.statusCode, done.body).toBe(200);
    const res = await call(space, "GET", "/v1/import/history");
    expect(res.statusCode, res.body).toBe(200);
    const file = res.json().items.find((i: { batch: { id: string } }) => i.batch.id === batch.batchId)
      .files[0];
    expect(file.engineVersion).toBe(PARSE_ENGINE_VERSION);
    expect(file.checks).toContainEqual({ kind: "balance-equation", state: "failed", currency: null });
    expect(file.checks).toContainEqual({ kind: "balance-chain", state: "impossible", currency: null });
    const clean = await applied(
      space,
      text([
        "Вхідний залишок:;200.00 EUR",
        "Дата;Сума;Опис",
        "20.04.2026;7.00;Покупка",
        "Кінцевий залишок:;207.00 EUR",
      ]),
    );
    const again = (await call(space, "GET", "/v1/import/history")).json().items;
    expect(
      again.find((i: { batch: { id: string } }) => i.batch.id === clean.batchId).files[0].checks,
    ).toContainEqual({ kind: "balance-equation", state: "passed", currency: null });
  });
});

describe("ENG-07@engine FR 15: a new version of the engine", () => {
  const stored = async (batchId: string) => {
    const q = async (sql: string) => (await db.owner.query(sql, [batchId])).rows;
    return {
      batch: await q(`SELECT state, version FROM import_sessions.batches WHERE id = $1`),
      parses: await q(
        `SELECT parse_id, engine_version, md5(rows_sealed) AS rows FROM import_sessions.file_parses WHERE batch_id = $1`,
      ),
      operations: await q(
        `SELECT id, amount, occurred_on, description, import_row, version FROM transactions.transactions
          WHERE import_batch_id = $1 ORDER BY import_row`,
      ),
    };
  };
  const age = (batchId: string) =>
    db.owner.query(`UPDATE import_sessions.file_parses SET engine_version = $2 WHERE batch_id = $1`, [
      batchId,
      OLD_VERSION,
    ]);

  it("ENG-07@engine AC18: a batch applied under a previous version keeps its operations and status; the new engine does not read it again", async () => {
    const space = await newSpace();
    const batch = await applied(space);
    await age(batch.batchId);
    const before = await stored(batch.batchId);
    await work(space.householdId);
    expect((await call(space, "GET", "/v1/import/history")).statusCode).toBe(200);
    expect((await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).statusCode).toBe(200);
    expect((await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`)).json().first).toBe(false);
    await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {});
    await work(space.householdId);
    expect(
      (await call(space, "POST", url(batch, "reparse"), { recipe: OTHER_TEMPLATE, confirmed: true }))
        .statusCode,
    ).toBe(409);
    expect(await stored(batch.batchId)).toEqual(before);
  });

  it("ENG-07@engine AC19: an open draft keeps its reading until the person chooses «Перечитати»; then it shows the new reading and version", async () => {
    const space = await newSpace();
    const batch = await parsed(space);
    await age(batch.batchId);
    const view = async () =>
      (await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).json().files[0];
    const before = await stored(batch.batchId);
    await work(space.householdId);
    expect((await view()).engineVersion).toBe(OLD_VERSION);
    expect((await call(space, "GET", url(batch, "review/rows"))).statusCode).toBe(200);
    expect(await stored(batch.batchId)).toEqual(before);
    const res = await call(space, "POST", url(batch, "reparse"), { recipe: OTHER_TEMPLATE, confirmed: true });
    expect(res.statusCode, res.body).toBe(200);
    expect((await view()).engineVersion).toBe(PARSE_ENGINE_VERSION);
    expect((await stored(batch.batchId)).parses).not.toEqual(before.parses);
  });
});
