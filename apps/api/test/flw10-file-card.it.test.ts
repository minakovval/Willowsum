import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { encodeSingleByte } from "../src/modules/file-parsers/domain/bytes.test-helper.ts";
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
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FLW-10@main-flows AC1, IMP-08@main-flows AC27 and FR 4 (main-flows PR 7, server): `GET …/parse` gives each parsed
 * file's card — kind, encoding, delimiter, period, rows parsed of the table's rows, the sheets the card explains and the
 * one question about a column of categories with its default and the person's answer. Real API, real worker queue,
 * isolated parse worker, real PostgreSQL. Every file, label and amount is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-28T10:00:00Z");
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

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

const headers = (space: Space, scoped = false) => ({
  origin: WEB,
  ...principalHeader({
    userId: space.accountId,
    householdId: space.householdId,
    ...(scoped ? { role: "editor", scoped: true } : {}),
  }),
});

function call(
  space: Space,
  method: "GET" | "POST",
  url: string,
  body?: unknown,
  scoped = false,
  server: ReturnType<typeof buildServer> = app,
) {
  return server.inject({
    method,
    url,
    headers: {
      ...headers(space, scoped),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const csv = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** A bank's statement: nothing of the user's analysis. */
const STATEMENT = csv([
  "Дата;Сума;Опис операції;Залишок",
  "05.03.2026;-30,00;АТБ 0021 KYIV;9 970,00",
  "06.03.2026;-75,00;Аптека «Синтетична»;9 895,00",
]);

/** A statements' batch with these files uploaded; its id and its files' ids in order. */
async function batchWith(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[],
): Promise<{ batchId: string; fileIds: string[] }> {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: { ...headers(space), "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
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
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileIds: (res.json().files as { id: string }[]).map((f) => f.id) };
}

/** Runs the space's queue until nothing is due: the parse jobs, then the audit hand-offs they queued. */
async function work(householdId: string): Promise<void> {
  const parser = isolatedStatementParser();
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts,
          parser,
          history: parser,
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

/** A statements' batch uploaded and parsed. */
async function parsedBatch(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[],
  body: unknown = {},
) {
  const b = await batchWith(space, parts);
  const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/parse`, body);
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  return b;
}
function server(flags = fakeFlags()) {
  return buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags,
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          history: { keys, accounts },
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
}

beforeAll(async () => {
  db = await setupRealModules(6);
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
  app = server();
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

interface CardView {
  kind: string;
  encoding: string | null;
  delimiter: string | null;
  period: { from: string; to: string } | null;
  rows: { parsed: number; inTable: number };
  sheets: { sheet: string; reason: string }[];
  categoryQuestion: { default: string; choice: string } | null;
}
const cardsOf = async (space: Space, batchId: string) => {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/parse`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { files: { card?: CardView; checks: Record<string, unknown> }[] }).files;
};

/** A bank statement in Windows-1251 with a column of the user's categories. */
const BANK_STATEMENT = encodeSingleByte(
  [
    "Bank;Revolut Bank UAB",
    "",
    "Дата;Опис операції;Сума;Категорія",
    "05.03.2026;Магазин Тест;-30,50;Їжа",
    "06.03.2026;Аптека Тест;-75,00;Здоров'я",
    "09.03.2026;Кафе Тест;-12,25;Їжа",
  ].join("\r\n") + "\r\n",
  "windows-1251",
);

describe("FLW-10@main-flows AC1: the card of a parsed file", () => {
  it("FLW-10@main-flows AC1: the card of a Windows-1251 statement names the kind, encoding, delimiter, period and share of parsed rows", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, [
      { name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) },
    ]);
    const [file] = await cardsOf(space, batchId);
    expect(file!.card).toMatchObject({
      kind: "statement",
      encoding: "windows-1251",
      delimiter: ";",
      period: { from: "2026-03-05", to: "2026-03-09" },
      rows: { parsed: 3, inTable: 3 },
      sheets: [],
    });
    expect(file!.checks).not.toHaveProperty("card");
  });

  it("FLW-10@main-flows AC1: a file still pending has no card", async () => {
    const space = await newSpace();
    const b = await batchWith(space, [{ name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) }]);
    const res = await call(space, "GET", `/v1/import/batches/${b.batchId}/parse`);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { files: { card?: unknown }[] }).files.every((f) => f.card === undefined)).toBe(
      true,
    );
  });
});

describe("IMP-08@main-flows FR 4: the one question of a bank statement with a column of categories", () => {
  // «The parse uses it»: the read of the file ignores the user's columns exactly when `as_statement` is stored true
  // (BUD-21 FR 2; the rows view does not show a category).
  const storedAsStatement = async (space: Space, fileId: string) =>
    (
      await db.owner.query<{ as_statement: boolean }>(
        `SELECT as_statement FROM import_sessions.file_parses WHERE household_id = $1 AND batch_file_id = $2`,
        [space.householdId, fileId],
      )
    ).rows[0]!.as_statement;
  const answer = async (space: Space, batchId: string, fileId: string, asStatement: boolean) => {
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
      files: [{ fileId, asStatement }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
  };

  it("IMP-08@main-flows FR 4: before any answer the choice is the default, the bank's categories, and the parse uses it", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsedBatch(space, [
      { name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) },
    ]);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion).toEqual({
      default: "bank",
      choice: "bank",
    });
    expect(await storedAsStatement(space, fileIds[0]!)).toBe(true);
    // A later parse without an answer keeps the default.
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {});
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion!.choice).toBe("bank");
  });

  it("IMP-08@main-flows FR 4: the answer «ваш розбір» is kept and the file's categories are carried over", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsedBatch(space, [
      { name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) },
    ]);
    await answer(space, batchId, fileIds[0]!, false);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion).toEqual({
      default: "bank",
      choice: "user",
    });
    expect(await storedAsStatement(space, fileIds[0]!)).toBe(false);
    // A later parse without an answer keeps it.
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {});
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion!.choice).toBe("user");
  });

  it("IMP-08@main-flows FR 4: the answer «категорії банку» is kept and the file's categories are not carried over", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsedBatch(space, [
      { name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) },
    ]);
    await answer(space, batchId, fileIds[0]!, false);
    await answer(space, batchId, fileIds[0]!, true);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion).toEqual({
      default: "bank",
      choice: "bank",
    });
    expect(await storedAsStatement(space, fileIds[0]!)).toBe(true);
  });

  it("IMP-08@main-flows FR 4: a file whose first parse failed, parsed again («Повторити»), still has the default", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsedBatch(space, [
      { name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) },
    ]);
    // The first parse refused (a worker timeout, or the statement read refused): nothing was answered.
    await db.owner.query(
      `UPDATE import_sessions.file_parses SET state = 'failed', refusal_code = 'PARSE_TIMEOUT', as_statement = false,
         rows_sealed = NULL, row_count = NULL WHERE household_id = $1 AND batch_file_id = $2`,
      [space.householdId, fileIds[0]],
    );
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
      files: [{ fileId: fileIds[0] }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion!.choice).toBe("bank");
    expect(await storedAsStatement(space, fileIds[0]!)).toBe(true);
  });

  it("IMP-08@main-flows FR 4: the answer «ваш розбір» given with the file's first «Розібрати» is kept, never replaced by the default", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await batchWith(space, [
      { name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) },
    ]);
    await answer(space, batchId, fileIds[0]!, false);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion!.choice).toBe("user");
    expect(await storedAsStatement(space, fileIds[0]!)).toBe(false);
  });

  it("IMP-08@main-flows FR 4: the first parse's job run again after the answer «ваш розбір» changes nothing", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsedBatch(space, [
      { name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) },
    ]);
    const { rows: first } = await db.owner.query<{ id: string; payload: { initial?: boolean } }>(
      `SELECT id::text AS id, payload FROM import_sessions.jobs
        WHERE household_id = $1 AND name = 'import-sessions.parse-file'`,
      [space.householdId],
    );
    expect(first.map((j) => j.payload.initial)).toEqual([true]);
    await answer(space, batchId, fileIds[0]!, false);
    await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'queued', attempts = 0, finished_at = NULL
        WHERE household_id = $1 AND id::text = $2`,
      [space.householdId, first[0]!.id],
    );
    await work(space.householdId);
    expect(await storedAsStatement(space, fileIds[0]!)).toBe(false);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion!.choice).toBe("user");
  });

  it("IMP-08@main-flows FR 4: a statement with no column of categories asks nothing", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, [{ name: "vypyska.csv", bytes: STATEMENT }]);
    expect((await cardsOf(space, batchId))[0]!.card!.categoryQuestion).toBeNull();
  });
});

describe("FLW-10@main-flows AC1: the card is of the space's own batch", () => {
  it("FLW-10@main-flows AC1: another space gets no batch, so no card", async () => {
    const owner = await newSpace();
    const other = await newSpace();
    const { batchId } = await parsedBatch(owner, [
      { name: "vypyska.csv", bytes: Buffer.from(BANK_STATEMENT) },
    ]);
    const res = await call(other, "GET", `/v1/import/batches/${batchId}/parse`);
    expect(res.statusCode).toBe(404);
  });
});
