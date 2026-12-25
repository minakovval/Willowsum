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
import { createImportOrigins, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { errorFileCsv } from "../src/modules/import-sessions/domain/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * The origin of an imported operation (ENG-07@engine FR 6, AC7) and what a new version of the engine leaves alone
 * (FR 15, AC18, AC19), through the real API on a real PostgreSQL with the real parse worker. «A previous version» is a
 * parse whose stored version is set to an older one, as a batch read before a release holds. Synthetic data only; the
 * clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
// Synthetic numbers built so no real-looking literal sits in the source.
const OTHER_IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");
const SPLIT = ["4111", "2222", "3333", "4444"];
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
  method: "GET" | "POST",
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

/** Rows 2 and 3 are operations; row 3 holds an IBAN in one cell and a card number written over four. */
const FILE = text([
  "Дата;Сума;Опис;Г1;Г2;Г3;Г4",
  "15.03.2026;-12.50;Синтетична кав'ярня;;;;",
  `16.03.2026;-60.00;Переказ на ${OTHER_IBAN};${SPLIT.join(";")}`,
]);

async function batchWith(space: Space, bytes: Buffer): Promise<{ batchId: string; fileId: string }> {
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
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="berezen.csv"\r\nContent-Type: text/csv\r\n\r\n`,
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

async function parsed(space: Space, bytes: Buffer = FILE) {
  const batch = await batchWith(space, bytes);
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: [{ fileId: batch.fileId, accountId: space.eur }],
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  return batch;
}

async function applied(space: Space, bytes: Buffer = FILE) {
  const batch = await parsed(space, bytes);
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  const { rows } = await db.owner.query<{ id: string; import_row: number }>(
    `SELECT id, import_row FROM transactions.transactions WHERE household_id = $1 AND import_batch_id = $2
      ORDER BY import_row`,
    [space.householdId, batch.batchId],
  );
  return { ...batch, ids: rows.map((r) => r.id), rows: rows.map((r) => r.import_row) };
}

const originUrl = (id: string) => `/v1/import/transactions/${id}/origin`;
const origin = async (space: Space, id: string) => {
  const res = await call(space, "GET", originUrl(id));
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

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
          origin: { transactions: createImportOrigins(db.databases.for("transactions")) },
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

describe("ENG-07@engine AC7, FR 6: the origin of an imported operation", () => {
  it("ENG-07@engine AC7: the file's row, its source cells and the version of the rules; an IBAN and a number over several cells show only the last 4", async () => {
    const space = await newSpace();
    const batch = await applied(space);
    expect(batch.rows).toEqual([2, 3]);
    const first = await origin(space, batch.ids[0]!);
    expect(first).toEqual({
      status: "available",
      reason: null,
      batchId: batch.batchId,
      fileId: batch.fileId,
      row: 2,
      cells: ["15.03.2026", "-12.50", "Синтетична кав'ярня", "", "", "", ""],
      width: 7,
      rules: { engineVersion: PARSE_ENGINE_VERSION, profileSetVersion: expect.any(String), recipe: null },
    });
    const res = await call(space, "GET", originUrl(batch.ids[1]!));
    expect(res.json()).toMatchObject({
      row: 3,
      cells: ["16.03.2026", "-60.00", "Переказ на …4821", "…", "…", "…", "4444"],
    });
    expect(res.body).not.toContain(OTHER_IBAN);
    for (const part of SPLIT.slice(0, 3)) expect(res.body).not.toContain(part);
    // Sealed at rest: the database holds no cell in the clear.
    const { rows } = await db.owner.query<{ sealed: Buffer }>(
      `SELECT rows_sealed AS sealed FROM import_sessions.file_parses WHERE batch_id = $1`,
      [batch.batchId],
    );
    expect(rows[0]!.sealed.includes(Buffer.from("Синтетична"))).toBe(false);
  });

  it("ENG-07@engine AC7: every role reads it; a scoped member, another space and an unknown id get one and the same 404; a rolled-back operation too", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const batch = await applied(space);
    const id = batch.ids[0]!;
    for (const role of ["owner", "admin", "editor", "viewer", "advisor"])
      expect((await call(space, "GET", originUrl(id), undefined, { role })).statusCode, role).toBe(200);
    const missing = await call(space, "GET", originUrl(randomUUID()));
    expect(missing.statusCode).toBe(404);
    for (const res of [
      await call(space, "GET", originUrl(id), undefined, { role: "editor", scoped: true }),
      await call(stranger, "GET", originUrl(id)),
    ]) {
      expect(res.statusCode).toBe(404);
      expect({ ...res.json(), requestId: undefined }).toEqual({ ...missing.json(), requestId: undefined });
      expect(leakText(res.body)).not.toContain("Синтетична");
    }
    await db.owner.query(`UPDATE transactions.transactions SET rolled_back_at = now() WHERE id = $1`, [id]);
    expect((await call(space, "GET", originUrl(id))).statusCode).toBe(404);
  });

  it("ENG-07@engine FR 6: where there is no source the answer says so — entered by hand, not recorded, original gone, row not found — and carries no empty cells", async () => {
    const space = await newSpace();
    const gone = (reason: string) => ({ status: "unavailable", reason, cells: null, width: null });
    const batch = await applied(space);
    const [a, b] = batch.ids as [string, string];
    const byHand = randomUUID();
    await db.owner.query(`UPDATE transactions.transactions SET import_row = 999 WHERE id = $1`, [a]);
    expect(await origin(space, a)).toMatchObject({ ...gone("row-not-found"), row: 999 });
    await db.owner.query(
      `UPDATE transactions.transactions SET import_file_id = NULL, import_row = NULL WHERE id = $1`,
      [a],
    );
    expect(await origin(space, a)).toMatchObject({ ...gone("not-recorded"), row: null, rules: null });
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency,
                                              occurred_on, status, source)
       SELECT household_id, $2, account_id, subaccount_id, amount, currency, occurred_on, status, 'manual'
         FROM transactions.transactions WHERE id = $1`,
      [a, byHand],
    );
    expect(await origin(space, byHand)).toMatchObject({ ...gone("manual"), batchId: null, rules: null });
    const { rows } = await db.owner.query<{ file_id: string }>(
      `SELECT file_id FROM import_sessions.batch_files WHERE id = $1`,
      [batch.fileId],
    );
    await files.remove(space.householdId, rows[0]!.file_id, space.accountId);
    expect(await origin(space, b)).toMatchObject({
      ...gone("original-gone"),
      row: 3,
      rules: { engineVersion: PARSE_ENGINE_VERSION },
    });
  });

  it("ENG-07@engine AC7: a corrected error file shows the cells of the row as the import read it", async () => {
    const space = await newSpace();
    const csv = errorFileCsv(
      [
        {
          row: 5,
          reason: "date-unreadable",
          date: "17.03.2026",
          amount: "-7.00",
          currency: "EUR",
          description: "Виправлений синтетичний рядок",
          balance: null,
          account: null,
          category: null,
          note: null,
          tags: null,
        },
      ],
      { locale: "uk", batchId: randomUUID() },
    );
    const batch = await applied(space, csv);
    expect(await origin(space, batch.ids[0]!)).toMatchObject({
      status: "available",
      row: 2,
      cells: ["17.03.2026", "-7.00", "EUR", "Виправлений синтетичний рядок", ""],
    });
  });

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
    expect((await origin(space, batch.ids[0]!)).rules.engineVersion).toBe(OLD_VERSION);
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
