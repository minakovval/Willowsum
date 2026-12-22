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
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * #1761, acceptance scenario 4 of `main-flows` on a real PostgreSQL through the real API, the real parse worker and
 * module transactions: the rows of the user's own table are written with their fingerprints (IMP-18@main-flows FR 1),
 * so a bank statement applied later merges with them (IMP-04@main-flows FR 5, FR 6) or proposes the doubtful one
 * (FR 7), and the same table with one more row adds only that row. The accounts module is the test's port (an EUR
 * account). Synthetic data only; the clock is the test's.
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
async function parsedBatch(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[] = [{ name: "berezen.csv", bytes: Buffer.alloc(0) }],
  withAccount = true,
) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, ...(withAccount ? { accountId: space.eur } : {}) })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

const apply = (space: Space, batchId: string, scoped = false) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined, scoped);

/** The space's transactions of the account in file order: what the books show and what was merged away. */
async function written(householdId: string, accountId: string) {
  const { rows } = await db.owner.query<{
    id: string;
    amount: string;
    date: string;
    sheet_fingerprint: string | null;
    hidden: boolean;
    merged_into: string | null;
  }>(
    `SELECT id, trim_scale(amount)::text AS amount, occurred_on::text AS date, sheet_fingerprint, hidden, merged_into
       FROM transactions.transactions WHERE household_id = $1 AND account_id = $2
      ORDER BY import_batch_id, import_file_id, import_row`,
    [householdId, accountId],
  );
  return rows;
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
    scanner: testVirusScanner(),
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

/** The table goes to the space's EUR account through «Рахунки» (IMP-15 FR 3) and is applied. */
async function appliedTable(space: Space, lines: readonly string[], name = "tablytsia.csv") {
  const batch = await parsedBatch(space, [{ name, bytes: text(lines) }], false);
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
  const done = await apply(space, batch.batchId);
  expect(done.statusCode, done.body).toBe(200);
  return done.json().result.counts as Record<string, number>;
}

/** A bank statement of the EUR account: a header without an account column or categories. */
async function appliedStatement(space: Space, lines: readonly string[]) {
  const batch = await parsedBatch(space, [
    { name: "bank.csv", bytes: text(["Дата;Сума;Опис;Статус", ...lines]) },
  ]);
  const done = await apply(space, batch.batchId);
  expect(done.statusCode, done.body).toBe(200);
  return done.json().result.counts as Record<string, number>;
}

/** A table with the user's category column, for the space's EUR account, applied. */
async function appliedWithCategories(space: Space, lines: readonly string[], name: string) {
  const batch = await parsedBatch(space, [
    { name, bytes: text(["Дата;Опис;Сума;Валюта;Категорія", ...lines]) },
  ]);
  const done = await apply(space, batch.batchId);
  expect(done.statusCode, done.body).toBe(200);
  return done.json().result.counts as Record<string, number>;
}

describe("#1761 a bank statement after the user's table", () => {
  it("IMP-18@main-flows FR 1: the rows of the user's table are written with the fingerprint of the row, one each", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    const rows = await written(space.householdId, space.eur);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.sheet_fingerprint?.split(":").slice(0, 3).join(":"))).toEqual(
      ["20260313", "20260316", "20260318"].map((d) =>
        expect.stringMatching(new RegExp(`^s1:[0-9a-f]{10}:${d}$`)),
      ),
    );
    expect(new Set(rows.map((r) => r.sheet_fingerprint)).size).toBe(3);
  });

  it("IMP-04@main-flows FR 5, FR 6: a statement row with the same amount 2 days off merges with the table's transaction — one shown record", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    const counts = await appliedStatement(space, [
      "15.03.2026;-45.00;Bank Кава;виконано",
      "02.04.2026;-9.99;Bank Нове;виконано",
    ]);
    expect(counts).toMatchObject({ merge: 1, import: 1, "possible-duplicate": 0 });
    const rows = await written(space.householdId, space.eur);
    const shown = rows.filter((r) => !r.hidden && r.merged_into === null);
    expect(shown.map((r) => r.amount).sort()).toEqual(["-120.5", "-45", "-80", "-9.99"]);
    const twin = rows.find((r) => r.merged_into !== null)!;
    expect(twin).toMatchObject({ amount: "-45", hidden: true });
  });

  it("IMP-04@main-flows FR 7: an amount one unit off is not merged — it is written and waits as a possible duplicate", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    const counts = await appliedStatement(space, ["16.03.2026;-79.00;Bank Аптека;виконано"]);
    expect(counts).toMatchObject({ merge: 0, import: 1 });
    const { rows: pairs } = await db.owner.query<{ reason: string }>(
      `SELECT reason FROM transactions.doubtful_pairs WHERE household_id = $1`,
      [space.householdId],
    );
    expect(pairs.map((p) => p.reason)).toEqual(["amount"]);
    expect((await written(space.householdId, space.eur)).filter((r) => r.merged_into !== null)).toEqual([]);
  });

  it("IMP-18@main-flows FR 1: the same table with one more row adds only that row — the known rows are not paired with themselves", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    const counts = await appliedTable(
      space,
      [...TABLE, "20.03.2026;Моно;Хліб;-30.00;EUR"],
      "tablytsia-2.csv",
    );
    expect(counts).toMatchObject({ import: 1, merge: 0, "possible-duplicate": 0 });
    const rows = await written(space.householdId, space.eur);
    expect(rows.filter((r) => !r.hidden && r.merged_into === null)).toHaveLength(4);
  });

  it("IMP-04@main-flows FR 5: another space's table is never a partner — the statement row is written as new", async () => {
    const other = await newSpace();
    await appliedTable(other, TABLE);
    const space = await newSpace();
    const counts = await appliedStatement(space, ["13.03.2026;-45.00;Bank Кава;виконано"]);
    expect(counts).toMatchObject({ merge: 0, import: 1, "possible-duplicate": 0 });
  });
  it("IMP-18@main-flows FR 2: a second identical coffee of another category added above the known one is written — the known row is recognised by its fingerprint", async () => {
    const space = await newSpace();
    await appliedWithCategories(space, ["13.03.2026;Кава;-45.00;EUR;Їжа"], "t1.csv");
    const counts = await appliedWithCategories(
      space,
      ["13.03.2026;Кава;-45.00;EUR;Кафе", "13.03.2026;Кава;-45.00;EUR;Їжа"],
      "t2.csv",
    );
    expect(counts).toMatchObject({ import: 1, duplicate: 1 });
    const rows = await written(space.householdId, space.eur);
    expect(rows.filter((r) => !r.hidden && r.merged_into === null)).toHaveLength(2);
    expect(new Set(rows.map((r) => r.sheet_fingerprint)).size).toBe(2);
  });
});
