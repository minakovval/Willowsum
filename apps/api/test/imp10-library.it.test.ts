import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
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
import {
  createImportRecipesLibrary,
  createImportRecipesReader,
  createImportRecipesServices,
  type ImportRecipesLibrary,
  type LibrarySource,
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
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { readTemplateSources, sampleFor } from "../scripts/lib/import-library.ts";

/**
 * IMP-10@poc a) (wave 2 row 54) on a real PostgreSQL through the real API and the real parse worker: the library of the
 * product team's templates is loaded from files by the deploy script's module entry (idempotent, versioned, audited);
 * a published template whose date range holds today is matched by the format's fingerprint, a user's template always
 * first; a user never reads, changes or deletes a library template. Every name, file and number is synthetic; the clock
 * is the test's.
 */
const WEB = "http://localhost:5173";
const START = Date.parse("2026-11-26T10:00:00Z");
let now = START;
const clock = { now: () => now };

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

function call(space: Space, method: "GET" | "POST" | "PUT" | "DELETE", url: string, body?: unknown) {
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

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** A statement whose figures agree (1 000,00 → 1 440,00 EUR). */
const CLEAN = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
  "20.03.2026;-60.00;Кава «Синтетична»",
  "Кінцевий залишок:;1440.00 EUR",
]);

async function batchWith(
  space: Space,
  bytes: Buffer,
  name = "berezen.csv",
): Promise<{ batchId: string; fileId: string }> {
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
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: ${name.endsWith(".xlsx") ? XLSX_TYPE : "text/csv"}\r\n\r\n`,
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
          recipes: createImportRecipesReader(db.databases.for("import-recipes"), clock),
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
let library: ImportRecipesLibrary;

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
  library = createImportRecipesLibrary(db.databases.for("import-recipes"), audit);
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
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes"), clock),
            accounts,
            keys,
          },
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

afterEach(async () => {
  now = START;
  await db.owner.query("DELETE FROM import_recipes.library_templates");
});

const LIBRARY_ENTITY = "import-recipes.library-template";

/** IMP-10 FR 11: the library's templates of the family's banks, one per format the bank gives (BBVA: account and loan). */
const BANK_TEMPLATES = [
  "monobank.card.csv",
  "revolut.account.csv",
  "bbva.account.xlsx",
  "bbva.loan.xlsx",
  "raiffeisen-ua.account.csv",
] as const;

/** A library template file for the format of CLEAN. */
function libraryFile(over: Record<string, unknown> = {}): LibrarySource {
  const key = String(over["key"] ?? "synthetic-bank-csv");
  return {
    file: `templates/${key}.json`,
    text: JSON.stringify({
      key,
      version: 1,
      status: "published",
      name: "Synthetic bank, CSV",
      institution: "Synthetic Bank",
      country: "UA",
      fingerprint,
      validFrom: "2026-01-01",
      validTo: null,
      autoApply: false,
      note: "",
      recipe: SIMPLE,
      ...over,
    }),
  };
}

async function libraryRows(): Promise<
  { key: string; version: number; state: string; loaded_at: Date; id: string }[]
> {
  const { rows } = await db.owner.query(
    "SELECT id, key, version, state, loaded_at FROM import_recipes.library_templates ORDER BY key, version",
  );
  return rows;
}

describe("IMP-10@poc FR 3, FR 5, FR 10: the load into the library table", () => {
  it("IMP-10@poc FR 3: the auto-apply flag is the file's own — stored as the file says, and changing it is a new version", async () => {
    await library.load([libraryFile({ key: "synthetic-auto", autoApply: true }), libraryFile()]);
    const flags = async () =>
      (
        await db.owner.query(
          "SELECT key, version, auto_apply FROM import_recipes.library_templates ORDER BY key, version",
        )
      ).rows;
    expect(await flags()).toEqual([
      { key: "synthetic-auto", version: 1, auto_apply: true },
      { key: "synthetic-bank-csv", version: 1, auto_apply: false },
    ]);
    await expect(library.load([libraryFile({ key: "synthetic-auto", autoApply: false })])).rejects.toThrow(
      /VERSION_CONTENT_CHANGED/,
    );
  });

  it("IMP-10@poc AC7: the load run again without changes creates 0 versions and changes no row", async () => {
    const first = await library.load([
      libraryFile(),
      libraryFile({ key: "synthetic-bank-xlsx", name: "Synthetic bank, XLSX" }),
    ]);
    expect(first.created).toHaveLength(2);
    const before = await libraryRows();
    const again = await library.load([
      libraryFile(),
      libraryFile({ key: "synthetic-bank-xlsx", name: "Synthetic bank, XLSX" }),
    ]);
    expect(again).toEqual({ created: [], replaced: [], unchanged: 2 });
    expect(await libraryRows()).toEqual(before);
    // No audit entry for a run that changed nothing.
    for (const row of before)
      expect(await audit.platformEntriesFor({ type: LIBRARY_ENTITY, id: row.id })).toHaveLength(1);
  });

  it("IMP-10@poc AC4: a changed file as the next version gives version 4 «опубліковано» and version 3 «замінено»", async () => {
    for (const version of [1, 2, 3]) await library.load([libraryFile({ version, note: `v${version}` })]);
    await library.load([libraryFile({ version: 4, note: "changed" })]);
    expect((await libraryRows()).map((r) => [r.version, r.state])).toEqual([
      [1, "replaced"],
      [2, "replaced"],
      [3, "replaced"],
      [4, "published"],
    ]);
  });

  it("IMP-10@poc FR 3: a changed file under the same version, a downgrade and a bad file fail and leave the table as it was", async () => {
    await library.load([libraryFile(), libraryFile({ version: 1, key: "synthetic-other" })]);
    await library.load([libraryFile({ version: 2, note: "2" })]);
    const before = await libraryRows();
    await expect(library.load([libraryFile({ version: 2, note: "edited" })])).rejects.toThrow(
      "VERSION_CONTENT_CHANGED",
    );
    await expect(library.load([libraryFile({ version: 1 })])).rejects.toThrow("VERSION_DOWNGRADE");
    // One bad file stops the whole run: the good one beside it is not loaded either.
    await expect(
      library.load([
        libraryFile({ key: "synthetic-fresh" }),
        libraryFile({ key: "synthetic-nofp", fingerprint: null }),
      ]),
    ).rejects.toThrow("templates/synthetic-nofp.json: REQUIRED at fingerprint («Відбиток»)");
    expect(await libraryRows()).toEqual(before);
  });

  it("IMP-10@poc FR 3: two deploys at the same moment load each version once", async () => {
    const files = [libraryFile(), libraryFile({ key: "synthetic-bank-xlsx" })];
    const results = await Promise.allSettled([library.load(files), library.load(files)]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect((await libraryRows()).map((r) => [r.key, r.version, r.state])).toEqual([
      ["synthetic-bank-csv", 1, "published"],
      ["synthetic-bank-xlsx", 1, "published"],
    ]);
    const created = results.flatMap((r) => (r.status === "fulfilled" ? r.value.created : []));
    expect(created).toHaveLength(2);
  });

  it("IMP-10@poc FR 10: each load writes entries with the key and version to the platform log, without the content", async () => {
    await library.load([libraryFile({ note: "SYNTHETIC-NOTE-1" })]);
    await library.load([libraryFile({ version: 2, note: "SYNTHETIC-NOTE-2", withdrawn: true })]);
    const [v1, v2] = await libraryRows();
    const first = await audit.platformEntriesFor({ type: LIBRARY_ENTITY, id: v1!.id });
    expect(first.map((e) => e.action)).toEqual(["create", "update"]);
    expect(first[0]!.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "key", after: "synthetic-bank-csv" }),
        expect.objectContaining({ field: "state", before: null, after: "published" }),
      ]),
    );
    expect(first[1]!.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "state", before: "published", after: "replaced" }),
      ]),
    );
    const second = await audit.platformEntriesFor({ type: LIBRARY_ENTITY, id: v2!.id });
    expect(second[0]!.changes).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "withdrawn", after: "true" })]),
    );
    expect(JSON.stringify([first, second])).not.toMatch(/SYNTHETIC-NOTE|fp1:/);
  });

  it("IMP-10@poc FR 3, FR 4: the table itself refuses a bad key, a missing fingerprint and a reversed range", async () => {
    const insert = (over: Record<string, string>) => {
      const row = {
        key: "'synthetic-x'",
        version: "1",
        state: "'published'",
        name: "'N'",
        institution: "'I'",
        country: "'UA'",
        schema_version: "1",
        recipe: "'{}'::jsonb",
        fingerprint: `'${fingerprint}'`,
        valid_from: "'2026-01-01'",
        valid_to: "NULL",
        auto_apply: "false",
        content_hash: `'${"a".repeat(64)}'`,
        ...over,
      };
      return db.owner.query(
        `INSERT INTO import_recipes.library_templates (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).join(", ")})`,
      );
    };
    await expect(insert({ key: "'AB'" })).rejects.toThrow(/key/);
    await expect(insert({ fingerprint: "NULL" })).rejects.toThrow(/fingerprint/);
    await expect(insert({ fingerprint: "'fp1:abc'" })).rejects.toThrow(/fingerprint/);
    await expect(insert({ valid_to: "'2025-01-01'" })).rejects.toThrow(/range/);
    await insert({});
    await expect(insert({ version: "2" })).rejects.toThrow(/one_published/);
  });
});

describe("IMP-10@poc FR 7: the matching of a file with the library", () => {
  it("IMP-10@poc AC2: a published template whose range holds today is matched to a file of its format", async () => {
    await library.load([libraryFile({ validFrom: "2026-01-01", validTo: "2026-12-31" })]);
    const [row] = await libraryRows();
    const space = await newSpace();
    expect(await parsedRecipe(space, null)).toMatchObject({ id: row!.id, format: "match", version: 1 });
    // The library template's use is not counted anywhere in the space, and auto-apply is off in the table.
    expect(await count("import_recipes.recipes WHERE household_id = $1", space.householdId)).toBe(0);
  });

  it("IMP-10@poc AC1: a template with the range 2024-01-01 – 2025-12-31 is not matched to a file loaded on 2026-10-26", async () => {
    await library.load([libraryFile({ validFrom: "2024-01-01", validTo: "2025-12-31" })]);
    now = Date.parse("2026-10-26T10:00:00Z");
    expect(await parsedRecipe(await newSpace(), null)).toBeNull();
  });

  it("IMP-10@poc FR 7: the range is inclusive and judged by the day in Kyiv — the last day matches, the next does not, an open end always", async () => {
    await library.load([libraryFile({ validFrom: "2026-11-26", validTo: "2026-11-26" })]);
    const space = await newSpace();
    now = Date.parse("2026-11-26T21:30:00Z"); // 23:30 in Kyiv: still the 26th
    expect(await parsedRecipe(space, null)).toMatchObject({ format: "match" });
    now = Date.parse("2026-11-26T22:30:00Z"); // 00:30 of the 27th in Kyiv
    expect(await parsedRecipe(space, null)).toBeNull();
    now = Date.parse("2026-11-25T12:00:00Z");
    expect(await parsedRecipe(space, null)).toBeNull();
  });

  it("IMP-10@poc AC3: with a user's template and a library template of the same fingerprint the user's template is applied", async () => {
    await library.load([libraryFile()]);
    const space = await newSpace();
    const mine = await saveTemplate(space, { fingerprint });
    expect(await parsedRecipe(space, null)).toMatchObject({ id: mine.id, format: "match" });
    // Another space without its own template gets the library's.
    const other = await newSpace();
    const [row] = await libraryRows();
    expect(await parsedRecipe(other, null)).toMatchObject({ id: row!.id });
  });

  it("IMP-10@poc FR 7: of several published templates of the format the highest version is matched", async () => {
    await library.load([libraryFile({ key: "synthetic-a", version: 1, note: "a" })]);
    await library.load([libraryFile({ key: "synthetic-a", version: 2, note: "a2" })]);
    await library.load([libraryFile({ key: "synthetic-b", version: 1, note: "b" })]);
    const rows = await libraryRows();
    const a2 = rows.find((r) => r.key === "synthetic-a" && r.version === 2)!;
    expect(await parsedRecipe(await newSpace(), null)).toMatchObject({ id: a2.id, version: 2 });
  });

  it("IMP-10@poc FR 3: a draft is never matched; its published successor is", async () => {
    await library.load([libraryFile({ status: "draft" })]);
    const space = await newSpace();
    expect(await parsedRecipe(space, null)).toBeNull();
    // A draft's id is not readable as «a template a parse used» either (the original's page).
    const [draft] = await libraryRows();
    const draftReader = createImportRecipesReader(db.databases.for("import-recipes"), clock);
    expect(await draftReader.forUsed(space.householdId, draft!.id)).toBeNull();
    await library.load([libraryFile({ version: 2, status: "published" })]);
    const published = (await libraryRows()).find((r) => r.state === "published")!;
    expect(await parsedRecipe(space, null)).toMatchObject({ id: published.id, version: 2 });
  });

  it("IMP-10@poc EC1: a template withdrawn from circulation is not matched by new files; a batch that applied it keeps it", async () => {
    await library.load([libraryFile()]);
    const space = await newSpace();
    const [v1] = await libraryRows();
    const batch = await batchWith(space, CLEAN);
    const parse = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: [{ fileId: batch.fileId }],
    });
    expect(parse.statusCode, parse.body).toBe(200);
    await work(space.householdId);
    const applied = (await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).json().files[0]
      .recipe;
    expect(applied).toMatchObject({ id: v1!.id, format: "match" });

    await library.load([libraryFile({ version: 2, withdrawn: true })]);
    expect(await parsedRecipe(space, null)).toBeNull();
    // The earlier batch still shows the version it applied, and its original is still readable through it.
    const kept = (await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).json().files[0]
      .recipe;
    expect(kept).toMatchObject({ id: v1!.id, format: "match" });
    const reader = createImportRecipesReader(db.databases.for("import-recipes"), clock);
    expect(await reader.forUsed(space.householdId, v1!.id)).toMatchObject({ id: v1!.id, version: 1 });
  });
});

describe("IMP-10@poc FR 1: library templates are global and read-only to users", () => {
  it("IMP-10@poc FR 1: a user's template never reaches the library and a user never sees, changes or deletes a library template", async () => {
    await library.load([libraryFile()]);
    const [row] = await libraryRows();
    const space = await newSpace();
    await saveTemplate(space, { name: "Synthetic bank, CSV", fingerprint });
    expect(await count("import_recipes.library_templates")).toBe(1);
    const list = (await call(space, "GET", "/v1/import/recipes")).json().items as { id: string }[];
    expect(list.map((i) => i.id)).not.toContain(row!.id);
    expect((await call(space, "GET", `/v1/import/recipes/${row!.id}`)).statusCode).toBe(404);
    expect((await call(space, "GET", `/v1/import/recipes/${row!.id}/versions`)).statusCode).toBe(404);
    const put = await update(space, row!.id, { expectedVersion: 1, fingerprint });
    expect(put.statusCode).toBe(404);
    expect((await call(space, "DELETE", `/v1/import/recipes/${row!.id}`)).statusCode).toBe(404);
    expect(
      (await call(space, "POST", `/v1/import/recipes/${row!.id}/versions/1/restore`, { expectedVersion: 1 }))
        .statusCode,
    ).toBe(404);
    expect(await libraryRows()).toEqual([row]);
    // A recipe a user chooses by the library's id is not found either: the explicit choice reads the space's templates only.
    const reader = createImportRecipesReader(db.databases.for("import-recipes"), clock);
    expect(await reader.forParse(space.householdId, row!.id)).toBeNull();
  });

  it("IMP-10@poc FR 1: there is no route to the library — the admin paths and a write to the library path are «not found»", async () => {
    const space = await newSpace();
    for (const [method, url] of [
      ["GET", "/admin/import-templates"],
      ["GET", "/v1/admin/import-templates"],
      ["POST", "/v1/import/library"],
      ["GET", "/v1/import/library"],
    ] as const) {
      const res = await call(space, method, url, method === "POST" ? {} : undefined);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });

  it("IMP-10@poc AC9: /admin/import-templates answers «not found» while the library works for the matching", async () => {
    await library.load([libraryFile()]);
    const space = await newSpace();
    expect((await call(space, "GET", "/admin/import-templates")).statusCode).toBe(404);
    expect(await parsedRecipe(space, null)).toMatchObject({ format: "match" });
  });
});

describe("IMP-10@poc FR 11: the templates of the family's banks", () => {
  it("IMP-10@poc AC10: the synthetic statements of monobank, Revolut, BBVA and Raiffeisen Україна, each uploaded to the import wizard, are each matched with a published library template of their bank", async () => {
    // The library as the deploy loads it: the repository's template files.
    await library.load(readTemplateSources());
    const rows = await db.owner.query<{ id: string; key: string; institution: string; state: string }>(
      "SELECT id, key, institution, state FROM import_recipes.library_templates",
    );
    const byKey = new Map(rows.rows.map((r) => [r.key, r]));
    const space = await newSpace();
    const institutions = new Set<string>();
    for (const key of BANK_TEMPLATES) {
      const sample = sampleFor(key)!;
      const batch = await batchWith(space, readFileSync(sample.path), sample.path.split("/").pop()!);
      const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
        files: [{ fileId: batch.fileId }],
      });
      expect(res.statusCode, res.body).toBe(200);
      await work(space.householdId);
      const file = (await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).json().files[0];
      expect(file.state, key).toBe("parsed");
      const template = byKey.get(key)!;
      expect(template.state, key).toBe("published");
      expect(file.recipe, key).toMatchObject({ id: template.id, format: "match", version: 1 });
      institutions.add(template.institution);
    }
    expect([...institutions].sort()).toEqual(["BBVA", "Raiffeisen Bank Ukraine", "Revolut", "monobank"]);
  }, 120_000);
});
