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
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Issue #2376, on a real PostgreSQL through the real API, the real parse worker and module transactions: «Пропустити» on
 * a file's own account leaves the whole file out and holds nothing else up; the rollback of such a batch works; a skipped
 * file is no earlier import or statement of the account it was read for. Synthetic data only; the clock is the test's.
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

async function imported(householdId: string, accountId?: string) {
  const { rows } = await db.owner.query<{
    amount: string;
    description: string | null;
    bank_description: string | null;
    source: string;
    import_batch_id: string;
    import_file_id: string;
    import_row: number;
    review: string | null;
    status: string;
  }>(
    `SELECT trim_scale(amount)::text AS amount, description, bank_description, source, import_batch_id, import_file_id,
            import_row, review, status
       FROM transactions.transactions WHERE household_id = $1 AND ($2::uuid IS NULL OR account_id = $2)
      ORDER BY import_batch_id, import_file_id, import_row`,
    [householdId, accountId ?? null],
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
          // «Створити рахунок» is only decided here, then taken back: no account is ever made.
          accountCreation: { require: async () => {} },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
              merged: createImportCategoryCarry(db.databases.for("categorization")),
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

const table = (name: string, ...rows: readonly string[]) => ({
  name,
  bytes: text(["Дата;Сума;Опис", ...rows]),
});
const KEPT = table("lyutyi.csv", "02.02.2026;-10.00;Кава", "03.02.2026;-20.00;Хліб");
const LEFT = table(
  "berezen.csv",
  "05.03.2026;-30.00;Ринок",
  "06.03.2026;-40.00;Аптека",
  "07.03.2026;-1.00;Вода",
);
/** A USD statement: read for the EUR account it is a currency mismatch («чужий рахунок»). */
const FOREIGN = {
  name: "dolary.csv",
  bytes: text([
    "Вхідний залишок:;1000.00 USD",
    "Дата;Сума;Валюта;Опис",
    "15.03.2026;500.00;USD;Оплата",
    "20.03.2026;-60.00;USD;Квитки",
    "Кінцевий залишок:;1440.00 USD",
  ]),
};

const decide = async (space: Space, batchId: string, decisions: unknown[]) => {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
  expect(res.statusCode, res.body).toBe(200);
};
const own = (fileId: string, action: "skip" | "existing" | "create", over: object = {}) => ({
  kind: "file-account",
  fileId,
  account: "own",
  action,
  ...over,
});
const applied = async (space: Space, batchId: string) => {
  const res = await apply(space, batchId);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().result.counts as Record<string, number>;
};
const madeAccounts = async (batchId: string) =>
  (
    await db.owner.query(`SELECT 1 FROM import_sessions.batch_created_accounts WHERE batch_id = $1`, [
      batchId,
    ])
  ).rowCount;
const rowsOf = async (space: Space) =>
  (await imported(space.householdId)).map((r) => [r.import_file_id, r.amount]);
const readinessOf = async (space: Space, batchId: string) =>
  (await call(space, "GET", `/v1/import/batches/${batchId}/readiness`)).json();

describe("IMP-08@main-flows FR 13 (#2376): «Пропустити» on a file's own account", () => {
  it("IMP-08@main-flows FR 13: the other file is applied; no row and no account of the skipped one; history counts them left out; rollback works", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [KEPT, LEFT], false);
    const [kept, left] = batch.fileIds as [string, string];
    await decide(space, batch.batchId, [
      own(kept, "existing", { accountId: space.eur }),
      own(left, "create", { name: "Синтетичний", currency: "EUR" }),
    ]);
    await decide(space, batch.batchId, [own(left, "skip")]);
    expect(await readinessOf(space, batch.batchId)).toMatchObject({ ready: true, refusals: [] });
    expect(await applied(space, batch.batchId)).toMatchObject({ import: 2, excluded: 3 });
    expect(await rowsOf(space)).toEqual([
      [kept, "-10"],
      [kept, "-20"],
    ]);
    expect(await madeAccounts(batch.batchId)).toBe(0);
    const history = (await call(space, "GET", "/v1/import/history")).json();
    expect(history.items[0].counts).toMatchObject({ import: 2, excluded: 3 });
    const back = await call(space, "POST", `/v1/import/batches/${batch.batchId}/rollback`, {});
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json().batch.state).toBe("rolled-back");
  });

  it("IMP-08@main-flows FR 13: every file skipped — the batch is applied, writes nothing, counts all rows left out, and rolls back", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [KEPT, LEFT], false);
    await decide(
      space,
      batch.batchId,
      batch.fileIds.map((f) => own(f, "skip")),
    );
    expect(await applied(space, batch.batchId)).toMatchObject({ import: 0, excluded: 5 });
    expect(await imported(space.householdId)).toEqual([]);
    expect(await madeAccounts(batch.batchId)).toBe(0);
    const back = await call(space, "POST", `/v1/import/batches/${batch.batchId}/rollback`, {});
    expect(back.statusCode, back.body).toBe(200);
  });

  it("IMP-15@main-flows FR 3: a skipped file read for an account is not written there, and is no earlier import or statement of it", async () => {
    const space = await newSpace();
    const first = await parsedBatch(space, [FOREIGN]);
    expect((await readinessOf(space, first.batchId)).refusals).toMatchObject([{ code: "confirm-account" }]);
    await decide(space, first.batchId, [own(first.fileIds[0]!, "skip")]);
    expect(await applied(space, first.batchId)).toMatchObject({ import: 0, excluded: 2 });
    expect(await imported(space.householdId)).toEqual([]);

    // The account takes the file's currency now; the same file is imported again: its rows are written.
    const account = accountsOf.get(`${space.householdId}/${space.eur}`)!;
    accountsOf.set(`${space.householdId}/${space.eur}`, {
      ...account,
      subaccounts: [
        ...account.subaccounts,
        { subaccountId: randomUUID(), currency: "USD", ledgerAccountId: randomUUID() },
      ],
    });
    const again = await parsedBatch(space, [FOREIGN]);
    const { rows } = await db.owner.query<{ previous_file_id: string | null }>(
      `SELECT previous_file_id FROM import_sessions.file_checks WHERE batch_id = $1`,
      [again.batchId],
    );
    expect(rows).toEqual([{ previous_file_id: null }]);
    expect(await applied(space, again.batchId)).toMatchObject({ import: 2 });
    expect(await imported(space.householdId, space.eur)).toHaveLength(2);
  });

  it("IMP-08@main-flows FR 13: a file imported by «Це мій наявний» stays an earlier import; a later skip of it hides nothing", async () => {
    const space = await newSpace();
    const key = `${space.householdId}/${space.eur}`;
    // A credit card: the own decision binds the file to it (it is read again for the card).
    accountsOf.set(key, { ...accountsOf.get(key)!, kind: "credit-card" });
    const first = await parsedBatch(space, [LEFT], false);
    await decide(space, first.batchId, [own(first.fileIds[0]!, "existing", { accountId: space.eur })]);
    await work(space.householdId);
    expect(await applied(space, first.batchId)).toMatchObject({ import: 3 });

    const skipped = await parsedBatch(space, [LEFT], false);
    await decide(space, skipped.batchId, [own(skipped.fileIds[0]!, "skip")]);
    expect(await applied(space, skipped.batchId)).toMatchObject({ import: 0, excluded: 3 });

    const again = await parsedBatch(space, [LEFT]);
    const { rows } = await db.owner.query<{ previous_file_id: string | null }>(
      `SELECT previous_file_id FROM import_sessions.file_checks WHERE batch_id = $1`,
      [again.batchId],
    );
    expect(rows).toEqual([{ previous_file_id: first.fileIds[0] }]);
    expect(await applied(space, again.batchId)).toMatchObject({ import: 0, "already-imported": 3 });
    expect(await imported(space.householdId)).toHaveLength(3);
  });
});
