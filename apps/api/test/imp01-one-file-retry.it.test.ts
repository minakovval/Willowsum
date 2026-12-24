import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesReader,
  createImportRecipesServices,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { PARSE_FILES_PER_HOUR } from "../src/modules/import-sessions/domain/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * One file read again or added (IMP-01@main-flows FR 11, AC6; `POST …/parse` with named files and `POST …/files`) on a real
 * PostgreSQL through the real API and the real worker queue, set up as imp01-parse-step.it.test.ts is. Every file, name
 * and number is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
// Synthetic IBANs, built so no real-looking literal sits in the source.

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
const flags = fakeFlags();
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => {
    const found = accountsOf.get(`${householdId}/${accountId}`);
    return found ?? null;
  },
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  /** The space's EUR account (the accounts port). */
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
  method: "GET" | "POST" | "DELETE",
  url: string,
  body?: unknown,
  options: { role?: "owner" | "admin" | "editor" | "viewer"; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(options.role ? { role: options.role } : {}),
        ...(options.scoped ? { scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** A batch with the files uploaded; returns its id and the batch files' ids in order. */
async function batchWith(
  space: Space,
  parts: readonly { name: string; bytes: Buffer; type?: string }[],
): Promise<{ batchId: string; fileIds: string[] }> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const res = await upload(space, batchId, parts);
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileIds: (res.json().files as { id: string }[]).map((f) => f.id) };
}

/** «Додати ще файли»: the files sent to an existing batch. */
function upload(
  space: Space,
  batchId: string,
  parts: readonly { name: string; bytes: Buffer; type?: string }[],
) {
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((p) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: ${p.type ?? "text/csv"}\r\n\r\n`,
        ),
        p.bytes,
        Buffer.from("\r\n"),
      ]),
    ),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  return app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
}

async function added(space: Space, batchId: string, bytes: Buffer, name = "dodanyi.csv"): Promise<string> {
  const res = await upload(space, batchId, [{ name, bytes }]);
  expect(res.statusCode, res.body).toBe(201);
  return (res.json().files as { id: string }[])[0]!.id;
}

const parse = (space: Space, batchId: string, body: unknown = {}) =>
  call(space, "POST", `/v1/import/batches/${batchId}/parse`, body);

/** Runs the space's queue until nothing is due: the parse jobs, then the audit hand-offs they queued. */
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
    for (let i = 0; i < 60; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

async function count(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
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
    now: () => new Date(clock.now()),
  });
  app = buildServer({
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
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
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
        importRecipes: createImportRecipesServices({ keys, audit, clock, newId: randomUUID }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const EMPTY = text(["Дата;Сума;Опис"]);

/** A good statement; `n` makes each file's bytes its own. */
const good = (n: number) =>
  text([
    "Вхідний залишок:;1000.00 EUR",
    "Дата;Сума;Опис",
    `15.03.2026;${500 + n}.00;Зарплата ТОВ «Вигадка»`,
    "20.03.2026;-60.00;Кава",
    `Кінцевий залишок:;${1440 + n}.00 EUR`,
  ]);

const goodFiles = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `vypyska-${i + 1}.csv`, bytes: good(i) }));

const remove = (space: Space, batchId: string, fileId: string, options: Parameters<typeof call>[4] = {}) =>
  call(space, "DELETE", `/v1/import/batches/${batchId}/files/${fileId}`, undefined, options);

const readiness = (space: Space, batchId: string) =>
  call(space, "GET", `/v1/import/batches/${batchId}/readiness`);

/** A parsed batch: the files for the space's account, `alone` of them (by position) with no account. */
async function parsedBatch(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const batch = await batchWith(space, parts);
  const started = await parse(space, batch.batchId, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

const rowsOfFile = (fileId: string) => count("import_sessions.batch_files WHERE id = $1", fileId);

const stateOf = async (batchId: string): Promise<string> =>
  (
    await db.owner.query<{ state: string }>(`SELECT state FROM import_sessions.batches WHERE id = $1`, [
      batchId,
    ])
  ).rows[0]!.state;

/** The parse, checks and decisions of the batch's files, as stored. */
async function keptOf(batchId: string, fileIds: readonly string[]) {
  const of = async (table: string, order: string) =>
    (
      await db.owner.query(
        `SELECT * FROM import_sessions.${table} WHERE batch_id = $1 AND batch_file_id = ANY($2) ORDER BY ${order}`,
        [batchId, fileIds],
      )
    ).rows;
  return {
    parses: await of("file_parses", "batch_file_id"),
    checks: await of("file_checks", "batch_file_id"),
    decisions: await of("decisions", "slot"),
  };
}

const batchWide = (batchId: string) =>
  count("import_sessions.decisions WHERE batch_id = $1 AND batch_file_id IS NULL", batchId);

async function decideWhole(space: Space, batchId: string): Promise<void> {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, {
    decisions: [{ kind: "group", fileId: null, group: "review", action: "accept" }],
  });
  expect(res.statusCode, res.body).toBe(200);
}

const retry = (space: Space, batchId: string, fileId: string, more: Record<string, unknown> = {}) =>
  parse(space, batchId, { files: [{ fileId, ...more }] });

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

const parsesOf = async (batchId: string) =>
  new Map(
    (
      await db.owner.query<{
        batch_file_id: string;
        parse_id: string;
        account_id: string | null;
        recipe_id: string | null;
        state: string;
      }>(
        `SELECT batch_file_id, parse_id, account_id, recipe_id, state FROM import_sessions.file_parses
          WHERE batch_id = $1`,
        [batchId],
      )
    ).rows.map((r) => [r.batch_file_id, r]),
  );

const parseJobs = (space: Space) =>
  count(
    "import_sessions.jobs WHERE household_id = $1 AND name = 'import-sessions.parse-file'",
    space.householdId,
  );

/** Each file gets its own decision, and the batch a batch-wide one. */
async function decided(space: Space, batchId: string, fileIds: readonly string[]): Promise<void> {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, {
    decisions: fileIds.map((fileId) => ({ kind: "file-categories", fileId, mode: "none" })),
  });
  expect(res.statusCode, res.body).toBe(200);
  await decideWhole(space, batchId);
}

/** How many files each «Розібрати» of the batch queued, as its audit entry says; and the entries as text. */
async function auditOfParses(space: Space, batchId: string) {
  const { rows } = await db.owner.query<{ changes: { field: string; after: string | null }[] }>(
    `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_id = $2 ORDER BY occurred_at`,
    [space.householdId, batchId],
  );
  return {
    queued: rows.flatMap((r) => r.changes.filter((c) => c.field === "files.parse").map((c) => c.after)),
    text: JSON.stringify(rows),
  };
}

describe("IMP-01@main-flows FR 11, AC6: one file is read again, the others stay", () => {
  it("IMP-01@main-flows AC6: of four files one is read again — the others keep parseId, account, recipe, checks and decisions; the one keeps its account and recipe; the audit has counts only", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(4));
    const [target, ...others] = batch.fileIds as [string, ...string[]];
    const recipeId = randomUUID();
    await db.owner.query(`UPDATE import_sessions.file_parses SET recipe_id = $2 WHERE batch_file_id = $1`, [
      target,
      recipeId,
    ]);
    await decided(space, batch.batchId, batch.fileIds);
    const before = await keptOf(batch.batchId, others);
    expect(before.parses).toHaveLength(3);
    expect(before.checks).toHaveLength(3);
    expect(before.decisions).toHaveLength(3);
    const old = (await parsesOf(batch.batchId)).get(target)!;
    const jobs = await parseJobs(space);

    const res = await retry(space, batch.batchId, target);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ state: "processing" });
    expect(await parseJobs(space)).toBe(jobs + 1);
    expect(await keptOf(batch.batchId, others)).toEqual(before);
    // The batch-wide decision was taken over the read file's rows too.
    expect(await batchWide(batch.batchId)).toBe(0);
    const queued = (await parsesOf(batch.batchId)).get(target)!;
    expect(queued).toMatchObject({ state: "pending", account_id: space.eur, recipe_id: recipeId });
    expect(queued.parse_id).not.toBe(old.parse_id);
    // The earlier read's checks go with the request: nothing old is shown for a file being read.
    expect((await keptOf(batch.batchId, [target])).checks).toEqual([]);

    await work(space.householdId);
    expect(await stateOf(batch.batchId)).toBe("parsed");
    expect(await keptOf(batch.batchId, others)).toEqual(before);
    expect((await parsesOf(batch.batchId)).get(target)).toMatchObject({
      state: "parsed",
      account_id: space.eur,
    });
    expect((await readiness(space, batch.batchId)).json()).toMatchObject({ ready: true });
    const entries = await auditOfParses(space, batch.batchId);
    expect(entries.queued.sort()).toEqual(["1", "4"]);
    expect(entries.text).not.toContain("vypyska");
  });

  it("IMP-01@main-flows FR 11: an account or recipe given as null is cleared; a given account replaces the previous one", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(2));
    const [target] = batch.fileIds as [string, string];
    await db.owner.query(`UPDATE import_sessions.file_parses SET recipe_id = $2 WHERE batch_file_id = $1`, [
      target,
      randomUUID(),
    ]);
    const res = await retry(space, batch.batchId, target, { accountId: null, recipeId: null });
    expect(res.statusCode, res.body).toBe(200);
    expect((await parsesOf(batch.batchId)).get(target)).toMatchObject({ account_id: null, recipe_id: null });
  });

  it("IMP-01@main-flows FR 11: a file read again and refused keeps no checks or decisions of the earlier read", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(2));
    const [target, other] = batch.fileIds as [string, string];
    await decided(space, batch.batchId, batch.fileIds);
    const before = await keptOf(batch.batchId, [other]);
    await db.owner.query(`UPDATE import_sessions.batch_files SET format = 'xls' WHERE id = $1`, [target]);
    expect((await retry(space, batch.batchId, target)).statusCode).toBe(200);
    await work(space.householdId);
    expect((await parsesOf(batch.batchId)).get(target)).toMatchObject({ state: "failed" });
    const gone = await keptOf(batch.batchId, [target]);
    expect(gone.checks).toEqual([]);
    expect(gone.decisions).toEqual([]);
    expect(await keptOf(batch.batchId, [other])).toEqual(before);
    expect(await stateOf(batch.batchId)).toBe("needs-review");
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
  });

  it("IMP-01@main-flows FR 11: two retries of one file at once queue one read; another choice while it runs is refused (409)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(3));
    const [target] = batch.fileIds as [string];
    const jobs = await parseJobs(space);
    const both = await Promise.all([
      retry(space, batch.batchId, target),
      retry(space, batch.batchId, target),
    ]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await parseJobs(space)).toBe(jobs + 1);
    const queued = (await parsesOf(batch.batchId)).get(target)!;
    const other = await retry(space, batch.batchId, target, { accountId: null });
    expect(other.statusCode, other.body).toBe(409);
    expect(other.json()).toMatchObject({ code: "BATCH_STATE_CONFLICT" });
    expect((await parsesOf(batch.batchId)).get(target)).toEqual(queued);
    await work(space.householdId);
    expect(await stateOf(batch.batchId)).toBe("parsed");
    // The first parse of the batch and the one queued retry.
    expect((await auditOfParses(space, batch.batchId)).queued).toHaveLength(2);
  });

  it("IMP-01@main-flows FR 11: a retry racing the apply — the apply takes the batch as it was, or is refused; never a half-read file", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(2));
    const [target] = batch.fileIds as [string];
    const [applied, retried] = await Promise.all([
      apply(space, batch.batchId),
      retry(space, batch.batchId, target),
    ]);
    const state = await stateOf(batch.batchId);
    if (applied.statusCode === 200) {
      expect(retried.statusCode, retried.body).toBe(409);
      expect(state).toBe("applied");
    } else {
      expect(applied.statusCode, applied.body).toBe(409);
      expect(retried.statusCode, retried.body).toBe(200);
      expect(state).toBe("processing");
    }
  });

  it("IMP-01@main-flows FR 11: a retry of a cancelled batch is refused; a cancel after a retry leaves nothing to write", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(2));
    const [target] = batch.fileIds as [string];
    expect((await retry(space, batch.batchId, target)).statusCode).toBe(200);
    const cancelled = await call(space, "POST", `/v1/import/batches/${batch.batchId}/cancel`);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    await work(space.householdId);
    expect(await stateOf(batch.batchId)).toBe("cancelled");
    expect((await retry(space, batch.batchId, target)).statusCode).toBe(409);
    expect((await upload(space, batch.batchId, goodFiles(1))).statusCode).toBe(409);
  });

  it("IMP-01@main-flows FR 11: an applied and a rolled-back batch take neither a file nor a retry (409)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(1));
    for (const state of ["applied", "rolled-back"]) {
      await db.owner.query(`UPDATE import_sessions.batches SET state = $2 WHERE id = $1`, [
        batch.batchId,
        state,
      ]);
      expect((await upload(space, batch.batchId, goodFiles(1))).statusCode).toBe(409);
      expect((await retry(space, batch.batchId, batch.fileIds[0]!)).statusCode).toBe(409);
    }
  });

  it("IMP-01@main-flows FR 11: a retry racing «Прибрати файл» — the removal waits for the read or the file is gone", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(2));
    const [target] = batch.fileIds as [string];
    const [removed, retried] = await Promise.all([
      remove(space, batch.batchId, target),
      retry(space, batch.batchId, target),
    ]);
    if (removed.statusCode === 200) {
      expect(retried.statusCode, retried.body).toBe(422);
      expect(await rowsOfFile(target)).toBe(0);
    } else {
      expect(removed.statusCode, removed.body).toBe(409);
      expect(retried.statusCode, retried.body).toBe(200);
      expect(await rowsOfFile(target)).toBe(1);
    }
  });

  it("IMP-01@main-flows FR 11: another space's batch or file is «не знайдено»; a viewer gets 403, a scoped member nothing; editor and admin read again", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const batch = await parsedBatch(space, goodFiles(3));
    const [a, b, c] = batch.fileIds as [string, string, string];
    expect((await retry(stranger, batch.batchId, a)).statusCode).toBe(404);
    expect((await upload(stranger, batch.batchId, goodFiles(1))).statusCode).toBe(404);
    const as = (role: "editor" | "admin" | "viewer", fileId: string, scoped = false) =>
      call(
        space,
        "POST",
        `/v1/import/batches/${batch.batchId}/parse`,
        { files: [{ fileId }] },
        { role, scoped },
      );
    expect((await as("viewer", a)).statusCode).toBe(403);
    expect([403, 404]).toContain((await as("editor", a, true)).statusCode);
    expect([403, 404]).toContain((await as("admin", a, true)).statusCode);
    expect((await as("editor", b)).statusCode).toBe(200);
    expect((await as("admin", c)).statusCode).toBe(200);
  });

  it("IMP-01@main-flows FR 11: a file of another batch or another space is refused (422) and stays as it was", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const batch = await parsedBatch(space, goodFiles(1));
    const other = await parsedBatch(space, goodFiles(1));
    const foreign = await parsedBatch(stranger, goodFiles(1));
    const parses = async () =>
      (
        await db.owner.query(
          `SELECT batch_file_id, parse_id, state FROM import_sessions.file_parses
            WHERE batch_id = ANY($1::uuid[]) ORDER BY batch_file_id`,
          [[batch.batchId, other.batchId, foreign.batchId]],
        )
      ).rows;
    const before = await parses();
    expect(before).toHaveLength(3);
    for (const fileId of [other.fileIds[0]!, foreign.fileIds[0]!])
      expect((await retry(space, batch.batchId, fileId)).statusCode).toBe(422);
    expect(await parses()).toEqual(before);
  });
});

describe("IMP-01@main-flows FR 11, AC6: files added after a parse and during one", () => {
  it("IMP-01@main-flows AC6: a file added to a parsed batch is not applied silently; read by name, the others stay as they were", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(3));
    await decided(space, batch.batchId, batch.fileIds);
    const before = await keptOf(batch.batchId, batch.fileIds);
    const extra = await added(space, batch.batchId, good(7));
    expect((await readiness(space, batch.batchId)).statusCode).toBe(409);
    expect((await apply(space, batch.batchId)).statusCode).toBe(409);
    expect(await keptOf(batch.batchId, batch.fileIds)).toEqual(before);

    expect((await retry(space, batch.batchId, extra, { accountId: space.eur })).statusCode).toBe(200);
    await work(space.householdId);

    expect(await stateOf(batch.batchId)).toBe("parsed");
    expect(await keptOf(batch.batchId, batch.fileIds)).toEqual(before);
    // The batch-wide decision did not see the new file's rows.
    expect(await batchWide(batch.batchId)).toBe(0);
    expect((await readiness(space, batch.batchId)).json()).toMatchObject({ ready: true });
  });

  it("IMP-01@main-flows FR 11: a file added while the batch is «в обробці» is read with it; the running reads are kept", async () => {
    const space = await newSpace();
    const batch = await batchWith(space, goodFiles(2));
    expect((await parse(space, batch.batchId)).statusCode).toBe(200);
    const running = await parsesOf(batch.batchId);
    const extra = await added(space, batch.batchId, good(7));
    const res = await retry(space, batch.batchId, extra);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ state: "processing" });
    for (const fileId of batch.fileIds)
      expect((await parsesOf(batch.batchId)).get(fileId)).toEqual(running.get(fileId));
    await work(space.householdId);
    expect([...(await parsesOf(batch.batchId)).values()].map((p) => p.state)).toEqual([
      "parsed",
      "parsed",
      "parsed",
    ]);
    expect(await stateOf(batch.batchId)).toBe("needs-review");
  });

  it("IMP-01@main-flows FR 11: a file added during a parse with no parse asked — the batch ends «потребує перегляду» and is not applied", async () => {
    const space = await newSpace();
    const batch = await batchWith(space, goodFiles(1));
    expect(
      (await parse(space, batch.batchId, { files: [{ fileId: batch.fileIds[0], accountId: space.eur }] }))
        .statusCode,
    ).toBe(200);
    const extra = await added(space, batch.batchId, good(7));
    await work(space.householdId);
    expect(await stateOf(batch.batchId)).toBe("needs-review");
    expect((await apply(space, batch.batchId)).statusCode).toBe(409);
    expect((await retry(space, batch.batchId, extra, { accountId: space.eur })).statusCode).toBe(200);
    await work(space.householdId);
    expect(await stateOf(batch.batchId)).toBe("parsed");
  });

  it("IMP-01@main-flows FR 11: a failed batch takes a good file and goes on", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "lyshe-zahalovok.csv", bytes: EMPTY }]);
    expect(await stateOf(batch.batchId)).toBe("failed");
    const extra = await added(space, batch.batchId, good(1));
    expect(await stateOf(batch.batchId)).toBe("failed");
    expect((await retry(space, batch.batchId, extra, { accountId: space.eur })).statusCode).toBe(200);
    await work(space.householdId);
    expect(await stateOf(batch.batchId)).toBe("needs-review");
  });

  it("IMP-01@main-flows FR 11: a refused upload into a parsed batch leaves it «розібрано», never «не вдалося розібрати»", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(1));
    const res = await upload(space, batch.batchId, [
      { name: "foto.csv", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]) },
    ]);
    expect(res.statusCode, res.body).toBe(422);
    expect(await stateOf(batch.batchId)).toBe("parsed");
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
  });

  it("IMP-01@main-flows AC6: a file with only a header does not stop the others from being applied", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [...goodFiles(2), { name: "lyshe-zahalovok.csv", bytes: EMPTY }]);
    expect((await parsesOf(batch.batchId)).get(batch.fileIds[2]!)).toMatchObject({ state: "failed" });
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(await stateOf(batch.batchId)).toBe("applied");
  });

  it("IMP-01@main-flows FR 11: the hourly ceiling counts only the files queued", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(3));
    const [target] = batch.fileIds as [string];
    await db.owner.query(
      `INSERT INTO import_sessions.jobs (household_id, id, name, payload, dedupe_key)
       SELECT household_id, gen_random_uuid(), name, payload, gen_random_uuid()::text FROM import_sessions.jobs
         , generate_series(1, $2::int) WHERE household_id = $1 AND name = 'import-sessions.parse-file' LIMIT $2`,
      [space.householdId, PARSE_FILES_PER_HOUR - 4],
    );
    expect(await parseJobs(space)).toBe(PARSE_FILES_PER_HOUR - 1);
    expect((await retry(space, batch.batchId, target)).statusCode).toBe(200);
    expect((await retry(space, batch.batchId, batch.fileIds[1]!)).statusCode).toBe(429);
    // The same one again queues nothing, so the ceiling does not refuse it.
    expect((await retry(space, batch.batchId, target)).statusCode).toBe(200);
  });
});
