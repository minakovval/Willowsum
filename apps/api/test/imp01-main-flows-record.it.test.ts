import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  createFileAccountCreation,
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate, createCategoryCreationGate } from "../src/account-creation-gate.ts";
import { createFileCategoryCreation } from "../src/modules/categories/index.ts";
import { principalHeader } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * «Застосувати» (IMP-01@poc FR 11; IMP-04@poc FR 3, FR 4, FR 7, AC9, AC10; #637) on a real PostgreSQL through the real
 * API, the real parse worker and module transactions: nothing is written before the apply; the apply writes each row
 * once (batch, file, row) under the import lock of the account — also for two applies of one batch, or two batches of
 * one account, at once; a retry after a crash goes on where it stopped and writes nothing twice; another space and a
 * scoped member are «not found». Synthetic data only; the
 * clock is the test's.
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
let accounts: ReturnType<typeof createAccountDirectory>;
let accountsServices: AccountsServices;
let fileAccounts: ReturnType<typeof createFileAccountCreation>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  eur?: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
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
    files: batch.fileIds.map((fileId) => ({
      fileId,
      ...(withAccount && space.eur !== undefined ? { accountId: space.eur } : {}),
    })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

/** The space's `categories.tree`: its release flag and its plan feature (the gate of «Створити категорію», IMP-08 FR 9). */
const tree = { flag: true, plan: true };
let fileCategories: ReturnType<typeof createFileCategoryCreation>;
const manual = { flag: true, plan: true };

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
  accounts = createAccountDirectory(db.databases.for("accounts"));
  const ledger = createLedger(db.databases.for("ledger"));
  const serverParts = testParts(db, { clock, audit, keys });
  const servicesWith = (l: typeof ledger) =>
    serverParts.accounts({
      mergeTransactions: [],
      ledger: l,
    });
  accountsServices = servicesWith(ledger);
  const real = createFileAccountCreation(db.databases.for("accounts"), accountsServices);
  fileAccounts = {
    create: async (householdId, actor, input) => {
      return real.create(householdId, actor, input);
    },
    setOpeningBalance: (householdId, actor, accountId, balance) =>
      real.setOpeningBalance(householdId, actor, accountId, balance),
  };
  fileCategories = createFileCategoryCreation({
    db: db.databases.for("categories"),
    audit,
    newId: randomUUID,
    clock,
  });
  app = testServer(db, {
    importSessions: serverParts.importSessions({
      files,
      categoryCreation: createCategoryCreationGate({
        flags: { isEnabled: async (_h, f) => f !== "categories.tree" || tree.flag },
        entitlements: { isEnabled: async (_h, f) => f !== "categories.tree" || tree.plan },
      }),
      accountCreation: createAccountCreationGate({
        flags: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.flag },
        entitlements: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.plan },
      }),
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      apply: {
        transactions: createImportedTransactions(db.databases.for("transactions"), {
          accounts,
          ledger,
          audit,
          newId: randomUUID,
          now: clock.now,
        }),
        accounts: fileAccounts,
        categories: fileCategories,
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/**
 * IMP-08@main-flows FR 9, FR 10; IMP-16@main-flows FR 3 (G3 part 3): categories made within the batch at «Застосувати», on
 * a real PostgreSQL through the real API and the real categories module. Synthetic files.
 */
const SINGLE = text(["Дата;Опис;Сума;Валюта", "13.03.2026;Кава;-45.00;EUR", "14.03.2026;Хліб;-30.00;EUR"]);

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const flag = (fileId: string) => ({ kind: "flag", fileId, code: "balance-not-checked" });
const ownAccount = (fileId: string) => ({
  kind: "file-account",
  fileId,
  account: "own",
  action: "create",
  name: "Рахунок файлу",
});
const category = (fileId: string, value: string, extra: object = {}) => ({
  kind: "file-category",
  fileId,
  value,
  action: "create",
  ...extra,
});
const apply = (space: Space, batchId: string, scoped = false) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined, scoped);

async function categoriesOf(householdId: string) {
  const { rows } = await db.owner.query<{
    id: string;
    name: string;
    group_id: string;
    version: number;
    kind: string;
  }>(
    `SELECT id, name, group_id, version, kind FROM categories.categories
      WHERE household_id = $1 AND system_key IS NULL ORDER BY name`,
    [householdId],
  );
  return rows;
}
async function groupsOf(householdId: string) {
  const { rows } = await db.owner.query<{ id: string; name: string; kind: string }>(
    `SELECT id, name, kind FROM categories.category_groups WHERE household_id = $1 AND system_key IS NULL ORDER BY name`,
    [householdId],
  );
  return rows;
}
async function written(householdId: string) {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1`,
    [householdId],
  );
  return rows;
}
async function readyBatch(space: Space) {
  const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
  return { ...batch, file: batch.fileIds[0]! };
}
async function createdAccountIds(householdId: string) {
  const { rows } = await db.owner.query<{ account_id: string }>(
    `SELECT account_id FROM import_sessions.batch_created_accounts WHERE household_id = $1 ORDER BY account_id`,
    [householdId],
  );
  return rows.map((r) => r.account_id);
}
const history = (space: Space) => call(space, "GET", "/v1/import/history");

/**
 * IMP-01@main-flows FR 4, BUD-21@main-flows AC2 (server part): the history record of an applied batch names the accounts
 * and the categories the import made, and carries its own number of transactions. Synthetic data only.
 */
describe("IMP-01@main-flows FR 4: the record names the accounts and categories the import made", () => {
  it("IMP-01@main-flows FR 4: the record lists the made account and the made categories (with the file and the group), and the ids are the ones in the space", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      category(b.file, "Хліб", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      flag(b.file),
    ]);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    const res = await history(space);
    expect(res.statusCode, res.body).toBe(200);
    const item = res.json().items[0] as {
      createdAccounts: { fileId: string; accountId: string }[];
      createdCategories: { fileId: string; categoryId: string; groupId: string; groupMade: boolean }[];
    };
    expect(item.createdAccounts.map((a) => a.fileId)).toEqual([b.file]);
    expect(item.createdAccounts.map((a) => a.accountId)).toEqual(await createdAccountIds(space.householdId));
    const made = await categoriesOf(space.householdId);
    const groups = await groupsOf(space.householdId);
    expect(item.createdCategories.map((c) => c.categoryId).sort()).toEqual(made.map((c) => c.id).sort());
    expect(item.createdCategories.every((c) => c.fileId === b.file && c.groupMade)).toBe(true);
    expect(item.createdCategories.every((c) => c.groupId === groups[0]!.id)).toBe(true);
    // Only ids leave: no account name or category name is in the record.
    expect(leakText(res.body)).not.toContain("Рахунок файлу");
    expect(leakText(res.body)).not.toContain("Кав'ярні");
  });

  it("IMP-01@main-flows FR 4: another space's record never shows the made accounts and categories", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const b = await readyBatch(mine);
    await decide(mine, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Г", type: "expense" } }),
      flag(b.file),
    ]);
    expect((await apply(mine, b.batchId)).statusCode).toBe(200);
    const mineItem = (await history(mine)).json().items[0] as {
      createdAccounts: unknown[];
      createdCategories: unknown[];
    };
    expect(mineItem.createdAccounts).toHaveLength(1);
    expect(mineItem.createdCategories).toHaveLength(1);
    const asOther = await history(other);
    expect(asOther.json().items).toEqual([]);
  });
});

describe("IMP-01@main-flows FR 4: the record names each file's account", () => {
  const OTHER = text(["Дата;Опис;Сума;Валюта", "15.03.2026;Чай;-12.00;EUR"]);
  const own = (fileId: string, more: object) => ({ kind: "file-account", fileId, account: "own", ...more });
  const accountsOfFiles = async (space: Space, batchId: string) => {
    const items = (await history(space)).json().items as {
      batch: { id: string };
      files: { fileId: string; accountId: string | null }[];
    }[];
    const item = items.find((i) => i.batch.id === batchId)!;
    return new Map(item.files.map((f) => [f.fileId, f.accountId]));
  };
  const applied = async (space: Space, batchId: string, decisions: unknown[]) => {
    const saved = await decide(space, batchId, decisions);
    expect(saved.statusCode, saved.body).toBe(200);
    const res = await apply(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
  };

  it("IMP-01@main-flows FR 4: a file whose account the import made shows that account", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    await applied(space, b.batchId, [ownAccount(b.file), flag(b.file)]);
    const [made] = await createdAccountIds(space.householdId);
    expect((await accountsOfFiles(space, b.batchId)).get(b.file)).toBe(made);
  });

  it("IMP-01@main-flows FR 4: a file put into another file of the batch shows the same account", async () => {
    const space = await newSpace();
    const b = await parsedBatch(
      space,
      [
        { name: "odyn.csv", bytes: SINGLE },
        { name: "dva.csv", bytes: OTHER },
      ],
      false,
    );
    const [head, joined] = b.fileIds as [string, string];
    await applied(space, b.batchId, [
      ownAccount(head),
      own(joined, { action: "merge", intoFile: head }),
      flag(head),
      flag(joined),
    ]);
    const made = await createdAccountIds(space.householdId);
    expect(made).toHaveLength(1);
    const shown = await accountsOfFiles(space, b.batchId);
    expect(shown.get(head)).toBe(made[0]);
    expect(shown.get(joined)).toBe(made[0]);
  });

  it("IMP-01@main-flows FR 4: a file with none bound shows the existing account the person chose", async () => {
    const space = await newSpace();
    const first = await readyBatch(space);
    await applied(space, first.batchId, [ownAccount(first.file), flag(first.file)]);
    const [accountId] = await createdAccountIds(space.householdId);
    const second = await parsedBatch(space, [{ name: "dva.csv", bytes: OTHER }], false);
    const file = second.fileIds[0]!;
    await applied(space, second.batchId, [own(file, { action: "existing", accountId }), flag(file)]);
    expect((await accountsOfFiles(space, second.batchId)).get(file)).toBe(accountId);
  });
});

describe("BUD-21@main-flows AC2 (server): the record carries the import's own number of transactions", () => {
  it("BUD-21@main-flows AC2: transactions equals the rows written (2), and a scoped member sees no record", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [ownAccount(b.file), flag(b.file)]);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    const item = (await history(space)).json().items[0] as {
      transactions: number;
      batch: { rollbackUntil: string };
    };
    expect(item.transactions).toBe((await written(space.householdId)).length);
    expect(item.transactions).toBe(2);
    expect(item.batch.rollbackUntil).toBeTruthy();
    const scoped = await call(space, "GET", "/v1/import/history", undefined, true);
    expect([200, 403, 404]).toContain(scoped.statusCode);
    if (scoped.statusCode === 200) expect(scoped.json().items).toEqual([]);
  });
});
