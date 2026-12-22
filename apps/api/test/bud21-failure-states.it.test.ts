import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker, type WorkerQueue } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoryDirectory, createHistoryLabels } from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationServices,
  createCategorizationWorkerQueue,
  createHistoryDerivations,
} from "../src/modules/categorization/index.ts";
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
  createHistoryDerivationRows,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createMerchantDirectory, type MerchantDirectory } from "../src/modules/merchants/index.ts";
import { createTransactionLookup, createTransactionRuleInputs } from "../src/modules/transactions/index.ts";
import { leakText } from "./leak-text.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-21@poc FR 30 (AC37, AC38, AC45, AC46, EC17; owner's decision 4 of 2026-11-30) on a real PostgreSQL: the read of a
 * history file and the derivation of rules never stay without a visible state. An internal error of the read or of the
 * derivation is «Невдала» at once, with «Прочитати ще раз» / «Повторити» and «Видалити файл»; a read or a derivation
 * whose progress has not changed for 5 minutes is failed when looked at, and its late end changes nothing; progress
 * that keeps changing is never failed, however long it runs. The clock is a fake one the test moves — never real
 * waiting. Every file, merchant and amount is synthetic.
 */
const WEB = "http://localhost:5173";
const START = Date.parse("2026-11-30T10:00:00Z");
let now = START;
const clock = { now: () => now };
const MINUTE = 60_000;
/** FR 30: the read's internal error — the history parser throws something that is no refusal of the file. */
let readBroken = false;
/** Called by the history parser before it reads (AC45: the clock moves while the file is read). */
let whileReading: (() => Promise<void>) | null = null;
/** FR 30: the derivation's internal error — module merchants' names cannot be read. */
let merchantsBroken = false;
/** Called by the merchants' port for each part of the rows (AC45: the clock moves while the rules are derived). */
let whileDeriving: (() => Promise<void>) | null = null;
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;

/** «Моно» of the space: an active account in UAH. Any other id is not the space's. */
const MONO = randomUUID();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (_householdId, accountId) =>
    accountId === MONO
      ? ({
          accountId: MONO,
          kind: "cash",
          status: "active",
          subaccounts: [{ subaccountId: randomUUID(), currency: "UAH", ledgerAccountId: randomUUID() }],
        } as unknown as PostingAccount)
      : null,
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

function upload(space: Space, bytes: Buffer) {
  const boundary = `ws-${randomUUID()}`;
  return app.inject({
    method: "POST",
    url: "/v1/import/history-files",
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="istoriya.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
}

interface Line {
  readonly description: string;
  readonly category: string;
  readonly amount?: string;
  readonly account?: string;
  readonly tags?: string;
  /** BUD-21 FR 32: the file gets an «MCC» column when any line has one. */
  readonly mcc?: string;
}

/** A history file: one row a day from 1 January 2025 (dates as «дд.мм.рррр»), in the order given. */
function history(lines: readonly Line[]): Buffer {
  const withMcc = lines.some((l) => l.mcc !== undefined);
  const out = [`Дата;Сума;Опис;Категорія;Рахунок;Теги${withMcc ? ";MCC" : ""}`];
  lines.forEach((l, i) => {
    const day = new Date(Date.UTC(2025, 0, 1) + i * 86_400_000);
    const date = `${String(day.getUTCDate()).padStart(2, "0")}.${String(day.getUTCMonth() + 1).padStart(2, "0")}.${day.getUTCFullYear()}`;
    out.push(
      `${date};${l.amount ?? "-120,00"};${l.description};${l.category};${l.account ?? ""};${l.tags ?? ""}${withMcc ? `;${l.mcc ?? ""}` : ""}`,
    );
  });
  return Buffer.from(out.join("\r\n") + "\r\n", "utf8");
}

const times = (n: number, line: (i: number) => Line) => Array.from({ length: n }, (_, i) => line(i));
/** By turns, so no category ends the file (no change of habit, FR 15). */
const transferDirectory = () =>
  createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
const rowsSource = () =>
  createHistoryDerivationRows({ db: db.databases.for("import-sessions"), keys, accounts });
const merchantNames = () =>
  categorizationRulePorts({
    accounts: accounts as AccountDirectory,
    merchants: breakable(createMerchantDirectory(db.databases.for("merchants"))),
    inputs: createTransactionRuleInputs(db.databases.for("transactions")),
  }).merchants;

/** Module merchants' directory, made to fail or to move the clock on each read of names. */
function breakable(merchants: MerchantDirectory): MerchantDirectory {
  return {
    ...merchants,
    async knownMerchants(householdId, texts) {
      if (merchantsBroken) throw new Error("merchants unavailable");
      await whileDeriving?.();
      return merchants.knownMerchants(householdId, texts);
    },
  };
}

/** The isolated parser, made to fail or to move the clock while it reads a history file. */
function historyParser() {
  const parser = isolatedStatementParser();
  return {
    ...parser,
    async parseHistory(...args: Parameters<typeof parser.parseHistory>) {
      if (readBroken) throw new Error("parse worker crashed");
      await whileReading?.();
      return parser.parseHistory(...args);
    },
  };
}

function queues(derive = true): WorkerQueue[] {
  const parser = historyParser();
  return [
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
    createCategorizationWorkerQueue(
      db.databases.for("categorization"),
      audit,
      createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID }),
      categorizationRulePorts({
        accounts: accounts as AccountDirectory,
        merchants: breakable(createMerchantDirectory(db.databases.for("merchants"))),
        inputs: createTransactionRuleInputs(db.databases.for("transactions")),
      }),
      { isEnabled },
      clock,
      derive ? { source: rowsSource(), newId: randomUUID, transfers: transferDirectory() } : undefined,
    ),
  ];
}

async function work(householdId: string, derive = true): Promise<void> {
  const worker = createWorker({
    queues: queues(derive),
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 12; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

interface Suggestion {
  kind: string;
  conditions: { field: string; operator: string; value: unknown }[];
  categoryId: string;
  matched: number;
  agreeing: number;
  since: string | null;
  tags: string[];
  mcc: { code: string; rows: number } | null;
  evidence: { rows: number[]; more: boolean };
  exceptions: {
    items: { row: number; date: string; amount: string; description: string | null }[];
    count: number;
  };
}

async function derivation(space: Space, id: string) {
  const res = await call(space, "GET", `/v1/category-rule-derivations/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    derivation: { status: string; processed: number; count: number };
    suggestions: Suggestion[];
  };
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
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled },
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          history: {
            keys,
            accounts,
            labels: createHistoryLabels({
              db: db.databases.for("categories"),
              audit,
              newId: randomUUID,
              clock,
            }),
            derivation: createHistoryDerivations({
              db: db.databases.for("categorization"),
              source: rowsSource(),
              merchants: merchantNames(),
              transfers: transferDirectory(),
              audit,
              newId: randomUUID,
              clock,
            }),
          },
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
          rules: categorizationRulePorts({
            accounts: accounts as AccountDirectory,
            merchants: breakable(createMerchantDirectory(db.databases.for("merchants"))),
            inputs: createTransactionRuleInputs(db.databases.for("transactions")),
          }),
          clock,
          history: { source: rowsSource(), newId: randomUUID, transfers: transferDirectory() },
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

beforeEach(() => {
  now = START;
  readBroken = false;
  merchantsBroken = false;
  whileReading = null;
  whileDeriving = null;
});

const scoped = (space: Space, method: "GET" | "POST" | "DELETE", url: string) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        role: "editor",
        scoped: true,
      }),
    },
  });

async function count(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
}

interface View {
  batch: { id: string; state: string; fileName: string };
  parseId: string;
  parse: { state: string; refusal: { code: string } | null; progress: string | null; retry: boolean };
}

async function viewOf(space: Space, batchId: string): Promise<View> {
  const res = await call(space, "GET", `/v1/import/history-files/${batchId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as View;
}

/** A small file a confident suggestion comes from: 12 «SILPO» rows of «Продукти», 6 «KAVA» rows of «Кафе». */
const SMALL = history([
  ...times(12, () => ({ description: "SILPO", category: "Продукти" })),
  ...times(6, () => ({ description: "KAVA", category: "Кафе" })),
]);

const big = (n: number) =>
  history(
    times(n, (i) => ({
      description: `MAGAZYN ${String.fromCharCode(65 + (i % 25))}${String.fromCharCode(65 + ((i * 7) % 2))} KYIV`,
      category: `Категорія ${i % 5}`,
    })),
  );

async function uploaded(space: Space, bytes: Buffer = SMALL): Promise<string> {
  const res = await upload(space, bytes);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().batch.id as string;
}

async function auditFields(householdId: string, entity: string, entityId: string) {
  const { rows } = await db.owner.query<{
    action: string;
    changes: { field: string; after: string | null }[];
  }>(
    `SELECT action, changes FROM audit.entries WHERE household_id = $1 AND entity_type = $2 AND entity_id = $3
      ORDER BY occurred_at, id`,
    [householdId, entity, entityId],
  );
  return rows;
}

describe("IMP-19@main-flows FR 2: a history file keeps its own 20 000 rows", () => {
  it("IMP-19@main-flows FR 2: a history file of 20 001 rows is refused as TOO_MANY_ROWS though a statement may have 100 000", async () => {
    const space = await newSpace();
    const batchId = await uploaded(space, big(20_001));
    await work(space.householdId, false);
    const failed = await viewOf(space, batchId);
    expect(failed.parse).toMatchObject({ state: "failed", refusal: { code: "TOO_MANY_ROWS" } });
  }, 120_000);
});

describe("BUD-21@poc AC37: the read stopped by an internal error", () => {
  it("BUD-21@poc AC37: the read's internal error shows «Невдала» at once with «Прочитати ще раз» and «Видалити файл»; the retry reads the file again with its job, and the read ends", async () => {
    const space = await newSpace();
    readBroken = true;
    const batchId = await uploaded(space);
    expect((await viewOf(space, batchId)).parse).toMatchObject({ state: "pending", progress: "queued" });
    await work(space.householdId, false);
    // At once: one run of the job, the clock never moved, the job is done (not left to its retries).
    expect(now).toBe(START);
    const failed = await viewOf(space, batchId);
    expect(failed.batch.state).toBe("failed");
    expect(failed.parse).toMatchObject({
      state: "failed",
      refusal: { code: "READ_FAILED" },
      progress: null,
      retry: true,
    });
    expect(
      await count(
        `import_sessions.jobs WHERE household_id = $1 AND name = 'import-sessions.parse-history'
           AND state = 'done' AND attempts = 1`,
        space.householdId,
      ),
    ).toBe(1);
    // Nothing of the read is kept: no rows sealed.
    expect(
      await count(
        "import_sessions.history_parses WHERE household_id = $1 AND parse_sealed IS NOT NULL",
        space.householdId,
      ),
    ).toBe(0);
    // FR 26: the state change is an audit entry with the code, never a value of the file.
    expect((await auditFields(space.householdId, "import-sessions.batch", batchId)).at(-1)?.changes).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "history.refusal", after: "READ_FAILED" })]),
    );

    readBroken = false;
    const retried = await call(space, "POST", `/v1/import/history-files/${batchId}/reading/retry`);
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json()).toMatchObject({
      batch: { state: "processing" },
      parse: { state: "pending", progress: "queued", retry: false },
    });
    expect(retried.json().parseId).not.toBe(failed.parseId);
    await work(space.householdId, false);
    const read = await viewOf(space, batchId);
    expect(read.batch.state).toBe("parsed");
    expect(read.parse).toMatchObject({ state: "parsed", refusal: null, retry: false });
    // A read file is not retried: only a failed one.
    expect((await call(space, "POST", `/v1/import/history-files/${batchId}/reading/retry`)).statusCode).toBe(
      409,
    );
  });

  it("BUD-21@poc AC37: after the failed read «Видалити файл» removes the original and the rows, and the same file can be uploaded again", async () => {
    const space = await newSpace();
    readBroken = true;
    const batchId = await uploaded(space);
    await work(space.householdId, false);
    expect((await viewOf(space, batchId)).parse.refusal?.code).toBe("READ_FAILED");
    const res = await call(space, "DELETE", `/v1/import/history-files/${batchId}`);
    expect(res.statusCode, res.body).toBe(200);
    expect((await call(space, "GET", `/v1/import/history-files/${batchId}`)).statusCode).toBe(404);
    expect(await count("file_storage.files WHERE household_id = $1", space.householdId)).toBe(0);
    expect(await count("import_sessions.history_parses WHERE household_id = $1", space.householdId)).toBe(0);

    readBroken = false;
    const again = await upload(space, SMALL);
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json().existing).toBe(false);
    expect(again.json().batch.id).not.toBe(batchId);
    await work(space.householdId, false);
    expect((await viewOf(space, again.json().batch.id)).batch.state).toBe("parsed");
  });

  it("BUD-21@poc AC37, «Права доступу»: another space's «Прочитати ще раз» and «Видалити файл» are «not found», a scoped member's refused; they tell nothing of the file and change nothing", async () => {
    const space = await newSpace();
    const other = await newSpace();
    readBroken = true;
    const batchId = await uploaded(space);
    await work(space.householdId, false);
    // A scoped member may not write household data at all (403), and sees no history file (404).
    for (const [res, status] of [
      [await call(other, "POST", `/v1/import/history-files/${batchId}/reading/retry`), 404],
      [await call(other, "DELETE", `/v1/import/history-files/${batchId}`), 404],
      [await scoped(space, "POST", `/v1/import/history-files/${batchId}/reading/retry`), 403],
      [await scoped(space, "DELETE", `/v1/import/history-files/${batchId}`), 403],
      [await scoped(space, "GET", `/v1/import/history-files/${batchId}`), 404],
    ] as const) {
      expect(res.statusCode).toBe(status);
      for (const secret of ["istoriya", "READ_FAILED", "SILPO"])
        expect(leakText(res.body)).not.toContain(secret);
    }
    // Another space looking at it after 5 minutes changes nothing either.
    now += 5 * MINUTE;
    expect((await call(other, "GET", `/v1/import/history-files/${batchId}`)).statusCode).toBe(404);
    const still = await viewOf(space, batchId);
    expect(still.parse).toMatchObject({ state: "failed", refusal: { code: "READ_FAILED" }, retry: true });
  });
});

describe("BUD-21@poc AC38: the derivation stopped by an internal error", () => {
  it("BUD-21@poc AC38: the derivation's internal error ends it failed at once — no suggestions of it; «Повторити» starts a new derivation that completes; an audit entry of the failure", async () => {
    const space = await newSpace();
    const batchId = await uploaded(space);
    await work(space.householdId, false);
    const view = await viewOf(space, batchId);
    merchantsBroken = true;
    const done = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
      parseId: view.parseId,
    });
    expect(done.statusCode, done.body).toBe(200);
    // At once: the confirmation's answer already says it failed.
    expect(done.json().derivation).toMatchObject({ status: "failed", background: false });
    const failedId = done.json().derivation.id as string;
    expect(await derivation(space, failedId)).toMatchObject({
      derivation: { status: "failed" },
      suggestions: [],
    });
    expect(
      await count(
        "categorization.history_suggestions WHERE household_id = $1 AND derivation_id = $2",
        space.householdId,
        failedId,
      ),
    ).toBe(0);
    // The job behind the run finds it failed and leaves it so.
    await work(space.householdId);
    expect((await derivation(space, failedId)).derivation.status).toBe("failed");
    expect(
      (await auditFields(space.householdId, "categorization.history-derivation", failedId)).map((r) => [
        r.action,
        r.changes.map((c) => `${c.field}:${c.after}`),
      ]),
    ).toEqual([
      ["create", ["batchId:" + batchId, "count:18", "status:running"]],
      ["update", ["status:failed"]],
    ]);

    merchantsBroken = false;
    const retry = await call(space, "POST", "/v1/category-rule-derivations", { batchId });
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.json()).toMatchObject({ started: true, derivation: { status: "completed" } });
    expect(retry.json().derivation.id).not.toBe(failedId);
    expect((await derivation(space, retry.json().derivation.id)).suggestions.length).toBeGreaterThan(0);
    expect((await derivation(space, failedId)).suggestions).toEqual([]);
  });

  it("BUD-21@poc AC38: after the failed derivation «Видалити файл» removes the file and its runs are gone; the same file can be uploaded again", async () => {
    const space = await newSpace();
    const batchId = await uploaded(space);
    await work(space.householdId, false);
    const view = await viewOf(space, batchId);
    merchantsBroken = true;
    const done = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
      parseId: view.parseId,
    });
    expect(done.json().derivation.status).toBe("failed");
    merchantsBroken = false;
    expect((await call(space, "DELETE", `/v1/import/history-files/${batchId}`)).statusCode).toBe(200);
    expect(
      (await call(space, "GET", `/v1/category-rule-derivations/${done.json().derivation.id}`)).statusCode,
    ).toBe(404);
    const again = await upload(space, SMALL);
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json().existing).toBe(false);
  });

  it("BUD-21@poc AC38, «Права доступу»: another space's «Повторити» is «not found», a scoped member's refused; nothing is started", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batchId = await uploaded(space);
    await work(space.householdId, false);
    const view = await viewOf(space, batchId);
    merchantsBroken = true;
    const done = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
      parseId: view.parseId,
    });
    merchantsBroken = false;
    const failedId = done.json().derivation.id as string;
    for (const [res, status] of [
      [await call(other, "POST", "/v1/category-rule-derivations", { batchId }), 404],
      [await call(other, "GET", `/v1/category-rule-derivations/${failedId}`), 404],
      [await scoped(space, "POST", "/v1/category-rule-derivations"), 403],
      [await scoped(space, "GET", `/v1/category-rule-derivations/${failedId}`), 404],
    ] as const) {
      expect(res.statusCode).toBe(status);
      for (const secret of ["SILPO", "Продукти", batchId]) expect(leakText(res.body)).not.toContain(secret);
    }
    expect(await count("categorization.history_derivations WHERE household_id = $1", space.householdId)).toBe(
      1,
    );
    expect(await count("categorization.history_derivations WHERE household_id = $1", other.householdId)).toBe(
      0,
    );
  });
});

describe("BUD-21@poc AC45: a long read and derivation whose progress changes are never failed", () => {
  it("BUD-21@poc AC45: a file of 20 000 rows read and derived for over 80 minutes, its progress changing every 4 minutes — the progress is shown, «Невдала» never, and both end", async () => {
    const space = await newSpace();
    const shown: string[] = [];
    const batchId = await uploaded(space, big(19_999));
    now += 4 * MINUTE;
    const queued = await viewOf(space, batchId);
    expect(queued.parse).toMatchObject({ state: "pending", progress: "queued" });
    whileReading = async () => {
      now += 4 * MINUTE;
      const v = await viewOf(space, batchId);
      shown.push(`${v.batch.state}/${v.parse.progress}`);
    };
    await work(space.householdId, false);
    whileReading = null;
    expect(shown).toEqual(["processing/reading"]);
    const view = await viewOf(space, batchId);
    expect(view.batch.state).toBe("parsed");

    const done = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
      parseId: view.parseId,
    });
    expect(done.statusCode, done.body).toBe(200);
    const id = done.json().derivation.id as string;
    expect(done.json().derivation).toMatchObject({ status: "running", background: true, count: 19_999 });
    const progress: number[] = [];
    whileDeriving = async () => {
      now += 4 * MINUTE;
      const d = await derivation(space, id);
      shown.push(d.derivation.status);
      progress.push(d.derivation.processed);
    };
    await work(space.householdId);
    whileDeriving = null;
    expect(now - START).toBeGreaterThanOrEqual(80 * MINUTE);
    expect(shown.slice(1)).toEqual(Array.from({ length: 20 }, () => "running"));
    // The bar shows real progress: «оброблено X з N рядків», part by part.
    expect(progress).toEqual(Array.from({ length: 20 }, (_, i) => i * 1000));
    expect((await derivation(space, id)).derivation).toMatchObject({
      status: "completed",
      processed: 19_999,
    });
  }, 240_000);
});

describe("BUD-21@poc AC46, EC17: no progress for 5 minutes", () => {
  it("BUD-21@poc AC46: a derivation whose progress has not changed for 5 minutes shows «Невдала» instead of the progress — not at 4 min 59 s; «Повторити» and «Видалити файл» work; its job ending later changes nothing (EC17)", async () => {
    const space = await newSpace();
    const batchId = await uploaded(space, big(2_100));
    await work(space.householdId, false);
    const view = await viewOf(space, batchId);
    const done = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
      parseId: view.parseId,
    });
    const id = done.json().derivation.id as string;
    expect(done.json().derivation).toMatchObject({ status: "running", processed: 0 });
    now += 5 * MINUTE - 1000;
    expect((await derivation(space, id)).derivation.status).toBe("running");
    now += 1000;
    expect((await derivation(space, id)).derivation).toMatchObject({ status: "failed", processed: 0 });
    // The step reads the file's latest run from the list too.
    const list = await call(space, "GET", "/v1/category-rule-derivations");
    expect(list.json().items).toEqual([
      expect.objectContaining({ derivation: expect.objectContaining({ id, status: "failed" }), pending: 0 }),
    ]);
    // EC17: the job runs after all — the run stays failed, nothing of it is kept.
    await work(space.householdId);
    expect(await derivation(space, id)).toMatchObject({ derivation: { status: "failed" }, suggestions: [] });
    expect(
      await count(
        "categorization.history_suggestions WHERE household_id = $1 AND derivation_id = $2",
        space.householdId,
        id,
      ),
    ).toBe(0);
    expect(
      (await auditFields(space.householdId, "categorization.history-derivation", id)).map((r) => r.action),
    ).toEqual(["create", "update"]);
    // «Повторити» starts a new run (EC10 no longer holds it), the worker completes it.
    const retry = await call(space, "POST", "/v1/category-rule-derivations", { batchId });
    expect(retry.json()).toMatchObject({ started: true, derivation: { status: "running" } });
    await work(space.householdId);
    expect((await derivation(space, retry.json().derivation.id)).derivation.status).toBe("completed");
    expect((await call(space, "DELETE", `/v1/import/history-files/${batchId}`)).statusCode).toBe(200);
  });

  it("BUD-21@poc FR 30, owner's decision 4 of 2026-11-30: a history file «в обробці» whose read has not moved for 5 minutes becomes «Невдала» with «Видалити файл» and «Прочитати ще раз»; its read ending later changes nothing (EC17)", async () => {
    const space = await newSpace();
    const batchId = await uploaded(space);
    now += 5 * MINUTE - 1000;
    expect((await viewOf(space, batchId)).batch.state).toBe("processing");
    now += 1000;
    const stalled = await viewOf(space, batchId);
    expect(stalled.batch.state).toBe("failed");
    expect(stalled.parse).toMatchObject({ state: "failed", refusal: { code: "READ_STALLED" }, retry: true });
    await work(space.householdId, false);
    expect((await viewOf(space, batchId)).parse.refusal?.code).toBe("READ_STALLED");
    expect(
      await count(
        "import_sessions.history_parses WHERE household_id = $1 AND parse_sealed IS NOT NULL",
        space.householdId,
      ),
    ).toBe(0);
    expect((await auditFields(space.householdId, "import-sessions.batch", batchId)).at(-1)?.changes).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "history.refusal", after: "READ_STALLED" })]),
    );
    const retried = await call(space, "POST", `/v1/import/history-files/${batchId}/reading/retry`);
    expect(retried.statusCode, retried.body).toBe(200);
    await work(space.householdId, false);
    expect((await viewOf(space, batchId)).batch.state).toBe("parsed");
  });

  it("BUD-21@poc FR 30: a read taken up by its job moves its progress to «читання» and the 5 minutes start again from there", async () => {
    const space = await newSpace();
    const batchId = await uploaded(space);
    now += 4 * MINUTE;
    let seen: View | null = null;
    whileReading = async () => {
      now += 4 * MINUTE;
      seen = await viewOf(space, batchId);
    };
    await work(space.householdId, false);
    expect(seen!.parse).toMatchObject({ state: "pending", progress: "reading" });
    expect((await viewOf(space, batchId)).batch.state).toBe("parsed");
  });
});
