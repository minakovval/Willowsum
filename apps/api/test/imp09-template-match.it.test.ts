import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { fingerprintOf, isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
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
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-09@poc AC5 and FR 8 «Наступний файл того самого формату підбирає шаблон автоматично» on a real PostgreSQL through
 * the real API and the real parse worker: the parse view of a file carries its format (`format`: the fingerprint and the
 * signature it is the hash of), so «Зберегти як шаблон» sends it; the next file of that format uploaded into the
 * template's account is parsed with the template without the person choosing it. The signature holds no value of the
 * file. Every name and file is synthetic; the clock is the test's.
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

// Synthetic account numbers built so no real-looking literal sits in the source.
const IBAN_A = ["UA00", "0000", "0000", "0000", "0000", "0000", "4821"].join(" ");
const IBAN_B = ["UA00", "0000", "0000", "0000", "0000", "0000", "9999"].join(" ");

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/**
 * A statement whose second column the engine cannot name from its header («Рух коштів»): the person fixes the reading
 * with the rule editor. The preamble's value («Рахунок: UA00 …») must never reach the signature.
 */
const MARCH = text([
  `Рахунок:;${IBAN_A}`,
  "Дата;Рух коштів;Опис",
  "15.03.2026;500,00;Зарплата ТОВ «Вигадка»",
  "20.03.2026;-60,00;Кава «Синтетична»",
]);
/** The next month of the same format: other rows, other values in the preamble. */
const APRIL = text([
  `Рахунок:;${IBAN_B}`,
  "Дата;Рух коштів;Опис",
  "02.04.2026;-12,40;Хліб «Вигаданий»",
  "17.04.2026;500,00;Зарплата ТОВ «Вигадка»",
  "28.04.2026;-7,00;Кава «Синтетична»",
]);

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

describe("IMP-09@poc AC5: a template saved from the editor is applied to the next file of its format", () => {
  it("IMP-09@poc FR 8: the parse view carries the file's format — the signature and its fingerprint, no value of the file", async () => {
    const space = await newSpace();
    const file = await parsed(space, MARCH, space.eur, "berezen.csv");
    expect(file.state).toBe("parsed");
    expect(file.recipe).toBeNull();
    expect(file.format).toEqual({
      fingerprint: expect.stringMatching(/^fp1:[0-9a-f]{64}$/),
      signature: { version: 1, columns: 3, header: ["дата", "рух коштів", "опис"], labels: ["рахунок"] },
    });
    // The fingerprint is the hash of that signature: the server's own, not the browser's guess.
    expect(file.format!.fingerprint).toBe(fingerprintOf(file.format!.signature));
    const body = JSON.stringify(file.format);
    expect(body).not.toContain("4821");
    expect(body).not.toContain("Вигадка");
  });

  it("IMP-09@poc AC5: read without a template → fixed → saved with scope «рахунок» and the file's signature → the next file of the format in that account is parsed with it", async () => {
    const space = await newSpace();
    const first = await parsed(space, MARCH, space.eur, "berezen.csv");
    expect(first.recipe).toBeNull();
    const saved = await call(space, "POST", "/v1/import/recipes", {
      name: "Синтетичний банк, CSV",
      recipe: FIXED,
      signature: first.format!.signature,
      accountId: space.eur,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json()).toMatchObject({ scope: "account", fingerprint: first.format!.fingerprint });
    const next = await parsed(space, APRIL, space.eur, "kviten.csv");
    expect(next.state).toBe("parsed");
    expect(next.recipe).toMatchObject({ id: saved.json().id, format: "match" });
    expect(next.rowCount).toBe(3);
    expect(next.format!.fingerprint).toBe(first.format!.fingerprint);
  });

  it("IMP-09@poc FR 8: a template saved after another one was chosen by hand carries the file's own signature — the next file of the format is parsed with it", async () => {
    const space = await newSpace();
    // A template whose read skips the preamble: its own signature has no labels, unlike the file's read without one.
    const other = await call(space, "POST", "/v1/import/recipes", {
      name: "Без преамбули",
      recipe: { ...FIXED, file: { ...FIXED.file, skipRows: 1 } },
      signature: { version: 1, columns: 3, header: ["дата", "рух коштів", "опис"], labels: [] },
    });
    expect(other.statusCode, other.body).toBe(201);
    const batch = await batchWith(space, MARCH, "berezen.csv");
    const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: [{ fileId: batch.fileId, accountId: space.eur, recipeId: other.json().id }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    const view = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
    const first = (view.json().files as ParsedFile[])[0]!;
    expect(first.recipe).toMatchObject({ id: other.json().id, format: "match" });
    // The file's own format, as its read without a template finds it — not the chosen template's.
    expect(first.format!.signature).toEqual({
      version: 1,
      columns: 3,
      header: ["дата", "рух коштів", "опис"],
      labels: ["рахунок"],
    });
    const saved = await call(space, "POST", "/v1/import/recipes", {
      name: "Синтетичний банк, CSV",
      recipe: FIXED,
      signature: first.format!.signature,
      accountId: space.eur,
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json()).not.toMatchObject({ fingerprint: other.json().fingerprint });
    const next = await parsed(space, APRIL, space.eur, "kviten.csv");
    expect(next.recipe).toMatchObject({ id: saved.json().id, format: "match" });
    expect(next.rowCount).toBe(3);
  });

  it("IMP-09@poc FR 8: a template of scope «рахунок» is not applied to a file of another account; one of scope «простір» is", async () => {
    const space = await newSpace();
    const first = await parsed(space, MARCH, space.eur, "berezen.csv");
    await call(space, "POST", "/v1/import/recipes", {
      name: "Лише рахунок",
      recipe: FIXED,
      signature: first.format!.signature,
      accountId: space.eur,
    });
    expect((await parsed(space, APRIL, space.card, "kviten.csv")).recipe).toBeNull();
    const forSpace = await call(space, "POST", "/v1/import/recipes", {
      name: "Простір",
      recipe: FIXED,
      signature: first.format!.signature,
    });
    expect(forSpace.statusCode, forSpace.body).toBe(201);
    expect((await parsed(space, APRIL, space.card, "kviten.csv")).recipe).toMatchObject({
      id: forSpace.json().id,
      format: "match",
    });
  });

  it("IMP-09@poc FR 8: another space's parse view is «not found», a scoped member's is refused — neither shows the format", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const batch = await batchWith(space, MARCH, "berezen.csv");
    await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: [{ fileId: batch.fileId, accountId: space.eur }],
    });
    await work(space.householdId);
    const res = await call(stranger, "GET", `/v1/import/batches/${batch.batchId}/parse`);
    expect(res.statusCode).toBe(404);
    expect(leakText(res.body)).not.toContain("рух коштів");
    expect(leakText(res.body)).not.toContain("fp1:");
    const scoped = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`, undefined, true);
    expect(scoped.statusCode).not.toBe(200);
    expect(leakText(scoped.body)).not.toContain("рух коштів");
    expect(leakText(scoped.body)).not.toContain("fp1:");
    // The owner sees it.
    const own = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
    expect(own.json().files[0].format.signature.header).toEqual(["дата", "рух коштів", "опис"]);
  });
});
