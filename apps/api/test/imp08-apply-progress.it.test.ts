import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { applicationsTx } from "../src/modules/import-sessions/adapters/db/applications.ts";
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportCandidates, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { principalHeader } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * IMP-08@main-flows FR 13, IMP-08@import FR 13: while «Застосувати» writes, the batch read says how many rows are
 * handled of how many — through the real API and a real PostgreSQL. The write is held open by an advisory lock the test
 * takes, which a test-only trigger waits for on the row «Пауза». Synthetic data only.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
/** Each reading a second later while `ticking`, so every row's progress is due; else the time stands. */
let ticking = false;
let ticks = 0;
const clock = { now: () => (ticking ? now + 1000 * (ticks += 1) : now) };
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
const accountsOf = new Map<string, PostingAccount>();
const closed = new Set<string>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => {
    const found = accountsOf.get(`${householdId}/${accountId}`) ?? null;
    return found && closed.has(householdId) ? { ...found, status: "closed" as const } : found;
  },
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

/** A statement of `rows` rows of 10.00 EUR each (date, description), its balances agreeing. */
function statement(rows: readonly (readonly [string, string])[]): Buffer {
  const lines = [
    "Вхідний залишок:;1000.00 EUR",
    "Дата;Сума;Опис",
    ...rows.map(([date, description]) => `${date};10.00;${description}`),
    `Кінцевий залишок:;${1000 + 10 * rows.length}.00 EUR`,
  ];
  return Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
}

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

/** A batch of these files parsed for the space's EUR account (or for none). */
async function parsedBatch(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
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
  app = testServer(db, {
    importSessions: testParts(db, { clock, audit }).importSessions({
      files,
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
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
  });
  await app.ready();
  // The write is held at the row «Пауза» while the test holds the lock.
  await db.owner.query(`
    CREATE FUNCTION public.imp08_hold() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_advisory_xact_lock(${HOLD}); RETURN NEW; END $$;
    CREATE TRIGGER imp08_hold BEFORE INSERT ON transactions.transactions
      FOR EACH ROW WHEN (NEW.bank_description = 'Пауза') EXECUTE FUNCTION public.imp08_hold();`);
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);
const read = (space: Space, batchId: string) => call(space, "GET", `/v1/import/batches/${batchId}`);

const HOLD = 1_308_201;

/** Holds the write at the row «Пауза» while `during` runs; resolves with the apply's answer. */
async function held(space: Space, batchId: string, during: () => Promise<void>) {
  const lock = new pg.Client({ connectionString: db.url });
  await lock.connect();
  try {
    await lock.query("SELECT pg_advisory_lock($1)", [HOLD]);
    const answer = apply(space, batchId).then((r) => r);
    try {
      await during();
    } finally {
      await lock.query("SELECT pg_advisory_unlock($1)", [HOLD]);
    }
    return await answer;
  } finally {
    await lock.end();
  }
}

/** The batch read once its progress is this; each read while the write is held. */
const progressIs = (space: Space, batchId: string, expected: { done: number; rows: number }) =>
  vi.waitFor(
    async () => {
      const body = (await read(space, batchId)).json();
      expect(body).toMatchObject({ applying: true, applyProgress: expected });
    },
    { timeout: 4000, interval: 25 },
  );

const rowsWritten = async (householdId: string) =>
  Number(
    (
      await db.owner.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM transactions.transactions WHERE household_id = $1`,
        [householdId],
      )
    ).rows[0]!.n,
  );

const storedResult = async (batchId: string) =>
  (
    await db.owner.query<{ result: unknown; attempt_id: string }>(
      `SELECT result, attempt_id FROM import_sessions.batch_applications WHERE batch_id = $1`,
      [batchId],
    )
  ).rows[0];

const save = (space: Space, batchId: string, attemptId: string) =>
  db.databases
    .for("import-sessions")
    .inHousehold(space.householdId, (q) =>
      applicationsTx(q).saveProgress(batchId, attemptId, { done: 1, rows: 9 }),
    );

const JANUARY = [
  ["05.01.2026", "Перша"],
  ["06.01.2026", "Друга"],
  ["07.01.2026", "Третя"],
] as const;

describe("IMP-08@main-flows FR 13: the progress of «Застосувати» on the batch read", () => {
  it("IMP-08@main-flows FR 13: while the rows are written the read says done of rows, duplicates done once planned; afterwards null and the counts are whole", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const { batchId } = await parsedBatch(space, [
      { name: "sichen.csv", bytes: statement(JANUARY) },
      { name: "sichen-ta-pauza.csv", bytes: statement([...JANUARY, ["20.01.2026", "Пауза"]]) },
    ]);
    expect((await read(space, batchId)).json().applyProgress).toBeNull();
    ticking = true;
    const res = await held(space, batchId, async () => {
      await progressIs(space, batchId, { done: 6, rows: 7 });
      expect((await read(other, batchId)).statusCode).toBe(404);
      // A scoped member of the same space gets the answer of an unknown batch, with no progress in it.
      const scoped = await call(space, "GET", `/v1/import/batches/${batchId}`, undefined, true);
      expect(scoped.statusCode).toBe(404);
      expect(leakText(scoped.body)).not.toContain("applyProgress");
      // Another attempt's save touches nothing.
      await save(space, batchId, randomUUID());
      expect((await read(space, batchId)).json().applyProgress).toEqual({ done: 6, rows: 7 });
      expect(await rowsWritten(space.householdId)).toBe(0);
    }).finally(() => (ticking = false));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 4, duplicate: 3, files: 2 });
    expect((await read(space, batchId)).json()).toMatchObject({ applying: false, applyProgress: null });
    expect(await rowsWritten(space.householdId)).toBe(4);

    // A save that comes after the finish changes nothing.
    const finished = await storedResult(batchId);
    expect(finished!.result).not.toHaveProperty("progress");
    await save(space, batchId, finished!.attempt_id);
    expect(await storedResult(batchId)).toEqual(finished);
  });

  it("IMP-08@main-flows FR 13: a save names its own space and batch even without the database's row policy", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const attemptId = randomUUID();
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const created = await createBatchBeside(db.owner, space, () =>
        call(space, "POST", "/v1/import/batches", {}),
      );
      expect(created.statusCode, created.body).toBe(201);
      const id = created.json().id as string;
      ids.push(id);
      await db.owner.query(
        `INSERT INTO import_sessions.batch_applications
           (household_id, batch_id, result, applied_by, applied_at, in_progress, from_state, attempt_id)
         VALUES ($1, $2, '{"counts":{}}', $3, now(), true, 'parsed', $4)`,
        [space.householdId, id, space.accountId, attemptId],
      );
    }
    // The owner's connection passes the row policy, so only the statement's own conditions are left.
    const saveAs = (householdId: string, batchId: string) =>
      applicationsTx({
        householdId,
        query: (text, values) =>
          db.owner.query(
            text.replace("UPDATE batch_applications", "UPDATE import_sessions.batch_applications"),
            values as unknown[],
          ),
      }).saveProgress(batchId, attemptId, { done: 1, rows: 9 });
    const results = () => Promise.all(ids.map(async (id) => (await storedResult(id))!.result));
    await saveAs(other.householdId, ids[0]!);
    expect(await results()).toEqual([{ counts: {} }, { counts: {} }]);
    await saveAs(space.householdId, ids[0]!);
    expect(await results()).toEqual([{ counts: {}, progress: { done: 1, rows: 9 } }, { counts: {} }]);
  });

  it("IMP-08@import FR 13: a file's end is saved whatever the time, and rows are counted over all files", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, [
      { name: "sichen.csv", bytes: statement(JANUARY) },
      {
        name: "liutyi.csv",
        bytes: statement([
          ["05.02.2026", "Пауза"],
          ["06.02.2026", "Пʼята"],
          ["07.02.2026", "Шоста"],
        ]),
      },
    ]);
    const res = await held(space, batchId, () => progressIs(space, batchId, { done: 3, rows: 6 }));
    expect(res.statusCode, res.body).toBe(200);
    expect((await read(space, batchId)).json().applyProgress).toBeNull();
  });

  it("IMP-08@main-flows FR 13: a write refused after progress was shown leaves no progress and nothing written", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, [
      { name: "sichen.csv", bytes: statement(JANUARY) },
      { name: "liutyi.csv", bytes: statement([["05.02.2026", "Пауза"]]) },
    ]);
    const res = await held(space, batchId, async () => {
      await progressIs(space, batchId, { done: 3, rows: 4 });
      closed.add(space.householdId);
    });
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect((await read(space, batchId)).json()).toMatchObject({ applying: false, applyProgress: null });
    expect(await storedResult(batchId)).toBeUndefined();
    expect(await rowsWritten(space.householdId)).toBe(0);
  });

  it("IMP-08@main-flows FR 13: a save of the progress that fails does not fail the apply", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, [{ name: "sichen.csv", bytes: statement(JANUARY) }]);
    await db.owner.query(`
      CREATE SEQUENCE public.imp08_failed_saves;
      GRANT USAGE ON SEQUENCE public.imp08_failed_saves TO PUBLIC;
      CREATE FUNCTION public.imp08_fail() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN PERFORM nextval('public.imp08_failed_saves'); RAISE EXCEPTION 'synthetic'; END $$;
      CREATE TRIGGER imp08_fail BEFORE UPDATE ON import_sessions.batch_applications
        FOR EACH ROW WHEN (NEW.result ? 'progress') EXECUTE FUNCTION public.imp08_fail();`);
    try {
      const res = await apply(space, batchId);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().result.counts).toMatchObject({ import: 3 });
      expect(await rowsWritten(space.householdId)).toBe(3);
      // The trigger did fire: the saves were tried and failed (a sequence is not rolled back).
      await vi.waitFor(async () => {
        const { rows } = await db.owner.query<{ called: boolean }>(
          `SELECT is_called AS called FROM public.imp08_failed_saves`,
        );
        expect(rows[0]!.called).toBe(true);
      });
    } finally {
      await db.owner.query("DROP TRIGGER imp08_fail ON import_sessions.batch_applications");
    }
  });
});

describe("IMP-08@main-flows FR 13: «Зупинити» the running write", () => {
  const stop = (
    space: Space,
    batchId: string,
    as: { role?: string; scoped?: boolean; userId?: string } = {},
  ) =>
    app.inject({
      method: "POST",
      url: `/v1/import/batches/${batchId}/apply/stop`,
      headers: {
        origin: WEB,
        ...principalHeader({
          userId: space.accountId,
          householdId: space.householdId,
          ...(as as { role?: "owner" | "admin" | "editor" | "viewer"; scoped?: boolean; userId?: string }),
        }),
      },
    });
  const pausing = [
    { name: "sichen.csv", bytes: statement(JANUARY) },
    { name: "liutyi.csv", bytes: statement([["05.02.2026", "Пауза"]]) },
  ];
  const stops = async (space: Space, batchId: string) =>
    (
      await db.owner.query<{ changes: { field: string }[] }>(
        `SELECT changes FROM audit.entries
          WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND entity_id = $2`,
        [space.householdId, batchId],
      )
    ).rows.filter((r) => r.changes.some((c) => c.field === "apply.stop"));

  it("IMP-08@main-flows FR 13, AC75: stopped while writing — no transactions, the batch as before, applied again", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, pausing);
    const before = (await read(space, batchId)).json().state as string;
    const res = await held(space, batchId, async () => {
      await progressIs(space, batchId, { done: 3, rows: 4 });
      const first = await stop(space, batchId);
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).toEqual({ stopping: true });
      expect((await stop(space, batchId)).json()).toEqual({ stopping: true });
      // A later save of the progress keeps the mark.
      await save(space, batchId, (await storedResult(batchId))!.attempt_id);
      expect((await storedResult(batchId))!.result).toMatchObject({ stop: true });
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe("IMPORT_APPLY_STOPPED");
    expect(await rowsWritten(space.householdId)).toBe(0);
    expect(await storedResult(batchId)).toBeUndefined();
    // No step for a statement's balance either: what was kept for the finish went with the attempt.
    const { rows: kept } = await db.owner.query(
      `SELECT 1 FROM import_sessions.statement_steps WHERE household_id = $1`,
      [space.householdId],
    );
    expect(kept).toEqual([]);
    expect((await read(space, batchId)).json()).toMatchObject({
      state: before,
      applying: false,
      applyProgress: null,
    });
    expect(await stops(space, batchId)).toHaveLength(1);

    const again = await apply(space, batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect(await rowsWritten(space.householdId)).toBe(4);
    expect((await storedResult(batchId))!.result).not.toHaveProperty("stop");
  });

  it("IMP-08@main-flows FR 13: before the write and after its end a stop changes nothing", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, [{ name: "sichen.csv", bytes: statement(JANUARY) }]);
    expect((await stop(space, batchId)).json()).toEqual({ stopping: false });
    expect((await apply(space, batchId)).statusCode).toBe(200);
    const finished = await storedResult(batchId);
    const late = await stop(space, batchId);
    expect(late.statusCode, late.body).toBe(200);
    expect(late.json()).toEqual({ stopping: false });
    expect(await storedResult(batchId)).toEqual(finished);
    expect(await rowsWritten(space.householdId)).toBe(3);
    expect((await read(space, batchId)).json()).toMatchObject({ state: "applied", applying: false });
    expect(await stops(space, batchId)).toHaveLength(0);
  });

  it("IMP-08@main-flows FR 13: a stop asked of an interrupted attempt does not stop the apply that goes on with it", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, [
      { name: "sichen.csv", bytes: statement([...JANUARY, ["08.01.2026", "Збій"]]) },
    ]);
    await db.owner.query(`
      CREATE FUNCTION public.imp08_crash() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$;
      CREATE TRIGGER imp08_crash BEFORE INSERT ON transactions.transactions
        FOR EACH ROW WHEN (NEW.bank_description = 'Збій') EXECUTE FUNCTION public.imp08_crash();`);
    try {
      expect((await apply(space, batchId)).statusCode).toBe(500);
    } finally {
      await db.owner.query("DROP TRIGGER imp08_crash ON transactions.transactions");
    }
    const interrupted = await storedResult(batchId);
    expect((await stop(space, batchId)).json()).toEqual({ stopping: true });
    const res = await apply(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(await rowsWritten(space.householdId)).toBe(4);
    expect((await storedResult(batchId))!.attempt_id).toBe(interrupted!.attempt_id);
  });

  it("IMP-08@main-flows FR 13: «Застосувати» of an Editor who may not stop the import does not undo the stop", async () => {
    const space = await newSpace();
    const { batchId } = await parsedBatch(space, pausing);
    const joined: Promise<{ statusCode: number }>[] = [];
    const res = await held(space, batchId, async () => {
      await progressIs(space, batchId, { done: 3, rows: 4 });
      expect((await stop(space, batchId)).json()).toEqual({ stopping: true });
      const headers = {
        origin: WEB,
        ...principalHeader({ userId: randomUUID(), householdId: space.householdId, role: "editor" }),
      };
      const url = `/v1/import/batches/${batchId}/apply`;
      joined.push(app.inject({ method: "POST", url, headers }).then((r) => r));
      await new Promise((r) => setTimeout(r, 1500));
      expect((await storedResult(batchId))!.result).toMatchObject({ stop: true });
    });
    expect(res.statusCode, res.body).toBe(409);
    expect((await joined[0]!).statusCode).toBe(409);
    expect(await rowsWritten(space.householdId)).toBe(0);
  });

  it("IMP-08@main-flows FR 13: permissions — every role, a scoped member and another household", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const { batchId } = await parsedBatch(space, pausing);
    const res = await held(space, batchId, async () => {
      await progressIs(space, batchId, { done: 3, rows: 4 });
      const viewer = await stop(space, batchId, { role: "viewer" });
      expect(viewer.statusCode, viewer.body).toBe(403);
      for (const role of ["owner", "admin", "editor", "viewer"]) {
        const scoped = await stop(space, batchId, { role, scoped: true });
        expect([403, 404], scoped.body).toContain(scoped.statusCode);
        expect(leakText(scoped.body)).not.toContain("stopping");
      }
      const foreign = await stop(other, batchId);
      expect(foreign.statusCode, foreign.body).toBe(404);
      expect(leakText(foreign.body)).not.toContain("stopping");
      expect((await stop(other, randomUUID())).statusCode).toBe(404);
      // As the cancel of an import (IMP-16@import FR 1): an Editor stops only the import they made.
      const another = await stop(space, batchId, { role: "editor", userId: randomUUID() });
      expect(another.statusCode, another.body).toBe(403);
      const nothing = await stop(space, randomUUID(), { role: "editor" });
      expect(nothing.statusCode, nothing.body).toBe(404);
      // None of them left the mark.
      expect((await storedResult(batchId))!.result).not.toHaveProperty("stop");
      for (const role of ["owner", "admin", "editor"]) {
        const allowed = await stop(space, batchId, { role });
        expect(allowed.statusCode, allowed.body).toBe(200);
        expect(allowed.json()).toEqual({ stopping: true });
      }
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(await rowsWritten(space.householdId)).toBe(0);
  });
});

describe("IMP-08@main-flows FR 6: the count of what «Застосувати» will write", () => {
  const preview = async (space: Space, batchId: string, fileId: string) => {
    const res = await call(space, "GET", `/v1/import/batches/${batchId}/files/${fileId}/duplicates`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { toWrite: { accountId: string; rows: number }[] | null };
  };

  it("IMP-08@main-flows FR 6, AC76: new rows are counted, rows the account already has are not — the same number the apply writes", async () => {
    const space = await newSpace();
    const first = await parsedBatch(space, [
      {
        name: "a.csv",
        bytes: statement([
          ["01.11.2026", "Кава"],
          ["02.11.2026", "Хліб"],
        ]),
      },
    ]);
    const applied = await call(space, "POST", `/v1/import/batches/${first.batchId}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(200);
    await work(space.householdId);

    const second = await parsedBatch(space, [
      {
        name: "b.csv",
        bytes: statement([
          ["01.11.2026", "Кава"],
          ["02.11.2026", "Хліб"],
          ["03.11.2026", "Сир"],
          ["04.11.2026", "Чай"],
          ["05.11.2026", "Молоко"],
        ]),
      },
    ]);
    const said = await preview(space, second.batchId, second.fileIds[0]!);
    expect(said.toWrite).toEqual([{ accountId: space.eur, rows: 3 }]);

    const before = await rowsWritten(space.householdId);
    const res = await call(space, "POST", `/v1/import/batches/${second.batchId}/apply`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect((await rowsWritten(space.householdId)) - before).toBe(3);
  });

  it("IMP-08@main-flows FR 6: a file that follows another one of the same account has no count yet", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [
      { name: "a.csv", bytes: statement([["01.11.2026", "Кава"]]) },
      { name: "b.csv", bytes: statement([["02.11.2026", "Хліб"]]) },
    ]);
    expect((await preview(space, batch.batchId, batch.fileIds[0]!)).toWrite).toEqual([
      { accountId: space.eur, rows: 1 },
    ]);
    expect((await preview(space, batch.batchId, batch.fileIds[1]!)).toWrite).toBeNull();
  });
});

describe("IMP-08@main-flows FR 13: a stop while a later request prepares", () => {
  const stop = (space: Space, batchId: string) =>
    call(space, "POST", `/v1/import/batches/${batchId}/apply/stop`, {});

  /** An apply held in its preparation: opening the sealed rows reads the space's key. */
  async function preparing(space: Space, batchId: string, during: () => Promise<void>) {
    const lock = new pg.Client({ connectionString: db.url });
    await lock.connect();
    try {
      await lock.query("BEGIN; LOCK TABLE household.space_keys IN ACCESS EXCLUSIVE MODE");
      const answer = apply(space, batchId).then((r) => r);
      await new Promise((r) => setTimeout(r, 500));
      try {
        await during();
      } finally {
        await lock.query("COMMIT");
      }
      return await answer;
    } finally {
      await lock.end();
    }
  }
  /** The mark an attempt in progress is, as step A leaves it. */
  const started = async (space: Space, batchId: string) => {
    await db.owner.query(
      `INSERT INTO import_sessions.batch_applications
         (household_id, batch_id, result, applied_by, applied_at, in_progress, from_state, attempt_id)
       VALUES ($1, $2, '{"counts":{}}', $3, now(), true, 'parsed', $4)`,
      [space.householdId, batchId, space.accountId, randomUUID()],
    );
    await db.owner.query(
      `UPDATE import_sessions.batches SET state = 'applied', version = version + 1 WHERE id = $1`,
      [batchId],
    );
  };

  for (const when of ["before the request read the batch", "while the request prepares"] as const)
    it(`IMP-08@main-flows FR 13, AC75: an attempt started ${when} keeps the stop`, async () => {
      const space = await newSpace();
      const { batchId } = await parsedBatch(space, [{ name: "sichen.csv", bytes: statement(JANUARY) }]);
      if (when === "before the request read the batch") await started(space, batchId);
      const res = await preparing(space, batchId, async () => {
        if (when === "while the request prepares") await started(space, batchId);
        expect((await stop(space, batchId)).json()).toEqual({ stopping: true });
      });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().code).toBe("IMPORT_APPLY_STOPPED");
      expect(await rowsWritten(space.householdId)).toBe(0);
    });
});
