import { randomBytes, randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  createAccountStatements,
  createFileAccountCreation,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createImportedTransactions, createTransactionsServices } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-01@engine FR 3 with the real module accounts: what the account card shows when the import's balance step, the
 * balance typed for today and «Роз'єднати» meet a «в обробці» row. Through the real API and workers on a real
 * PostgreSQL; the engine's switch is the test's (`engineOn`, per space). Synthetic data only.
 */
const WEB = "http://localhost:5173";
const clock = { now: () => Date.parse("2026-11-20T10:00:00Z") };
/** The spaces the new engine is on for. */
const engineOn = new Set<string>();
const engine = async (householdId: string) => engineOn.has(householdId);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
let directory: ReturnType<typeof createAccountDirectory>;
let workerPorts: () => Parameters<typeof createImportSessionsWorkerQueue>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  /** The account the statements go to; none yet for one the import makes. */
  eur?: string;
}

async function newSpace(on = true): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  if (on) engineOn.add(householdId);
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) {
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

/** A space with a manual account of 100,00 EUR. */
async function funded(on = true): Promise<Space> {
  const space = await newSpace(on);
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Картка",
    balance: { amount: "100.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  space.eur = res.json().id as string;
  return space;
}

/** The space's import queue as the worker runs it: the parse, the balance step and the restore after a rollback. */
async function work(space: Space): Promise<void> {
  const worker = createWorker({
    queues: [createImportSessionsWorkerQueue(...workerPorts())],
    households: async () => [space.householdId],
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

async function parsedBatch(space: Space, bytes: Buffer) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${randomUUID()}.csv"\r\nContent-Type: text/csv\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const fileIds = (uploaded.json().files as { id: string }[]).map((f) => f.id);
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId) => ({ fileId, ...(space.eur ? { accountId: space.eur } : {}) })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space);
  return { batchId, fileId: fileIds[0]! };
}

const HEADER = "Дата;Сума;Опис;Статус";
const HOLD = "15.04.2026;-20.00;HOLD SHOP;В обробці";
const DONE = "16.04.2026;-20.20;HOLD SHOP;Виконано";
const OTHER = "17.04.2026;-1.00;OTHER SHOP;Виконано";
const statement = (...lines: readonly string[]) =>
  Buffer.from([HEADER, ...lines].join("\r\n") + "\r\n", "utf8");
/** A statement that prints its opening and closing balances. */
const printed = (opening: string | null, closing: string, ...lines: readonly string[]) =>
  Buffer.from(
    [
      ...(opening === null ? [] : [`Вхідний залишок:;${opening} EUR`]),
      HEADER,
      ...lines,
      `Кінцевий залишок:;${closing} EUR`,
    ].join("\r\n") + "\r\n",
    "utf8",
  );

async function apply(space: Space, batchId: string, fileId: string, decisions: unknown[] = []) {
  if (decisions.length > 0) {
    const saved = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
    expect(saved.statusCode, saved.body).toBe(200);
  }
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  await work(space);
  return { batchId, fileId };
}

async function imported(space: Space, bytes: Buffer, decisions: (fileId: string) => unknown[] = () => []) {
  const { batchId, fileId } = await parsedBatch(space, bytes);
  return (await apply(space, batchId, fileId, decisions(fileId))).batchId;
}

const rollback = async (space: Space, batchId: string) => {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, { mode: "all" });
  expect(res.statusCode, res.body).toBe(200);
  await work(space);
};

/** The balance the account's card shows. */
async function balance(space: Space): Promise<string> {
  const res = await call(space, "GET", `/v1/accounts/${space.eur}`);
  expect(res.statusCode, res.body).toBe(200);
  return new Decimal(res.json().currencies[0].balance.amount).toFixed(2);
}

async function holdRow(space: Space) {
  const { rows } = await db.owner.query<{ id: string; status: string }>(
    `SELECT id, status FROM transactions.transactions
      WHERE household_id = $1 AND bank_description = 'HOLD SHOP' AND bank_status = 'processing'
        AND NOT hidden AND merged_into IS NULL AND rolled_back_at IS NULL`,
    [space.householdId],
  );
  return rows[0];
}

const manual = async (space: Space) => {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId: space.eur,
    amount: { amount: "-20.00", currency: "EUR" },
    date: "2026-04-15",
  });
  expect(res.statusCode, res.body).toBe(201);
};

/** Imports a file into a new account made from it (source «from a file»), with the balance for today typed. */
async function created(space: Space, bytes: Buffer, today: string) {
  const { batchId, fileId } = await parsedBatch(space, bytes);
  await apply(space, batchId, fileId, [
    {
      kind: "file-account",
      fileId,
      account: "own",
      action: "create",
      name: "Нова",
      currency: "EUR",
      balances: [{ currency: "EUR", amount: today }],
    },
    { kind: "flag", fileId, code: "balance-not-checked" },
  ]);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM accounts.accounts WHERE household_id = $1`,
    [space.householdId],
  );
  space.eur = rows[0]!.id;
}

/**
 * An account from a file, 100,00 EUR, with a temporary adjustment «Оновити залишок» left (+5,00): the next statement's
 * closing balance recounts it (FIN-12 FR 15).
 */
async function adjusted(on = true): Promise<Space> {
  const space = await newSpace(on);
  await created(space, statement("01.03.2026;-10.00;SEED SHOP;Виконано"), "100");
  // The account opened before the statements' period (a file-made one opens on the day of the import).
  await db.owner.query(`UPDATE accounts.accounts SET opened_on = '2026-01-01' WHERE household_id = $1`, [
    space.householdId,
  ]);
  const res = await call(space, "POST", `/v1/accounts/${space.eur}/balance`, {
    balance: { amount: "105.00", currency: "EUR" },
  });
  expect(res.statusCode, res.body).toBe(200);
  return space;
}

/** «Роз'єднати» on the bank's row. */
async function unmerge(space: Space) {
  const row = (await holdRow(space))!;
  const res = await call(space, "DELETE", `/v1/transactions/${row.id}/merge`);
  expect(res.statusCode, res.body).toBe(200);
  return row.id;
}

/** «Застосувати» whose last step fails once, after the rows were written, and is pressed again. */
async function applyRetried(space: Space, batchId: string) {
  await db.owner.query(
    `CREATE FUNCTION public.refuse_step() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$`,
  );
  await db.owner.query(
    `CREATE TRIGGER refuse_step BEFORE UPDATE ON import_sessions.batch_applications FOR EACH ROW WHEN (NOT NEW.in_progress) EXECUTE FUNCTION public.refuse_step()`,
  );
  const first = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  await db.owner.query(`DROP TRIGGER refuse_step ON import_sessions.batch_applications`);
  await db.owner.query(`DROP FUNCTION public.refuse_step()`);
  expect(first.statusCode).toBe(500);
  const second = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(second.statusCode, second.body).toBe(200);
  await work(space);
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
  directory = createAccountDirectory(db.databases.for("accounts"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accountsServices = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    mergeTransactions: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys,
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    audit,
    clock,
    newId: randomUUID,
  });
  const transactionsPort = () =>
    createImportedTransactions(db.databases.for("transactions"), {
      accounts: directory,
      ledger,
      audit,
      newId: randomUUID,
      now: clock.now,
      merged: createImportCategoryCarry(db.databases.for("categorization")),
      categories: createTransactionCategoryRead(db.databases.for("categorization")),
    });
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  workerPorts = () => [
    db.databases.for("import-sessions"),
    audit,
    {
      modules: {
        files,
        keys,
        recipes: createImportRecipesReader(db.databases.for("import-recipes")),
        accounts: directory,
        parser: isolatedStatementParser(),
      },
      now: clock.now,
      newId: randomUUID,
    },
    {
      keys,
      transactions: transactionsPort(),
      pendingOutsideBalance: engine,
      now: clock.now,
      newId: randomUUID,
    },
    { accounts: createAccountStatements(db.databases.for("accounts"), accountsServices), newId: randomUUID },
  ];
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: accountsServices,
        transactions: createTransactionsServices({
          accounts: directory,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(rates), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          pendingOutsideBalance: engine,
        }),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async () => true },
            entitlements: { isEnabled: async () => true },
          }),
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts: directory,
            keys,
          },
          apply: {
            pendingOutsideBalance: engine,
            transactions: transactionsPort(),
            accounts: createFileAccountCreation(db.databases.for("accounts"), accountsServices),
          },
        }),
        allowedOrigins: new Set([WEB]),
        rateLimits: "off",
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("IMP-17@engine, IMP-01@engine FR 3: a printed closing balance that holds the «в обробці» rows", () => {
  /** Opening 100,00 − 20,00 «в обробці» − 1,00 = 79,00, printed by the bank. */
  const HELD = () => printed("100.00", "79.00", HOLD, OTHER);

  it("IMP-17@engine, IMP-01@engine AC 3, AC 4: the balance step takes the closing without the «в обробці» row; the completed one counts once", async () => {
    const space = await adjusted();
    await imported(space, HELD());
    expect(await balance(space)).toBe("99.00");
    await imported(space, statement(DONE));
    expect(await balance(space)).toBe("78.80");
  });

  it("IMP-17@engine, IMP-01@engine AC 3: a «в обробці» row left out by the person is not in the closing handed over either", async () => {
    const space = await adjusted();
    const { batchId, fileId } = await parsedBatch(space, HELD());
    await apply(space, batchId, fileId, [{ kind: "row", fileId, row: 3, action: "exclude" }]);
    expect(await balance(space)).toBe("99.00");
  });

  it("IMP-17@engine, IMP-01@engine AC 3: a «в обробці» row merged with a manual operation stays in the closing", async () => {
    const space = await adjusted();
    await manual(space);
    await imported(space, HELD());
    expect(await balance(space)).toBe("79.00");
  });

  it("IMP-17@engine, IMP-01@engine AC 3: an apply retried after the rows were written keeps the merged row in the closing", async () => {
    const space = await adjusted();
    await manual(space);
    const { batchId } = await parsedBatch(space, HELD());
    await applyRetried(space, batchId);
    expect(await balance(space)).toBe("79.00");
  });

  it("IMP-17@engine, IMP-01@engine AC 3: the same file uploaded again does not move the balance", async () => {
    const space = await adjusted();
    await manual(space);
    const bytes = HELD();
    await imported(space, bytes);
    const set = await call(space, "POST", `/v1/accounts/${space.eur}/balance`, {
      balance: { amount: "84.00", currency: "EUR" },
    });
    expect(set.statusCode, set.body).toBe(200);
    const { batchId } = await parsedBatch(space, bytes);
    await applyRetried(space, batchId);
    // Without the fix: 99.00 — the merged row taken out of a closing that holds it.
    expect(await balance(space)).toBe("84.00");
  });

  it("IMP-17@engine: a closing balance the file does not prove is kept as printed", async () => {
    const space = await adjusted();
    await imported(space, printed(null, "79.00", HOLD, OTHER));
    expect(await balance(space)).toBe("79.00");
  });

  it("IMP-17@engine, IMP-01@engine AC 3: a closing balance without the «в обробці» row is kept as printed", async () => {
    const space = await adjusted();
    // Under today's checks such a file does not add up: the person answers «Оновити залишок».
    await imported(space, printed("100.00", "99.00", HOLD, OTHER), (fileId) => [
      { kind: "balance", fileId, choice: "update" },
    ]);
    expect(await balance(space)).toBe("99.00");
  });

  it("IMP-17@engine: with the switch off — the printed closing, today's numbers", async () => {
    const space = await adjusted(false);
    await imported(space, HELD());
    expect(await balance(space)).toBe("79.00");
    await imported(space, statement(DONE));
    expect(await balance(space)).toBe("78.80");
  });
});

describe("IMP-01@engine FR 3: the balance for today typed in the import", () => {
  const typed = (space: Space) => created(space, statement(HOLD, OTHER), "79");

  it("IMP-01@engine, AC 3, AC 4: the account shows exactly the typed figure, and the completed row takes it once", async () => {
    const space = await newSpace();
    await typed(space);
    expect(await balance(space)).toBe("79.00");
    await imported(space, statement(DONE));
    expect(await balance(space)).toBe("58.80");
  });

  it("IMP-01@engine: with the switch off — the typed figure, then only the difference of the completed row", async () => {
    const space = await newSpace(false);
    await typed(space);
    expect(await balance(space)).toBe("79.00");
    await imported(space, statement(DONE));
    expect(await balance(space)).toBe("78.80");
  });
});

describe("IMP-01@engine FR 3: a «в обробці» row merged with a manual operation, unmerged and restored", () => {
  it("IMP-01@engine, AC 3: after «Роз'єднати» the «в обробці» row is outside the balance", async () => {
    const space = await funded();
    await manual(space);
    await imported(space, statement(HOLD));
    const id = await unmerge(space);
    expect((await holdRow(space))!.status).toBe("pending");
    expect(await balance(space)).toBe("80.00");
    const { rows } = await db.owner.query(
      `SELECT 1 FROM audit.entries WHERE household_id = $1 AND entity_id = $2 AND action LIKE '%update%'`,
      [space.householdId, id],
    );
    expect(rows.length).toBeGreaterThan(0);
    await imported(space, statement(DONE));
    expect(await balance(space)).toBe("59.80");
  });

  it("IMP-01@engine: with the switch off — «Роз'єднати» leaves the row in the balance, today's numbers", async () => {
    const space = await funded(false);
    await manual(space);
    await imported(space, statement(HOLD));
    await unmerge(space);
    expect((await holdRow(space))!.status).toBe("posted");
    expect(await balance(space)).toBe("60.00");
  });

  async function restored(on: boolean): Promise<Space> {
    const space = await funded(on);
    await manual(space);
    await imported(space, statement(HOLD));
    const second = await imported(space, statement(DONE));
    await imported(space, statement(DONE, OTHER));
    await rollback(space, second);
    return space;
  }

  it("IMP-01@engine, AC 4: a completed row restored after a rollback replaces the merged one", async () => {
    const space = await restored(true);
    expect(await balance(space)).toBe("78.80");
  });

  it("IMP-01@engine: with the switch off — the merged one stays, today's numbers", async () => {
    const space = await restored(false);
    expect(await balance(space)).toBe("79.00");
  });
});
