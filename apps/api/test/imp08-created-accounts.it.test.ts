import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi, onTestFinished } from "vitest";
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
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesReader,
  createImportRecipesServices,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createdAccountsTx } from "../src/modules/import-sessions/adapters/db/created-accounts.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { leakText } from "./leak-text.ts";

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

function call(
  space: Space,
  method: "GET" | "POST",
  url: string,
  body?: unknown,
  scoped = false,
  role?: "editor" | "viewer",
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(scoped ? { role: "editor", scoped: true } : role ? { role } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** 1 000,00 → 1 440,00 EUR, its figures agree: nothing to review with its account. */

/** The client address of the uploads: the per-address upload limit (NFR-14 FR 5) counts a describe apart when it sets one. */
let uploadFrom = "127.0.0.1";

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
    remoteAddress: uploadFrom,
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

/** Test switches: the next creations answer a refusal instead of the real accounts module; a failing ledger. */
let forced: "invalid" | "duplicate" | null = null;
/** When set, the next creations are refused from the n-th one on (0 = the first): «the first made, the second refused». */
let refuseFrom: number | null = null;
let createdNow = 0;
/** The balances for today the apply handed to module accounts. */
const balancesGiven: { accountId: string; amount: string }[] = [];
let handOffLedgerFails = false;
/** The space's `accounts.manual`: its release flag and its plan feature (the gate of «Створити рахунок», IMP-08 FR 8). */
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
  const failing = createFileAccountCreation(
    db.databases.for("accounts"),
    servicesWith({
      ...ledger,
      openAccount: async () => {
        throw new Error("ledger is down");
      },
    }),
  );
  fileAccounts = {
    create: async (householdId, actor, input) => {
      if (refuseFrom !== null && createdNow++ >= refuseFrom) return { kind: "invalid" };
      if (forced !== null)
        return forced === "invalid" ? { kind: "invalid" } : { kind: "duplicate", accountId: randomUUID() };
      return (handOffLedgerFails ? failing : real).create(householdId, actor, input);
    },
    setOpeningBalance: (householdId, actor, accountId, balance) => {
      balancesGiven.push({ accountId, amount: balance.amount });
      return real.setOpeningBalance(householdId, actor, accountId, balance);
    },
  };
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
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.flag },
            entitlements: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.plan },
          }),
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
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
            accounts: fileAccounts,
          },
        }),
        importRecipes: createImportRecipesServices({ keys, audit, clock, newId: randomUUID }),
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
 * IMP-08@main-flows FR 6, FR 8, AC33; IMP-15@main-flows FR 3; IMP-16@main-flows FR 3 (G3 part 1): accounts made within
 * the batch at «Застосувати», on a real PostgreSQL through the real API and the real accounts module. Synthetic files.
 */
const FILE = text([
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "14.03.2026;Готівка;Ринок;-120.50;EUR",
  "15.03.2026;Готівка;Хліб;-30.00;EUR",
  "16.03.2026;Моно;Аптека;-80.00;EUR",
]);
const SINGLE = text(["Дата;Опис;Сума;Валюта", "13.03.2026;Кава;-45.00;EUR", "14.03.2026;Хліб;-30.00;EUR"]);

const decide = (space: Space, batchId: string, decisions: unknown[], role?: "editor" | "viewer") =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions }, false, role);
// IMP-05@main-flows AC3: a table with an account column (FILE) has no «залишок не перевірявся» to confirm; a plain statement (SINGLE) still has.
const flag = (fileId: string) => ({ kind: "flag", fileId, code: "balance-not-checked" });
const create = (fileId: string, account: string, extra: object = {}) => ({
  kind: "file-account",
  fileId,
  account,
  action: "create",
  ...extra,
});
const apply = (space: Space, batchId: string, scoped = false, role?: "editor" | "viewer") =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined, scoped, role);

async function accountsOfSpace(householdId: string) {
  const { rows } = await db.owner.query<{ id: string; name: string; source: string }>(
    `SELECT id, name, source FROM accounts.accounts WHERE household_id = $1 ORDER BY name`,
    [householdId],
  );
  return rows;
}
async function written(householdId: string) {
  const { rows } = await db.owner.query<{ account_id: string; amount: string }>(
    `SELECT account_id, trim_scale(amount)::text AS amount FROM transactions.transactions
      WHERE household_id = $1 ORDER BY import_row`,
    [householdId],
  );
  return rows;
}
async function recorded(householdId: string) {
  const { rows } = await db.owner.query<{ file_id: string; account_key: string; account_id: string }>(
    `SELECT file_id, account_key, account_id FROM import_sessions.batch_created_accounts
      WHERE household_id = $1 ORDER BY account_key`,
    [householdId],
  );
  return rows;
}

describe("IMP-08@main-flows FR 6, FR 8, AC33: accounts made within the batch", () => {
  it("IMP-08@main-flows FR 6: «Створити рахунок» makes nothing before «Застосувати»: no account, no record", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [
      create(file, "a0"),
      create(file, "a1", { name: "Готівка дома" }),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await recorded(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 8: the apply makes each account once from the file (source import, no balance), records it as made by the batch and writes the rows to it", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1", { name: "Готівка дома" })]);
    const done = await apply(space, batch.batchId);
    expect(done.statusCode, done.body).toBe(200);
    const made = await accountsOfSpace(space.householdId);
    expect(made.map((a) => [a.name, a.source])).toEqual([
      ["Готівка дома", "import"],
      ["Моно", "import"],
    ]);
    const rec = await recorded(space.householdId);
    expect(rec.map((r) => r.account_key)).toEqual(["a0", "a1"]);
    expect(rec.map((r) => r.account_id).sort()).toEqual(made.map((a) => a.id).sort());
    const rows = await written(space.householdId);
    expect(rows).toHaveLength(4);
    const mono = made.find((a) => a.name === "Моно")!;
    expect(rows.filter((r) => r.account_id === mono.id).map((r) => r.amount)).toEqual(["-45", "-80"]);
  });

  it("IMP-16@main-flows FR 3: the batch lists the accounts it made; another space's batch and a scoped member get «not found»", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const list = await call(space, "GET", `/v1/import/batches/${batch.batchId}/created-accounts`);
    expect(list.statusCode, list.body).toBe(200);
    const body = list.json() as { accounts: { fileId: string; account: string; accountId: string }[] };
    expect(body.accounts.map((a) => [a.fileId, a.account])).toEqual([
      [file, "a0"],
      [file, "a1"],
    ]);
    expect(
      (await call(other, "GET", `/v1/import/batches/${batch.batchId}/created-accounts`)).statusCode,
    ).toBe(404);
    const scoped = await call(
      space,
      "GET",
      `/v1/import/batches/${batch.batchId}/created-accounts`,
      undefined,
      true,
    );
    expect(scoped.statusCode).toBe(404);
  });

  it("IMP-15@main-flows FR 3: a retried apply and two applies at once make each account once", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")]);
    const both = await Promise.all([apply(space, batch.batchId), apply(space, batch.batchId)]);
    expect(both.some((r) => r.statusCode === 200)).toBe(true);
    const again = await apply(space, batch.batchId);
    expect([200, 409]).toContain(again.statusCode);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(2);
    expect(await recorded(space.householdId)).toHaveLength(2);
    expect(await written(space.householdId)).toHaveLength(4);
  });

  it("IMP-08@main-flows AC33: «Додати до іншого…» adds an account to a created one — all its rows go there", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [
      create(file, "a0"),
      { kind: "file-account", fileId: file, account: "a1", action: "merge", into: "a0" },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const made = await accountsOfSpace(space.householdId);
    expect(made).toHaveLength(1);
    expect((await written(space.householdId)).map((r) => r.account_id)).toEqual([
      made[0]!.id,
      made[0]!.id,
      made[0]!.id,
      made[0]!.id,
    ]);
  });

  it("IMP-15@main-flows FR 3: «Це мій наявний» for a file's own account (key own) writes to the account chosen; «Створити» makes it", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [
      create(file, "own", { name: "Мій рахунок" }),
      flag(file),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const made = await accountsOfSpace(space.householdId);
    expect(made.map((a) => a.name)).toEqual(["Мій рахунок"]);
    expect((await recorded(space.householdId)).map((r) => r.account_key)).toEqual(["own"]);
    expect(await written(space.householdId)).toHaveLength(2);
  });

  it("IMP-08@main-flows FR 6: a refusal of the accounts module (invalid, duplicate) stops the apply — nothing is written and the batch can still be decided", async () => {
    for (const kind of ["invalid", "duplicate"] as const) {
      const space = await newSpace();
      const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
      const file = batch.fileIds[0]!;
      await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")]);
      forced = kind;
      let refused;
      try {
        refused = await apply(space, batch.batchId);
      } finally {
        forced = null;
      }
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json().code).toBe("IMPORT_ROWS_REFUSED");
      expect(JSON.stringify(refused.json())).toContain(`account-${kind}`);
      expect(await written(space.householdId)).toEqual([]);
      const again = await decide(space, batch.batchId, [
        { kind: "file-account", fileId: file, account: "a0", action: "skip" },
      ]);
      expect(again.statusCode, again.body).toBe(200);
    }
  });

  it("IMP-08@main-flows FR 6: a failed hand-off after the account is made is logged, not fatal — the account exists", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "own", { name: "Без книги" }), flag(file)]);
    handOffLedgerFails = true;
    try {
      const res = await fileAccounts.create(space.householdId, space.accountId, {
        id: randomUUID(),
        name: "Окремий",
        bank: null,
        currency: "UAH",
        number: null,
      });
      expect(res.kind).toBe("created");
    } finally {
      handOffLedgerFails = false;
    }
    expect((await accountsOfSpace(space.householdId)).map((a) => a.name)).toEqual(["Окремий"]);
  });
});

describe("IMP-08@main-flows FR 8 (owner, 2026-12-17): the import permission alone does not make accounts within an import", () => {
  const skips = (file: string) => [
    { kind: "file-account", fileId: file, account: "a0", action: "skip" },
    { kind: "file-account", fileId: file, account: "a1", action: "skip" },
  ];

  it("IMP-08@main-flows FR 8: an Editor (the import permission, no `accounts.create`) is refused 403 at «Створити рахунок», nothing stored; «skip» still works", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    const refused = await decide(space, batch.batchId, [create(file, "a0")], "editor");
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json().code).toBe("FORBIDDEN");
    const list = await call(space, "GET", `/v1/import/batches/${batch.batchId}/decisions`);
    expect(JSON.stringify(list.json())).not.toContain('"create"');
    const ok = await decide(space, batch.batchId, skips(file), "editor");
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it("IMP-08@main-flows FR 8: the apply asks again — a member without `accounts.create` applying a batch with «Створити рахунок» is refused 403 and nothing is made or written; the Owner then applies it", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    expect((await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")])).statusCode).toBe(
      200,
    );
    const refused = await apply(space, batch.batchId, false, "editor");
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json().code).toBe("FORBIDDEN");
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await recorded(space.householdId)).toEqual([]);
    expect(await written(space.householdId)).toEqual([]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(2);
  });

  it("IMP-08@main-flows FR 8: an Editor applies a batch that makes no account (existing / skip) — the import permission is enough there", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    expect((await decide(space, batch.batchId, skips(file), "editor")).statusCode).toBe(200);
    const res = await apply(space, batch.batchId, false, "editor");
    expect(res.statusCode, res.body).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 8: a Viewer holds no import permission — refused 403 before the account check", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const res = await decide(space, batch.batchId, [create(batch.fileIds[0]!, "a0")], "viewer");
    expect(res.statusCode, res.body).toBe(403);
  });
});

describe("#1642: tests asked by the reviews of #1638", () => {
  it("IMP-08@main-flows FR 6 (review-pr 6314562645): the second of two accounts is refused — the first stays (listed by the batch), and the retry finds it by id", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")]);
    createdNow = 0;
    refuseFrom = 1;
    let refused;
    try {
      refused = await apply(space, batch.batchId);
    } finally {
      refuseFrom = null;
    }
    expect(refused.statusCode, refused.body).toBe(422);
    expect(JSON.stringify(refused.json())).toContain("account-invalid");
    expect(await written(space.householdId)).toEqual([]);
    // The record is written before the account (a deterministic id): both are listed, only the first account exists.
    const listed = await call(space, "GET", `/v1/import/batches/${batch.batchId}/created-accounts`);
    const kept = (listed.json() as { accounts: { account: string; accountId: string }[] }).accounts;
    expect(kept.map((a) => a.account)).toEqual(["a0", "a1"]);
    expect((await accountsOfSpace(space.householdId)).map((a) => a.id)).toEqual([kept[0]!.accountId]);
    // The retry finds the first account by its id and makes only the second: two accounts, rows written once.
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(2);
    expect(await written(space.householdId)).toHaveLength(4);
  });

  it("IMP-08@main-flows FR 8 (security review of #1638): the apply hands off to the job queue — one transactions hand-off job for each row written", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const rows = await written(space.householdId);
    const { rows: jobs } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM transactions.jobs WHERE household_id = $1 AND name = 'transactions.hand-off'`,
      [space.householdId],
    );
    expect(rows).toHaveLength(4);
    expect(jobs[0]!.n).toBe(rows.length);
  });
});

/**
 * Security review of #1638: the properties the suite above does not reach through the real accounts module.
 */
describe("IMP-08@main-flows FR 8, IMP-16@main-flows FR 3: guards of accounts made within the batch", () => {
  it("IMP-08@main-flows FR 8: the real accounts module refuses a duplicate (bank, number, currency) and finds the account a retry made", async () => {
    const space = await newSpace();
    const first = randomUUID();
    const input = { name: "Моно", bank: "Тестбанк", currency: "EUR", number: "4417" };
    expect(
      (await fileAccounts.create(space.householdId, space.accountId, { id: first, ...input })).kind,
    ).toBe("created");
    const second = await fileAccounts.create(space.householdId, space.accountId, {
      id: randomUUID(),
      ...input,
    });
    expect(second).toEqual({ kind: "duplicate", accountId: first });
    expect(
      (await fileAccounts.create(space.householdId, space.accountId, { id: first, ...input })).kind,
    ).toBe("exists");
    expect(await accountsOfSpace(space.householdId)).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 8: an id another space's account has is no «exists» here — the space makes its own", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const id = randomUUID();
    const input = { name: "Чужий", bank: null, currency: "EUR", number: null };
    expect((await fileAccounts.create(other.householdId, other.accountId, { id, ...input })).kind).toBe(
      "created",
    );
    const mine = await fileAccounts.create(space.householdId, space.accountId, { id, ...input, name: "Мій" });
    expect(mine.kind).toBe("created");
    expect((await accountsOfSpace(other.householdId)).map((a) => a.name)).toEqual(["Чужий"]);
    expect((await accountsOfSpace(space.householdId)).map((a) => a.name)).toEqual(["Мій"]);
  });

  it("IMP-15@main-flows FR 3: «Це мій наявний» for `own` with another space's account is refused before anything is stored", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const theirs = randomUUID();
    await fileAccounts.create(other.householdId, other.accountId, {
      id: theirs,
      name: "Чужий",
      bank: null,
      currency: "EUR",
      number: null,
    });
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [
      { kind: "file-account", fileId: file, account: "own", action: "existing", accountId: theirs },
    ]);
    expect(res.statusCode, res.body).toBe(422);
    expect(JSON.stringify(res.json())).toContain("UNKNOWN_ACCOUNT");
  });

  it("IMP-16@main-flows FR 3: another space and a scoped member cannot apply a batch with «Створити» — nothing is made or recorded", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")]);
    expect((await apply(other, batch.batchId)).statusCode).toBe(404);
    expect([403, 404]).toContain((await apply(space, batch.batchId, true)).statusCode);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await accountsOfSpace(other.householdId)).toEqual([]);
    expect(await recorded(space.householdId)).toEqual([]);
    expect(await recorded(other.householdId)).toEqual([]);
    // An unknown batch answers as another space's does.
    expect((await call(space, "GET", `/v1/import/batches/${randomUUID()}/created-accounts`)).statusCode).toBe(
      404,
    );
  });

  it("IMP-08@main-flows FR 6: rows refused at the apply make no account and no record", async () => {
    const space = await newSpace();
    // A row with more decimals than its currency has is refused by the apply (#637 item 1), never rounded.
    const bad = text(["Дата;Опис;Сума;Валюта", "13.03.2026;Кава;-45.00;EUR", "14.03.2026;Хліб;-10.5555;EUR"]);
    const batch = await parsedBatch(space, [{ name: "pohani.csv", bytes: bad }], false);
    const file = batch.fileIds[0]!;
    const d = await decide(space, batch.batchId, [
      create(file, "own", { name: "Мій", currency: "EUR" }),
      flag(file),
    ]);
    expect(d.statusCode, d.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe("IMPORT_ROWS_REFUSED");
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await recorded(space.householdId)).toEqual([]);
  });

  it("IMP-15@main-flows FR 3: simultaneous makings of one account under its id make it once, the others find it", async () => {
    const space = await newSpace();
    const id = randomUUID();
    const input = { name: "Разом", bank: "Тестбанк", currency: "EUR", number: "5521" };
    const kinds = (
      await Promise.all(
        Array.from({ length: 6 }, () =>
          fileAccounts.create(space.householdId, space.accountId, { id, ...input }),
        ),
      )
    ).map((r) => r.kind);
    expect(kinds.filter((k) => k === "created")).toHaveLength(1);
    expect(kinds.filter((k) => k === "exists")).toHaveLength(5);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(1);
  });
});

describe("IMP-08@main-flows FR 8 (owner, 2026-12-12): creating accounts within an import needs the import permission and `accounts.manual`", () => {
  afterEach(() => {
    manual.flag = true;
    manual.plan = true;
  });

  it("flag off: «create» is refused 403 at the decision (nothing stored); «skip» still works", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    manual.flag = false;
    const refused = await decide(space, batch.batchId, [create(file, "a0")]);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json().code).toBe("FORBIDDEN");
    const ok = await decide(space, batch.batchId, [
      { kind: "file-account", fileId: file, account: "a0", action: "skip" },
      { kind: "file-account", fileId: file, account: "a1", action: "skip" },
    ]);
    expect(ok.statusCode, ok.body).toBe(200);
    const list = await call(space, "GET", `/v1/import/batches/${batch.batchId}/decisions`);
    expect(JSON.stringify(list.json())).not.toContain('"create"');
  });

  it("plan feature off: «create» is refused 402 at the decision", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    manual.plan = false;
    const refused = await decide(space, batch.batchId, [create(batch.fileIds[0]!, "a0")]);
    expect(refused.statusCode, refused.body).toBe(402);
    expect(refused.json().code).toBe("PLAN_LIMIT_REACHED");
  });

  it("both on: «create» is stored and the apply makes the accounts", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    expect((await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")])).statusCode).toBe(
      200,
    );
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(2);
  });

  it("the apply asks again: the flag turned off between the decision and the apply refuses 403, makes nothing; on again, it applies", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    expect((await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")])).statusCode).toBe(
      200,
    );
    manual.flag = false;
    const refused = await apply(space, batch.batchId);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await recorded(space.householdId)).toEqual([]);
    expect(await written(space.householdId)).toEqual([]);
    manual.flag = true;
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    expect(await accountsOfSpace(space.householdId)).toHaveLength(2);
    // An applied batch only returns its stored result, whatever the flag says now.
    manual.flag = false;
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
  });

  it("IMP-15 FR 3: the account key is checked by the server — a0, a999 and own pass the form check; other forms are 400", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    manual.flag = false;
    const skipOf = (account: string) => ({ kind: "file-account", fileId: file, account, action: "skip" });
    for (const account of ["a0", "a999", "own"]) {
      const res = await decide(space, batch.batchId, [skipOf(account)]);
      // The form is accepted; a key the file does not have is the batch's 422, not the request's 400.
      expect(
        res.statusCode === 200 || res.json().errors?.[0]?.issue === "NOT_IN_CHECKS",
        `${account}: ${res.body}`,
      ).toBe(true);
    }
    for (const account of ["a", "a1000", "A1", "b1", "a-1", "a1 ", " own", "owned", "", "a01x"]) {
      const res = await decide(space, batch.batchId, [skipOf(account)]);
      expect(res.statusCode, `${JSON.stringify(account)}: ${res.body}`).toBe(400);
    }
  });
});

describe("IMP-08@main-flows FR 8 (owner, 2026-12-12): the gate of «Створити рахунок» fails closed and asks the caller's own space", () => {
  /** Spaces whose `accounts.manual` flag is off for the keyed gate below. */
  const offFor = new Set<string>();
  let keyed: ReturnType<typeof buildServer>;
  let bare: ReturnType<typeof buildServer>;

  const mount = (gated: boolean) => {
    const ledger = createLedger(db.databases.for("ledger"));
    return buildServer({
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
            ...(gated
              ? {
                  accountCreation: createAccountCreationGate({
                    flags: { isEnabled: async (h, f) => f !== "accounts.manual" || !offFor.has(h) },
                    entitlements: { isEnabled: async () => true },
                  }),
                }
              : {}),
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
            apply: {
              transactions: createImportedTransactions(db.databases.for("transactions"), {
                accounts,
                ledger,
                audit,
                newId: randomUUID,
                now: clock.now,
              }),
              accounts: fileAccounts,
            },
          }),
          allowedOrigins: new Set([WEB]),
        }),
    });
  };

  const via = (server: ReturnType<typeof buildServer>, space: Space, url: string, body?: unknown) =>
    server.inject({
      method: "POST",
      url,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });

  beforeAll(async () => {
    keyed = mount(true);
    bare = mount(false);
    await keyed.ready();
    await bare.ready();
  });
  afterAll(async () => {
    await keyed?.close();
    await bare?.close();
  });

  it("R7 not wired: «create» answers 500 at the decision and at the apply, nothing stored or made; «skip» still works", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    const url = `/v1/import/batches/${batch.batchId}/decisions`;
    const refused = await via(bare, space, url, { decisions: [create(file, "a0")] });
    expect(refused.statusCode, refused.body).toBe(500);
    // A «create» stored through the wired server is not made by an unwired one either.
    expect((await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")])).statusCode).toBe(
      200,
    );
    const applied = await via(bare, space, `/v1/import/batches/${batch.batchId}/apply`);
    expect(applied.statusCode, applied.body).toBe(500);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await recorded(space.householdId)).toEqual([]);
    const skipped = await via(bare, space, url, {
      decisions: [{ kind: "file-account", fileId: file, account: "a0", action: "skip" }],
    });
    expect(skipped.statusCode, skipped.body).toBe(200);
  });

  it("R8 the flag is read for the caller's space only: off in one space refuses there and not in another", async () => {
    const off = await newSpace();
    const on = await newSpace();
    offFor.add(off.householdId);
    try {
      const a = await parsedBatch(off, [{ name: "rakhunky.csv", bytes: FILE }], false);
      const b = await parsedBatch(on, [{ name: "rakhunky.csv", bytes: FILE }], false);
      const refused = await via(keyed, off, `/v1/import/batches/${a.batchId}/decisions`, {
        decisions: [create(a.fileIds[0]!, "a0")],
      });
      expect(refused.statusCode, refused.body).toBe(403);
      const allowed = await via(keyed, on, `/v1/import/batches/${b.batchId}/decisions`, {
        decisions: [create(b.fileIds[0]!, "a0"), create(b.fileIds[0]!, "a1")],
      });
      expect(allowed.statusCode, allowed.body).toBe(200);
      // The space turned off after its decision: its apply is refused, the other space's is not affected.
      offFor.add(on.householdId);
      const late = await via(keyed, on, `/v1/import/batches/${b.batchId}/apply`);
      expect(late.statusCode, late.body).toBe(403);
      offFor.delete(on.householdId);
      expect((await via(keyed, on, `/v1/import/batches/${b.batchId}/apply`)).statusCode).toBe(200);
      expect(await accountsOfSpace(on.householdId)).toHaveLength(2);
      expect(await accountsOfSpace(off.householdId)).toEqual([]);
    } finally {
      offFor.clear();
    }
  });
});

describe("IMP-08@main-flows FR 8: a file with several accounts and no currency column (#2379)", () => {
  beforeAll(() => {
    uploadFrom = "10.0.0.79";
  });
  const BARE = [
    "Дата;Рахунок;Опис;Сума",
    "13.03.2026;Моно;Кава;-45.00",
    "14.03.2026;Готівка;Ринок;-120.50",
    "16.03.2026;Моно;Аптека;-80.00",
    "17.03.2026;Готівка;Хліб;-30.00",
  ];

  async function held(space: Space, name: string, currency: string, other?: string) {
    const id = randomUUID();
    const made = await fileAccounts.create(space.householdId, space.accountId, {
      id,
      name,
      bank: null,
      currency,
      number: null,
      ...(other ? { otherCurrencies: [other] } : {}),
    });
    expect(made.kind).toBe("created");
    return id;
  }
  const existing = (fileId: string, account: string, accountId: string) => ({
    kind: "file-account",
    fileId,
    account,
    action: "existing",
    accountId,
  });
  async function uploaded(space: Space, lines: readonly string[] = BARE) {
    const { batchId, fileIds } = await parsedBatch(space, [{ name: "a.csv", bytes: text(lines) }], false);
    return { batchId, file: fileIds[0]! };
  }
  /** What the step shows and what the history's error rows and the leave-out summary count. */
  async function refusedBy(space: Space, batchId: string, file: string) {
    const step = await call(
      space,
      "GET",
      `/v1/import/batches/${batchId}/files/${file}/review/rows?filter=error`,
    );
    const summary = await call(space, "GET", `/v1/import/batches/${batchId}/error-rows`);
    expect(summary.statusCode, summary.body).toBe(200);
    const rows = (step.json().items as { row: number }[]).map((x) => x.row);
    expect(summary.json().files.flatMap((f: { rows: number[] }) => f.rows)).toEqual(rows);
    return rows;
  }
  const currenciesWritten = async (householdId: string) =>
    (await walletsAndRows(householdId)).rows.map((r) => r.join(" ")).sort();

  it("IMP-08@main-flows FR 8: the rows of «Це мій наявний» take its currency beside a created account; a retry writes nothing more", async () => {
    const space = await newSpace();
    const mono = await held(space, "Моно", "USD");
    const { batchId, file } = await uploaded(space);
    const res = await decide(space, batchId, [
      existing(file, "a0", mono),
      create(file, "a1", { name: "Готівка", currency: "UAH" }),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    // The server's own note on the decision is never sent.
    expect(JSON.stringify(res.json())).not.toContain("heldCurrency");
    const listed = await call(space, "GET", `/v1/import/batches/${batchId}/decisions`);
    expect(listed.statusCode, listed.body).toBe(200);
    expect(JSON.stringify(listed.json())).not.toContain("heldCurrency");
    expect(await refusedBy(space, batchId, file)).toEqual([]);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    const rows = ["Готівка UAH -120.5", "Готівка UAH -30", "Моно USD -45", "Моно USD -80"];
    expect(await currenciesWritten(space.householdId)).toEqual(rows);
    expect((await apply(space, batchId)).statusCode).toBe(200);
    expect(await currenciesWritten(space.householdId)).toEqual(rows);
  });

  it("IMP-08@main-flows FR 8: two existing accounts each lend their own currency", async () => {
    const space = await newSpace();
    const mono = await held(space, "Моно", "USD");
    const cash = await held(space, "Готівка", "PLN");
    const { batchId, file } = await uploaded(space);
    await decide(space, batchId, [existing(file, "a0", mono), existing(file, "a1", cash)]);
    expect(await refusedBy(space, batchId, file)).toEqual([]);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await currenciesWritten(space.householdId)).toEqual([
      "Готівка PLN -120.5",
      "Готівка PLN -30",
      "Моно USD -45",
      "Моно USD -80",
    ]);
  });

  it("IMP-08@main-flows FR 8: an account put into an existing one («Додати до іншого…») takes its currency too", async () => {
    const space = await newSpace();
    const mono = await held(space, "Моно", "USD");
    const { batchId, file } = await uploaded(space);
    const res = await decide(space, batchId, [
      existing(file, "a0", mono),
      { kind: "file-account", fileId: file, account: "a1", action: "merge", into: "a0" },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect(await refusedBy(space, batchId, file)).toEqual([]);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect((await currenciesWritten(space.householdId)).map((r) => r.split(" ").slice(0, 2))).toEqual(
      Array(4).fill(["Моно", "USD"]),
    );
  });

  it("IMP-08@main-flows FR 8: an existing account in several currencies lends none: the rows are refused, listed and in the error file", async () => {
    const space = await newSpace();
    const mono = await held(space, "Моно", "USD", "EUR");
    const cash = await held(space, "Готівка", "UAH");
    const { batchId, file } = await uploaded(space);
    await decide(space, batchId, [existing(file, "a0", mono), existing(file, "a1", cash)]);
    expect(await refusedBy(space, batchId, file)).toEqual([2, 4]);
    const link = await call(space, "POST", `/v1/import/batches/${batchId}/files/${file}/errors/link`);
    expect(link.statusCode, link.body).toBe(200);
    expect(link.json().rows).toBe(2);
    const no = await apply(space, batchId);
    expect(no.statusCode, no.body).toBe(422);
    expect((no.json().errors as { path: string }[]).map((x) => x.path).sort()).toEqual(
      [2, 4].map((row) => `files[${file}].rows[${row}]`),
    );
    expect(await written(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 8: a row's own currency is never replaced by the account's", async () => {
    const space = await newSpace();
    const mono = await held(space, "Моно", "USD");
    const lines = BARE.map((l, i) => `${l};${i === 0 ? "Валюта" : "EUR"}`);
    const { batchId, file } = await uploaded(space, lines);
    await decide(space, batchId, [
      existing(file, "a0", mono),
      create(file, "a1", { name: "Готівка", currency: "EUR" }),
    ]);
    const done = await apply(space, batchId);
    // EUR rows of a USD account are refused as they stand, never written as USD.
    expect(done.statusCode, done.body).toBe(422);
    expect((done.json().errors as { issue: string }[]).map((x) => x.issue)).toEqual(["currency"]);
    expect(await written(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 8: another space's account lends nothing and says nothing of itself; a request cannot name the currency", async () => {
    const other = await newSpace();
    const theirs = await held(other, "Чужий", "CHF");
    const space = await newSpace();
    const { batchId, file } = await uploaded(space);
    const refused = await decide(space, batchId, [existing(file, "a0", theirs)]);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(leakText(refused.body)).not.toContain("CHF");
    const claimed = await decide(space, batchId, [{ ...existing(file, "a0", theirs), heldCurrency: "CHF" }]);
    expect(claimed.statusCode, claimed.body).toBe(400);
    await decide(space, batchId, [create(file, "a1", { name: "Готівка", currency: "UAH" })]);
    expect(await written(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 8: the file read again keeps the chosen accounts' currencies: the preview, the review and the apply agree", async () => {
    const space = await newSpace();
    const mono = await held(space, "Моно", "USD");
    const cash = await held(space, "Готівка", "UAH");
    const { batchId, file } = await uploaded(space);
    await decide(space, batchId, [existing(file, "a0", mono), existing(file, "a1", cash)]);
    const recipe = {
      schemaVersion: 1,
      file: { delimiter: ";", headerRow: 1 },
      columns: ["date", "account", "description", "amount"].map((role, i) => ({ column: i + 1, role })),
    };
    const url = `/v1/import/batches/${batchId}/files/${file}/reparse`;
    const preview = await call(space, "POST", `${url}/preview`, { recipe });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ changed: 0, errorsAfter: 0, decisionsCarried: 2 });
    const read = await call(space, "POST", url, { recipe, confirmed: true });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toMatchObject({ changed: 0, errorsAfter: 0, decisionsCarried: 2 });
    expect(await refusedBy(space, batchId, file)).toEqual([]);
    const done = await apply(space, batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await currenciesWritten(space.householdId)).toEqual([
      "Готівка UAH -120.5",
      "Готівка UAH -30",
      "Моно USD -45",
      "Моно USD -80",
    ]);
  });

  it.each([
    ["existing", "$", "UAH", false],
    ["existing", "kr", "UAH", false],
    ["existing", "$", "USD", true],
    ["create", "$", "UAH", false],
    ["create", "$", "USD", true],
  ] as const)(
    "IMP-08@main-flows FR 8: %s — a row that prints «%s» goes to an account in %s only where the sign can mean it: %s",
    async (how, sign, currency, taken) => {
      const space = await newSpace();
      const cash = await held(space, "Готівка", "UAH");
      const { batchId, file } = await uploaded(
        space,
        BARE.map((l, i) => (i === 1 ? `${l} ${sign}` : l)),
      );
      const res = await decide(space, batchId, [
        how === "existing"
          ? existing(file, "a0", await held(space, "Моно", currency))
          : create(file, "a0", { name: "Моно", currency }),
        existing(file, "a1", cash),
      ]);
      expect(res.statusCode, res.body).toBe(200);
      expect(await refusedBy(space, batchId, file)).toEqual(taken ? [] : [2]);
      const done = await apply(space, batchId);
      expect(done.statusCode, done.body).toBe(taken ? 200 : 422);
      if (taken) expect(await currenciesWritten(space.householdId)).toContain(`Моно ${currency} -45`);
      else expect(await written(space.householdId)).toEqual([]);
    },
  );

  it("IMP-08@main-flows FR 8: a row that prints «¥» under «Amount ($)» is not lent JPY: the column's name still holds it", async () => {
    const space = await newSpace();
    const cash = await held(space, "Готівка", "USD");
    const { batchId, file } = await uploaded(space, [
      "Date;Account;Description;Amount ($)",
      "13.03.2026;Моно;Кава;-45.00 ¥",
      ...BARE.slice(2),
    ]);
    await decide(space, batchId, [
      create(file, "a0", { name: "Моно", currency: "JPY" }),
      existing(file, "a1", cash),
    ]);
    expect(await refusedBy(space, batchId, file)).toContain(2);
    expect((await apply(space, batchId)).statusCode).toBe(422);
    expect(await written(space.householdId)).toEqual([]);
  });

  it.each([
    ["existing", "$", "-45.00", true],
    ["existing", "kr", "-45.00", true],
    ["create", "$", "-45.00", true],
    ["create", "$", "-1850.00", false],
  ] as const)(
    "IMP-08@main-flows FR 8: %s — the purchase's «%s» (%s) beside an amount of -1850.00 leaves it in the account's UAH: %s",
    async (how, sign, bought, taken) => {
      const space = await newSpace();
      const cash = await held(space, "Готівка", "UAH");
      const { batchId, file } = await uploaded(space, [
        "Date;Account;Description;Amount;Original amount;Original currency",
        `13.03.2026;Моно;Кава;-1850.00;${bought};${sign}`,
        "14.03.2026;Готівка;Ринок;-120.50;;",
        "16.03.2026;Моно;Аптека;-80.00;;",
        "17.03.2026;Готівка;Хліб;-30.00;;",
      ]);
      const res = await decide(space, batchId, [
        how === "existing"
          ? existing(file, "a0", await held(space, "Моно", "UAH"))
          : create(file, "a0", { name: "Моно", currency: "UAH" }),
        existing(file, "a1", cash),
      ]);
      expect(res.statusCode, res.body).toBe(200);
      expect(await refusedBy(space, batchId, file)).toEqual(taken ? [] : [2]);
      const done = await apply(space, batchId);
      expect(done.statusCode, done.body).toBe(taken ? 200 : 422);
      if (taken) expect(await currenciesWritten(space.householdId)).toContain("Моно UAH -1850");
      else expect(await written(space.householdId)).toEqual([]);
    },
  );

  /** The same lines uploaded for the space's EUR account «Моно». */
  async function boundTo(space: Space, lines: readonly string[] = BARE) {
    space.eur = await held(space, "Моно", "EUR");
    const { batchId, fileIds } = await parsedBatch(space, [{ name: "a.csv", bytes: text(lines) }], true);
    return { batchId, file: fileIds[0]!, mono: space.eur };
  }

  it("IMP-08@main-flows FR 8: the account a file is uploaded for lends nothing to another account in several currencies", async () => {
    const space = await newSpace();
    const { batchId, file, mono } = await boundTo(space);
    const cash = await held(space, "Готівка", "USD", "EUR");
    await decide(space, batchId, [existing(file, "a0", mono), existing(file, "a1", cash)]);
    expect(await refusedBy(space, batchId, file)).toEqual([3, 5]);
    expect((await apply(space, batchId)).statusCode).toBe(422);
    expect(await written(space.householdId)).toEqual([]);
  });

  it.each(["existing", "create"] as const)(
    "IMP-08@main-flows FR 8: %s — another account of a file uploaded for a EUR one is written in its own PLN",
    async (how) => {
      const space = await newSpace();
      const { batchId, file, mono } = await boundTo(space);
      const res = await decide(space, batchId, [
        existing(file, "a0", mono),
        how === "existing"
          ? existing(file, "a1", await held(space, "Готівка", "PLN"))
          : create(file, "a1", { name: "Готівка", currency: "PLN" }),
      ]);
      expect(res.statusCode, res.body).toBe(200);
      expect(await refusedBy(space, batchId, file)).toEqual([]);
      const done = await apply(space, batchId);
      expect(done.statusCode, done.body).toBe(200);
      expect(await currenciesWritten(space.householdId)).toEqual([
        "Готівка PLN -120.5",
        "Готівка PLN -30",
        "Моно EUR -45",
        "Моно EUR -80",
      ]);
    },
  );

  const SAME = [
    "Date;Account;Description;Amount;Original amount;Original currency",
    "13.03.2026;Моно;Кава;-45.00;-45.00;USD",
    // A second row: the column is read as the accounts' one.
    "14.03.2026;Моно;Хліб;-30.00;;",
  ];

  it.each([
    ["existing", "UAH", false],
    ["create", "UAH", false],
    ["existing", "USD", true],
    ["create", "USD", true],
  ] as const)(
    "IMP-08@main-flows FR 8: %s — a purchase in USD of the amount's size goes to an account in %s: %s",
    async (how, currency, taken) => {
      const space = await newSpace();
      const { batchId, file } = await uploaded(space, SAME);
      const res = await decide(space, batchId, [
        how === "existing"
          ? existing(file, "a0", await held(space, "Моно", currency))
          : create(file, "a0", { name: "Моно", currency }),
      ]);
      expect(res.statusCode, res.body).toBe(200);
      expect(await refusedBy(space, batchId, file)).toEqual(taken ? [] : [2]);
      const done = await apply(space, batchId);
      expect(done.statusCode, done.body).toBe(taken ? 200 : 422);
      const rows = [`Моно ${currency} -30`, `Моно ${currency} -45`];
      if (taken) {
        expect(await currenciesWritten(space.householdId)).toEqual(rows);
        return;
      }
      expect(await written(space.householdId)).toEqual([]);
      // The person says the currency, and the row goes in.
      const typed = await decide(space, batchId, [
        { kind: "row-fields", fileId: file, row: 2, fields: { currency } },
      ]);
      expect(typed.statusCode, typed.body).toBe(200);
      const then = await apply(space, batchId);
      expect(then.statusCode, then.body).toBe(200);
      expect(await currenciesWritten(space.householdId)).toEqual(rows);
    },
  );

  it.each([
    ["bound at the upload", "bound"],
    ["«Створити»", "create"],
    ["«Це мій наявний»", "existing"],
  ] as const)(
    "IMP-08@main-flows FR 8: a file with one account, %s — a purchase in USD of the amount's size is not written as UAH",
    async (_name, how) => {
      const space = await newSpace();
      const lines = [
        "Date;Description;Amount;Original amount;Original currency",
        "13.03.2026;Кава;-45.00;-45.00;USD",
      ];
      const account = await held(space, "Моно", "UAH");
      if (how === "bound") space.eur = account;
      const { batchId, fileIds } = await parsedBatch(
        space,
        [{ name: "a.csv", bytes: text(lines) }],
        how === "bound",
      );
      const file = fileIds[0]!;
      const res = await decide(space, batchId, [
        ...(how === "create" ? [create(file, "own", { name: "Картка", currency: "UAH" })] : []),
        ...(how === "existing" ? [existing(file, "own", account)] : []),
        flag(file),
      ]);
      expect(res.statusCode, res.body).toBe(200);
      expect(await refusedBy(space, batchId, file)).toEqual([2]);
      expect((await apply(space, batchId)).statusCode).toBe(422);
      expect(await written(space.householdId)).toEqual([]);
    },
  );

  it.each([
    { name: "a sign", header: "Amount", cells: "$45.00;", code: "UAH", asked: true },
    { name: "an unknown code", header: "Amount", cells: "-45.00;BGN", code: "UAH", asked: true },
    { name: "the account's own sign", header: "Amount", cells: "$45.00;", code: "USD", asked: false },
    {
      name: "a sign the account's currency prints too",
      header: "Amount",
      cells: "$45.00;",
      code: "COP",
      asked: false,
    },
    { name: "the pound of Egypt", header: "Amount", cells: "£45.00;", code: "EGP", asked: false },
    { name: "a pound beside the hryvnia", header: "Amount", cells: "£45.00;", code: "UAH", asked: true },
    { name: "a header's sign", header: "Amount (₴)", cells: "-45.00;USD", code: "UAH", asked: false },
  ])(
    "IMP-08@main-flows FR 8: a purchase of the same size, $name: asked $asked — bound, created and existing",
    async ({ header, cells, code, asked }) => {
      // Twelve uploads of their own address: the per-address upload limit counts the rest of the file apart.
      const before = uploadFrom;
      uploadFrom = "127.0.8.58";
      onTestFinished(() => {
        uploadFrom = before;
      });
      for (const how of ["bound", "create", "existing"] as const) {
        const space = await newSpace();
        const account = await held(space, "Моно", code);
        if (how === "bound") space.eur = account;
        const lines = [
          `Date;Description;${header};Original amount;Original currency`,
          `13.03.2026;Кава;-45.00;${cells}`,
          "14.03.2026;Чай;-9.00;-2.00;PLN",
        ];
        const { batchId, fileIds } = await parsedBatch(
          space,
          [{ name: "a.csv", bytes: text(lines) }],
          how === "bound",
        );
        const file = fileIds[0]!;
        const decided = await decide(space, batchId, [
          ...(how === "create" ? [create(file, "own", { name: "Картка", currency: code })] : []),
          ...(how === "existing" ? [existing(file, "own", account)] : []),
          flag(file),
        ]);
        expect(decided.statusCode).toBe(200);
        const applied = await apply(space, batchId);
        expect([how, applied.statusCode]).toEqual([how, asked ? 422 : 200]);
        const into = how === "create" ? "Картка" : "Моно";
        expect(await currenciesWritten(space.householdId)).toEqual(
          asked ? [] : [`${into} ${code} -45`, `${into} ${code} -9`],
        );
      }
    },
  );

  it("IMP-01@poc FR 16, IMP-08@main-flows FR 8: a «Невдала» purchase of the amount's size still reverses the «в обробці» one written in the account's currency", async () => {
    const space = await newSpace();
    space.eur = await held(space, "Моно", "UAH");
    const statement = (status: string, other: string) => [
      "Date;Description;Amount;Original amount;Original currency;Status",
      `13.03.2026;Кава;-45.00;-45.00;USD;${status}`,
      `${other};Хліб;-30.00;;;Виконано`,
    ];
    const pending = await parsedBatch(space, [
      { name: "a.csv", bytes: text(statement("В обробці", "14.03.2026")) },
    ]);
    const said = await decide(space, pending.batchId, [
      { kind: "row-fields", fileId: pending.fileIds[0]!, row: 2, fields: { currency: "UAH" } },
      flag(pending.fileIds[0]!),
    ]);
    expect(said.statusCode, said.body).toBe(200);
    const first = await apply(space, pending.batchId);
    expect(first.statusCode, first.body).toBe(200);
    expect(await currenciesWritten(space.householdId)).toEqual(["Моно UAH -30", "Моно UAH -45"]);

    const later = await parsedBatch(space, [
      { name: "b.csv", bytes: text(statement("Невдала", "15.03.2026")) },
    ]);
    // The row is no question: nothing would tell the person that the payment stays in the balance.
    expect(await refusedBy(space, later.batchId, later.fileIds[0]!)).toEqual([]);
    const flagged = await decide(space, later.batchId, [flag(later.fileIds[0]!)]);
    expect(flagged.statusCode, flagged.body).toBe(200);
    const second = await apply(space, later.batchId);
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().result.counts).toMatchObject({ failed: 1, revert: 1 });
  });

  it("IMP-01@poc FR 16, IMP-08@main-flows FR 8: a «Невдала» sum the header names in dollars never reverses a payment in the account's hryvnias", async () => {
    const before = uploadFrom;
    uploadFrom = "127.0.8.59";
    onTestFinished(() => {
      uploadFrom = before;
    });
    const space = await newSpace();
    space.eur = await held(space, "Моно", "UAH");
    const pending = await parsedBatch(space, [
      {
        name: "a.csv",
        bytes: text([
          "Date;Description;Amount;Status",
          "13.03.2026;Кава;-45.00;В обробці",
          "14.03.2026;Хліб;-30.00;Виконано",
        ]),
      },
    ]);
    await decide(space, pending.batchId, [flag(pending.fileIds[0]!)]);
    const first = await apply(space, pending.batchId);
    expect(first.statusCode, first.body).toBe(200);

    const later = await parsedBatch(space, [
      {
        name: "b.csv",
        bytes: text([
          "Date;Description;Amount ($);Status",
          "13.03.2026;Кава;-45.00;Невдала",
          "15.03.2026;Чай;-9.00;Виконано",
        ]),
      },
    ]);
    const said = await decide(space, later.batchId, [
      { kind: "row-fields", fileId: later.fileIds[0]!, row: 3, fields: { currency: "UAH" } },
      flag(later.fileIds[0]!),
    ]);
    expect(said.statusCode, said.body).toBe(200);
    const second = await apply(space, later.batchId);
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().result.counts).toMatchObject({ failed: 1, revert: 0 });
    expect(await currenciesWritten(space.householdId)).toContain("Моно UAH -45");
  });
});

describe("IMP-05@main-flows AC4 (main-flows PR 2): «Створити рахунок» has no comparison with another's account", () => {
  it("IMP-05@main-flows AC4: a statement whose account ends in 5678 and differs from the recipe's, «Створити рахунок» on the accounts step — «Перевірка» has no question about another's account", async () => {
    const space = await newSpace();
    // The file names an account ending in 5678; the recipe is bound to another one, so «Це мій наявний» would compare.
    const mine = ["UA", "00", "000000", "0000000", "123456", "987654"].join("");
    const foreign = ["UA", "00", "111111", "0000000", "222222", "335678"].join("");
    const saved = await call(space, "POST", "/v1/import/recipes", {
      name: "Синтетичний банк",
      recipe: { schemaVersion: 1, account: { by: "iban", value: mine } },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const batch = await batchWith(space, [
      {
        name: "kartka-5678.csv",
        bytes: text([`IBAN;${foreign}`, "Дата;Сума;Опис", "15.03.2026;500.00;Зарплата"]),
      },
    ]);
    const file = batch.fileIds[0]!;
    const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: [{ fileId: file, recipeId: saved.json().id }],
    });
    expect(started.statusCode, started.body).toBe(200);
    await work(space.householdId);
    const shown = (await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).json();
    expect(shown.files[0].checks.account.status).toBe("mismatch");
    const readiness = async () =>
      (await call(space, "GET", `/v1/import/batches/${batch.batchId}/readiness`)).json() as {
        ready: boolean;
        refusals: { code: string }[];
      };
    const res = await decide(space, batch.batchId, [
      create(file, "own", { name: "Рахунок ··5678", currency: "UAH" }),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await readiness()).refusals.map((r) => r.code)).not.toContain("confirm-account");
  });
});

// prettier-ignore
const CARDS = text([
  "Дата;Опис;Source;Сума в валюті картки;Operation amount;Валюта операції",
  "01.03.2026;Market A;Card One;-100.00;-100.00;UAH",
  "02.03.2026;Market B;Card One;-50.00;-50.00;UAH",
  "03.03.2026;Cafe C;Card One;-30.00;-30.00;UAH",
  "04.03.2026;Shop D;Card One;-430.00;-10.00;EUR",
  "05.03.2026;Kiosk F;Card One;—;-8.00;UAH",
  "01.03.2026;Bakery G;Card Two;-4.00;-4.00;EUR",
  "02.03.2026;Bakery H;Card Two;-5.00;-5.00;EUR",
  "03.03.2026;Bakery I;Card Two;-6.00;-6.00;EUR",
  "04.03.2026;Metro J;Card Two;-10.00;-450.00;UAH",
]);

async function walletsAndRows(householdId: string) {
  const wallets = await db.owner.query<{ name: string; currency: string }>(
    `SELECT a.name, s.currency FROM accounts.accounts a JOIN accounts.subaccounts s ON s.account_id = a.id
      WHERE a.household_id = $1 ORDER BY a.name, s.currency`,
    [householdId],
  );
  const rows = await db.owner.query<{ name: string; currency: string; amount: string }>(
    `SELECT a.name, t.currency, trim_scale(t.amount)::text AS amount FROM transactions.transactions t
       JOIN accounts.accounts a ON a.id = t.account_id WHERE t.household_id = $1 ORDER BY a.name, t.import_row`,
    [householdId],
  );
  return {
    wallets: wallets.rows.map((w) => [w.name, w.currency]),
    rows: rows.rows.map((r) => [r.name, r.currency, r.amount]),
  };
}

describe("IMP-02@main-flows FR 1 (owner, 2026-12-22): the account's currency is not the operations'", () => {
  beforeAll(() => {
    uploadFrom = "10.0.0.22";
  });

  it("IMP-02@main-flows FR 1: two cards with purchases abroad — one wallet per card, every row in the card's currency", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "kartky.csv", bytes: CARDS }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")]);
    const done = await apply(space, batch.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await walletsAndRows(space.householdId)).toEqual({
      wallets: [
        ["Card One", "UAH"],
        ["Card Two", "EUR"],
      ],
      rows: [
        ...["-100", "-50", "-30", "-430", "-8"].map((a) => ["Card One", "UAH", a]),
        ...["-4", "-5", "-6", "-10"].map((a) => ["Card Two", "EUR", a]),
      ],
    });
  });

  it.each(["EUR", "UAH"])(
    "IMP-02@main-flows FR 1: an operation amount with an empty currency cell is never written in the account's currency (%s)",
    async (currency) => {
      for (const [lines, issue] of [
        [
          [
            "Дата;Опис;Сума;Валюта",
            "01.03.2026;a;-1.00;EUR",
            "02.03.2026;b;-2.00;USD",
            "03.03.2026;c;-3.00;",
          ],
          "currency",
        ],
        [
          [
            "Дата;Опис;Сума в валюті картки;Operation amount;Валюта операції",
            "01.03.2026;a;-1.00;-1.00;UAH",
            "02.03.2026;b;-2.00;-2.00;UAH",
            "03.03.2026;c;-3.00;-3.00;UAH",
            "04.03.2026;d;—;-4.00;",
          ],
          "no-amount",
        ],
      ] as const) {
        const space = await newSpace();
        const batch = await parsedBatch(space, [{ name: "a.csv", bytes: text(lines) }], false);
        const file = batch.fileIds[0]!;
        const decided = await decide(space, batch.batchId, [
          create(file, "own", { name: "Картка", currency }),
          flag(file),
        ]);
        expect(decided.statusCode, decided.body).toBe(200);
        const res = await apply(space, batch.batchId);
        expect(res.statusCode, res.body).toBe(422);
        expect(res.json().errors).toMatchObject([{ issue }]);
        expect((await walletsAndRows(space.householdId)).rows).toEqual([]);
      }
    },
  );

  it("IMP-02@main-flows FR 1: a card amount with an empty currency cell is written in the account's currency", async () => {
    const space = await newSpace();
    const lines = [
      "Дата;Опис;Сума в валюті картки;Operation amount;Валюта операції",
      "01.03.2026;a;-7.00;-7.00;",
      "02.03.2026;b;-9.00;-9.00;UAH",
    ];
    const batch = await parsedBatch(space, [{ name: "a.csv", bytes: text(lines) }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [
      create(file, "own", { name: "Картка", currency: "UAH" }),
      flag(file),
    ]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect((await walletsAndRows(space.householdId)).rows).toEqual([
      ["Картка", "UAH", "-7"],
      ["Картка", "UAH", "-9"],
    ]);
  });
});

describe("IMP-02@main-flows FR 1: rows without a card amount on an account of unknown currency", () => {
  beforeAll(() => {
    uploadFrom = "10.0.0.23";
  });

  it("IMP-02@main-flows FR 1: the person names EUR — the EUR operations are written, another currency is shown for a decision, never written or converted", async () => {
    const space = await newSpace();
    const lines = [
      "Дата;Опис;Сума в валюті картки;Operation amount;Валюта операції",
      "01.03.2026;a;—;-11.00;EUR",
      "02.03.2026;b;—;-12.00;EUR",
      "03.03.2026;c;—;-13.00;USD",
      // One card amount: without it the column holds no number and is not read as the card's.
      "04.03.2026;d;-5.00;-7.00;USD",
    ];
    const batch = await parsedBatch(space, [{ name: "a.csv", bytes: text(lines) }], false);
    const file = batch.fileIds[0]!;
    const decided = await decide(space, batch.batchId, [
      create(file, "own", { name: "Картка", currency: "EUR" }),
      flag(file),
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    const refused = await apply(space, batch.batchId);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().errors).toEqual([
      { in: "path", path: `files[${file}].rows[4]`, issue: "currency" },
    ]);
    expect((await walletsAndRows(space.householdId)).rows).toEqual([]);

    await decide(space, batch.batchId, [{ kind: "row", fileId: file, row: 4, action: "exclude" }]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(await walletsAndRows(space.householdId)).toEqual({
      wallets: [["Картка", "EUR"]],
      rows: [
        ["Картка", "EUR", "-11"],
        ["Картка", "EUR", "-12"],
        ["Картка", "EUR", "-5"],
      ],
    });
  });
});

describe("IMP-08@main-flows FR 12: «Перевірка» lists the rows without a currency exactly as the apply refuses them", () => {
  const TWO = "Дата;Рахунок;Опис;Сума";
  const CARD = `${TWO} в валюті картки;Сума операції;Валюта операції`;
  it.each([
    {
      name: "an empty cell of a column that names two currencies",
      lines: [
        `${TWO};Валюта`,
        "13.03.2026;Моно;Кава;-45.00;EUR",
        "14.03.2026;Готівка;Ринок;-120.50;USD",
        "16.03.2026;Моно;Аптека;-80.00;",
        "17.03.2026;Готівка;Хліб;-30.00;USD",
      ],
      refused: [4],
    },
    {
      name: "the file names another currency for the card",
      lines: [
        CARD,
        "13.03.2026;Моно;Кава;-45.00;-45.00;USD",
        "14.03.2026;Готівка;Ринок;-120.50;-120.50;EUR",
        "16.03.2026;Моно;Аптека;-80.00;-90.00;PLN",
        "17.03.2026;Готівка;Хліб;-30.00;-33.00;PLN",
      ],
      refused: [2, 4],
    },
    {
      name: "no currency column: the created accounts' currency",
      lines: [
        TWO,
        "13.03.2026;Моно;Кава;-45.00",
        "14.03.2026;Готівка;Ринок;-120.50",
        "16.03.2026;Моно;Аптека;-80.00",
        "17.03.2026;Готівка;Хліб;-30.00",
      ],
      refused: [],
    },
  ])("IMP-08@main-flows FR 12: $name", async ({ lines, refused }) => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsedBatch(space, [{ name: "a.csv", bytes: text(lines) }], false);
    const file = fileIds[0]!;
    const decisions = [
      create(file, "a0", { name: "Моно", currency: "EUR" }),
      create(file, "a1", { name: "Готівка", currency: "EUR" }),
    ];
    expect((await decide(space, batchId, decisions)).statusCode).toBe(200);
    const errors = await call(
      space,
      "GET",
      `/v1/import/batches/${batchId}/files/${file}/review/rows?filter=error`,
    );
    expect((errors.json().items as { row: number }[]).map((x) => x.row)).toEqual(refused);
    if (refused.length > 0) {
      const no = await apply(space, batchId);
      expect(no.statusCode, no.body).toBe(422);
      expect((no.json().errors as { path: string }[]).map((x) => x.path).sort()).toEqual(
        refused.map((row) => `files[${file}].rows[${row}]`),
      );
      const skip = refused.map((row) => ({ kind: "row", fileId: file, row, action: "exclude" }));
      expect((await decide(space, batchId, skip)).statusCode).toBe(200);
    }
    const yes = await apply(space, batchId);
    expect(yes.statusCode, yes.body).toBe(200);
    expect(await written(space.householdId)).toHaveLength(4 - refused.length);
  });
});

describe("IMP-08@main-flows FR 12, FR 13: «Перевірка» does not ask about the rows of a skipped account", () => {
  const HEAD = "Дата;Рахунок;Опис;Сума";
  it.each([
    {
      name: "a row whose amount does not read",
      lines: [
        HEAD,
        "13.03.2026;Моно;Кава;-45.00",
        "14.03.2026;Готівка;Ринок;-120.50",
        "16.03.2026;Моно;Аптека;-80.00",
        "17.03.2026;Готівка;Хліб;сорок",
        "18.03.2026;Моно;Сир;-10.00",
      ],
    },
    {
      name: "an empty cell of a column that names two currencies",
      lines: [
        `${HEAD};Валюта`,
        "13.03.2026;Моно;Кава;-45.00;EUR",
        "14.03.2026;Готівка;Ринок;-120.50;USD",
        "16.03.2026;Моно;Аптека;-80.00;EUR",
        "17.03.2026;Готівка;Хліб;-30.00;",
        "18.03.2026;Моно;Сир;-10.00;EUR",
      ],
    },
  ])("IMP-08@main-flows FR 12, FR 13: $name", async ({ lines }) => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsedBatch(space, [{ name: "a.csv", bytes: text(lines) }], false);
    const file = fileIds[0]!;
    const errors = async () => {
      const r = await call(
        space,
        "GET",
        `/v1/import/batches/${batchId}/files/${file}/review/rows?filter=error`,
      );
      return (r.json().items as { row: number }[]).map((x) => x.row);
    };
    const mono = create(file, "a0", { name: "Моно", currency: "EUR" });
    const cash = create(file, "a1", { name: "Готівка", currency: "EUR" });
    expect((await decide(space, batchId, [mono, cash])).statusCode).toBe(200);
    expect(await errors()).toEqual([5]);
    const skip = { kind: "file-account", fileId: file, account: "a1", action: "skip" };
    expect((await decide(space, batchId, [skip])).statusCode).toBe(200);
    expect(await errors()).toEqual([]);
    const applied = await apply(space, batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await written(space.householdId)).toHaveLength(3);
  });
});

describe("IMP-08@main-flows FR 8 (issue #2368): a made account is found by what it is in the file, not by its place", () => {
  /** Two accounts of an account column; a re-reading from the header on line 2 puts «Готівка» first. */
  const bytes = text([
    "Дата;Рахунок;Опис;Сума;Валюта",
    "13.03.2026;Моно;Кава;-45.00;EUR",
    "14.03.2026;Готівка;Ринок;-120.50;EUR",
    "15.03.2026;Готівка;Хліб;-30.00;EUR",
    "16.03.2026;Моно;Аптека;-80.00;EUR",
  ]);
  const recipe = (headerRow: number) => ({
    schemaVersion: 1,
    file: { delimiter: ";", headerRow },
    columns: [
      { column: 1, role: "date" },
      { column: 2, role: "account" },
      { column: 3, role: "description" },
      { column: 4, role: "amount" },
      { column: 5, role: "currency" },
    ],
  });

  /** The written rows as «account name: amount», sorted. */
  async function placed(householdId: string) {
    const { rows } = await db.owner.query<{ name: string; amount: string }>(
      `SELECT a.name, trim_scale(t.amount)::text AS amount FROM transactions.transactions t
         JOIN accounts.accounts a ON a.household_id = t.household_id AND a.id = t.account_id
        WHERE t.household_id = $1`,
      [householdId],
    );
    return rows.map((r) => `${r.name}: ${r.amount}`).sort();
  }

  async function firstMadeThenRead(source = bytes) {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: source }], false);
    const file = batch.fileIds[0]!;
    const url = `/v1/import/batches/${batch.batchId}/files/${file}/reparse`;
    expect((await decide(space, batch.batchId, [create(file, "a0"), create(file, "a1")])).statusCode).toBe(
      200,
    );
    createdNow = 0;
    refuseFrom = 1;
    try {
      expect((await apply(space, batch.batchId)).statusCode).toBe(422);
    } finally {
      refuseFrom = null;
    }
    const read = await call(space, "POST", url, { recipe: recipe(2), confirmed: true });
    expect(read.statusCode, read.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    return { space, read: read.json() };
  }

  it("IMP-08@main-flows FR 8: read again with the accounts in another order, each account's rows go to the account of its name", async () => {
    const { space } = await firstMadeThenRead();
    expect((await accountsOfSpace(space.householdId)).map((a) => a.name)).toEqual(["Готівка", "Моно"]);
    expect(await placed(space.householdId)).toEqual(["Готівка: -120.5", "Готівка: -30", "Моно: -80"]);
  });

  it("IMP-08@main-flows FR 8: the balance for today and a new name follow the account to its new place; nothing is made twice", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [
      create(file, "a0"),
      create(file, "a1", { balances: [{ currency: "EUR", amount: "500" }] }),
    ]);
    // The first account is made, the second refused; then the file is read again.
    createdNow = 0;
    refuseFrom = 1;
    try {
      expect((await apply(space, batch.batchId)).statusCode).toBe(422);
    } finally {
      refuseFrom = null;
    }
    const read = await call(space, "POST", `/v1/import/batches/${batch.batchId}/files/${file}/reparse`, {
      recipe: recipe(2),
      confirmed: true,
    });
    expect(read.statusCode, read.body).toBe(200);
    // «Моно» is the second account now; the person names it anew between the tries.
    expect((await decide(space, batch.batchId, [create(file, "a1", { name: "Моно нова" })])).statusCode).toBe(
      200,
    );
    balancesGiven.length = 0;
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const made = await accountsOfSpace(space.householdId);
    expect(made.map((a) => a.name)).toEqual(["Готівка", "Моно"]);
    expect(balancesGiven).toEqual([{ accountId: made[0]!.id, amount: "500" }]);
    expect((await recorded(space.householdId)).map((r) => r.account_id).sort()).toEqual(
      made.map((a) => a.id).sort(),
    );
  });

  it("IMP-16@main-flows FR 3: accounts another reading names in the same places are recorded beside the first ones, so the cancel finds each", async () => {
    const space = await newSpace();
    const named = text([
      "Дата;Рахунок;Опис;Сума;Валюта;Куди",
      "13.03.2026;Моно;Кава;-45.00;EUR;Сейф",
      "14.03.2026;Готівка;Ринок;-120.50;EUR;Банка",
      "15.03.2026;Готівка;Хліб;-30.00;EUR;Банка",
      "16.03.2026;Моно;Аптека;-80.00;EUR;Сейф",
    ]);
    const batch = await parsedBatch(space, [{ name: "kudy.csv", bytes: named }], false);
    const file = batch.fileIds[0]!;
    const both = [create(file, "a0"), create(file, "a1")];
    expect((await decide(space, batch.batchId, both)).statusCode).toBe(200);
    createdNow = 0;
    refuseFrom = 1;
    try {
      expect((await apply(space, batch.batchId)).statusCode).toBe(422);
    } finally {
      refuseFrom = null;
    }
    const byColumn = {
      ...recipe(1),
      columns: [
        { column: 1, role: "date" },
        { column: 2, role: "ignore" },
        { column: 3, role: "description" },
        { column: 4, role: "amount" },
        { column: 5, role: "currency" },
        { column: 6, role: "account" },
      ],
    };
    const read = await call(space, "POST", `/v1/import/batches/${batch.batchId}/files/${file}/reparse`, {
      recipe: byColumn,
      confirmed: true,
    });
    expect(read.statusCode, read.body).toBe(200);
    expect((await decide(space, batch.batchId, both)).statusCode).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(await placed(space.householdId)).toEqual([
      "Банка: -120.5",
      "Банка: -30",
      "Сейф: -45",
      "Сейф: -80",
    ]);
    const listed = await recorded(space.householdId);
    const made = await accountsOfSpace(space.householdId);
    expect(made.map((a) => a.name)).toEqual(["Банка", "Моно", "Сейф"]);
    // The first reading's «Готівка» was never made: its record names no account.
    expect(listed.map((r) => r.account_key)).toEqual(["a0", "a1", "a998", "a999"]);
    expect(listed.map((r) => r.account_id)).toEqual(expect.arrayContaining(made.map((a) => a.id)));
  });

  it("IMP-08@main-flows FR 8: read again without the first account, the other's rows do not go to the account made for it", async () => {
    const { space } = await firstMadeThenRead(
      text([
        "Дата;Рахунок;Опис;Сума;Валюта",
        "13.03.2026;Моно;Кава;-45.00;EUR",
        "14.03.2026;Готівка;Ринок;-120.50;EUR",
        "15.03.2026;Готівка;Хліб;-30.00;EUR",
        "16.03.2026;Готівка;Сир;-80.00;EUR",
      ]),
    );
    expect(await placed(space.householdId)).toEqual(["Готівка: -120.5", "Готівка: -30", "Готівка: -80"]);
  });
});

describe("IMP-16@main-flows FR 3, IMP-08@main-flows FR 8 (security review of #2547): a made account always has its record", () => {
  const FIRST = randomUUID();
  const SECOND = randomUUID();

  async function openBatch() {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    return { space, batchId: batch.batchId, fileId: batch.fileIds[0]! };
  }

  it("IMP-16@main-flows FR 3: two applies of two readings recording at once keep both accounts, under two keys", async () => {
    const { space, batchId, fileId } = await openBatch();
    const sessions = db.databases.for("import-sessions");
    let written!: () => void;
    let release!: () => void;
    const firstWritten = new Promise<void>((r) => (written = r));
    const held = new Promise<void>((r) => (release = r));
    const first = sessions.inHousehold(space.householdId, async (q) => {
      await createdAccountsTx(q).recordCreatedAccounts(
        batchId,
        [{ fileId, key: "a0", accountId: FIRST }],
        new Date(now),
      );
      written();
      await held;
    });
    await firstWritten;
    const second = sessions.inHousehold(space.householdId, (q) =>
      createdAccountsTx(q).recordCreatedAccounts(
        batchId,
        [{ fileId, key: "a0", accountId: SECOND }],
        new Date(now),
      ),
    );
    // The second one waits for the first (its row or the batch) before the first commits.
    await expect
      .poll(async () => {
        const { rows } = await db.owner.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return rows[0]!.n;
      })
      .toBeGreaterThan(0);
    release();
    await Promise.all([first, second]);
    const rows = await recorded(space.householdId);
    expect(rows.map((r) => r.account_id).sort()).toEqual([FIRST, SECOND].sort());
    expect(rows.map((r) => r.account_key)).toEqual(["a0", "a999"]);
  });

  it("IMP-16@main-flows FR 3: with no key left the record is refused, never left out in silence", async () => {
    const { space, batchId, fileId } = await openBatch();
    await db.owner.query(
      `INSERT INTO import_sessions.batch_created_accounts
         (household_id, batch_id, file_id, account_key, account_id, created_at)
       SELECT $1, $2, $3, 'a' || n, gen_random_uuid(), now() FROM generate_series(0, 999) AS n`,
      [space.householdId, batchId, fileId],
    );
    await expect(
      db.databases
        .for("import-sessions")
        .inHousehold(space.householdId, (q) =>
          createdAccountsTx(q).recordCreatedAccounts(
            batchId,
            [{ fileId, key: "a0", accountId: FIRST }],
            new Date(now),
          ),
        ),
    ).rejects.toThrow();
  });

  it("IMP-16@main-flows FR 3: an apply whose checks are older than a new decision makes and records no account", async () => {
    const { space, batchId, fileId } = await openBatch();
    expect((await decide(space, batchId, [create(fileId, "a0"), create(fileId, "a1")])).statusCode).toBe(200);
    // The apply opens the rows after its checks: the person decides anew just then.
    const moved = vi.spyOn(keys, "openBytes").mockImplementationOnce(async (...args) => {
      moved.mockRestore();
      expect((await decide(space, batchId, [create(fileId, "a0", { name: "Інша" })])).statusCode).toBe(200);
      return keys.openBytes(...args);
    });
    try {
      expect((await apply(space, batchId)).statusCode).toBe(409);
    } finally {
      moved.mockRestore();
    }
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
    expect(await recorded(space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows FR 8: two accounts the file shows alike («…1234»), read again in another order: the rows of each go to the account the person named for it", async () => {
    const space = await newSpace();
    const [olena, ivan] = ["1111 2222 3333", "5555 6666 7777"].map((n) => `Картка ${n} 1234`);
    const bytes = text([
      "Дата;Рахунок;Опис;Сума;Валюта",
      `13.03.2026;${olena};Кава;-45.00;EUR`,
      `14.03.2026;${ivan};Ринок;-120.50;EUR`,
      `15.03.2026;${ivan};Хліб;-30.00;EUR`,
      `16.03.2026;${olena};Аптека;-80.00;EUR`,
    ]);
    const batch = await parsedBatch(space, [{ name: "kartky.csv", bytes }], false);
    const file = batch.fileIds[0]!;
    const first = await decide(space, batch.batchId, [
      create(file, "a0", { name: "Картка Олени" }),
      create(file, "a1", { name: "Картка Івана" }),
    ]);
    expect(first.statusCode, first.body).toBe(200);
    createdNow = 0;
    refuseFrom = 1;
    try {
      expect((await apply(space, batch.batchId)).statusCode).toBe(422);
    } finally {
      refuseFrom = null;
    }
    const read = await call(space, "POST", `/v1/import/batches/${batch.batchId}/files/${file}/reparse`, {
      recipe: {
        schemaVersion: 1,
        file: { delimiter: ";", headerRow: 2 },
        columns: [
          { column: 1, role: "date" },
          { column: 2, role: "account" },
          { column: 3, role: "description" },
          { column: 4, role: "amount" },
          { column: 5, role: "currency" },
        ],
      },
      confirmed: true,
    });
    expect(read.statusCode, read.body).toBe(200);
    // Ivan's card is the first one now; the person names both again.
    const again = await decide(space, batch.batchId, [
      create(file, "a0", { name: "Картка Івана" }),
      create(file, "a1", { name: "Картка Олени" }),
    ]);
    expect(again.statusCode, again.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ name: string; amount: string }>(
      `SELECT a.name, trim_scale(t.amount)::text AS amount FROM transactions.transactions t
         JOIN accounts.accounts a ON a.household_id = t.household_id AND a.id = t.account_id
        WHERE t.household_id = $1`,
      [space.householdId],
    );
    expect(rows.map((r) => `${r.name}: ${r.amount}`).sort()).toEqual([
      "Картка Івана: -120.5",
      "Картка Івана: -30",
      "Картка Олени: -80",
    ]);
  });
});
