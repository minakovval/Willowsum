import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  createImportRecipesReader,
  createImportRecipesServices,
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
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of #893 (IMP-09@poc FR 8): the format signature kept in the clear in `file_parses.format_signature` and
 * returned by `GET …/parse` holds no value of the file — also when a chosen template's header row is a row of data in
 * this file (the rows themselves are only ever sealed) — and a file whose header does not fit the parse view's contract
 * still parses and still has a parse view. Real PostgreSQL, real API, real parse worker; every name and file is synthetic.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-26T10:00:00Z");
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
  readonly card: string;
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
  return { accountId, householdId, eur: addAccount(householdId), card: addAccount(householdId) };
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

/** The recipe the person built in the editor: the second column is «Сума», the decimal separator a comma. */
const FIXED = {
  schemaVersion: 1,
  file: { delimiter: ";", headerRow: 2 },
  columns: [
    { column: 1, role: "date" },
    { column: 2, role: "amount" },
    { column: 3, role: "description" },
  ],
  dates: { format: "DD.MM.YYYY", order: "dmy" },
  numbers: { decimalSeparator: ",", thousandsSeparator: " " },
} as const;

async function batchWith(
  space: Space,
  bytes: Buffer,
  name: string,
): Promise<{ batchId: string; fileId: string }> {
  const created = await call(space, "POST", "/v1/import/batches", {});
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
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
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

interface ParsedFile {
  readonly fileId: string;
  readonly state: string;
  readonly rowCount: number | null;
  readonly recipe: { id: string; format: string } | null;
  readonly format?: {
    fingerprint: string;
    signature: { version: 1; columns: number; header: string[]; labels: string[] };
  } | null;
}

/** Uploads and parses one file into `accountId` without a chosen recipe; the file as the parse view shows it. */
async function parsed(space: Space, bytes: Buffer, accountId: string, name: string): Promise<ParsedFile> {
  const batch = await batchWith(space, bytes, name);
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: [{ fileId: batch.fileId, accountId }],
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  const view = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
  expect(view.statusCode, view.body).toBe(200);
  return (view.json().files as ParsedFile[])[0]!;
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

describe("#893 security: the format signature in the clear", () => {
  it("IMP-09@poc FR 8: a chosen template whose header row is a row of data in this file keeps no word of that row", async () => {
    const space = await newSpace();
    const saved = await call(space, "POST", "/v1/import/recipes", {
      name: "Синтетичний",
      recipe: FIXED,
      accountId: null,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    // No preamble: the template's header row (2) is the first row of data.
    const bytes = text([
      "Дата;Рух коштів;Опис",
      "15.03.2026;500,00;Зарплата ТОВ «Вигадка»",
      "20.03.2026;-60,00;Кава «Синтетична»",
    ]);
    const batch = await batchWith(space, bytes, "bez-shapky.csv");
    const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: [{ fileId: batch.fileId, accountId: space.eur, recipeId: saved.json().id }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    const view = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
    expect(view.statusCode, view.body).toBe(200);
    const file = view.json().files[0];
    expect(file.state).toBe("parsed");
    expect(JSON.stringify(file.format ?? null).toLowerCase()).not.toContain("вигадка");
  });

  it("IMP-09@poc FR 8: a chosen template made for this read of a row of data — the kept signature is the file's own header, no word of that row", async () => {
    const space = await newSpace();
    // The template's fingerprint is the one its read of this file gives (header row 2 = the first row of data), so the
    // chosen read matches it; the signature kept is still the file's read without a template.
    const saved = await call(space, "POST", "/v1/import/recipes", {
      name: "Синтетичний",
      recipe: FIXED,
      signature: { version: 1, columns: 3, header: ["", "", "зарплата тов вигадка"], labels: [] },
      accountId: null,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const bytes = text([
      "Дата;Рух коштів;Опис",
      "15.03.2026;500,00;Зарплата ТОВ «Вигадка»",
      "20.03.2026;-60,00;Кава «Синтетична»",
    ]);
    const batch = await batchWith(space, bytes, "bez-shapky.csv");
    const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: [{ fileId: batch.fileId, accountId: space.eur, recipeId: saved.json().id }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    const view = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
    expect(view.statusCode, view.body).toBe(200);
    const file = view.json().files[0];
    expect(file.state).toBe("parsed");
    expect(file.recipe).toMatchObject({ id: saved.json().id, format: "match" });
    expect(file.format.signature).toEqual({
      version: 1,
      columns: 3,
      header: ["дата", "рух коштів", "опис"],
      labels: [],
    });
    expect(JSON.stringify(file.format).toLowerCase()).not.toContain("вигадка");
    expect(JSON.stringify(file.format).toLowerCase()).not.toContain("зарплата");
  });

  it("IMP-09@poc FR 8: a header cell over 200 characters — the file is parsed and its parse view answers", async () => {
    const space = await newSpace();
    const bytes = text([`Дата;Сума;${"а".repeat(250)}`, "15.03.2026;500,00;x", "20.03.2026;-60,00;y"]);
    const file = await parsed(space, bytes, space.eur, "dovga-kolonka.csv");
    expect(file.state).toBe("parsed");
    expect(file.format).toBeNull();
  });

  it("IMP-09@poc FR 8: a header over the column's 128 KiB check — the parse ends", async () => {
    const space = await newSpace();
    const wide = Array.from({ length: 5 }, () => "а".repeat(30_000)).join(";");
    const bytes = text([`Дата;Сума;${wide}`, "15.03.2026;500,00;x;y;z;u;v", "20.03.2026;-60,00;y;y;z;u;v"]);
    const file = await parsed(space, bytes, space.eur, "shyroka.csv");
    expect(file.state).toBe("parsed");
  });
});
