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
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportCandidates, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * «Застосувати» (IMP-01@poc FR 11; IMP-04@poc FR 3, FR 4, FR 7, AC9, AC10; #637) on a real PostgreSQL through the real
 * API, the real parse worker and module transactions: nothing is written before the apply; the apply writes each row
 * once (batch, file, row) under the import lock of the account — also for two applies of one batch, or two batches of
 * one account, at once; a retry after a crash goes on where it stopped and writes nothing twice; another space and a
 * scoped member are «not found». The accounts module is the test's port (an EUR account). Synthetic data only; the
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

/** The client address of the uploads: the per-address upload limit (NFR-14 FR 5) counts a describe apart when it sets one. */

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
          accountCreation: { require: async () => undefined },
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
            reparse: createImportParsePorts({
              files,
              keys,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              accounts,
              parser: isolatedStatementParser(),
            }),
          },
          preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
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

/**
 * IMP-15@main-flows FR 2, FR 3 (G2 part 2), the apply on a real PostgreSQL through the real API: a file with an account
 * column is read into the accounts the person decided — each part is written under its own account, a row with no
 * account and a skipped account's rows are not written, a closed account stops the apply. Synthetic files only.
 */
const FILE = text([
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "14.03.2026;Готівка;Ринок;-120.50;EUR",
  "15.03.2026;готівка ;Хліб;-30.00;EUR",
  "16.03.2026;Моно;Аптека;-80.00;EUR",
  "17.03.2026;Депозит;Відсотки;5.00;EUR",
  "19.03.2026;Депозит;Відсотки;4.00;EUR",
  "18.03.2026;;Без рахунку;-1.00;EUR",
]);

async function extraAccount(space: Space): Promise<string> {
  const id = randomUUID();
  accountsOf.set(`${space.householdId}/${id}`, {
    accountId: id,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return id;
}

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const choose = (fileId: string, account: string, accountId: string) => ({
  kind: "file-account",
  fileId,
  account,
  action: "existing",
  accountId,
});

describe("IMP-15@main-flows FR 2, FR 3: a file with several accounts is applied account by account", () => {
  it("IMP-15@main-flows FR 2: the step lists the three accounts of the file, the apply is refused until each is decided", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const step = await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`);
    expect(step.statusCode, step.body).toBe(200);
    expect(step.json().accounts.map((a: { name: string; rowCount: number }) => [a.name, a.rowCount])).toEqual(
      [
        ["Моно", 2],
        ["Готівка", 2],
        ["Депозит", 2],
      ],
    );
    const refused = await apply(space, batch.batchId);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe("IMPORT_NOT_READY");
    expect(await imported(space.householdId)).toEqual([]);
  });

  // IMP-05@main-flows AC3: a table with an account column has no «залишок не перевірявся» to confirm.
  it("IMP-15@main-flows FR 3, IMP-01@main-flows FR 1: each account's rows go to the account chosen for it; the row with no account and the skipped account are not written", async () => {
    const space = await newSpace();
    const cash = await extraAccount(space);
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [
      choose(file, "a0", space.eur),
      choose(file, "a1", cash),
      { kind: "file-account", fileId: file, account: "a2", action: "skip" },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    const done = await apply(space, batch.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(
      (await imported(space.householdId, space.eur)).map((r) => [
        r.description?.split(" · ").pop(),
        r.amount,
      ]),
    ).toEqual([
      ["Кава", "-45"],
      ["Аптека", "-80"],
    ]);
    expect(
      (await imported(space.householdId, cash)).map((r) => [r.description?.split(" · ").pop(), r.amount]),
    ).toEqual([
      ["Ринок", "-120.5"],
      ["Хліб", "-30"],
    ]);
    expect(await imported(space.householdId)).toHaveLength(4);
  });

  it("IMP-15@main-flows FR 3: an account closed after it was chosen stops the apply — nothing is written", async () => {
    const space = await newSpace();
    const cash = await extraAccount(space);
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [
      choose(file, "a0", space.eur),
      choose(file, "a1", cash),
      { kind: "file-account", fileId: file, account: "a2", action: "skip" },
    ]);
    accountsOf.set(`${space.householdId}/${cash}`, {
      ...accountsOf.get(`${space.householdId}/${cash}`)!,
      status: "closed",
    });
    const refused = await apply(space, batch.batchId);
    expect(refused.statusCode, refused.body).toBeGreaterThanOrEqual(400);
    expect(await imported(space.householdId)).toEqual([]);
  });

  it("IMP-15@main-flows FR 4: a file whose every account is skipped writes nothing and its rows are all counted as excluded", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    const skip = (account: string) => ({ kind: "file-account", fileId: file, account, action: "skip" });
    const res = await decide(space, batch.batchId, [skip("a0"), skip("a1"), skip("a2")]);
    expect(res.statusCode, res.body).toBe(200);
    const done = await apply(space, batch.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().result.counts).toMatchObject({ import: 0, excluded: 7 });
    expect(await imported(space.householdId)).toEqual([]);
  });
});

/**
 * IMP-07@poc FR 8, FR 10: a new reading of a file with several accounts never turns a row the apply refuses into
 * «гаразд», whether the accounts are decided or not. Invented file; row 3 has no amount.
 */
const GAP = text([
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "14.03.2026;Готівка;Ринок;;EUR",
  "15.03.2026;Готівка;Хліб;-30.00;EUR",
  "16.03.2026;Моно;Аптека;-80.00;EUR",
]);
const SAME_RULES = { schemaVersion: 1, file: { delimiter: ";" } };

describe("IMP-07@poc FR 8, FR 10: a re-reading keeps the account choices and the rows' errors", () => {
  const rowStates = async (space: Space, batchId: string, fileId: string) =>
    (
      (await call(space, "GET", `/v1/import/batches/${batchId}/files/${fileId}/review/rows?limit=100`)).json()
        .items as { row: number; state: string }[]
    )
      .filter((r) => r.state !== "ok")
      .map((r) => [r.row, r.state]);
  const reread = (space: Space, batchId: string, fileId: string, tail: "reparse" | "reparse/preview") =>
    call(space, "POST", `/v1/import/batches/${batchId}/files/${fileId}/${tail}`, {
      recipe: SAME_RULES,
      ...(tail === "reparse" ? { confirmed: true } : {}),
    });

  it("IMP-07@poc FR 10: both accounts decided, read again with the same rules — the choices stay, no row changes, the row stays «помилка» and the apply refuses exactly it", async () => {
    const space = await newSpace();
    const cash = await extraAccount(space);
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: GAP }], false);
    const file = batch.fileIds[0]!;
    const decided = await decide(space, batch.batchId, [
      choose(file, "a0", space.eur),
      choose(file, "a1", cash),
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    expect(await rowStates(space, batch.batchId, file)).toEqual([[3, "error"]]);
    for (const tail of ["reparse/preview", "reparse"] as const) {
      const res = await reread(space, batch.batchId, file, tail);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({
        changed: 0,
        decisionsCarried: 2,
        decisionsAtRisk: 0,
        errorsFixed: 0,
        errorsAfter: 1,
      });
    }
    expect(await rowStates(space, batch.batchId, file)).toEqual([[3, "error"]]);
    const refused = await apply(space, batch.batchId);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().errors.map((e: { path: string }) => e.path)).toEqual([
      expect.stringContaining("3"),
    ]);
    expect(await imported(space.householdId)).toEqual([]);
  });

  it("IMP-07@poc FR 8: accounts not decided — the row is «помилка» all the same, before and after a re-reading", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: GAP }], false);
    const file = batch.fileIds[0]!;
    expect(await rowStates(space, batch.batchId, file)).toEqual([[3, "error"]]);
    const res = await reread(space, batch.batchId, file, "reparse/preview");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ changed: 0, errorsAfter: 1 });
  });
});

/**
 * Reviewer tests (security review): a re-reading never moves money to another account without a word — a row that
 * changes its account is «Змінено», and a file bound by its own choice is bound no longer once that choice is lost.
 */
describe("IMP-07@poc FR 8, FR 10 (security): where the rows go after a re-reading", () => {
  const readWith = async (space: Space, batchId: string, fileId: string, recipe: object) => {
    const url = `/v1/import/batches/${batchId}/files/${fileId}/reparse`;
    const seen = await call(space, "POST", `${url}/preview`, { recipe });
    expect(seen.statusCode, seen.body).toBe(200);
    const done = await call(space, "POST", url, { recipe, confirmed: true });
    expect(done.statusCode, done.body).toBe(200);
    // What the preview said is what the re-reading did.
    expect(done.json()).toMatchObject(seen.json());
    return seen.json();
  };

  it("IMP-07@poc FR 8: another column names the accounts — both choices stay, and the preview names each row that goes to another account", async () => {
    const space = await newSpace();
    const cash = await extraAccount(space);
    const bytes = text([
      "Дата;Рахунок;Опис;Сума;Валюта;Зарахувати",
      "13.03.2026;Моно;Кава;-45.00;EUR;Моно",
      "14.03.2026;Готівка;Ринок;-120.50;EUR;Готівка",
      "15.03.2026;Готівка;Хліб;-30.00;EUR;Моно",
      "16.03.2026;Моно;Аптека;-80.00;EUR;",
    ]);
    const batch = await parsedBatch(space, [{ name: "dvi-kolonky.csv", bytes }], false);
    const file = batch.fileIds[0]!;
    const decided = await decide(space, batch.batchId, [
      choose(file, "a0", space.eur),
      choose(file, "a1", cash),
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    const byColumn = (account: number, other: number) => ({
      ...SAME_RULES,
      columns: [
        { column: account, role: "account" },
        { column: other, role: "ignore" },
      ],
    });
    // The unused column is read as nothing in both readings, so only the account of a row differs.
    await readWith(space, batch.batchId, file, byColumn(2, 6));
    const seen = await readWith(space, batch.batchId, file, byColumn(6, 2));
    expect(seen).toMatchObject({ decisionsCarried: 2, changed: 2, added: 0, removed: 0 });
    expect(
      seen.changes.map(
        (c: { before: { row: number; account: string }; after: { account: string | null } }) => [
          c.before.row,
          c.before.account,
          c.after.account,
        ],
      ),
    ).toEqual([
      [4, "Готівка", "Моно"],
      [5, "Моно", null],
    ]);
  });

  const OWN = text(["Дата;Опис;Сума", "13.03.2026;Кава;-45.00", "14.03.2026;Хліб;-30.00"]);
  const boundToCard = async (held: readonly string[]) => {
    const space = await newSpace();
    const card = await extraAccount(space);
    const key = `${space.householdId}/${card}`;
    accountsOf.set(key, {
      ...accountsOf.get(key)!,
      kind: "credit-card",
      subaccounts: held.map((currency) => ({
        subaccountId: randomUUID(),
        currency,
        ledgerAccountId: randomUUID(),
      })),
    });
    const batch = await parsedBatch(space, [{ name: "kartka.csv", bytes: OWN }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [choose(file, "own", card)]);
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    return { space, card, batchId: batch.batchId, file };
  };
  const inCurrency = (code: string) => ({ ...SAME_RULES, currency: { mode: "fixed", code } });

  it("IMP-07@poc FR 10: the card chosen for the file is to be chosen again in another currency — nothing is written until it is, and another account is taken", async () => {
    const { space, card, batchId, file } = await boundToCard(["EUR", "USD"]);
    const seen = await readWith(space, batchId, file, inCurrency("USD"));
    expect(seen.decisionsLost).toEqual([{ kind: "file-account", count: 1, accounts: [] }]);
    const refused = await apply(space, batchId);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(await imported(space.householdId)).toEqual([]);
    const dollars = await extraAccount(space);
    const key = `${space.householdId}/${dollars}`;
    accountsOf.set(key, {
      ...accountsOf.get(key)!,
      subaccounts: [{ subaccountId: randomUUID(), currency: "USD", ledgerAccountId: randomUUID() }],
    });
    const again = await decide(space, batchId, [choose(file, "own", dollars)]);
    expect(again.statusCode, again.body).toBe(200);
    await work(space.householdId);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await imported(space.householdId, card)).toEqual([]);
    expect(await imported(space.householdId, dollars)).toHaveLength(2);
  });

  it("IMP-07@poc FR 10: the account chosen for a file without accounts is stored no longer once the preview says it is to be chosen again", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "bez-rakhunku.csv", bytes: OWN }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [choose(file, "own", space.eur)]);
    expect(res.statusCode, res.body).toBe(200);
    const seen = await readWith(space, batch.batchId, file, inCurrency("USD"));
    expect(seen).toMatchObject({ decisionsCarried: 0, decisionsAtRisk: 1 });
    const left = await call(space, "GET", `/v1/import/batches/${batch.batchId}/decisions`);
    expect(left.json().decisions).toEqual([]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(409);
  });

  it("IMP-07@poc FR 10: read into accounts and back to one, the file does not return to the card whose choice was lost", async () => {
    const { space, batchId, file } = await boundToCard(["EUR"]);
    await readWith(space, batchId, file, {
      ...SAME_RULES,
      columns: [{ column: 2, role: "account" }],
    });
    await readWith(space, batchId, file, { ...SAME_RULES, columns: [{ column: 2, role: "description" }] });
    const refused = await apply(space, batchId);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(await imported(space.householdId)).toEqual([]);
  });

  it("IMP-07@poc FR 10: the currency of a lost choice does not stay with the file", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "bez-valiuty.csv", bytes: OWN }], false);
    const file = batch.fileIds[0]!;
    await readWith(space, batch.batchId, file, inCurrency("USD"));
    const dollars = await extraAccount(space);
    const key = `${space.householdId}/${dollars}`;
    accountsOf.set(key, {
      ...accountsOf.get(key)!,
      subaccounts: [{ subaccountId: randomUUID(), currency: "USD", ledgerAccountId: randomUUID() }],
    });
    const res = await decide(space, batch.batchId, [choose(file, "own", dollars)]);
    expect(res.statusCode, res.body).toBe(200);
    const seen = await readWith(space, batch.batchId, file, SAME_RULES);
    expect(seen).toMatchObject({ decisionsAtRisk: 1, errorsAfter: 2 });
    const rows = await call(space, "GET", `/v1/import/batches/${batch.batchId}/files/${file}/review/rows`);
    expect((rows.json().items as { state: string }[]).map((r) => r.state)).toEqual(["error", "error"]);
  });

  const wallets = (space: Space, id: string, held: readonly string[], kind: "credit-card" | "current") => {
    const key = `${space.householdId}/${id}`;
    accountsOf.set(key, {
      ...accountsOf.get(key)!,
      kind,
      subaccounts: held.map((currency) => ({
        subaccountId: randomUUID(),
        currency,
        ledgerAccountId: randomUUID(),
      })),
    });
  };

  it("IMP-07@poc FR 10: a card chosen with a currency to add that the new reading no longer has — the file is unbound, nothing is written until the account is chosen again", async () => {
    const space = await newSpace();
    const card = await extraAccount(space);
    wallets(space, card, ["EUR", "PLN"], "credit-card");
    const bytes = text([
      "Дата;Опис;Сума;Валюта;Валюта картки",
      "13.03.2026;Кава;-45.00;EUR;EUR",
      "14.03.2026;Хліб;-30.00;USD;PLN",
    ]);
    const batch = await parsedBatch(space, [{ name: "dvi-valiuty.csv", bytes }], false);
    const file = batch.fileIds[0]!;
    const byCurrency = (used: number, other: number) => ({
      ...SAME_RULES,
      columns: [
        { column: used, role: "currency" },
        { column: other, role: "ignore" },
      ],
    });
    await readWith(space, batch.batchId, file, byCurrency(4, 5));
    const own = { ...choose(file, "own", card), addCurrencies: ["USD"] };
    const res = await decide(space, batch.batchId, [own]);
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    const seen = await readWith(space, batch.batchId, file, byCurrency(5, 4));
    expect(seen.decisionsLost).toEqual([{ kind: "file-account", count: 1, accounts: [] }]);
    const refused = await apply(space, batch.batchId);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(await imported(space.householdId)).toEqual([]);
    const other = await extraAccount(space);
    wallets(space, other, ["EUR", "PLN"], "current");
    const again = await decide(space, batch.batchId, [choose(file, "own", other)]);
    expect(again.statusCode, again.body).toBe(200);
  });

  it("IMP-07@poc FR 8: a file of one account read into accounts — a row whose account cell is empty is left out, and the preview names it", async () => {
    const space = await newSpace();
    const bytes = text([
      "Дата;Рахунок;Опис;Сума;Валюта",
      "13.03.2026;Моно;Кава;-45.00;EUR",
      "14.03.2026;;Ринок;-120.50;EUR",
      "15.03.2026;Готівка;Хліб;-30.00;EUR",
    ]);
    const batch = await parsedBatch(space, [{ name: "porozhnia.csv", bytes }]);
    const file = batch.fileIds[0]!;
    const by = (role: string) => ({ ...SAME_RULES, columns: [{ column: 2, role }] });
    await readWith(space, batch.batchId, file, by("ignore"));
    const seen = await readWith(space, batch.batchId, file, by("account"));
    const cash = await extraAccount(space);
    const d = await decide(space, batch.batchId, [choose(file, "a0", space.eur), choose(file, "a1", cash)]);
    expect(d.statusCode, d.body).toBe(200);
    const done = await apply(space, batch.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await imported(space.householdId)).toHaveLength(2);
    expect(
      seen.changes.map((c: { before: { row: number }; after: { state: string } }) => [
        c.before.row,
        c.after.state,
      ]),
    ).toEqual([[3, "excluded"]]);
  });

  it("IMP-07@poc FR 10: a current account chosen with a currency to add that is gone — its choice and its currency go with it", async () => {
    const space = await newSpace();
    const bytes = text([
      "Дата;Опис;Сума;Валюта;Інша валюта",
      "13.03.2026;Кава;-45.00;USD;PLN",
      "14.03.2026;Хліб;-30.00;GBP;GBP",
      "15.03.2026;Ринок;-20.00;;",
    ]);
    const batch = await parsedBatch(space, [{ name: "bez-valiuty-riadka.csv", bytes }], false);
    const file = batch.fileIds[0]!;
    const byCurrency = (used: number, other: number) => ({
      ...SAME_RULES,
      columns: [
        { column: used, role: "currency" },
        { column: other, role: "ignore" },
      ],
    });
    await readWith(space, batch.batchId, file, byCurrency(4, 5));
    const own = { ...choose(file, "own", space.eur), addCurrencies: ["GBP", "USD"] };
    const res = await decide(space, batch.batchId, [own]);
    expect(res.statusCode, res.body).toBe(200);
    const seen = await readWith(space, batch.batchId, file, byCurrency(5, 4));
    expect(seen).toMatchObject({ decisionsAtRisk: 1, errorsAfter: 1 });
    expect((await apply(space, batch.batchId)).statusCode).toBe(409);
  });
});

/**
 * IMP-04@poc FR 1, FR 3, FR 4: the duplicate list shown before «Застосувати» for a file with several accounts names the
 * rows the apply then skips — each account's rows against that account. Synthetic files only.
 */
describe("IMP-04@poc FR 1, FR 3, FR 4: the duplicate list of a file with several accounts", () => {
  const preview = async (space: Space, batchId: string, fileId: string) => {
    const res = await call(
      space,
      "GET",
      `/v1/import/batches/${batchId}/files/${fileId}/duplicates?limit=100`,
    );
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as {
      accountId: string | null;
      afterEarlierFile: boolean;
      items: { row: number; kind: string }[];
    };
  };
  const rowsOf = async (space: Space, batchId: string, fileId: string) =>
    (await preview(space, batchId, fileId)).items.map((i) => [i.row, i.kind]);

  /**
   * A parsed batch of these files with each file's accounts decided: `names` lists them in the file's order; «Моно» goes
   * to the EUR account, «Готівка» to `cash`, any other is skipped.
   */
  async function decidedBatch(
    space: Space,
    cash: string,
    files: readonly { name: string; bytes: Buffer; names: readonly string[] }[],
  ) {
    const batch = await parsedBatch(space, files, false);
    for (const [at, file] of batch.fileIds.entries()) {
      const res = await decide(
        space,
        batch.batchId,
        files[at]!.names.map((name, i) =>
          name === "Депозит"
            ? { kind: "file-account", fileId: file, account: `a${i}`, action: "skip" }
            : choose(file, `a${i}`, name === "Моно" ? space.eur : cash),
        ),
      );
      expect(res.statusCode, res.body).toBe(200);
    }
    return batch;
  }

  const ALL = ["Моно", "Готівка", "Депозит"];
  const BOTH = ["Моно", "Готівка"];
  async function appliedFirst(space: Space, cash: string, bytes = FILE, names: readonly string[] = ALL) {
    const first = await decidedBatch(space, cash, [{ name: "rakhunky.csv", bytes, names }]);
    const done = await apply(space, first.batchId);
    expect(done.statusCode, done.body).toBe(200);
  }

  it("IMP-04@poc FR 3, AC2: the same file again — every row of each decided account is listed, the skipped account's and the accountless row are not", async () => {
    const space = await newSpace();
    const cash = await extraAccount(space);
    await appliedFirst(space, cash);
    const second = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = second.fileIds[0]!;
    // No account decided yet: nothing to compare with.
    expect(await preview(space, second.batchId, file)).toMatchObject({ accountId: null, items: [] });
    await decide(space, second.batchId, [
      choose(file, "a0", space.eur),
      choose(file, "a1", cash),
      { kind: "file-account", fileId: file, account: "a2", action: "skip" },
    ]);
    const listed = await preview(space, second.batchId, file);
    expect(listed.accountId).toBeNull();
    expect(listed.items.map((i) => [i.row, i.kind])).toEqual(
      [2, 3, 4, 5].map((row) => [row, expect.any(String)]),
    );
    const paged = await call(
      space,
      "GET",
      `/v1/import/batches/${second.batchId}/files/${file}/duplicates?limit=3`,
    );
    expect(paged.json().items.map((i: { row: number }) => i.row)).toEqual([2, 3, 4]);
    const done = await apply(space, second.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().result.counts).toMatchObject({ import: 0 });
    expect(await imported(space.householdId)).toHaveLength(4);

    const foreign = await newSpace();
    const refused = await call(
      foreign,
      "GET",
      `/v1/import/batches/${second.batchId}/files/${file}/duplicates`,
    );
    expect(refused.statusCode, refused.body).toBe(404);
  });

  it("IMP-04@poc FR 4: an overlapping file without a currency column — the rows are compared in each account's currency", async () => {
    const space = await newSpace();
    const cash = await extraAccount(space);
    const bare = (rows: readonly string[]) => text(["Дата;Рахунок;Опис;Сума", ...rows]);
    await appliedFirst(
      space,
      cash,
      bare([
        "13.03.2026;Моно;Кава;-45.00",
        "14.03.2026;Готівка;Ринок;-120.50",
        "15.03.2026;Готівка;Хліб;-30.00",
        "16.03.2026;Моно;Аптека;-80.00",
      ]),
      BOTH,
    );
    const next = await decidedBatch(space, cash, [
      {
        name: "kviten.csv",
        names: ["Готівка", "Моно"],
        bytes: bare([
          "14.03.2026;Готівка;Ринок;-120.50",
          "02.04.2026;Моно;Нова;-7.00",
          "13.03.2026;Моно;Кава;-45.00",
          "03.04.2026;Готівка;Свіжа;-9.00",
          // The amount of the cash account's row under the other account is not a duplicate.
          "14.03.2026;Моно;Ринок;-120.50",
        ]),
      },
    ]);
    const listed = await rowsOf(space, next.batchId, next.fileIds[0]!);
    expect(listed.map(([row]) => row)).toEqual([2, 4]);
    const done = await apply(space, next.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().result.counts).toMatchObject({ import: 3 });
  });

  it("IMP-04@poc FR 1: the second file of a batch says it is planned after an earlier one when they share any account", async () => {
    const space = await newSpace();
    const cash = await extraAccount(space);
    const batch = await decidedBatch(space, cash, [
      {
        name: "persha.csv",
        names: ["Готівка"],
        bytes: text([
          "Дата;Рахунок;Опис;Сума;Валюта",
          "01.03.2026;Готівка;Сир;-3.00;EUR",
          "02.03.2026;Готівка;Мед;-4.00;EUR",
          "03.03.2026;Готівка;Сіль;-1.00;EUR",
        ]),
      },
      { name: "rakhunky.csv", bytes: FILE, names: ALL },
    ]);
    expect((await preview(space, batch.batchId, batch.fileIds[0]!)).afterEarlierFile).toBe(false);
    expect((await preview(space, batch.batchId, batch.fileIds[1]!)).afterEarlierFile).toBe(true);
  });

  it("IMP-04@poc FR 1: only the decided accounts of a file are planned; a file with several accounts has no accountId", async () => {
    const space = await newSpace();
    const cash = await extraAccount(space);
    await appliedFirst(space, cash);
    const next = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = next.fileIds[0]!;
    await decide(space, next.batchId, [choose(file, "a0", space.eur)]);
    const one = await preview(space, next.batchId, file);
    expect(one.accountId).toBeNull();
    expect(one.items.map((i) => i.row)).toEqual([2, 5]);
    await decide(space, next.batchId, [choose(file, "a1", cash)]);
    expect((await rowsOf(space, next.batchId, file)).map(([row]) => row)).toEqual([2, 3, 4, 5]);
  });

  it("IMP-04@poc FR 4: a credit card's overlapping statement — the list compares balances as a card's (#655)", async () => {
    const space = await newSpace();
    const card = randomUUID();
    accountsOf.set(`${space.householdId}/${card}`, {
      accountId: card,
      kind: "credit-card",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
    });
    const onCard = { ...space, eur: card };
    // The first statement's balances are stored negative (debt basis); the next one prints them positive.
    const first = await parsedBatch(onCard, [
      {
        name: "kartka-1.csv",
        bytes: text([
          "Вхідний залишок:;100,00",
          "Дата;Сума;Залишок;Опис",
          "15.03.2026;-50,00;150,00;Магазин",
          "20.03.2026;-20,00;170,00;Кафе",
          "25.03.2026;30,00;140,00;Погашення",
          "Кінцевий залишок:;140,00",
        ]),
      },
    ]);
    expect((await apply(onCard, first.batchId)).statusCode).toBe(200);
    const second = await parsedBatch(onCard, [
      {
        name: "kartka-2.csv",
        bytes: text([
          "Вхідний залишок:;150,00",
          "Дата;Сума;Залишок;Опис",
          "20.03.2026;20,00;170,00;Кафе",
          "25.03.2026;-30,00;140,00;Погашення",
          "28.03.2026;5,00;145,00;Автобус",
          "Кінцевий залишок:;145,00",
        ]),
      },
    ]);
    const file = second.fileIds[0]!;
    const flipped = await decide(onCard, second.batchId, [
      { kind: "group", fileId: file, group: "review", action: "flip-sign" },
    ]);
    expect(flipped.statusCode, flipped.body).toBe(200);
    expect(await rowsOf(onCard, second.batchId, file)).toEqual([
      [3, "duplicate"],
      [4, "duplicate"],
    ]);
  });

  it("IMP-04@poc FR 3 (security): a bound file applied before is listed as «уже імпортовано»; the list of an applied batch is refused", async () => {
    const space = await newSpace();
    const bytes = text([
      "Дата;Опис;Сума;Валюта",
      "13.03.2026;Кава;-45.00;EUR",
      "14.03.2026;Ринок;-120.50;EUR",
      "16.03.2026;Аптека;-80.00;EUR",
    ]);
    const first = await parsedBatch(space, [{ name: "odyn.csv", bytes }]);
    const done = await apply(space, first.batchId);
    expect(done.statusCode, done.body).toBe(200);
    const again = await parsedBatch(space, [{ name: "odyn.csv", bytes }]);
    const listed = await preview(space, again.batchId, again.fileIds[0]!);
    expect(listed.accountId).toBe(space.eur);
    expect(listed.items.map((i) => i.kind)).toEqual(Array(3).fill("already-imported"));
    const late = await call(
      space,
      "GET",
      `/v1/import/batches/${first.batchId}/files/${first.fileIds[0]!}/duplicates`,
    );
    expect(late.statusCode, late.body).toBe(409);
  });
});
