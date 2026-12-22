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
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-14@import FR 4, FR 5, AC2, AC3 on a real PostgreSQL through the real API and the real parse worker: the error file of
 * an applied batch, corrected and imported as an ordinary file — recognised by its header, linked to the batch, its
 * account offered, its balance not reconciled, duplicates found the second time. Synthetic data only; the clock is the
 * test's.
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
  "18.04.2026;-1.00001;Хліб",
  "Кінцевий залишок:;978.32104 EUR",
]);

const linkOf = (space: Space, batchId: string, fileId: string, scoped = false) =>
  call(space, "POST", `/v1/import/batches/${batchId}/files/${fileId}/errors/link`, undefined, scoped);

/** An applied batch whose rows 3, 5 and 6 cannot be written (too many decimals) and are excluded by the person. */
async function appliedWithErrors(space: Space) {
  const batch = await parsedBatch(space, [{ name: "kviten.csv", bytes: ERRORS }]);
  const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: [
      ...[3, 5, 6].map((row) => ({ kind: "row", fileId: batch.fileIds[0], row, action: "exclude" })),
      // The statement's cells that start with a formula character are flagged (NFR-15); the person confirms them.
      { kind: "flag", fileId: batch.fileIds[0], code: "formula-cells" },
    ],
  });
  expect(decided.statusCode, decided.body).toBe(200);
  const applied = await apply(space, batch.batchId);
  expect(applied.statusCode, applied.body).toBe(200);
  return batch;
}

/** The error file of the batch's file as the person downloads it, with the amounts corrected as a person would. */
async function correctedFileOf(space: Space, bad: { batchId: string; fileIds: string[] }, locale = "uk") {
  const link = await linkOf(space, bad.batchId, bad.fileIds[0]!);
  expect(link.statusCode, link.body).toBe(200);
  const res = await call(space, "GET", `/v1/import/error-files/${link.json().token}?locale=${locale}`);
  expect(res.statusCode, res.body).toBe(200);
  const csv = res.rawPayload
    .toString("utf8")
    .replace("'-10.5555", "-10.55")
    .replace("'-7.12345", "-7.12")
    .replace("'-1.00001", "-1.00");
  expect(csv).not.toContain("'-");
  return Buffer.from(csv, "utf8");
}

const parseView = async (space: Space, batchId: string) => {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/parse`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().files[0] as {
    state: string;
    accountId: string | null;
    suggestedAccountId?: string;
    correction?: { ofBatchId: string; balanceChecked: boolean };
    checks: { controls: { kind: string; status: string }[]; flags: { code: string }[] } | null;
  };
};

const transactionsOf = async (space: Space) =>
  (
    await db.owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM transactions.transactions WHERE household_id = $1`,
      [space.householdId],
    )
  ).rows[0]!.n;

async function applyCorrection(space: Space, batch: { batchId: string; fileIds: string[] }) {
  // The cells that start with a formula character are flagged (NFR-15) and so is the balance that was not checked
  // (FR 5); the person confirms both.
  const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: ["formula-cells", "balance-not-checked"].map((code) => ({
      kind: "flag",
      fileId: batch.fileIds[0],
      code,
    })),
  });
  expect(decided.statusCode, decided.body).toBe(200);
  return apply(space, batch.batchId);
}

describe("IMP-14@import the corrected error file", () => {
  it("IMP-14@import FR 4, AC2: a corrected error file of either language is recognised by its header — the account of the corrected batch is offered, not chosen, and the new batch is linked to it; 3 rows are imported", async () => {
    for (const locale of ["uk", "en"]) {
      const space = await newSpace();
      const bad = await appliedWithErrors(space);
      const before = Number(await transactionsOf(space));
      const fixed = await correctedFileOf(space, bad, locale);
      const batch = await parsedBatch(space, [{ name: "vypravleno.csv", bytes: fixed }], false);
      const view = await parseView(space, batch.batchId);
      expect(view.state).toBe("parsed");
      expect(view.correction).toEqual({ ofBatchId: bad.batchId, balanceChecked: false });
      expect(view.suggestedAccountId).toBe(space.eur);
      expect(view.accountId).toBeNull();
      // The person confirms the offered account and applies: the three corrected rows become transactions.
      const again = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
        files: [{ fileId: batch.fileIds[0], accountId: view.suggestedAccountId }],
      });
      expect(again.statusCode, again.body).toBe(200);
      await work(space.householdId);
      const applied = await applyCorrection(space, batch);
      expect(applied.statusCode, applied.body).toBe(200);
      expect(applied.json().result.counts).toMatchObject({ import: 3, duplicate: 0 });
      expect(Number(await transactionsOf(space))).toBe(before + 3);
    }
  });

  it("IMP-14@import FR 4, AC2: no template «Файл помилок» is among the space's templates, and an ordinary file of the same space has no correction", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    const view = await parseView(space, batch.batchId);
    expect(view.correction).toBeUndefined();
    expect(view.suggestedAccountId).toBeUndefined();
    const recipes = await call(space, "GET", "/v1/import/recipes");
    expect(recipes.statusCode, recipes.body).toBe(200);
    expect(JSON.stringify(recipes.json())).not.toContain("Файл помилок");
  });

  it("IMP-14@import FR 5: the balance of a corrected file is not reconciled — its balance checks are «not-checked» and none flags a mismatch", async () => {
    const space = await newSpace();
    const bad = await appliedWithErrors(space);
    // The rows keep the balances of the original, which no longer chain: the bank's balance is not the file's business.
    const lines = (await correctedFileOf(space, bad)).toString("utf8").split("\r\n");
    const balances = ["9999.00", "1.00", "2.00"];
    for (const i of [1, 2, 3])
      lines[i] = lines[i]!.replace(/,,((?:[^,]*,){4})([0-9a-f-]{36})$/u, `,${balances[i - 1]},$1$2`);
    expect(lines[1]).toContain(",9999.00,");
    const batch = await parsedBatch(space, [
      { name: "vypravleno.csv", bytes: Buffer.from(lines.join("\r\n")) },
    ]);
    const view = await parseView(space, batch.batchId);
    expect(view.state).toBe("parsed");
    const balance = ["opening-balance", "closing-balance", "balance-equation", "balance-chain"];
    for (const c of view.checks!.controls.filter((c) => balance.includes(c.kind)))
      expect(c.status).toBe("not-checked");
    // «Залишок не перевірявся»: the engine's own mark of a batch whose balance it did not reconcile.
    expect(view.checks!.flags.map((f) => f.code)).toContain("balance-not-checked");
    expect(view.checks!.flags.map((f) => f.code)).not.toContain("checksum-mismatch");
  });

  it("IMP-14@import FR 5, AC3: the same corrected file a second time — its 3 rows are not written again; the same rows in another file are marked duplicates; nothing new is created", async () => {
    const space = await newSpace();
    const bad = await appliedWithErrors(space);
    const fixed = await correctedFileOf(space, bad);
    const first = await parsedBatch(space, [{ name: "vypravleno.csv", bytes: fixed }]);
    expect((await applyCorrection(space, first)).statusCode).toBe(200);
    const after = await transactionsOf(space);
    const same = await applyCorrection(
      space,
      await parsedBatch(space, [{ name: "vypravleno-2.csv", bytes: fixed }]),
    );
    expect(same.statusCode, same.body).toBe(200);
    expect(same.json().result.counts).toMatchObject({ import: 0, "already-imported": 3 });
    // The rows go through the ordinary duplicate plan: the same rows in a file of other bytes are duplicates.
    const resaved = Buffer.from(fixed.toString("utf8").replaceAll("\r\n", "\n"), "utf8");
    const other = await applyCorrection(
      space,
      await parsedBatch(space, [{ name: "vypravleno-3.csv", bytes: resaved }]),
    );
    expect(other.statusCode, other.body).toBe(200);
    expect(other.json().result.counts).toMatchObject({ import: 0, duplicate: 3 });
    expect(await transactionsOf(space)).toBe(after);
  });

  it("IMP-14@import FR 4 (space isolation): an error file that names another space's batch is read by the profile but links to nothing and offers no account", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const theirs = await appliedWithErrors(other);
    const stolen = await correctedFileOf(other, theirs);
    const batch = await parsedBatch(mine, [{ name: "chuzhyi.csv", bytes: stolen }], false);
    const view = await parseView(mine, batch.batchId);
    expect(view.state).toBe("parsed");
    expect(view.correction).toBeUndefined();
    expect(view.suggestedAccountId).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain(theirs.batchId);
    expect(JSON.stringify(view)).not.toContain(other.eur);
  });

  it("IMP-14@import FR 5 (money): a file with the error file's header that names no batch of this space is reconciled like any file — a balance that does not chain is flagged", async () => {
    const space = await newSpace();
    const bad = await appliedWithErrors(space);
    const lines = (await correctedFileOf(space, bad)).toString("utf8").split("\r\n");
    const balances = ["9999.00", "1.00", "2.00"];
    // The balances (the 5th cell before the batch id: account, category, note and tags follow it) do not chain, and the batch column is blank: the file corrects no batch of the space.
    for (const i of [1, 2, 3])
      lines[i] = lines[i]!.replace(/,,((?:[^,]*,){4})([0-9a-f-]{36})$/u, `,${balances[i - 1]},$1`);
    expect(lines[1]).toMatch(/,9999\.00,(?:[^,]*,){4}$/u);
    const batch = await parsedBatch(space, [
      { name: "bez-partii.csv", bytes: Buffer.from(lines.join("\r\n")) },
    ]);
    const view = await parseView(space, batch.batchId);
    expect(view.state).toBe("parsed");
    expect(view.correction).toBeUndefined();
    expect(view.checks!.flags.map((f) => f.code)).toContain("checksum-mismatch");
  });
});
