import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { FULL_RECIPE } from "../src/modules/import-recipes/domain/recipe.test-helper.ts";
import {
  createImportRecipesReader,
  createImportRecipesServices,
  RECIPES_PER_SPACE,
  TEMPLATE_VERSIONS_KEPT,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-07@poc a) (wave 2 row 49) on a real PostgreSQL through the real API and the real parse worker: a saved recipe is
 * a template of scope «простір» or «рахунок» (FR 1), its name unique in its scope, at most 100 a space, the last 20
 * versions kept and restorable (FR 2); a save names the version it was made from (FR 3); a file of the template's format
 * is parsed with it automatically — the file's account's template first, then the space's (FR 6) — and its usage
 * is counted (FR 13). The accounts module is the test's port. Every name, file and number is synthetic; the clock is
 * the test's.
 */
const WEB = "http://localhost:5173";
const START = Date.parse("2026-11-26T10:00:00Z");
let now = START;
const clock = { now: () => now };
const SYNTHETIC_IBAN = FULL_RECIPE.account.value;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
const flags = fakeFlags();
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  /** Two EUR accounts of the space (the accounts port). */
  readonly eur: string;
  readonly card: string;
}

function addAccount(householdId: string, status: "active" | "closed" = "active"): string {
  const id = randomUUID();
  accountsOf.set(`${householdId}/${id}`, {
    accountId: id,
    kind: "current",
    status,
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return id;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId, eur: addAccount(householdId), card: addAccount(householdId) };
}

type As = { readonly role?: string; readonly userId?: string };

function call(
  space: Space,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  as: As = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...as }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const SIMPLE = { schemaVersion: 1, file: { delimiter: ";" } } as const;

async function saveTemplate(
  space: Space,
  body: {
    name?: string;
    recipe?: unknown;
    fingerprint?: string;
    signature?: unknown;
    accountId?: string | null;
  } = {},
): Promise<{ id: string; version: number }> {
  const res = await call(space, "POST", "/v1/import/recipes", {
    name: "Синтетичний банк",
    recipe: SIMPLE,
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { id: res.json().id as string, version: res.json().version as number };
}

const update = (space: Space, id: string, body: Record<string, unknown>) =>
  call(space, "PUT", `/v1/import/recipes/${id}`, { name: "Синтетичний банк", recipe: SIMPLE, ...body });

async function count(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** A statement whose figures agree (1 000,00 → 1 440,00 EUR). */
const CLEAN = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
  "20.03.2026;-60.00;Кава «Синтетична»",
  "Кінцевий залишок:;1440.00 EUR",
]);

async function batchWith(space: Space, bytes: Buffer): Promise<{ batchId: string; fileId: string }> {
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
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="berezen.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileId: (res.json().files as { id: string }[])[0]!.id };
}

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

/** Uploads CLEAN, parses it in the account without a chosen recipe and returns the file's recipe as the batch shows it. */
async function parsedRecipe(space: Space, accountId: string | null): Promise<unknown> {
  const batch = await batchWith(space, CLEAN);
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: [{ fileId: batch.fileId, ...(accountId ? { accountId } : {}) }],
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  return (await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).json().files[0].recipe;
}

let fingerprint: string;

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
  fingerprint = (await isolatedStatementParser().parse(new Uint8Array(CLEAN))).reading.format!.fingerprint;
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
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
        }),
        importRecipes: createImportRecipesServices({ keys, audit, clock, newId: randomUUID, accounts }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

afterEach(() => {
  now = START;
});

describe("IMP-07@poc FR 1: templates of scope «рахунок» and «простір»", () => {
  it("IMP-07@poc AC11: the Owner saves a template of scope «рахунок» for an account of the space", async () => {
    const space = await newSpace();
    const res = await call(space, "POST", "/v1/import/recipes", {
      name: "Картка, CSV",
      recipe: SIMPLE,
      accountId: space.card,
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({
      scope: "account",
      accountId: space.card,
      version: 1,
      stale: false,
      useCount: 0,
      lastUsedAt: null,
      updatedAt: new Date(START).toISOString(),
    });
    const list = await call(space, "GET", "/v1/import/recipes");
    expect(list.json().items[0]).toMatchObject({
      id: res.json().id,
      scope: "account",
      accountId: space.card,
    });
  });

  it("IMP-07@poc AC12: a template without an account is of scope «простір» and belongs to the space", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space);
    const got = await call(space, "GET", `/v1/import/recipes/${id}`);
    expect(got.json()).toMatchObject({ scope: "space", accountId: null, version: 1 });
    const { rows } = await db.owner.query<{ household_id: string; account_id: string | null }>(
      "SELECT household_id, account_id FROM import_recipes.recipes WHERE id = $1",
      [id],
    );
    expect(rows).toEqual([{ household_id: space.householdId, account_id: null }]);
  });

  it("IMP-07@poc FR 1: another space's or an unknown account is «not found»; a closed one is refused; nothing is saved", async () => {
    const space = await newSpace();
    const other = await newSpace();
    for (const accountId of [other.eur, randomUUID()]) {
      const res = await call(space, "POST", "/v1/import/recipes", { name: "Х", recipe: SIMPLE, accountId });
      expect(res.statusCode).toBe(404);
    }
    const closed = addAccount(space.householdId, "closed");
    const res = await call(space, "POST", "/v1/import/recipes", {
      name: "Х",
      recipe: SIMPLE,
      accountId: closed,
    });
    expect(res.json()).toMatchObject({ status: 409, code: "ACCOUNT_CLOSED" });
    expect(await count("import_recipes.recipes WHERE household_id = $1", space.householdId)).toBe(0);
  });

  it("IMP-07@poc AC10: a request from someone not of the space is «not found» and shows nothing of it", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const { id } = await saveTemplate(space, { name: "Секретний банк", recipe: FULL_RECIPE });
    for (const res of [
      await call(stranger, "GET", `/v1/import/recipes/${id}`),
      await update(stranger, id, { expectedVersion: 1 }),
      await call(stranger, "GET", `/v1/import/recipes/${id}/versions`),
      await call(stranger, "POST", `/v1/import/recipes/${id}/versions/1/restore`, { expectedVersion: 1 }),
      await call(stranger, "POST", "/v1/import/recipes", { name: "Х", recipe: SIMPLE, accountId: space.eur }),
    ]) {
      expect(res.statusCode, res.body).toBe(404);
      expect(leakText(res.body)).not.toContain("Секретний");
      expect(leakText(res.body)).not.toContain(id);
    }
    expect((await call(stranger, "GET", "/v1/import/recipes")).json().items).toEqual([]);
    expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json().version).toBe(1);
  });
});

describe("IMP-07@poc FR 2: names, the ceiling and versions", () => {
  it("IMP-07@poc FR 2: a name is unique within its scope and account (without case); another scope may repeat it", async () => {
    const space = await newSpace();
    await saveTemplate(space, { name: "Банк" });
    const again = await call(space, "POST", "/v1/import/recipes", { name: "БАНК", recipe: SIMPLE });
    expect(again.json()).toMatchObject({ status: 409, code: "TEMPLATE_NAME_TAKEN" });
    await saveTemplate(space, { name: "Банк", accountId: space.eur });
    await saveTemplate(space, { name: "Банк", accountId: space.card });
    const sameAccount = await call(space, "POST", "/v1/import/recipes", {
      name: "банк",
      recipe: SIMPLE,
      accountId: space.card,
    });
    expect(sameAccount.json().code).toBe("TEMPLATE_NAME_TAKEN");
    const other = await saveTemplate(space, { name: "Інший" });
    const rename = await update(space, other.id, { name: "Банк", expectedVersion: 1 });
    expect(rename.json().code).toBe("TEMPLATE_NAME_TAKEN");
    expect(await count("import_recipes.recipes WHERE household_id = $1", space.householdId)).toBe(4);
  });

  it(`IMP-07@poc AC7: a space with ${RECIPES_PER_SPACE} templates refuses one more with the limit (422 LIMIT_REACHED, never 402); the list still reads`, async () => {
    const space = await newSpace();
    await db.owner.query(
      `INSERT INTO import_recipes.recipes (household_id, id, name, schema_version, recipe, created_by)
       SELECT $1, gen_random_uuid(), 'Шаблон ' || i, 1, '{"schemaVersion":1}', $2
       FROM generate_series(1, $3::int) AS i`,
      [space.householdId, space.accountId, RECIPES_PER_SPACE],
    );
    const res = await call(space, "POST", "/v1/import/recipes", { name: "Ще один", recipe: SIMPLE });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "LIMIT_REACHED", limit: 100 });
    expect(await count("import_recipes.recipes WHERE household_id = $1", space.householdId)).toBe(100);
    expect((await call(space, "GET", "/v1/import/recipes")).statusCode).toBe(200);
  });

  it("IMP-07@poc AC9: a template with 5 versions — restoring version 2 makes version 6 with version 2's recipe", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space, { recipe: { schemaVersion: 1, file: { skipRows: 1 } } });
    for (let v = 2; v <= 5; v++) {
      now += 60_000;
      const res = await update(space, id, {
        recipe: { schemaVersion: 1, file: { skipRows: v } },
        expectedVersion: v - 1,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().version).toBe(v);
    }
    const versions = await call(space, "GET", `/v1/import/recipes/${id}/versions`);
    expect(versions.json().items.map((v: { version: number }) => v.version)).toEqual([5, 4, 3, 2, 1]);
    const restored = await call(space, "POST", `/v1/import/recipes/${id}/versions/2/restore`, {
      expectedVersion: 5,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({
      version: 6,
      recipe: { schemaVersion: 1, file: { skipRows: 2 } },
    });
    expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json().version).toBe(6);
    // A version never kept is «not found»; a restore from an outdated version is refused like a save.
    expect(
      (await call(space, "POST", `/v1/import/recipes/${id}/versions/9/restore`, { expectedVersion: 6 }))
        .statusCode,
    ).toBe(404);
    const stale = await call(space, "POST", `/v1/import/recipes/${id}/versions/1/restore`, {
      expectedVersion: 5,
    });
    expect(stale.json()).toMatchObject({ status: 409, code: "TEMPLATE_CHANGED", currentVersion: 6 });
  });

  it(`IMP-07@poc FR 2: only the last ${TEMPLATE_VERSIONS_KEPT} versions are kept`, async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space);
    for (let v = 2; v <= TEMPLATE_VERSIONS_KEPT + 3; v++) {
      const res = await update(space, id, {
        recipe: { schemaVersion: 1, file: { skipRows: v } },
        expectedVersion: v - 1,
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    const items = (await call(space, "GET", `/v1/import/recipes/${id}/versions`)).json().items as {
      version: number;
    }[];
    expect(items).toHaveLength(TEMPLATE_VERSIONS_KEPT);
    expect(items[0]!.version).toBe(TEMPLATE_VERSIONS_KEPT + 3);
    expect(items.at(-1)!.version).toBe(4);
    expect(await count("import_recipes.recipe_versions WHERE recipe_id = $1", id)).toBe(
      TEMPLATE_VERSIONS_KEPT,
    );
    // A deleted template goes with its versions.
    expect((await call(space, "DELETE", `/v1/import/recipes/${id}`)).statusCode).toBe(200);
    expect(await count("import_recipes.recipe_versions WHERE recipe_id = $1", id)).toBe(0);
  });
});

describe("IMP-07@poc FR 3: a save names the version it was made from", () => {
  it("IMP-07@poc AC8: the same template open in two windows — the second window's save of the old version is refused «Шаблон змінено, оновіть»", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space);
    const first = await update(space, id, {
      recipe: { schemaVersion: 1, file: { skipRows: 1 } },
      expectedVersion: 1,
    });
    expect(first.statusCode, first.body).toBe(200);
    const second = await update(space, id, {
      recipe: { schemaVersion: 1, file: { skipRows: 9 } },
      expectedVersion: 1,
    });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ code: "TEMPLATE_CHANGED", currentVersion: 2 });
    const got = (await call(space, "GET", `/v1/import/recipes/${id}`)).json();
    expect(got).toMatchObject({ version: 2, recipe: { file: { skipRows: 1 } } });
  });

  it("IMP-07@poc FR 3: two saves of the same version at once — one is the next version, the other is refused", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space);
    const both = await Promise.all([
      update(space, id, { recipe: { schemaVersion: 1, file: { skipRows: 1 } }, expectedVersion: 1 }),
      update(space, id, { recipe: { schemaVersion: 1, file: { skipRows: 2 } }, expectedVersion: 1 }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await count("import_recipes.recipe_versions WHERE recipe_id = $1", id)).toBe(2);
  });

  it("IMP-07@poc FR 3: an edited template that binds the account the same way without a value keeps the sealed one; the value never comes back", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space, { recipe: FULL_RECIPE });
    const loaded = (await call(space, "GET", `/v1/import/recipes/${id}`)).json();
    expect(loaded.recipe.account).toEqual({ by: "iban" });
    const res = await update(space, id, {
      recipe: { ...loaded.recipe, file: { ...loaded.recipe.file, skipRows: 4 } },
      expectedVersion: loaded.version,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ version: 2, accountValueLast4: "0000" });
    expect(leakText(res.body)).not.toContain(SYNTHETIC_IBAN);
    const { rows } = await db.owner.query<{ sealed: string }>(
      "SELECT account_value_sealed AS sealed FROM import_recipes.recipes WHERE id = $1",
      [id],
    );
    expect(await keys.open(space.householdId, "importRecipes.accountValue", rows[0]!.sealed)).toBe(
      SYNTHETIC_IBAN,
    );
    // Another binding without a value is still incomplete.
    const other = await update(space, id, {
      recipe: { schemaVersion: 1, account: { by: "mask" } },
      expectedVersion: 2,
    });
    expect(other.json()).toMatchObject({ code: "RECIPE_INVALID" });
  });

  it("IMP-07@poc FR 12: each change of a template is an audit entry with versions and counts, never the name or the rules", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space, { name: "Синтетичний банк «Вигадка»", recipe: FULL_RECIPE });
    await update(space, id, { name: "Синтетичний банк «Вигадка»", recipe: SIMPLE, expectedVersion: 1 });
    await call(space, "POST", `/v1/import/recipes/${id}/versions/1/restore`, { expectedVersion: 2 });
    const { rows } = await db.owner.query<{ action: string; changes: unknown }>(
      `SELECT action, changes FROM audit.entries WHERE household_id = $1 AND entity_type = 'import-recipes.recipe'
       ORDER BY occurred_at, action`,
      [space.householdId],
    );
    expect(rows.map((r) => r.action).sort()).toEqual(["create", "update", "update"]);
    const all = JSON.stringify(rows);
    expect(all).toContain('"restoredVersion"');
    expect(all).not.toContain("Вигадка");
    expect(all).not.toContain("UA00");
    expect(all).not.toContain("DD.MM");
  });
});

describe("IMP-07@poc FR 6: a file of a template's format is parsed with it (user templates; the library is a later part)", () => {
  it("IMP-07@poc AC1: a template of scope «рахунок» is applied to the next file of its format in that account; its use is counted", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space, { fingerprint, accountId: space.eur });
    now += 30 * 86_400_000;
    expect(await parsedRecipe(space, space.eur)).toMatchObject({
      id,
      format: "match",
      version: expect.any(Number),
    });
    const got = (await call(space, "GET", `/v1/import/recipes/${id}`)).json();
    expect(got).toMatchObject({ useCount: 1, lastUsedAt: new Date(now).toISOString() });
  });

  it("IMP-07@poc FR 6: the file's account's template comes before a newer one of the space; another account's template is never used", async () => {
    const space = await newSpace();
    const mine = await saveTemplate(space, { name: "Рахунок", fingerprint, accountId: space.eur });
    now += 60_000;
    const forSpace = await saveTemplate(space, { name: "Простір", fingerprint });
    now += 60_000;
    await saveTemplate(space, { name: "Картка", fingerprint, accountId: space.card });
    expect(await parsedRecipe(space, space.eur)).toMatchObject({
      id: mine.id,
      format: "match",
      version: expect.any(Number),
    });
    // A file without an account, or of an account without its own template: the space's template.
    expect(await parsedRecipe(space, null)).toMatchObject({
      id: forSpace.id,
      format: "match",
      version: expect.any(Number),
    });
  });

  it("IMP-07@poc FR 6: among the space's templates of the format the most recently updated is applied", async () => {
    const space = await newSpace();
    const older = await saveTemplate(space, { name: "Перший", fingerprint });
    now += 60_000;
    await saveTemplate(space, { name: "Другий", fingerprint });
    now += 60_000;
    const res = await update(space, older.id, { name: "Перший", fingerprint, expectedVersion: 1 });
    expect(res.statusCode, res.body).toBe(200);
    expect(await parsedRecipe(space, null)).toMatchObject({
      id: older.id,
      format: "match",
      version: expect.any(Number),
    });
  });

  it("IMP-07@poc FR 4, EC2: a template without a fingerprint is never applied automatically", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space);
    expect(await parsedRecipe(space, null)).toBeNull();
    expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json().useCount).toBe(0);
  });

  it("IMP-07@poc FR 5, EC1: a stale template (an older schema version) is never matched, and choosing it is refused until it is saved again", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space, { fingerprint });
    // A template of schema version 0 cannot be made today: the row is set as a previous engine would have left it.
    await db.owner.query("ALTER TABLE import_recipes.recipes DROP CONSTRAINT recipes_schema_version_check");
    try {
      await db.owner.query("UPDATE import_recipes.recipes SET schema_version = 0 WHERE id = $1", [id]);
      expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json().stale).toBe(true);
      expect(await parsedRecipe(space, null)).toBeNull();
      const batch = await batchWith(space, CLEAN);
      const chosen = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
        files: [{ fileId: batch.fileId, recipeId: id }],
      });
      expect(chosen.json()).toMatchObject({ status: 409, code: "TEMPLATE_STALE" });
      // Saved again from the editor (the current schema): applied again.
      const saved = await update(space, id, { fingerprint, expectedVersion: 1 });
      expect(saved.json()).toMatchObject({ stale: false, version: 2 });
      expect(await parsedRecipe(space, null)).toMatchObject({
        id,
        format: "match",
        version: expect.any(Number),
      });
    } finally {
      await db.owner.query("UPDATE import_recipes.recipes SET schema_version = 1 WHERE schema_version < 1");
      await db.owner.query(
        "ALTER TABLE import_recipes.recipes ADD CONSTRAINT recipes_schema_version_check CHECK (schema_version >= 1)",
      );
    }
  });
});

/** The same statement after the bank added a column «Баланс»: another fingerprint, header similarity 0.8. */
const WIDER = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис;Баланс",
  "15.03.2026;500.00;Зарплата ТОВ «Вигадка»;1500.00",
  "20.03.2026;-60.00;Кава «Синтетична»;1440.00",
  "Кінцевий залишок:;1440.00 EUR",
]);
/** Another bank's statement: nothing of its header is like CLEAN's. */
const OTHER = text([
  "Вхідний залишок:;1000.00 EUR",
  "Номер;Контрагент;Коментар;Курс;Комісія",
  "1;Вигадка;Зарплата;1;0.00",
  "Кінцевий залишок:;1000.00 EUR",
]);

async function signatureOf(bytes: Buffer): Promise<unknown> {
  return (await isolatedStatementParser().parse(new Uint8Array(bytes))).reading.format!.signature;
}

/** Parses `bytes` in the account without a chosen recipe and returns the file's recipe and its changed format. */
async function parsedFormat(
  space: Space,
  bytes: Buffer,
  accountId: string | null,
): Promise<{ recipe: unknown; changedFormat: unknown; body: string }> {
  const batch = await batchWith(space, bytes);
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: [{ fileId: batch.fileId, ...(accountId ? { accountId } : {}) }],
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  const got = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
  return {
    recipe: got.json().files[0].recipe,
    changedFormat: got.json().files[0].changedFormat,
    body: got.body,
  };
}

describe("IMP-07@poc FR 7: a similar but different format is never applied automatically", () => {
  it("IMP-07@poc AC2: the bank added a column (similarity 0.8) — the template is not applied and «Формат змінився» is shown with the similarity", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space, { signature: await signatureOf(CLEAN) });
    const got = await parsedFormat(space, WIDER, null);
    expect(got.recipe).toBeNull();
    expect(got.changedFormat).toEqual({ recipeId: id, similarity: 0.8 });
    expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json().useCount).toBe(0);
    // The same format as saved is still applied, with no changed-format hint.
    expect(await parsedFormat(space, CLEAN, null)).toMatchObject({
      recipe: { id, format: "match" },
      changedFormat: null,
    });
  });

  it("IMP-07@poc FR 7: a format below 0.5, another account's template and a template without a signature give no hint", async () => {
    const space = await newSpace();
    await saveTemplate(space, { name: "Лише відбиток", fingerprint });
    await saveTemplate(space, {
      name: "Чужий рахунок",
      signature: await signatureOf(CLEAN),
      accountId: space.card,
    });
    expect((await parsedFormat(space, WIDER, space.eur)).changedFormat).toBeNull();
    const alike = await saveTemplate(space, { name: "Простір", signature: await signatureOf(CLEAN) });
    expect((await parsedFormat(space, OTHER, null)).changedFormat).toBeNull();
    // The hint names the file's account's template as well as the space's.
    expect((await parsedFormat(space, WIDER, space.eur)).changedFormat).toEqual({
      recipeId: alike.id,
      similarity: 0.8,
    });
  });

  it("IMP-07@poc FR 4: the fingerprint is the hash of the signature; a different one is refused, a signature kept with its template and its versions", async () => {
    const space = await newSpace();
    const signature = await signatureOf(CLEAN);
    const refused = await call(space, "POST", "/v1/import/recipes", {
      name: "Не збігається",
      recipe: SIMPLE,
      fingerprint: `fp1:${"0".repeat(64)}`,
      signature: signature,
    });
    expect(refused.statusCode).toBe(422);
    expect(leakText(refused.body)).not.toContain("Залишок");
    const bad = await call(space, "POST", "/v1/import/recipes", {
      name: "Погана",
      recipe: SIMPLE,
      signature: { version: 1, columns: -1, header: [], labels: [] },
    });
    expect(bad.statusCode).toBe(400);
    const control = await call(space, "POST", "/v1/import/recipes", {
      name: "З керівним символом",
      recipe: SIMPLE,
      signature: { version: 1, columns: 1, header: ["дата\u0001"], labels: [] },
    });
    expect(control.statusCode).toBe(422);
    const { id } = await saveTemplate(space, { signature: signature });
    expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json().fingerprint).toBe(fingerprint);
    // An edit that leaves the fingerprint out keeps the signature; restoring a version brings its signature back.
    const saved = await update(space, id, { name: "Нова назва", expectedVersion: 1 });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await count("import_recipes.recipes WHERE id = $1 AND format_signature IS NOT NULL", id)).toBe(1);
    // Dropping the fingerprint drops the signature with it: no hint any more.
    const dropped = await update(space, id, { fingerprint: null, expectedVersion: 2 });
    expect(dropped.statusCode, dropped.body).toBe(200);
    expect(await count("import_recipes.recipes WHERE id = $1 AND format_signature IS NULL", id)).toBe(1);
    expect((await parsedFormat(space, WIDER, null)).changedFormat).toBeNull();
    const restored = await call(space, "POST", `/v1/import/recipes/${id}/versions/1/restore`, {
      expectedVersion: 3,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect((await parsedFormat(space, WIDER, null)).changedFormat).toEqual({ recipeId: id, similarity: 0.8 });
  });
});

describe("IMP-07@poc FR 7: the changed-format hint stays in the file's space and account (security review)", () => {
  it("IMP-07@poc FR 7: another space's similar template and another account's give no hint and their ids never appear", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const signature = await signatureOf(CLEAN);
    const theirs = await saveTemplate(other, { name: "Чужий простір", signature: signature });
    const card = await saveTemplate(mine, { name: "Картка", signature: signature, accountId: mine.card });
    const space = await parsedFormat(mine, WIDER, null);
    expect(space.changedFormat).toBeNull();
    expect(leakText(space.body)).not.toContain(theirs.id);
    expect(leakText(space.body)).not.toContain(card.id);
    const account = await parsedFormat(mine, WIDER, mine.eur);
    expect(account.changedFormat).toBeNull();
    expect(leakText(account.body)).not.toContain(theirs.id);
    expect(leakText(account.body)).not.toContain(card.id);
    // The other space still gets its own hint: the template is there, only out of reach.
    expect((await parsedFormat(other, WIDER, null)).changedFormat).toEqual({
      recipeId: theirs.id,
      similarity: 0.8,
    });
  });
});

describe("IMP-07@poc FR 4: a kept format signature holds no values of a file (security review)", () => {
  it("IMP-07@poc FR 4: a signature with a digit or «@» in a cell is refused and nothing is stored", async () => {
    const space = await newSpace();
    for (const signature of [
      { version: 1, columns: 1, header: ["дата"], labels: ["рахунок 0000 0000"] },
      { version: 1, columns: 1, header: ["olena@example.invalid"], labels: [] },
    ]) {
      const res = await call(space, "POST", "/v1/import/recipes", {
        name: "Зі значенням",
        recipe: SIMPLE,
        signature,
      });
      expect(res.statusCode).toBe(422);
      expect(leakText(res.body)).not.toContain("0000");
      expect(leakText(res.body)).not.toContain("example.invalid");
    }
    expect(await count("import_recipes.recipes WHERE household_id = $1", space.householdId)).toBe(0);
    // The parser's own signature is still taken as it is.
    expect((await saveTemplate(space, { signature: await signatureOf(CLEAN) })).id).toBeTruthy();
  });
});

describe("IMP-07@main-flows FR 1, AC1: a file whose account the space does not have yet", () => {
  it("IMP-07@main-flows AC1: a space template of the format is applied to a file without an account, though the space has account templates of the format", async () => {
    const space = await newSpace();
    await saveTemplate(space, { name: "Рахунок", fingerprint, accountId: space.eur });
    now += 60_000;
    const forSpace = await saveTemplate(space, { name: "Простір", fingerprint });
    now += 60_000;
    await saveTemplate(space, { name: "Картка", fingerprint, accountId: space.card });
    expect(await parsedRecipe(space, null)).toMatchObject({ id: forSpace.id, format: "match" });
  });

  it("IMP-07@main-flows FR 1: a file without an account never gets an account's template when the space has no template of its own", async () => {
    const space = await newSpace();
    await saveTemplate(space, { name: "Рахунок", fingerprint, accountId: space.eur });
    expect(await parsedRecipe(space, null)).toBeNull();
  });

  it("IMP-07@main-flows FR 1: a template of scope «рахунок» is saved only for an account of the space — one import has not made yet is refused", async () => {
    const space = await newSpace();
    const res = await call(space, "POST", "/v1/import/recipes", {
      name: "Синтетичний банк",
      recipe: SIMPLE,
      fingerprint,
      accountId: randomUUID(),
    });
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(await parsedRecipe(space, null)).toBeNull();
  });
});

describe("IMP-07@import FR 2, FR 4: who saves a template, and only from its current version", () => {
  const EDITOR = { role: "editor" } as const;
  const create = (space: Space, accountId: string | null, as: As) =>
    call(space, "POST", "/v1/import/recipes", { name: "Синтетичний банк", recipe: SIMPLE, accountId }, as);
  const current = async (space: Space, id: string) =>
    (await call(space, "GET", `/v1/import/recipes/${id}`)).json() as { version: number; scope: string };

  it("IMP-07@import AC13: a Viewer's attempt to create a template is refused and nothing is stored", async () => {
    const space = await newSpace();
    for (const accountId of [null, space.eur]) {
      const res = await create(space, accountId, { role: "viewer" });
      expect(res.statusCode, res.body).toBe(403);
    }
    expect(await count("import_recipes.recipes WHERE household_id = $1", space.householdId)).toBe(0);
  });

  it("IMP-07@import AC14: an Editor with the right to import into the account saves a template of scope «рахунок»", async () => {
    const space = await newSpace();
    const res = await create(space, space.eur, EDITOR);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ scope: "account", accountId: space.eur, version: 1 });
  });

  it("IMP-07@import AC15: an Editor's template of scope «простір» is refused; an Admin saves it", async () => {
    const space = await newSpace();
    const refused = await create(space, null, EDITOR);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(await count("import_recipes.recipes WHERE household_id = $1", space.householdId)).toBe(0);
    expect((await create(space, null, { role: "admin" })).statusCode).toBe(201);
  });

  it("IMP-07@import FR 2: an Editor changes, restores, moves and deletes account templates only — a «простір» template stays as it was", async () => {
    const space = await newSpace();
    const shared = await saveTemplate(space, { name: "Спільний" });
    const own = await saveTemplate(space, { name: "Рахунковий", accountId: space.eur });
    const base = { name: "Спільний", recipe: SIMPLE, expectedVersion: 1 };
    const url = `/v1/import/recipes/${shared.id}`;
    const ownUrl = `/v1/import/recipes/${own.id}`;
    for (const res of [
      await call(space, "PUT", url, base, EDITOR),
      // Into the Editor's own reach, and out of it: both directions need the right to the space's templates.
      await call(space, "PUT", url, { ...base, accountId: space.eur }, EDITOR),
      await call(space, "PUT", ownUrl, { ...base, accountId: null }, EDITOR),
      await call(space, "POST", `${url}/versions/1/restore`, { expectedVersion: 1 }, EDITOR),
      await call(space, "DELETE", url, undefined, EDITOR),
    ]) {
      expect(res.statusCode, res.body).toBe(403);
    }
    expect(await current(space, shared.id)).toMatchObject({ version: 1, scope: "space" });
    expect(await current(space, own.id)).toMatchObject({ version: 1, scope: "account" });

    const saved = await call(space, "PUT", ownUrl, { ...base, name: "Рахунковий" }, EDITOR);
    expect(saved.json()).toMatchObject({ version: 2, scope: "account" });
    const restore = `${ownUrl}/versions/1/restore`;
    const restored = await call(space, "POST", restore, { expectedVersion: 2 }, EDITOR);
    expect(restored.json()).toMatchObject({ version: 3 });
    expect((await call(space, "DELETE", ownUrl, undefined, EDITOR)).statusCode).toBe(200);
  });

  it("IMP-07@import FR 2: an Editor learns nothing of another space's template — «not found», never «forbidden»", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const { id } = await saveTemplate(space);
    const url = `/v1/import/recipes/${id}`;
    const body = { name: "Х", recipe: SIMPLE, expectedVersion: 1 };
    for (const res of [
      await call(other, "PUT", url, body, EDITOR),
      await call(other, "POST", `${url}/versions/1/restore`, { expectedVersion: 1 }, EDITOR),
      await call(other, "DELETE", url, undefined, EDITOR),
    ]) {
      expect(res.statusCode, res.body).toBe(404);
    }
  });

  it("IMP-07@import AC11, FR 4: two members edit the same template — the second's save of the old version is refused «Шаблон змінено, оновіть»", async () => {
    const space = await newSpace();
    const { id } = await saveTemplate(space);
    const body = { name: "Синтетичний банк", recipe: SIMPLE, expectedVersion: 1 };
    const url = `/v1/import/recipes/${id}`;
    const first = await call(space, "PUT", url, body, { role: "admin", userId: randomUUID() });
    expect(first.statusCode, first.body).toBe(200);
    const second = await call(space, "PUT", url, body);
    expect(second.json()).toMatchObject({ status: 409, code: "TEMPLATE_CHANGED", currentVersion: 2 });
    expect((await current(space, id)).version).toBe(2);
  });
});
