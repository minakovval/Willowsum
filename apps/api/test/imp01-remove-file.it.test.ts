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
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * «Прибрати файл» (IMP-01@main-flows FR 10, AC5; `DELETE /v1/import/batches/{batchId}/files/{fileId}`) on a real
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

const stored = (space: Space) =>
  count("file_storage.files WHERE household_id = $1 AND kind = 'statement'", space.householdId);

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

describe("IMP-01@main-flows FR 10, AC5: one file is removed before the apply", () => {
  it("IMP-01@main-flows AC5: 19 good files and one with only a header — the empty one is removed; 19 keep parse, account, checks and decisions, the batch is ready, the original is gone, the audit has no name", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [...goodFiles(19), { name: "lyshe-zahalovok.csv", bytes: EMPTY }]);
    const empty = batch.fileIds[19]!;
    const others = batch.fileIds.slice(0, 19);
    expect(await stateOf(batch.batchId)).toBe("needs-review");
    const res0 = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: others.map((fileId) => ({ kind: "file-categories", fileId, mode: "none" })),
    });
    expect(res0.statusCode, res0.body).toBe(200);
    await decideWhole(space, batch.batchId);
    const before = await keptOf(batch.batchId, others);
    expect(before.parses).toHaveLength(19);
    expect(before.checks).toHaveLength(19);
    expect(before.decisions).toHaveLength(19);
    expect(await stored(space)).toBe(20);

    const res = await remove(space, batch.batchId, empty);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ state: "parsed", files: { accepted: 19, rejected: 0 } });
    expect(await rowsOfFile(empty)).toBe(0);
    expect(await keptOf(batch.batchId, others)).toEqual(before);
    // The removed file was never read: nothing of the others' decisions goes, the batch-wide one included.
    expect(await batchWide(batch.batchId)).toBe(1);
    expect((await readiness(space, batch.batchId)).json()).toMatchObject({ ready: true, refusals: [] });
    expect(await stored(space)).toBe(19);
    await work(space.householdId);
    const { rows } = await db.owner.query<{ changes: unknown }>(
      `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_id = $2
         AND changes::text LIKE '%files.removed%'`,
      [space.householdId, batch.batchId],
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]!.changes)).toContain("needs-review");
    expect(JSON.stringify(rows[0]!.changes)).not.toContain("zahalovok");
  });

  it("IMP-01@main-flows FR 10: removing a file that was read drops the whole batch's decisions; the other files keep their own", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(3));
    await decideWhole(space, batch.batchId);
    const others = batch.fileIds.slice(1);
    const before = await keptOf(batch.batchId, others);
    const res = await remove(space, batch.batchId, batch.fileIds[0]!);
    expect(res.statusCode, res.body).toBe(200);
    expect(await batchWide(batch.batchId)).toBe(0);
    expect(await keptOf(batch.batchId, others)).toEqual(before);
    expect(await stored(space)).toBe(2);
  });

  it("IMP-01@main-flows FR 10: a refused row (no original) is removed; the other file and the batch stay", async () => {
    const space = await newSpace();
    const batch = await batchWith(space, [
      { name: "berezen.csv", bytes: good(0) },
      { name: "foto.csv", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]) },
    ]);
    expect(
      await count("import_sessions.batch_files WHERE batch_id = $1 AND file_id IS NULL", batch.batchId),
    ).toBe(1);
    const res = await remove(space, batch.batchId, batch.fileIds[1]!);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ state: "uploaded", files: { accepted: 1, rejected: 0 } });
    expect(await stored(space)).toBe(1);
  });

  it("IMP-01@main-flows AC5: the last file closes the draft («скасовано») and its original goes", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(1));
    const res = await remove(space, batch.batchId, batch.fileIds[0]!);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ state: "cancelled", files: { accepted: 0, rejected: 0 } });
    expect(await stored(space)).toBe(0);
    expect((await call(space, "GET", "/v1/import/draft")).json()).toMatchObject({ draft: null });
  });

  it("IMP-01@main-flows FR 10: of two refused rows of an all-refused batch one is removed and the other stays removable; the last closes the draft", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(1));
    // A batch of refused rows only: the accepted file is made a refused row, as an upload of only refused files leaves.
    await db.owner.query(
      `UPDATE import_sessions.batch_files SET file_id = NULL, format = NULL, size_bytes = NULL, content_sha256 = NULL,
         rejection_code = 'UNSUPPORTED_FORMAT' WHERE batch_id = $1`,
      [batch.batchId],
    );
    await db.owner.query(`DELETE FROM import_sessions.file_parses WHERE batch_id = $1`, [batch.batchId]);
    await db.owner.query(`DELETE FROM import_sessions.file_checks WHERE batch_id = $1`, [batch.batchId]);
    await db.owner.query(
      `INSERT INTO import_sessions.batch_files (household_id, id, batch_id, position, file_name, rejection_code, created_at)
       VALUES ($1, $2, $3, 2, 'druhyi.csv', 'UNSUPPORTED_FORMAT', now())`,
      [space.householdId, randomUUID(), batch.batchId],
    );
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'failed' WHERE id = $1`, [
      batch.batchId,
    ]);
    const first = await remove(space, batch.batchId, batch.fileIds[0]!);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ state: "failed", files: { rejected: 1 } });
    const { rows } = await db.owner.query<{ id: string }>(
      `SELECT id FROM import_sessions.batch_files WHERE batch_id = $1`,
      [batch.batchId],
    );
    const last = await remove(space, batch.batchId, rows[0]!.id);
    expect(last.json()).toMatchObject({ state: "cancelled" });
  });

  it("IMP-01@main-flows FR 10: a batch «в обробці» refuses (409); nothing changes", async () => {
    const space = await newSpace();
    const batch = await batchWith(space, goodFiles(2));
    expect((await parse(space, batch.batchId)).statusCode).toBe(200);
    const res = await remove(space, batch.batchId, batch.fileIds[0]!);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: "BATCH_STATE_CONFLICT" });
    expect(await rowsOfFile(batch.fileIds[0]!)).toBe(1);
    expect(await stored(space)).toBe(2);
  });

  it("IMP-01@main-flows FR 10: an applied batch and a cancelled one refuse (409); nothing changes", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(2));
    for (const state of ["applied", "cancelled"]) {
      await db.owner.query(`UPDATE import_sessions.batches SET state = $2 WHERE id = $1`, [
        batch.batchId,
        state,
      ]);
      const res = await remove(space, batch.batchId, batch.fileIds[0]!);
      expect(res.statusCode, res.body).toBe(409);
    }
    expect(await rowsOfFile(batch.fileIds[0]!)).toBe(1);
    expect(await stored(space)).toBe(2);
  });

  it("IMP-01@main-flows FR 10: another space, an unknown batch or file and a file of another batch are «не знайдено»", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await parsedBatch(space, goodFiles(1));
    const theirs = await parsedBatch(other, goodFiles(1));
    for (const [who, batchId, fileId] of [
      [other, batch.batchId, batch.fileIds[0]!],
      [space, randomUUID(), batch.fileIds[0]!],
      [space, batch.batchId, randomUUID()],
      [space, batch.batchId, theirs.fileIds[0]!],
    ] as const) {
      const res = await remove(who, batchId, fileId);
      expect(res.statusCode, res.body).toBe(404);
    }
    expect(await rowsOfFile(batch.fileIds[0]!)).toBe(1);
    expect(await rowsOfFile(theirs.fileIds[0]!)).toBe(1);
  });

  it("IMP-01@main-flows FR 10: a viewer gets 403, a scoped member of any role 404 or 403 and nothing changes; owner, admin and editor remove", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(4));
    const [first, ...rest] = batch.fileIds as [string, ...string[]];
    expect((await remove(space, batch.batchId, first, { role: "viewer" })).statusCode).toBe(403);
    expect((await remove(space, batch.batchId, first, { role: "viewer", scoped: true })).statusCode).toBe(
      403,
    );
    // A scoped member is refused exactly as «Розібрати» refuses one: the same access and owner check.
    for (const role of ["editor", "admin"] as const) {
      const scoped = { role, scoped: true };
      const res = await remove(space, batch.batchId, first, scoped);
      expect([403, 404]).toContain(res.statusCode);
      const asParse = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {}, scoped);
      expect(res.statusCode).toBe(asParse.statusCode);
    }
    expect(await rowsOfFile(first)).toBe(1);
    for (const [i, role] of (["owner", "admin", "editor"] as const).entries()) {
      const res = await remove(space, batch.batchId, rest[i]!, { role });
      expect(res.statusCode, res.body).toBe(200);
    }
  });

  it("IMP-01@main-flows FR 10: two removals of one file at once — one wins, the other is «не знайдено»; one original and one audit entry", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(3));
    const target = batch.fileIds[0]!;
    const both = await Promise.all([
      remove(space, batch.batchId, target),
      remove(space, batch.batchId, target),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect(await stored(space)).toBe(2);
    await work(space.householdId);
    expect(
      await count(
        "audit.entries WHERE household_id = $1 AND entity_id = $2 AND changes::text LIKE '%files.removed%'",
        space.householdId,
        batch.batchId,
      ),
    ).toBe(1);
  });

  it("IMP-01@main-flows FR 10: the last two files removed at once — both go, the batch is «скасовано», no original is left", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, goodFiles(2));
    const both = await Promise.all(batch.fileIds.map((id) => remove(space, batch.batchId, id)));
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await stateOf(batch.batchId)).toBe("cancelled");
    expect(await stored(space)).toBe(0);
  });

  it("IMP-01@main-flows FR 10: a removal racing «Розібрати» — one wins, the other is refused, nothing half-done", async () => {
    const space = await newSpace();
    const batch = await batchWith(space, goodFiles(2));
    const target = batch.fileIds[0]!;
    const [removed, started] = await Promise.all([
      remove(space, batch.batchId, target),
      parse(space, batch.batchId, {
        files: batch.fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
      }),
    ]);
    if (removed.statusCode === 200) {
      expect(started.statusCode, started.body).toBeGreaterThanOrEqual(400);
      expect(await rowsOfFile(target)).toBe(0);
      expect(await stored(space)).toBe(1);
    } else {
      expect(removed.statusCode, removed.body).toBe(409);
      expect(started.statusCode, started.body).toBe(200);
      expect(await rowsOfFile(target)).toBe(1);
      expect(await stored(space)).toBe(2);
    }
  });
});
