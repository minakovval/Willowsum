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
async function readyBatch(space: Space) {
  const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
  return { ...batch, file: batch.fileIds[0]! };
}

/**
 * PR #1662 security review: the record table of made categories is the space's own in the database (row-level
 * security, not only the query's filter), the categories module re-checks the group at the apply (a service group is
 * refused even when no decision check ran), and the record names the group the category really went to.
 */
describe("sec1662: batch_created_categories isolation and the apply-time group check", () => {
  it("sec1662: batch_created_categories has forced row-level security; another space reads none of a batch's rows, even unfiltered", async () => {
    const { rows: rls } = await db.owner.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'import_sessions.batch_created_categories'::regclass",
    );
    expect(rls).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const space = await newSpace();
    const other = await newSpace();
    const b = await readyBatch(space);
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
      flag(b.file),
    ]);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    expect(await recorded(space.householdId)).toHaveLength(1);
    const seen = await db.databases
      .for("import-sessions")
      .inHousehold(other.householdId, (q) =>
        q.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM batch_created_categories WHERE batch_id = $1",
          [b.batchId],
        ),
      );
    expect(seen.rows[0]!.n).toBe("0");
  });

  it("sec1662: the categories module refuses a service group at the apply too (nothing made)", async () => {
    const space = await newSpace();
    const service = await systemGroup(space, "service");
    const made = await fileCategories.create(space.householdId, space.accountId, {
      id: randomUUID(),
      name: "Службова",
      group: { kind: "existing", id: service },
    });
    expect(made).toEqual({ kind: "invalid" });
    expect(await categoriesOf(space.householdId)).toEqual([]);
  });

  it("sec1662: the same derived id made twice is the first category, unchanged (a crashed apply's retry)", async () => {
    const space = await newSpace();
    const mine = await systemGroup(space, "expense");
    const id = randomUUID();
    const input = { id, name: "Двічі", group: { kind: "existing" as const, id: mine } };
    expect(await fileCategories.create(space.householdId, space.accountId, input)).toEqual({
      kind: "created",
      categoryId: id,
    });
    expect(
      await fileCategories.create(space.householdId, space.accountId, { ...input, name: "Інша назва" }),
    ).toEqual({ kind: "exists", categoryId: id });
    expect((await categoriesOf(space.householdId)).map((c) => [c.id, c.name, c.version])).toEqual([
      [id, "Двічі", 1],
    ]);
  });

  it("sec1662: a group gone between the decision and the apply stops the apply — no rows, no category", async () => {
    const space = await newSpace();
    const group = randomUUID();
    const seed = randomUUID();
    expect(
      (
        await fileCategories.create(space.householdId, space.accountId, {
          id: seed,
          name: "Тимчасова",
          group: { kind: "new", id: group, name: "Тимчасова група", type: "expense" },
        })
      ).kind,
    ).toBe("created");
    const b = await readyBatch(space);
    const res = await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Кава", { groupId: group }),
      flag(b.file),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    await db.owner.query("DELETE FROM categories.categories WHERE household_id = $1 AND id = $2", [
      space.householdId,
      seed,
    ]);
    await db.owner.query("DELETE FROM categories.category_groups WHERE household_id = $1 AND id = $2", [
      space.householdId,
      group,
    ]);
    const applied = await apply(space, b.batchId);
    expect(applied.statusCode, applied.body).toBe(422);
    expect(JSON.stringify(applied.json())).toContain("category-invalid");
    expect(await categoriesOf(space.householdId)).toEqual([]);
    const { rows } = await db.owner.query("SELECT 1 FROM transactions.transactions WHERE household_id = $1", [
      space.householdId,
    ]);
    expect(rows).toEqual([]);
  });

  // Non-blocking (G4 «Скасувати імпорт» reads this record): a refused apply leaves records for categories it never made;
  // when the person then changes the group of such a category, the retry makes it in the new group but the record keeps
  // the first group and `group_made`.
  it("sec1662: after a refused apply and a changed group, the record names the group the category is in", async () => {
    const space = await newSpace();
    const mine = await systemGroup(space, "expense");
    await fileCategories.create(space.householdId, space.accountId, {
      id: randomUUID(),
      name: "Хліб",
      group: { kind: "existing", id: mine },
    });
    const b = await readyBatch(space);
    // «Хліб» sorts first by its key and is refused (the space has the name) before «Кава» is made.
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Хліб", { groupId: mine }),
      category(b.file, "Кава", { groupId: mine }),
      flag(b.file),
    ]);
    expect((await apply(space, b.batchId)).statusCode).toBe(422);
    const changed = await decide(space, b.batchId, [
      { kind: "file-category", fileId: b.file, value: "Хліб", action: "skip" },
      category(b.file, "Кава", { newGroup: { name: "Кав'ярні", type: "expense" } }),
    ]);
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    const kava = (await categoriesOf(space.householdId)).find((c) => c.name === "Кава")!;
    const rec = (await recorded(space.householdId)).find((r) => r.category_id === kava.id)!;
    expect(rec.group_id).toBe(kava.group_id);
    expect(rec.group_made).toBe(true);
  });

  // PR #1662 confirmation: the record is rewritten only when the category is made now. A category already made by an
  // earlier (later refused) apply keeps the group it is in, even when the person then changes its group decision.
  it("sec1662: a category made by a refused apply keeps its recorded group after the decision's group changes", async () => {
    const space = await newSpace();
    const mine = await systemGroup(space, "expense");
    await fileCategories.create(space.householdId, space.accountId, {
      id: randomUUID(),
      name: "Кава",
      group: { kind: "existing", id: mine },
    });
    const b = await readyBatch(space);
    // «Хліб» sorts first by its key and is made (in a new group) before «Кава» is refused (the space has the name).
    await decide(space, b.batchId, [
      ownAccount(b.file),
      category(b.file, "Хліб", { newGroup: { name: "Пекарні", type: "expense" } }),
      category(b.file, "Кава", { groupId: mine }),
      flag(b.file),
    ]);
    expect((await apply(space, b.batchId)).statusCode).toBe(422);
    const made = (await categoriesOf(space.householdId)).find((c) => c.name === "Хліб")!;
    expect(made.group_id).not.toBe(mine);
    const changed = await decide(space, b.batchId, [
      category(b.file, "Хліб", { groupId: mine }),
      { kind: "file-category", fileId: b.file, value: "Кава", action: "skip" },
    ]);
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    const after = (await categoriesOf(space.householdId)).find((c) => c.name === "Хліб")!;
    expect(after.group_id).toBe(made.group_id);
    const rec = (await recorded(space.householdId)).find((r) => r.category_id === made.id)!;
    expect(rec.group_id).toBe(made.group_id);
    expect(rec.group_made).toBe(true);
  });
});
