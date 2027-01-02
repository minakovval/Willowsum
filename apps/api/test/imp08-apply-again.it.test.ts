import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  createAccountStatements,
  createFileAccountCreation,
  createImportedAccountRollback,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsApplyRecovery,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions, createImportOutsideSum } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { principalHeader } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * IMP-17@engine FR 6, IMP-08@main-flows FR 8, FR 13: the balance the server takes from a file for an account the import
 * makes, where the apply ends later than it began (its process ended, or it was stopped and pressed again). Through the
 * real API and workers on a real PostgreSQL; the new reading engine is on. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const clock = { now: () => Date.parse("2026-11-20T10:00:00Z") };
const newEngine = async () => true;
type EnginePort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readEngine"]>;
type BothPort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readBoth"]>;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
let directory: ReturnType<typeof createAccountDirectory>;
/** The next apply's process ends after its rows are committed, before the finish. */
let crashAfterWrite = false;
/** The journal has not taken the rows while the apply runs: its balance is left to the worker's step (#2687). */
let journalLate = false;
/** The scheduler's daily recovery, an hour later, as src/wiring.ts gives it. */
let recover: (space: Space) => Promise<unknown>;
let workerPorts: () => Parameters<typeof createImportSessionsWorkerQueue>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  /** The account the import made. */
  eur?: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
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

async function upload(space: Space, batchId: string, bytes: Buffer): Promise<string> {
  const boundary = `ws-${randomUUID()}`;
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${randomUUID()}.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  return (uploaded.json().files as { id: string }[]).at(-1)!.id;
}

/** A batch of one file, read. */
async function parsedBatch(space: Space, bytes: Buffer) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const fileId = await upload(space, batchId, bytes);
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, { files: [{ fileId }] });
  expect(started.statusCode, started.body).toBe(200);
  await work(space);
  return { batchId, fileId };
}

async function decide(space: Space, batchId: string, decisions: readonly unknown[]) {
  const saved = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
  expect(saved.statusCode, saved.body).toBe(200);
}

async function apply(space: Space, batchId: string) {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  await work(space);
}

/** The balance the account's card shows. */
async function balance(space: Space): Promise<string> {
  const res = await call(space, "GET", `/v1/accounts/${space.eur}`);
  expect(res.statusCode, res.body).toBe(200);
  return new Decimal(res.json().currencies[0].balance.amount).toFixed(2);
}

/** The one account of the space: the one the import made. */
async function onlyAccount(space: Space): Promise<void> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM accounts.accounts WHERE household_id = $1`,
    [space.householdId],
  );
  expect(rows).toHaveLength(1);
  space.eur = rows[0]!.id;
}

const AMOUNTS = ["-100.00", "-20.00", "50.00", "-30.00", "-40.00", "10.00", "-15.00", "25.00"];
const DAYS = ["06", "07", "08", "09", "13", "14", "15", "16"];
/** Rows that take 1 000,00 to 880,00 with the balance after each; the last is of 16.04. */
const ROWS = AMOUNTS.map((amount, at) => {
  const after = AMOUNTS.slice(0, at + 1).reduce((sum, one) => sum.plus(one), new Decimal("1000.00"));
  return `${DAYS[at]}.04.2026;Shop ${DAYS[at]};${amount};${after.toFixed(2)};EUR`;
});
/**
 * The statement with one row (−30,00 of 09.04) missing: its balances do not add up, so the server takes its closing
 * balance for the account by itself (IMP-17@engine, «update»).
 */
const STATEMENT = Buffer.from(
  ["Date;Description;Amount;Balance;Currency", ...ROWS.filter((_, at) => at !== 3)].join("\r\n") + "\r\n",
  "utf8",
);

/** Applies the statement as one new account by `how`, no balance typed and no balance choice sent. */
async function madeFrom(space: Space, how: (batchId: string) => Promise<void>): Promise<void> {
  const { batchId, fileId } = await parsedBatch(space, STATEMENT);
  const create = { kind: "file-account", fileId, account: "own", action: "create", name: "Нова" };
  await decide(space, batchId, [{ ...create, currency: "EUR" }]);
  await work(space);
  // ENG-08@engine FR 5: a chain that breaks proves no column, so the person names them.
  const reading = `/v1/import/batches/${batchId}/files/${fileId}/reading`;
  const parseId = async () => (await call(space, "GET", reading)).json().reading.parseId as string;
  const roles = { roles: { amount: 2, balance: 3 }, direction: [{ field: "table", value: "as-marked" }] };
  const named = await call(space, "POST", `${reading}/answers`, {
    parseId: await parseId(),
    set: { tables: { "1": roles } },
  });
  expect(named.statusCode, named.body).toBe(200);
  await work(space);
  await decide(space, batchId, [{ kind: "rows-reviewed", fileId, parseId: await parseId() }]);
  const told = (await call(space, "GET", `/v1/import/batches/${batchId}/readiness`)).json();
  expect(told.files).toEqual([expect.objectContaining({ balanceAuto: "update" })]);
  await how(batchId);
  await onlyAccount(space);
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
  const parts = testParts(db, { clock, ledger, audit, keys });
  const accountsServices = parts.accounts({
    mergeTransactions: [],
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
  const crashing = (real: ReturnType<typeof transactionsPort>): typeof real => ({
    ...real,
    write: async (...args) => {
      const written = await real.write(...args);
      if (!crashAfterWrite) return written;
      crashAfterWrite = false;
      throw new Error("synthetic: the process ended");
    },
  });
  const parser = isolatedStatementParser();
  const parseModules = () => ({
    files,
    keys,
    recipes: createImportRecipesReader(db.databases.for("import-recipes")),
    accounts: directory,
    parser,
    newEngine,
    readEngine: (...[bytes, input, answers]: Parameters<EnginePort>) =>
      parser.readEngine(() => Promise.resolve(bytes), input, answers),
    readBoth: (...[bytes, made, input, answers]: Parameters<BothPort>) =>
      parser.readBoth(() => Promise.resolve(bytes), made, input, answers),
  });
  workerPorts = () => [
    db.databases.for("import-sessions"),
    audit,
    {
      modules: parseModules(),
      now: clock.now,
      newId: randomUUID,
    },
    {
      keys,
      transactions: transactionsPort(),
      now: clock.now,
      newId: randomUUID,
    },
    {
      accounts: createAccountStatements(db.databases.for("accounts"), accountsServices),
      newId: randomUUID,
      outsideSum: createImportOutsideSum(db.databases.for("transactions")),
    },
    {
      accounts: {
        ...createFileAccountCreation(db.databases.for("accounts"), accountsServices),
        ...createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
      },
      now: clock.now,
      newId: randomUUID,
    },
  ];
  const fileAccounts = createFileAccountCreation(db.databases.for("accounts"), accountsServices);
  recover = (space) =>
    createImportSessionsApplyRecovery({
      db: db.databases.for("import-sessions"),
      transactions: transactionsPort(),
      cleanup: {
        accounts: {
          ...createFileAccountCreation(db.databases.for("accounts"), accountsServices),
          ...createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
        },
        categories: { remove: () => Promise.reject(new Error("no category is made here")) },
      },
      audit,
      households: async () => [space.householdId],
      now: () => clock.now() + 3_600_000,
      newId: randomUUID,
    }).run();
  app = testServer(db, {
    accounts: accountsServices,
    transactions: parts.transactions({ accounts: directory }),
    importSessions: parts.importSessions({
      files,
      accountCreation: createAccountCreationGate({
        flags: { isEnabled: async () => true },
        entitlements: { isEnabled: async () => true },
      }),
      parse: {
        recipes: createImportRecipesReader(db.databases.for("import-recipes")),
        accounts: directory,
        keys,
        reparse: createImportParsePorts(parseModules()),
      },
      apply: {
        newEngine,
        transactions: crashing(transactionsPort()),
        accounts: {
          ...fileAccounts,
          setOpeningBalance: async (...args) =>
            journalLate ? { kind: "postings-pending" } : fileAccounts.setOpeningBalance(...args),
        },
        cleanup: {
          accounts: {
            ...createFileAccountCreation(db.databases.for("accounts"), accountsServices),
            ...createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
          },
          categories: {
            plan: () => Promise.reject(new Error("no category is made here")),
            remove: () => Promise.reject(new Error("no category is made here")),
          },
        },
      },
    }),
    rateLimits: "off",
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const added = (date: string) => async (space: Space) => {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId: space.eur,
    amount: { amount: "-10.00", currency: "EUR" },
    date,
    counterparty: "Синтетична пекарня",
  });
  expect(res.statusCode, res.body).toBe(201);
};
const nothing = async () => {};

describe("IMP-17@engine FR 6: an apply of a new account's statement whose process ended after the rows, finished later", () => {
  /** `meanwhile` in the account it made, then «Застосувати» again. */
  async function finishedAfter(
    meanwhile: (space: Space) => Promise<void>,
    finish: (space: Space, batchId: string) => Promise<unknown> = apply,
  ) {
    const space = await newSpace();
    let before = "";
    await madeFrom(space, async (batchId) => {
      crashAfterWrite = true;
      const first = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
      expect(first.statusCode, first.body).toBe(500);
      await work(space);
      await onlyAccount(space);
      await meanwhile(space);
      await work(space);
      before = await balance(space);
      await finish(space, batchId);
      await work(space);
    });
    return { before, after: await balance(space) };
  }

  it("IMP-08@main-flows FR 8: gives the statement's closing balance — 880,00", async () => {
    expect((await finishedAfter(nothing)).after).toBe("880.00");
  });

  it.each([
    ["within the statement", "2026-04-10"],
    ["on the statement's last day", "2026-04-16"],
    ["after the statement", "2026-04-19"],
  ])(
    "IMP-17@engine FR 6: never takes an operation the person dated %s into the opening balance",
    async (_name, date) => {
      const { before, after } = await finishedAfter(added(date));
      expect(after).toBe(before);
    },
  );

  it("IMP-17@engine FR 6: keeps the balance the person typed meanwhile", async () => {
    const { after } = await finishedAfter(async (space) => {
      const typed = await call(space, "POST", `/v1/accounts/${space.eur}/opening-balance`, {
        balance: { amount: "500.00", currency: "EUR" },
      });
      expect(typed.statusCode, typed.body).toBe(200);
    });
    expect(after).toBe("500.00");
  });

  const typed = (amount: string) => async (space: Space) => {
    const res = await call(space, "POST", `/v1/accounts/${space.eur}/opening-balance`, {
      balance: { amount, currency: "EUR" },
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const recovered = async (space: Space) => {
    await recover(space);
  };

  it.each([
    ["«Застосувати» again", apply],
    ["the daily recovery", recovered],
  ])(
    "IMP-17@engine FR 6: keeps a typed balance that equals the sum of the operations — %s",
    async (_name, finish) => {
      expect((await finishedAfter(typed("-90.00"), finish)).after).toBe("-90.00");
    },
  );

  it("IMP-17@engine FR 6: the daily recovery gives 880,00 to an account nobody touched", async () => {
    expect((await finishedAfter(nothing, recovered)).after).toBe("880.00");
  });

  it("IMP-17@engine FR 6: the daily recovery never takes the person's operation into the opening balance", async () => {
    const { before, after } = await finishedAfter(added("2026-04-10"), recovered);
    expect(after).toBe(before);
  });
});

describe("IMP-08@main-flows FR 13, IMP-17@engine FR 6: an apply of a new account's statement after a stopped one", () => {
  /** The first apply is stopped while it writes; `meanwhile` in the account it made, then «Застосувати» again. */
  async function stoppedThenApplied(meanwhile: (space: Space) => Promise<void>) {
    const space = await newSpace();
    await madeFrom(space, async (batchId) => {
      // The write is held at its first row while the test holds the lock.
      await db.owner.query(`
        CREATE FUNCTION public.hold_row() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN PERFORM pg_advisory_xact_lock(2990); RETURN NEW; END $$;
        CREATE TRIGGER hold_row BEFORE INSERT ON transactions.transactions
          FOR EACH ROW EXECUTE FUNCTION public.hold_row();`);
      const holder = new pg.Client({ connectionString: db.url });
      await holder.connect();
      try {
        await holder.query("SELECT pg_advisory_lock(2990)");
        const writing = call(space, "POST", `/v1/import/batches/${batchId}/apply`).then((r) => r);
        try {
          const held = async () =>
            (
              await db.owner.query(
                "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 2990 AND NOT granted",
              )
            ).rows.length;
          await expect.poll(held, { timeout: 10_000 }).toBe(1);
          const stop = await call(space, "POST", `/v1/import/batches/${batchId}/apply/stop`);
          expect(stop.json(), stop.body).toEqual({ stopping: true });
        } finally {
          await holder.query("SELECT pg_advisory_unlock(2990)");
        }
        const ended = await writing;
        expect(ended.json().code, ended.body).toBe("IMPORT_APPLY_STOPPED");
      } finally {
        await holder.end();
        await db.owner.query(
          "DROP TRIGGER hold_row ON transactions.transactions; DROP FUNCTION public.hold_row()",
        );
      }
      await onlyAccount(space);
      await meanwhile(space);
      await work(space);
      await apply(space, batchId);
    });
    return balance(space);
  }

  it("IMP-08@main-flows FR 8, FR 13: gives the statement's closing balance — 880,00", async () => {
    expect(await stoppedThenApplied(nothing)).toBe("880.00");
  });

  it.each([
    ["within the statement", "2026-04-10"],
    ["after the statement", "2026-04-19"],
    ["long after it", "2026-11-10"],
  ])(
    "IMP-17@engine FR 6: never takes an operation the person dated %s into the opening balance",
    async (_name, date) => {
      // The operations alone (-90, -10): no balance was set, the person says it.
      expect(await stoppedThenApplied(added(date))).toBe("-100.00");
    },
  );

  it.each([
    ["gives 880,00 to an account nobody touched", nothing, "880.00"],
    ["never takes the person's operation into the opening balance", added("2026-04-10"), "-100.00"],
  ])("IMP-17@engine FR 6: a balance left to the worker's step %s", async (_name, meanwhile, shown) => {
    journalLate = true;
    try {
      expect(await stoppedThenApplied(meanwhile)).toBe(shown);
    } finally {
      journalLate = false;
    }
  });
});
