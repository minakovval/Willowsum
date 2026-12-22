import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  createFileAccountCreation,
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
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
  createImportSessionsErasure,
  createImportSessionsCategoryUsage,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate, createCategoryCreationGate } from "../src/account-creation-gate.ts";
import { createFileCategoryCreation } from "../src/modules/categories/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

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
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  accounts = createAccountDirectory(db.databases.for("accounts"));
  const ledger = createLedger(db.databases.for("ledger"));
  const servicesWith = (l: typeof ledger) =>
    createAccountsServices({
      walletUsage: [],
      pendingPostings: [],
      mergeTransactions: [],
      ledger: l,
      liabilities: createLiabilities(db.databases.for("liabilities"), audit),
      keys,
      fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
      audit,
      clock,
      newId: randomUUID,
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
        allowedOrigins: new Set([WEB]),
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
async function systemGroup(space: Space, kind: "expense" | "service"): Promise<string> {
  // The system tree is written into the space the first time it is read: a made category does it.
  await fileCategories.groupUsable(space.householdId, randomUUID());
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM categories.category_groups WHERE household_id = $1 AND kind = $2 ORDER BY position LIMIT 1`,
    [space.householdId, kind],
  );
  return rows[0]!.id;
}
async function recorded(householdId: string) {
  const { rows } = await db.owner.query<{
    category_key: string;
    category_id: string;
    group_id: string;
    group_made: boolean;
  }>(
    `SELECT category_key, category_id, group_id, group_made FROM import_sessions.batch_created_categories
      WHERE household_id = $1 ORDER BY category_key`,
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

describe("IMP-08@main-flows FR 9, FR 10: categories made within the batch", () => {
  it("IMP-08@main-flows FR 9: «Створити категорію» makes nothing before «Застосувати»: no category, no group, no record", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    const res = await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      flag(b.file),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect(await categoriesOf(space.householdId)).toEqual([]);
    expect(await groupsOf(space.householdId)).toEqual([]);
    expect(await recorded(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 9, FR 10: the apply makes the category and its new group once under derived ids, in the space, and records both as made by the batch", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { name: "Кава та чай", newGroup: { name: "Кав'ярні", type: "expense" } }),
      category(b.file, "Хліб", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      flag(b.file),
    ]);
    const done = await apply(space, b.batchId);
    expect(done.statusCode, done.body).toBe(200);
    const made = await categoriesOf(space.householdId);
    expect(made.map((c) => [c.name, c.kind])).toEqual([
      ["Кава та чай", "expense"],
      ["Хліб", "expense"],
    ]);
    const groups = await groupsOf(space.householdId);
    expect(groups.map((g) => g.name)).toEqual(["Кав'ярні"]);
    expect(made.every((c) => c.group_id === groups[0]!.id)).toBe(true);
    const rec = await recorded(space.householdId);
    expect(rec.map((r) => r.category_id).sort()).toEqual(made.map((c) => c.id).sort());
    expect(rec.every((r) => r.group_made && r.group_id === groups[0]!.id)).toBe(true);
    expect(await written(space.householdId)).toHaveLength(2);
  });

  it("IMP-08@main-flows FR 9: a category in an existing group of the space is recorded without a made group", async () => {
    const space = await newSpace();
    const group = await systemGroup(space, "expense");
    const b = await readyBatch(space);
    const res = await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Хобі-комора", { groupId: group }),
      flag(b.file),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    expect((await categoriesOf(space.householdId)).map((c) => [c.name, c.group_id])).toEqual([
      ["Хобі-комора", group],
    ]);
    expect((await recorded(space.householdId)).map((r) => [r.group_id, r.group_made])).toEqual([
      [group, false],
    ]);
    expect(await groupsOf(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 10: a retried apply and two applies at once make each category once", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      category(b.file, "Хліб", { newGroup: { name: "Пекарні", type: "expense" } }),
      flag(b.file),
    ]);
    const both = await Promise.all([apply(space, b.batchId), apply(space, b.batchId)]);
    expect(both.some((r) => r.statusCode === 200)).toBe(true);
    const again = await apply(space, b.batchId);
    expect([200, 409]).toContain(again.statusCode);
    expect(await categoriesOf(space.householdId)).toHaveLength(2);
    expect(await groupsOf(space.householdId)).toHaveLength(2);
    expect(await recorded(space.householdId)).toHaveLength(2);
    expect(await written(space.householdId)).toHaveLength(2);
  });

  it("IMP-08@main-flows FR 10: ids are derived — the same label of the same file and batch is the same category; another batch makes another", async () => {
    const space = await newSpace();
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const b = await readyBatch(space);
      await decide(space, b.batchId, [
        ownAccount(b.file),
        category(b.file, "  кава ", { name: `Кава ${i}`, newGroup: { name: `Група ${i}`, type: "income" } }),
        flag(b.file),
      ]);
      expect((await apply(space, b.batchId)).statusCode).toBe(200);
      ids.push(...(await recorded(space.householdId)).map((r) => r.category_id));
    }
    expect(new Set(ids).size).toBe(2);
    expect((await categoriesOf(space.householdId)).map((c) => c.kind)).toEqual(["income", "income"]);
  });

  it("IMP-16@main-flows FR 3: the batch lists the categories it made; another space's batch and a scoped member get «not found»", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      flag(b.file),
    ]);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    const url = `/v1/import/batches/${b.batchId}/created-categories`;
    const list = await call(space, "GET", url);
    expect(list.statusCode, list.body).toBe(200);
    const body = list.json() as { categories: { fileId: string; categoryId: string; groupMade: boolean }[] };
    expect(body.categories.map((c) => [c.fileId, c.groupMade])).toEqual([[b.file, true]]);
    expect(body.categories[0]!.categoryId).toBe((await categoriesOf(space.householdId))[0]!.id);
    expect((await call(other, "GET", url)).statusCode).toBe(404);
    expect((await call(space, "GET", url, undefined, true)).statusCode).toBe(404);
  });

  it("IMP-08@main-flows FR 9, IMP-01@main-flows FR 1: a name the space has already (or a group it has) stops the apply — nothing of the batch is written, the existing category is not changed", async () => {
    const space = await newSpace();
    const group = await systemGroup(space, "expense");
    const existing = randomUUID();
    expect(
      (
        await fileCategories.create(space.householdId, space.accountId, {
          id: existing,
          name: "Кава",
          group: { kind: "existing", id: group },
        })
      ).kind,
    ).toBe("created");
    const before = (await categoriesOf(space.householdId))[0]!;
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "кава", { name: "КАВА", groupId: group }),
      flag(b.file),
    ]);
    const refused = await apply(space, b.batchId);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().code).toBe("IMPORT_ROWS_REFUSED");
    expect(JSON.stringify(refused.json())).toContain("category-duplicate");
    expect(await categoriesOf(space.householdId)).toEqual([before]);
    expect(await written(space.householdId)).toEqual([]);
    // Taking the category instead («Пропустити») lets the batch go on.
    const again = await decide(space, b.batchId, [
      { kind: "file-category", fileId: b.file, value: "кава", action: "skip" },
    ]);
    expect(again.statusCode, again.body).toBe(200);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    expect(await categoriesOf(space.householdId)).toEqual([before]);
  });

  it("IMP-08@main-flows FR 9: a decision with both groups, none, a group of another space or a service group is refused before anything is stored", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const mine = await systemGroup(space, "expense");
    const service = await systemGroup(space, "service");
    const theirs = await systemGroup(other, "expense");
    const b = await readyBatch(space);
    const newGroup = { name: "Нова", type: "expense" };
    for (const extra of [{ groupId: mine, newGroup }, {}, { groupId: theirs }, { groupId: service }]) {
      const res = await decide(space, b.batchId, [category(b.file, "Кава", extra)]);
      expect(res.statusCode, JSON.stringify(extra)).toBe(422);
      expect(JSON.stringify(res.json())).toContain("CATEGORY_INVALID");
    }
    const tooLong = await decide(space, b.batchId, [
      category(b.file, "Кава", { name: "Я".repeat(61), newGroup }),
    ]);
    expect(tooLong.statusCode).toBe(422);
    const listed = await call(space, "GET", `/v1/import/batches/${b.batchId}/decisions`);
    expect((listed.json().decisions as unknown[]).length).toBe(0);
  });

  it("IMP-08@main-flows FR 9: a scoped member can neither decide nor apply a category (permission at both)", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    const res = await call(
      space,
      "POST",
      `/v1/import/batches/${b.batchId}/decisions`,
      { decisions: [category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } })] },
      true,
    );
    expect([403, 404]).toContain(res.statusCode);
    expect([403, 404]).toContain((await apply(space, b.batchId, true)).statusCode);
    expect(await categoriesOf(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 9: another space's group id is no group here; the same ids in two spaces make each space its own category", async () => {
    const a = await newSpace();
    const b2 = await newSpace();
    const id = randomUUID();
    const group = await systemGroup(a, "expense");
    const made = await fileCategories.create(a.householdId, a.accountId, {
      id,
      name: "Одна",
      group: { kind: "existing", id: group },
    });
    expect(made.kind).toBe("created");
    const foreign = await fileCategories.create(b2.householdId, b2.accountId, {
      id: randomUUID(),
      name: "Інша",
      group: { kind: "existing", id: group },
    });
    expect(foreign).toEqual({ kind: "invalid" });
    expect(await categoriesOf(b2.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 9: flag off: «create» is refused 403 at the decision (nothing stored); «skip» still works", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    tree.flag = false;
    try {
      const refused = await decide(space, b.batchId, [
        category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      ]);
      expect(refused.statusCode, refused.body).toBe(403);
      const skip = await decide(space, b.batchId, [
        { kind: "file-category", fileId: b.file, value: "Кава", action: "skip" },
      ]);
      expect(skip.statusCode, skip.body).toBe(200);
    } finally {
      tree.flag = true;
    }
  });

  it("IMP-08@main-flows FR 9: plan feature off: «create» is refused 402 at the decision", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    tree.plan = false;
    try {
      const refused = await decide(space, b.batchId, [
        category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      ]);
      expect(refused.statusCode, refused.body).toBe(402);
      expect(refused.json().code).toBe("PLAN_LIMIT_REACHED");
    } finally {
      tree.plan = true;
    }
  });

  it("IMP-08@main-flows FR 9: the apply asks again: the flag turned off between the decision and the apply refuses 403, makes nothing; on again, it applies", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      flag(b.file),
    ]);
    tree.flag = false;
    try {
      const refused = await apply(space, b.batchId);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(await categoriesOf(space.householdId)).toEqual([]);
      expect(await written(space.householdId)).toEqual([]);
    } finally {
      tree.flag = true;
    }
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    expect(await categoriesOf(space.householdId)).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 9: a batch already applied returns its stored result even when the flag is off now (nothing is made)", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      flag(b.file),
    ]);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    tree.flag = false;
    try {
      const again = await apply(space, b.batchId);
      expect(again.statusCode, again.body).toBe(200);
      expect(again.json().first).toBe(false);
    } finally {
      tree.flag = true;
    }
    expect(await categoriesOf(space.householdId)).toHaveLength(1);
  });

  it("NFR-12@poc FR 3, IMP-08@main-flows FR 9: erasure of the space empties the batch's record of made categories (and leaves another space's)", async () => {
    const space = await newSpace();
    const other = await newSpace();
    for (const sp of [space, other]) {
      const b = await readyBatch(sp);
      await decide(sp, b.batchId, [
        ownAccount(b.file),
        category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
        flag(b.file),
      ]);
      expect((await apply(sp, b.batchId)).statusCode).toBe(200);
      expect(await recorded(sp.householdId)).toHaveLength(1);
    }
    await createImportSessionsErasure(db.databases.for("import-sessions")).eraseHousehold(space.householdId);
    expect(await recorded(space.householdId)).toEqual([]);
    expect(await recorded(other.householdId)).toHaveLength(1);
  });

  it("BUD-01@poc FR 12, IMP-08@main-flows FR 9: the batch's record of made categories never holds a category (its deletion is not blocked)", async () => {
    const space = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      flag(b.file),
    ]);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    const ids = (await recorded(space.householdId)).map((r) => r.category_id);
    expect(ids).toHaveLength(1);
    const usage = createImportSessionsCategoryUsage(db.databases.for("import-sessions"));
    expect(usage.module).toBe("import-sessions");
    expect([...(await usage.used!(space.householdId, ids))]).toEqual([]);
    expect(usage.transactions).toBeUndefined();
    expect(usage.holds).toBeUndefined();
  });
});
