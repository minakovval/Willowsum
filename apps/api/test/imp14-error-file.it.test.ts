import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as ImportDomain0 from "../src/modules/import-sessions/domain/index.ts";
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
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

// The row cap (100 000) is injected for one test: the module's own `errorFileCsv` takes `max`.
type ImportDomain = typeof ImportDomain0;
const cap = vi.hoisted(() => ({ max: undefined as number | undefined }));
vi.mock("../src/modules/import-sessions/domain/index.ts", async (original) => {
  const actual: ImportDomain = await original();
  return {
    ...actual,
    errorFileCsv: (
      rows: Parameters<ImportDomain["errorFileCsv"]>[0],
      options: Parameters<ImportDomain["errorFileCsv"]>[1],
    ) => actual.errorFileCsv(rows, cap.max === undefined ? options : { ...options, max: cap.max }),
  };
});

/**
 * The error file of an import (IMP-14@poc FR 1–3, AC1, AC3) on a real PostgreSQL through the real API and the real
 * parse worker: the rows of an applied batch's file that cannot be written, as a CSV behind a signed link of 15 minutes.
 * Synthetic data only; the clock is the test's. The fixtures are those of the apply's test.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
// A synthetic IBAN built so no real-looking literal sits in the source.
const OTHER_IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");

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

/** 1 000,00 → 1 440,00 EUR, its figures agree: nothing to review with its account. */
const CLEAN = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
  `20.03.2026;-60.00;Переказ на ${OTHER_IBAN}`,
  "Кінцевий залишок:;1440.00 EUR",
]);

async function batchWith(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const created = await call(space, "POST", "/v1/import/batches", {});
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
  parts: readonly { name: string; bytes: Buffer }[] = [{ name: "berezen.csv", bytes: CLEAN }],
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

const ERRORS = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  '15.04.2026;-10.5555;=HYPERLINK("http://x.invalid","a")',
  "16.04.2026;-3.00;Кава",
  "17.04.2026;-7.12345;@синтетика, з комою",
  "Кінцевий залишок:;979.32105 EUR",
]);

const linkOf = (space: Space, batchId: string, fileId: string, scoped = false) =>
  call(space, "POST", `/v1/import/batches/${batchId}/files/${fileId}/errors/link`, undefined, scoped);

/** An applied batch whose rows 3 and 5 cannot be written (too many decimals) and are excluded by the person. */
async function appliedWithErrors(space: Space) {
  const batch = await parsedBatch(space, [{ name: "kviten.csv", bytes: ERRORS }]);
  const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: [
      ...[3, 5].map((row) => ({ kind: "row", fileId: batch.fileIds[0], row, action: "exclude" })),
      // The statement's cells that start with a formula character are flagged (NFR-15); the person confirms them.
      { kind: "flag", fileId: batch.fileIds[0], code: "formula-cells" },
    ],
  });
  expect(decided.statusCode, decided.body).toBe(200);
  const applied = await apply(space, batch.batchId);
  expect(applied.statusCode, applied.body).toBe(200);
  return batch;
}

describe("IMP-14@poc the error file of an import", () => {
  it("IMP-14@poc FR 1, FR 2, FR 3, AC1: the file holds exactly the rows that failed, with their numbers, the reason in the language and the values; the link is signed for 15 minutes", async () => {
    const space = await newSpace();
    const batch = await appliedWithErrors(space);
    const link = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    expect(link.statusCode, link.body).toBe(200);
    expect(link.json().rows).toBe(2);
    expect(Date.parse(link.json().expiresAt) - clock.now()).toBe(15 * 60 * 1000);
    const res = await call(space, "GET", `/v1/import/error-files/${link.json().token}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    const bytes = res.rawPayload;
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = bytes.subarray(3).toString("utf8").split("\r\n");
    expect(lines[0]).toContain("Номер рядка");
    expect(
      lines[1]!.startsWith(
        '3,amount,too-precise,"знаків після коми більше, ніж має валюта",2026-04-15,\'-10.5555,EUR,',
      ),
    ).toBe(true);
    expect(lines[2]!.startsWith("5,amount,too-precise,")).toBe(true);
    expect(lines[1]).toContain(batch.batchId);
    // A row that was imported (row 4) is not in the file; the statement's own balances are none of its rows.
    expect(lines.filter((l) => l.length > 0)).toHaveLength(3);
    expect(lines.join("\n")).not.toContain("Кава");
  });

  it("IMP-01@poc FR 9, IMP-14@poc FR 1: the history record counts per file the rows of its error file — 2 here, 0 for a file without one", async () => {
    const space = await newSpace();
    const bad = await appliedWithErrors(space);
    const good = await parsedBatch(space);
    expect((await apply(space, good.batchId)).statusCode).toBe(200);
    const res = await call(space, "GET", "/v1/import/history");
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json().items as {
      batch: { id: string };
      files: { fileId: string; errorRows: number }[];
    }[];
    const rows = (id: string) => items.find((i) => i.batch.id === id)!.files.map((f) => f.errorRows);
    expect(rows(bad.batchId)).toEqual([2]);
    expect(rows(good.batchId)).toEqual([0]);
    // The count is the file's own: it equals what the link says.
    const link = await linkOf(space, bad.batchId, bad.fileIds[0]!);
    expect(link.json().rows).toBe(2);
  });

  it("IMP-14@poc FR 2 (NFR-15 item 19): a description that starts with = or @ is neutralised and a comma is quoted", async () => {
    const space = await newSpace();
    const batch = await appliedWithErrors(space);
    const link = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    const res = await call(space, "GET", `/v1/import/error-files/${link.json().token}?locale=en`);
    const csv = res.rawPayload.subarray(3).toString("utf8");
    expect(csv).toContain("more decimals than the currency has");
    expect(csv).toContain("'=HYPERLINK(");
    expect(csv).toContain(`"'@синтетика, з комою"`);
  });

  it("IMP-14@poc FR 1: a file with no failed row has no error file — not found", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    expect((await linkOf(space, batch.batchId, batch.fileIds[0]!)).statusCode).toBe(404);
  });

  it("IMP-14@poc FR 3: a batch that cannot have an error file yet (not parsed) — 409, nothing of it is returned", async () => {
    const space = await newSpace();
    const batch = await batchWith(space, [{ name: "kviten.csv", bytes: ERRORS }]);
    const res = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    expect(res.statusCode, res.body).toBe(409);
    expect(leakText(res.body)).not.toContain("10.5555");
  });

  it("IMP-14@main-flows FR 2, AC2, FLW-10@main-flows AC2 (server part): on the step «Перевірка», before the write, the file holds the rows that will not be imported — nothing is written", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "kviten.csv", bytes: ERRORS }]);
    const link = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    expect(link.statusCode, link.body).toBe(200);
    expect(link.json().rows).toBe(2);
    const res = await call(space, "GET", `/v1/import/error-files/${link.json().token}?locale=en`);
    expect(res.statusCode, res.body).toBe(200);
    const lines = res.rawPayload
      .subarray(3)
      .toString("utf8")
      .split("\r\n")
      .filter((l) => l.length > 0);
    expect(lines).toHaveLength(3);
    expect(lines[1]!.startsWith("3,amount,too-precise,")).toBe(true);
    expect(lines[2]!.startsWith("5,amount,too-precise,")).toBe(true);
    expect(lines.join("\n")).not.toContain("Кава");
    // The same batch still applies afterwards, and its file is the same (FLW-10@main-flows AC2: also on «Готово»).
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [
        ...[3, 5].map((row) => ({ kind: "row", fileId: batch.fileIds[0], row, action: "exclude" })),
        { kind: "flag", fileId: batch.fileIds[0], code: "formula-cells" },
      ],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const after = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    expect(after.json().rows).toBe(2);
  });

  /** A table with account, category and tags columns: one good row and 12 whose amount cell is `amount`. */
  const columnsTable = (amount: string) =>
    text([
      "Дата;Рахунок;Категорія;Теги;Опис;Сума;Валюта",
      "13.03.2026;Моно;Кафе;друзі;Кава;-45.00;EUR",
      ...Array.from(
        { length: 12 },
        (_, i) =>
          `${String(i + 1).padStart(2, "0")}.03.2026;Моно;Продукти;сім'я;Покупка ${i + 1};${amount};EUR`,
      ),
    ]);

  async function expectTwelveRowsWithColumns(space: Space, batchId: string, file: string) {
    const link = await linkOf(space, batchId, file);
    expect(link.json().rows).toBe(12);
    const res = await call(space, "GET", `/v1/import/error-files/${link.json().token}?locale=uk`);
    expect(res.statusCode, res.body).toBe(200);
    const lines = res.rawPayload
      .subarray(3)
      .toString("utf8")
      .split("\r\n")
      .filter((l) => l.length > 0);
    expect(lines).toHaveLength(13);
    expect(lines[0]!.split(",").slice(8, 13)).toEqual(["Залишок", "Рахунок", "Категорія", "Нотатка", "Теги"]);
    // The reason's text may hold a comma (then it is quoted): it is taken out before the cells are split.
    for (const l of lines.slice(1))
      expect(
        l
          .replace(/"[^"]*"/u, "reason")
          .split(",")
          .slice(9, 13),
      ).toEqual(["Моно", "Продукти", "", "сім'я"]);
    expect(lines.join("\n")).not.toContain("Кава");
  }

  const accountA0 = (space: Space, file: string) => ({
    kind: "file-account",
    fileId: file,
    account: "a0",
    action: "existing",
    accountId: space.eur,
  });

  it("IMP-14@main-flows FR 1: before the write, 12 rows whose amount is «—» in a table with account, category and tags columns — the file holds those 12 rows with the account, category and tags of each", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "tablytsia.csv", bytes: columnsTable("—") }], false);
    const file = batch.fileIds[0]!;
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [accountA0(space, file)],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    await expectTwelveRowsWithColumns(space, batch.batchId, file);
  });

  it("IMP-14@main-flows FR 1: after the apply the same columns are in the file of rows the person left out", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(
      space,
      [{ name: "tablytsia.csv", bytes: columnsTable("-10.5555") }],
      false,
    );
    const file = batch.fileIds[0]!;
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [
        accountA0(space, file),
        ...Array.from({ length: 12 }, (_, i) => ({
          kind: "row",
          fileId: file,
          row: i + 3,
          action: "exclude",
        })),
      ],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const applied = await apply(space, batch.batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    await expectTwelveRowsWithColumns(space, batch.batchId, file);
  });

  it("IMP-14@main-flows FR 2: before the write another space and a scoped member get «not found» — no row, count or amount", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await parsedBatch(space, [{ name: "kviten.csv", bytes: ERRORS }]);
    const asOther = await linkOf(other, batch.batchId, batch.fileIds[0]!);
    expect(asOther.statusCode).toBe(404);
    expect(leakText(asOther.body)).not.toContain("10.5555");
    const scoped = await linkOf(space, batch.batchId, batch.fileIds[0]!, true);
    expect(scoped.statusCode, scoped.body).toBe(404);
  });

  it("IMP-14@main-flows FR 2: an apply under way has no error file — 409, nothing of it is returned", async () => {
    const space = await newSpace();
    const batch = await appliedWithErrors(space);
    // The apply's step A left the result «in progress» (a crash between A and C); the batch is «applied» meanwhile.
    await db.owner.query(
      `UPDATE import_sessions.batch_applications SET in_progress = true WHERE household_id = $1 AND batch_id = $2`,
      [space.householdId, batch.batchId],
    );
    const res = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    expect(res.statusCode, res.body).toBe(409);
    expect(leakText(res.body)).not.toContain("10.5555");
  });

  it("IMP-14@main-flows FR 2: a parsed file with no row that will not be imported has no file before the write — not found", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    expect((await linkOf(space, batch.batchId, batch.fileIds[0]!)).statusCode).toBe(404);
  });

  it("IMP-14@poc FR 3: a link expires after 15 minutes, a tampered or another kind of token is not found", async () => {
    const space = await newSpace();
    const batch = await appliedWithErrors(space);
    const link = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    const token = link.json().token as string;
    expect((await call(space, "GET", `/v1/import/error-files/${token.slice(0, -2)}xx`)).statusCode).toBe(404);
    expect(
      (await call(space, "GET", `/v1/import/error-files/${token.replace(/^ef/, "v1")}`)).statusCode,
    ).toBe(404);
    const original = await call(
      space,
      "POST",
      `/v1/import/batches/${batch.batchId}/files/${batch.fileIds[0]}/link`,
    );
    expect((await call(space, "GET", `/v1/import/error-files/${original.json().token}`)).statusCode).toBe(
      404,
    );
    // An error-file token does not open an original.
    expect((await call(space, "GET", `/v1/import/originals/${token}`)).statusCode).toBe(404);
  });

  it("IMP-14@poc AC3: another space's request for the file or its link is «not found» and leaks no record, count or amount", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await appliedWithErrors(space);
    const link = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    const asOther = await linkOf(other, batch.batchId, batch.fileIds[0]!);
    expect(asOther.statusCode).toBe(404);
    expect(leakText(asOther.body)).not.toContain("10.5555");
    expect(leakText(asOther.body)).not.toContain(batch.batchId.slice(0, 8) + "-x");
    const opened = await call(other, "GET", `/v1/import/error-files/${link.json().token}`);
    expect(opened.statusCode).toBe(404);
    expect(leakText(opened.body)).not.toContain("10.5555");
    expect(leakText(opened.body)).not.toContain("HYPERLINK");
  });

  it("IMP-14@poc FR 3: a scoped member (restricted) is refused — not found — on both routes", async () => {
    const space = await newSpace();
    const batch = await appliedWithErrors(space);
    const link = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    const scoped = await linkOf(space, batch.batchId, batch.fileIds[0]!, true);
    expect(scoped.statusCode, scoped.body).toBe(404);
    const opened = await call(space, "GET", `/v1/import/error-files/${link.json().token}`, undefined, true);
    expect(opened.statusCode, opened.body).toBe(404);
    expect(leakText(opened.body)).not.toContain("HYPERLINK");
  });

  it("IMP-14@poc FR 2: a file with more error rows than the cap is refused whole on open — 422, no row in the body", async () => {
    const space = await newSpace();
    const batch = await appliedWithErrors(space);
    const link = await linkOf(space, batch.batchId, batch.fileIds[0]!);
    expect(link.statusCode, link.body).toBe(200);
    cap.max = 1;
    try {
      const opened = await call(space, "GET", `/v1/import/error-files/${link.json().token}`);
      expect(opened.statusCode, opened.body).toBe(422);
      expect(opened.json().code).toBe("IMPORT_PLAN_TOO_LARGE");
      expect(leakText(opened.body)).not.toContain("HYPERLINK");
    } finally {
      cap.max = undefined;
    }
  });

  it("IMP-14@poc FR 3: another file of the batch, or an unknown one, has no error file", async () => {
    const space = await newSpace();
    const batch = await appliedWithErrors(space);
    expect((await linkOf(space, batch.batchId, randomUUID())).statusCode).toBe(404);
    expect((await linkOf(space, randomUUID(), batch.fileIds[0]!)).statusCode).toBe(404);
  });

  it("IMP-14@poc FR 4, AC2: the error file creates no profile and marks no batch; a corrected file is an ordinary batch of its own", async () => {
    const space = await newSpace();
    const first = await appliedWithErrors(space);
    expect((await linkOf(space, first.batchId, first.fileIds[0]!)).statusCode).toBe(200);
    // The corrected rows come as an ordinary file: no template is made, the batch is linked to nothing.
    const fixed = await parsedBatch(space, [
      {
        name: "vypravleno.csv",
        bytes: text(["Дата;Сума;Опис", "15.04.2026;-10.56;Виправлено", "17.04.2026;-7.12;Виправлено"]),
      },
    ]);
    const res = await call(space, "GET", `/v1/import/batches/${fixed.batchId}/parse`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().files[0].recipe).toBeNull();
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM import_recipes.recipes WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows[0]!.n).toBe(0);
  });

  describe("SEC-879 the history's errorRows (unsealing of parses)", () => {
    const history = (space: Space) => call(space, "GET", "/v1/import/history");
    const countsOf = (res: { json(): unknown }, batchId: string) =>
      (res.json() as { items: { batch: { id: string }; files: { errorRows: number }[] }[] }).items
        .find((i) => i.batch.id === batchId)!
        .files.map((f) => f.errorRows);

    it("a household's history never counts, nor shows, another household's batch or rows", async () => {
      const mine = await newSpace();
      const other = await newSpace();
      const batch = await appliedWithErrors(mine);
      const asOther = await history(other);
      expect(asOther.statusCode, asOther.body).toBe(200);
      expect(asOther.json().items).toEqual([]);
      expect(leakText(asOther.body)).not.toContain(batch.batchId);
      const asMine = await history(mine);
      expect(countsOf(asMine, batch.batchId)).toEqual([2]);
      // Only the count leaves: no row value, description or amount of the parse is in the answer.
      for (const secret of ["Кава", "10.5555", "HYPERLINK"])
        expect(leakText(asMine.body)).not.toContain(secret);
    });

    it("a seal made for another household's key does not open: 200, errorRows 0 for it, nothing leaks, the other batch still counts", async () => {
      const mine = await newSpace();
      const other = await newSpace();
      const bad = await appliedWithErrors(mine);
      const good = await appliedWithErrors(mine);
      const foreign = await appliedWithErrors(other);
      const { rows } = await db.owner.query<{ rows_sealed: Buffer }>(
        `SELECT rows_sealed FROM import_sessions.file_parses WHERE batch_file_id = $1`,
        [foreign.fileIds[0]],
      );
      await db.owner.query(
        `UPDATE import_sessions.file_parses SET rows_sealed = $1 WHERE batch_file_id = $2`,
        [rows[0]!.rows_sealed, bad.fileIds[0]],
      );
      const res = await history(mine);
      expect(res.statusCode, res.body).toBe(200);
      expect(countsOf(res, bad.batchId)).toEqual([0]);
      expect(countsOf(res, good.batchId)).toEqual([2]);
      expect(res.body).not.toMatch(/SEALED|decrypt|ws1\./i);
    });

    it("a corrupt seal degrades to errorRows 0 and leaves the history (and so the rollback) available", async () => {
      const space = await newSpace();
      const bad = await appliedWithErrors(space);
      const sealOf = async () =>
        (
          await db.owner.query<{ rows_sealed: Buffer }>(
            `SELECT rows_sealed FROM import_sessions.file_parses WHERE batch_file_id = $1`,
            [bad.fileIds[0]],
          )
        ).rows[0]!.rows_sealed;
      const intact = await sealOf();
      // Flip every bit of one byte of the GCM tag (byte 19): the result always differs from the byte it had. Overwriting
      // it with a fixed 0x00 was a no-op for 1 seal in 256 (its byte 19 is random), and that seal still opened.
      await db.owner.query(
        `UPDATE import_sessions.file_parses SET rows_sealed = overlay(rows_sealed placing set_byte('\\x00'::bytea, 0, get_byte(rows_sealed, 19) # 255) from 20 for 1)
          WHERE batch_file_id = $1`,
        [bad.fileIds[0]],
      );
      const corrupt = await sealOf();
      expect(corrupt.equals(intact)).toBe(false);
      expect(corrupt[19]).toBe(intact[19]! ^ 255);
      const res = await history(space);
      expect(res.statusCode, res.body).toBe(200);
      expect(countsOf(res, bad.batchId)).toEqual([0]);
    });
  });
});
