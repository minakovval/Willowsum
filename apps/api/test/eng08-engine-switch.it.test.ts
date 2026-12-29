import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportCandidates, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createFlagRuntime, REFRESH_MS } from "../src/modules/feature-flags/application/index.ts";
import { memoryFlagStore } from "../src/modules/feature-flags/application/memory-store.test-helper.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
import { readingEngineFlag, rollbackPairRelease } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ENG-08@engine FR 16: the new reading engine is switched per space by the flag `import.reading-engine`, through the
 * same port main.ts wires (`readingEngineFlag`) over the real flag runtime, on a real PostgreSQL through the real API,
 * parse worker and key. Every file here is invented.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-12-29T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
const store = memoryFlagStore();
/** The flag runtime's own clock: moved to make a changed rollout, or an outage, take effect. */
let flagNow = now;
const runtime = createFlagRuntime(store, { now: () => flagNow });
const engineFlag = readingEngineFlag(runtime);
/** How often the engine's flag was asked. */
let asked = 0;
const newEngine = (householdId: string) => {
  asked++;
  return engineFlag(householdId);
};
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};
const parser = isolatedStatementParser();

async function rollout(stage: "off" | "test" | "all"): Promise<void> {
  store.fail = false;
  await store.setRollout("data.import", { stage: "all" });
  await store.setRollout("import.reading-engine", { stage });
  flagNow += REFRESH_MS;
}

/** The flag state cannot be read and the last one is too old to use. */
function outage(): void {
  store.fail = true;
  flagNow += 120_000;
}

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
}

function addAccount(householdId: string): string {
  const id = randomUUID();
  accountsOf.set(`${householdId}/${id}`, {
    accountId: id,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return id;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId, eur: addAccount(householdId) };
}

const call = (space: Space, method: "GET" | "POST", url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

type EnginePort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readEngine"]>;
type BothPort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readBoth"]>;

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser,
  newEngine,
  readEngine: (...[bytes, input, answers]: Parameters<EnginePort>) =>
    parser.readEngine(() => Promise.resolve(bytes), input, answers),
  readBoth: (...[bytes, statement, input, answers]: Parameters<BothPort>) =>
    parser.readBoth(() => Promise.resolve(bytes), statement, input, answers),
});

async function work(householdId: string, ticks = 8): Promise<void> {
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
    for (let i = 0; i < ticks; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

interface Batch {
  readonly batchId: string;
  readonly fileId: string;
}

async function parsed(space: Space, bytes: Buffer, account: string | null = space.eur): Promise<Batch> {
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
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="invented.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  const fileId = (res.json().files as { id: string }[])[0]!.id;
  const parse = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: [{ fileId, ...(account ? { accountId: account } : {}) }],
  });
  expect(parse.statusCode, parse.body).toBe(200);
  await work(space.householdId);
  return { batchId, fileId };
}

const base = (b: Batch) => `/v1/import/batches/${b.batchId}`;
const reading = (b: Batch) => `${base(b)}/files/${b.fileId}/reading`;

const FILE = Buffer.from(
  [
    "Date;Description;Amount;Balance",
    "13.04.2026;Secretshop;-10.00;90.00",
    "15.04.2026;B;-5.00;85.00",
    "17.04.2026;C;100.00;185.00",
    "",
  ].join("\r\n"),
);

interface Shown {
  readonly parseId: string;
  readonly open: { readonly blocks: boolean; readonly variants: { readonly answers: unknown }[] }[];
}

/** The new engine's reading of the file, or null. */
async function shown(space: Space, b: Batch): Promise<Shown | null> {
  const res = await call(space, "GET", reading(b));
  expect(res.statusCode, res.body).toBe(200);
  return res.json().reading as Shown | null;
}

/** Answers every blocking field of the new engine's card with its first variant. */
async function answerOpen(space: Space, b: Batch): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const got = await shown(space, b);
    const set = got?.open.find((open) => open.blocks)?.variants[0]?.answers;
    if (!set) return;
    const res = await call(space, "POST", `${reading(b)}/answers`, { parseId: got!.parseId, set });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
  }
}

/** Whether the file's stored parse is the new engine's. */
async function byNewEngine(b: Batch): Promise<boolean> {
  const { rows } = await db.owner.query<{ engine: boolean }>(
    `SELECT checks ? 'engine' AS engine FROM import_sessions.file_checks WHERE batch_file_id = $1`,
    [b.fileId],
  );
  return rows[0]!.engine;
}

const apply = (space: Space, b: Batch) => call(space, "POST", `${base(b)}/apply`);

// ENG-08@engine FR 10: the look names the reading it was made on.
const rowsReviewed = async (space: Space, b: Batch, parseId?: string) =>
  call(space, "POST", `${base(b)}/decisions`, {
    decisions: [
      {
        kind: "rows-reviewed",
        fileId: b.fileId,
        parseId: parseId ?? (await parseView(space, b)).files[0]!.parseId,
      },
    ],
  });

async function parseView(space: Space, b: Batch) {
  const res = await call(space, "GET", `${base(b)}/parse`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { files: { state: string; readAgain?: boolean; parseId?: string }[] };
}

async function readiness(space: Space, b: Batch) {
  const res = await call(space, "GET", `${base(b)}/readiness`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    ready: boolean;
    readAgain?: { code: string; files: { fileId: string }[] };
  };
}

/** The named re-parse the person asks for. */
async function readAgain(space: Space, b: Batch): Promise<void> {
  const res = await call(space, "POST", `${base(b)}/parse`, {
    files: [{ fileId: b.fileId, accountId: space.eur }],
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
}

const transactions = async (space: Space) =>
  Number(
    (
      await db.owner.query<{ n: string }>(
        `SELECT count(*) AS n FROM transactions.transactions WHERE household_id = $1`,
        [space.householdId],
      )
    ).rows[0]!.n,
  );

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
            reparse: createImportParsePorts(parseModules()),
          },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
              pairs: rollbackPairRelease(audit, db.databases),
            }),
            newEngine,
          },
          preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ENG-08@engine FR 16: the reading engine is switched per space", () => {
  // First: no other test has stored a state of the engine flag yet.
  it("ENG-08@engine, AC 25: only data.import on, no stored engine state — a new space's file is read by the new engine", async () => {
    await store.setRollout("data.import", { stage: "all" });
    flagNow += REFRESH_MS;
    expect((await store.snapshot()).rollouts.has("import.reading-engine")).toBe(false);
    const space = await newSpace();
    expect(await byNewEngine(await parsed(space, FILE))).toBe(true);
  });

  it("ENG-08@engine, AC 21: flag off — the old reading; on for test spaces — the new one there only", async () => {
    await rollout("off");
    const a = await newSpace();
    const other = await newSpace();
    const before = await parsed(a, FILE);
    expect(await byNewEngine(before)).toBe(false);

    store.testHouseholds.add(a.householdId);
    await rollout("test");
    const mine = await parsed(a, FILE);
    expect(await byNewEngine(mine)).toBe(true);
    const theirs = await parsed(other, FILE);
    expect(await byNewEngine(theirs)).toBe(false);
    expect(await shown(other, theirs)).toBeNull();
    expect((await parseView(other, theirs)).files[0]!.readAgain).toBeUndefined();
  });

  it("ENG-08@engine, AC 22: switched off with an unfinished draft — nothing is applied or saved until the file is read again", async () => {
    await rollout("all");
    const space = await newSpace();
    const b = await parsed(space, FILE);
    await answerOpen(space, b);
    const { parseId } = (await shown(space, b))!;

    await rollout("off");
    expect((await parseView(space, b)).files[0]).toMatchObject({ state: "parsed", readAgain: true });
    const state = await readiness(space, b);
    expect(state.ready).toBe(false);
    expect(state.readAgain).toMatchObject({ code: "read-again", files: [{ fileId: b.fileId }] });

    const refused = await apply(space, b);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({
      code: "IMPORT_NOT_READY",
      errors: [{ path: "batchId", issue: "read-again" }],
    });
    const decided = await rowsReviewed(space, b);
    expect(decided.statusCode, decided.body).toBe(422);
    expect(decided.json()).toMatchObject({
      code: "IMPORT_DECISION_INVALID",
      errors: [{ path: "decisions[0]", issue: "read-again" }],
    });
    const answered = await call(space, "POST", `${reading(b)}/answers`, {
      parseId,
      set: { tables: { "1": { dateOrder: "dmy" } } },
    });
    expect(answered.statusCode, answered.body).toBe(409);
    expect(answered.json()).toMatchObject({
      code: "BATCH_STATE_CONFLICT",
      errors: [{ issue: "read-again" }],
    });
    expect(await transactions(space)).toBe(0);
    const saved = await call(space, "GET", `${base(b)}/decisions`);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(JSON.stringify(saved.json())).not.toContain("rows-reviewed");

    await readAgain(space, b);
    expect(await byNewEngine(b)).toBe(false);
    expect((await parseView(space, b)).files[0]!.readAgain).toBeUndefined();
    expect((await readiness(space, b)).readAgain).toBeUndefined();
    const applied = await apply(space, b);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await transactions(space)).toBe(3);
  });

  it("ENG-08@engine, AC 22: the comparison of a re-uploaded table says «read again» after the switch-off, and works while on", async () => {
    await rollout("all");
    const space = await newSpace();
    const b = await parsed(space, FILE);
    const comparison = () => call(space, "GET", `${base(b)}/files/${b.fileId}/comparison`);
    const on = await comparison();
    expect(on.statusCode, on.body).toBe(200);

    await rollout("off");
    const refused = await comparison();
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({
      code: "BATCH_STATE_CONFLICT",
      errors: [{ path: "batchId", issue: "read-again" }],
    });

    outage();
    const unknown = await comparison();
    expect(unknown.statusCode, unknown.body).toBe(503);
    expect(unknown.json()).toMatchObject({ code: "MODULE_UNAVAILABLE" });

    await rollout("off");
    await readAgain(space, b);
    const after = await comparison();
    expect(after.statusCode, after.body).toBe(200);
  });

  it("ENG-08@engine, AC 22: a stale file that is left out is not asked for again and writes nothing", async () => {
    await rollout("all");
    const space = await newSpace();
    const b = await parsed(space, FILE, null);
    await rollout("off");
    const left = await call(space, "POST", `${base(b)}/decisions`, {
      decisions: [{ kind: "file-account", fileId: b.fileId, account: "own", action: "skip" }],
    });
    expect(left.statusCode, left.body).toBe(200);
    expect((await readiness(space, b)).readAgain).toBeUndefined();
    const applied = await apply(space, b);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await transactions(space)).toBe(0);
  });

  it("ENG-08@engine, AC 22: a draft whose file is to be read again can be cancelled", async () => {
    await rollout("all");
    const space = await newSpace();
    const b = await parsed(space, FILE);
    await rollout("off");
    const res = await call(space, "POST", `${base(b)}/cancel`);
    expect(res.statusCode, res.body).toBe(200);
  });

  it("ENG-08@engine, AC 23: switched on with an old draft — it keeps its reading and is applied; «Перечитати» takes the new engine", async () => {
    await rollout("off");
    const space = await newSpace();
    const b = await parsed(space, FILE);
    await rollout("all");
    expect(await byNewEngine(b)).toBe(false);
    expect((await parseView(space, b)).files[0]!.readAgain).toBeUndefined();
    const applied = await apply(space, b);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await transactions(space)).toBe(3);

    const second = await newSpace();
    await rollout("off");
    const again = await parsed(second, FILE);
    await rollout("all");
    await readAgain(second, again);
    expect(await byNewEngine(again)).toBe(true);
  });

  it("ENG-08@engine, AC 23: an old card draft keeps the old reading when «Рахунки» has it read again", async () => {
    await rollout("off");
    const space = await newSpace();
    const card = addAccount(space.householdId);
    const key = `${space.householdId}/${card}`;
    accountsOf.set(key, { ...accountsOf.get(key)!, kind: "credit-card" });
    const b = await parsed(space, FILE, null);
    await rollout("all");
    const res = await call(space, "POST", `${base(b)}/decisions`, {
      decisions: [
        { kind: "file-account", fileId: b.fileId, account: "own", action: "existing", accountId: card },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    expect((await parseView(space, b)).files[0]!.state).toBe("parsed");
    expect(await byNewEngine(b)).toBe(false);
  });

  it("ENG-08@engine, AC 22: an applied batch stays as it was after the switch-off and is rolled back", async () => {
    await rollout("all");
    const space = await newSpace();
    const b = await parsed(space, FILE);
    await answerOpen(space, b);
    const applied = await apply(space, b);
    expect(applied.statusCode, applied.body).toBe(200);

    await rollout("off");
    expect((await parseView(space, b)).files[0]!.readAgain).toBeUndefined();
    const again = await apply(space, b);
    expect(again.statusCode, again.body).toBe(200);
    const back = await call(space, "POST", `${base(b)}/rollback`, {});
    expect(back.statusCode, back.body).toBeLessThan(300);
  });

  it("ENG-08@engine, AC 24: unknown flag state — the parse job is retried and reads nothing by the old engine", async () => {
    await rollout("all");
    const space = await newSpace();
    const b = await parsed(space, FILE);
    const res = await call(space, "POST", `${base(b)}/parse`, {
      files: [{ fileId: b.fileId, accountId: space.eur }],
    });
    expect(res.statusCode, res.body).toBe(200);
    outage();
    const before = asked;
    await work(space.householdId, 2);
    expect(asked - before).toBeGreaterThan(1);
    const { rows } = await db.owner.query<{ state: string }>(
      `SELECT state FROM import_sessions.file_parses WHERE batch_file_id = $1`,
      [b.fileId],
    );
    expect(rows[0]!.state).toBe("pending");

    await rollout("all");
    await db.owner.query(`UPDATE import_sessions.jobs SET run_after = now() WHERE state <> 'done'`);
    await work(space.householdId);
    expect((await parseView(space, b)).files[0]!.state).toBe("parsed");
    expect(await byNewEngine(b)).toBe(true);
  });

  it("ENG-08@engine, AC 24: unknown flag state — an HTTP command answers 503 and saves nothing", async () => {
    await rollout("all");
    const space = await newSpace();
    const b = await parsed(space, FILE);
    const { parseId } = (await parseView(space, b)).files[0]!;
    outage();
    for (const res of [
      await apply(space, b),
      await rowsReviewed(space, b, parseId),
      await call(space, "GET", `${base(b)}/readiness`),
    ]) {
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json()).toMatchObject({ code: "MODULE_UNAVAILABLE" });
      expect(res.headers["retry-after"]).toBeDefined();
    }
    expect(await transactions(space)).toBe(0);
    await rollout("all");
  });
});
