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
 * IMP-08@main-flows FR 8, IMP-17@engine with «в обробці» rows written into the balance (`pendingOutsideBalance` off, as in
 * production): the figure a new or an existing account takes. Through the real API and workers on a real PostgreSQL; the
 * new reading engine is on for the spaces in `newReading`. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const clock = { now: () => Date.parse("2026-11-20T10:00:00Z") };
/** The spaces the new engine reads the files of; the others are read as today. */
const newReading = new Set<string>();
const newEngine = async (householdId: string) => newReading.has(householdId);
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
let workerPorts: () => Parameters<typeof createImportSessionsWorkerQueue>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  /** The account the statements go to; none yet for one the import makes. */
  eur?: string;
}

async function newSpace(engine = true): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  if (engine) newReading.add(householdId);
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

/** The files of one batch, read; for the account of the space where it has one. */
async function parsedBatch(space: Space, ...contents: readonly Buffer[]) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const fileIds: string[] = [];
  for (const bytes of contents) fileIds.push(await upload(space, batchId, bytes));
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId) => ({ fileId, ...(space.eur ? { accountId: space.eur } : {}) })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space);
  return { batchId, fileId: fileIds[0]!, fileIds };
}

async function decide(space: Space, batchId: string, decisions: readonly unknown[]) {
  const saved = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
  expect(saved.statusCode, saved.body).toBe(200);
}

async function apply(space: Space, batchId: string) {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  await work(space);
  return res.json().result as { counts: Record<string, number> };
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
  await apply(space, batchId);
}

/** The balance the account's card shows. */
async function balance(space: Space): Promise<string> {
  const res = await call(space, "GET", `/v1/accounts/${space.eur}`);
  expect(res.statusCode, res.body).toBe(200);
  return new Decimal(res.json().currencies[0].balance.amount).toFixed(2);
}

/** The one account of the space becomes the one the next files go to. */
async function onlyAccount(space: Space): Promise<void> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM accounts.accounts WHERE household_id = $1`,
    [space.householdId],
  );
  expect(rows).toHaveLength(1);
  space.eur = rows[0]!.id;
}

const HEADER = "Date;Description;Amount;Balance;Status;Currency";
const DONE = "Completed";
const PENDING = "Pending";
/** Posted rows of one day each, the running balance after each; the first day is `first` of `month`. */
function posted(opening: string, amounts: readonly string[], month: string, days: readonly number[]) {
  let running = new Decimal(opening);
  return amounts.map((amount, at) => {
    running = running.plus(amount);
    const day = String(days[at]).padStart(2, "0");
    return `${day}.${month}.2026;Shop ${month}-${day};${amount};${running.toFixed(2)};${DONE};EUR`;
  });
}
const AMOUNTS = ["-100.00", "-20.00", "50.00", "-30.00", "-40.00", "10.00", "-15.00", "25.00"];
/** The posted rows take 1 000,00 to 880,00, the bank's printed closing balance; the last is of 16.04. */
const POSTED = posted("1000.00", AMOUNTS, "04", [6, 7, 8, 9, 13, 14, 15, 16]);
/** «в обробці», dated after the last posted row and on a day before it. */
const AFTER = "18.04.2026;HOLD SHOP;-50.00;;Pending;EUR";
const WITHIN = "15.04.2026;HOLD SHOP;-50.00;;Pending;EUR";
const file = (opening: string, closing: string, ...lines: readonly string[]) =>
  Buffer.from(
    [`Opening balance;;;${opening}`, HEADER, ...lines, `Closing balance;;;${closing}`].join("\r\n") + "\r\n",
    "utf8",
  );
const statement = (line: string) => file("1000.00", "880.00", ...POSTED, line);
/** The same rows as today's reading takes them: its own words for the balances and the status. */
const asToday = (closing: string, ...lines: readonly string[]) =>
  Buffer.from(
    [
      "Вхідний залишок:;1000.00 EUR",
      "Дата;Опис;Сума;Залишок;Статус",
      ...lines.map((line) =>
        line.replace(DONE, "Виконано").replace(PENDING, "В обробці").replace(";EUR", ""),
      ),
      `Кінцевий залишок:;${closing} EUR`,
    ].join("\r\n") + "\r\n",
    "utf8",
  );
/** An earlier statement, closing at 1 000,00: the one an account is made from. */
const SEED = file("1120.00", "1000.00", ...posted("1120.00", AMOUNTS, "03", [2, 3, 4, 5, 9, 10, 11, 12]));
/** The bank's next list, with the row completed. */
const COMPLETED = Buffer.from(
  [HEADER, `19.04.2026;HOLD SHOP;-50.20;;${DONE};EUR`].join("\r\n") + "\r\n",
  "utf8",
);

/** What the new reading asks of these files: the meaning of the status word. */
async function answered(space: Space, batchId: string, fileIds: readonly string[]): Promise<void> {
  for (const fileId of fileIds) {
    const url = `/v1/import/batches/${batchId}/files/${fileId}/reading`;
    for (let i = 0; i < 6; i++) {
      const res = await call(space, "GET", url);
      expect(res.statusCode, res.body).toBe(200);
      const got = res.json().reading;
      const set = got?.open.find((f: { blocks: boolean; field: string }) => f.blocks && f.field !== "owner")
        ?.variants[0]?.answers;
      if (!set) break;
      const saved = await call(space, "POST", `${url}/answers`, { parseId: got.parseId, set });
      expect(saved.statusCode, saved.body).toBe(200);
      await work(space);
    }
  }
}

/** ENG-08@engine FR 8: the rows the new reading left out are looked at. */
async function looked(space: Space, batchId: string, fileIds: readonly string[]): Promise<void> {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/parse`);
  for (const file of res.json().files as { fileId: string; checks: { engine?: { review: unknown } } }[]) {
    if (!fileIds.includes(file.fileId) || !file.checks.engine?.review) continue;
    const url = `/v1/import/batches/${batchId}/files/${file.fileId}/reading`;
    const { parseId } = (await call(space, "GET", url)).json().reading;
    await decide(space, batchId, [{ kind: "rows-reviewed", fileId: file.fileId, parseId }]);
  }
}

/** A choice about the balance of the new reading's file names the reading it was made on. */
async function onReading(space: Space, batchId: string, decisions: readonly unknown[]) {
  if (!newReading.has(space.householdId)) return decisions;
  return Promise.all(
    (decisions as { kind: string; fileId: string }[]).map(async (d) => {
      if (d.kind !== "balance") return d;
      const res = await call(space, "GET", `/v1/import/batches/${batchId}/files/${d.fileId}/reading`);
      return { ...d, parseId: res.json().reading.parseId as string };
    }),
  );
}

const accountRowsOf = async (space: Space, batchId: string) => {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/accounts`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accounts as { suggestedBalance: { amount: string } | null }[];
};

const create = (fileId: string) => ({
  kind: "file-account",
  fileId,
  account: "own",
  action: "create",
  name: "Нова",
  currency: "EUR",
});

/** Applies the files as one new account, no balance typed; `before` may add decisions. */
async function madeFrom(
  space: Space,
  contents: readonly Buffer[],
  more: (fileIds: readonly string[]) => readonly unknown[] = () => [],
  how: (space: Space, batchId: string) => Promise<unknown> = apply,
) {
  const { batchId, fileIds } = await parsedBatch(space, ...contents);
  await answered(space, batchId, fileIds);
  await decide(space, batchId, [create(fileIds[0]!)]);
  await work(space);
  for (const fileId of fileIds.slice(1))
    await decide(space, batchId, [
      { kind: "file-account", fileId, account: "own", action: "merge", intoFile: fileIds[0] },
    ]);
  // The only block of a file bound to «Створити рахунок» is that account's; the rest is asked after it.
  await work(space);
  await answered(space, batchId, fileIds);
  await looked(space, batchId, fileIds);
  const added = more(fileIds);
  if (added.length > 0) await decide(space, batchId, await onReading(space, batchId, added));
  await looked(space, batchId, fileIds);
  const offers = (await accountRowsOf(space, batchId)).map((r) => r.suggestedBalance?.amount ?? null);
  const result = await how(space, batchId);
  await onlyAccount(space);
  return { offers, result: result as { counts: Record<string, number> } | undefined };
}

/** An account the space has, made by an earlier statement with the balance for today typed. */
async function existing(space: Space): Promise<void> {
  await madeFrom(space, [SEED], (ids) => [
    { ...create(ids[0]!), balances: [{ currency: "EUR", amount: "1000.00" }] },
  ]);
  // The account opened before the statements' period (a file-made one opens on the day of the import).
  await db.owner.query(`UPDATE accounts.accounts SET opened_on = '2026-01-01' WHERE household_id = $1`, [
    space.householdId,
  ]);
  // And a difference «Оновити залишок» once took up: every later closing balance recounts it (FIN-12 FR 15).
  newReading.delete(space.householdId);
  const off = asToday("900.00", "20.03.2026;-10.00;SHOP Z;;Completed;EUR");
  const { batchId, fileId } = await parsedBatch(space, off);
  await decide(space, batchId, [{ kind: "balance", fileId, choice: "update" }]);
  await apply(space, batchId);
  newReading.add(space.householdId);
}

/** A later statement of that account; its closing balance is taken by itself. */
async function updated(
  space: Space,
  bytes: Buffer,
  more: (fileId: string) => readonly unknown[] = () => [],
  how: (space: Space, batchId: string) => Promise<unknown> = apply,
): Promise<void> {
  const { batchId, fileId, fileIds } = await parsedBatch(space, bytes);
  await answered(space, batchId, fileIds);
  await looked(space, batchId, fileIds);
  if (more(fileId).length > 0) await decide(space, batchId, more(fileId));
  await how(space, batchId);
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
  ];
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
        accounts: createFileAccountCreation(db.databases.for("accounts"), accountsServices),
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

describe("IMP-08@main-flows FR 8: a new account, no balance typed, «в обробці» rows written to the balance", () => {
  it.each([
    ["dated after the last posted row", AFTER],
    ["dated on or before it", WITHIN],
  ])(
    "IMP-08@main-flows FR 8, IMP-17@engine: the row %s — 830,00, and nothing is offered",
    async (_name, line) => {
      const space = await newSpace();
      const { offers } = await madeFrom(space, [statement(line)]);
      expect(offers).toEqual([null]);
      expect(await balance(space)).toBe("830.00");
    },
  );

  it("IMP-08@main-flows FR 8: a balance the person types is taken as typed", async () => {
    const space = await newSpace();
    await madeFrom(space, [statement(AFTER)], ([fileId]) => [
      { ...create(fileId!), balances: [{ currency: "EUR", amount: "500.00" }] },
    ]);
    expect(await balance(space)).toBe("500.00");
  });

  /** A posted row the file lacks: its balances do not add up, so its closing balance is shown to leave nothing out. */
  it("IMP-17@engine, IMP-08@main-flows FR 8: a file with a row missing — no balance is set by itself", async () => {
    const space = await newSpace();
    const gap = POSTED.filter((_, at) => at !== 3);
    const { offers, result } = await madeFrom(
      space,
      [file("1000.00", "880.00", ...gap, AFTER)],
      ([fileId]) => [{ kind: "balance", fileId, choice: "keep" }],
    );
    expect(offers).toEqual([null]);
    expect(result!.counts["accounts-without-balance"]).toBe(1);
    expect(await balance(space)).toBe("-140.00");
  });

  it("IMP-08@main-flows FR 8: a «в обробці» row the person leaves out is not taken — 880,00", async () => {
    const space = await newSpace();
    await madeFrom(space, [statement(AFTER)], ([fileId]) => [
      { kind: "row", fileId, row: 11, action: "exclude" },
    ]);
    expect(await balance(space)).toBe("880.00");
  });

  it("IMP-08@main-flows FR 8: an apply retried after the rows were written gives the same figure", async () => {
    const space = await newSpace();
    await madeFrom(space, [statement(AFTER)], () => [], applyRetried);
    expect(await balance(space)).toBe("830.00");
  });

  it("IMP-08@main-flows FR 8, IMP-17@engine FR 6: a crashed apply finished later gives the same figure, the row dated after the statement", async () => {
    const space = await newSpace();
    await madeFrom(space, [statement(AFTER)], undefined, async (_space, batchId) => {
      crashAfterWrite = true;
      const first = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
      expect(first.statusCode).toBe(500);
      await work(space);
      await apply(space, batchId);
    });
    expect(await balance(space)).toBe("830.00");
  });

  it.each([
    ["dated after the last posted row", AFTER],
    ["dated on or before it", WITHIN],
  ])(
    "IMP-17@engine FR 6: a crashed apply finished later never takes an operation the person added meanwhile into the opening balance (the row %s)",
    async (_name, line) => {
      const space = await newSpace();
      let before = "";
      await madeFrom(space, [statement(line)], undefined, async (_space, batchId) => {
        crashAfterWrite = true;
        const first = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
        expect(first.statusCode).toBe(500);
        await work(space);
        await onlyAccount(space);
        const added = await call(space, "POST", "/v1/transactions", {
          accountId: space.eur,
          amount: { amount: "-10.00", currency: "EUR" },
          date: "2026-11-20",
          counterparty: "Синтетична пекарня",
        });
        expect(added.statusCode, added.body).toBe(201);
        await work(space);
        before = await balance(space);
        await apply(space, batchId);
      });
      expect(await balance(space)).toBe(before);
    },
  );

  /** The apply of a new account's statement ends after its rows; `meanwhile`, then «Застосувати» again. */
  async function finishedAfter(line: string, meanwhile: (space: Space) => Promise<void>) {
    const space = await newSpace();
    let before = "";
    await madeFrom(space, [statement(line)], undefined, async (_space, batchId) => {
      crashAfterWrite = true;
      const first = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
      expect(first.statusCode).toBe(500);
      await work(space);
      await onlyAccount(space);
      await meanwhile(space);
      await work(space);
      before = await balance(space);
      await apply(space, batchId);
    });
    return { before, after: await balance(space) };
  }

  it.each([
    ["between the statement's end and the row", AFTER, "2026-04-17"],
    ["on the row's day", AFTER, "2026-04-18"],
    ["on the statement's last day", WITHIN, "2026-04-16"],
  ])(
    "IMP-17@engine FR 6: a crashed apply finished later never takes an operation the person dated %s into the opening balance",
    async (_name, line, date) => {
      const { before, after } = await finishedAfter(line, async (space) => {
        const added = await call(space, "POST", "/v1/transactions", {
          accountId: space.eur,
          amount: { amount: "-10.00", currency: "EUR" },
          date,
          counterparty: "Синтетична пекарня",
        });
        expect(added.statusCode, added.body).toBe(201);
      });
      expect(after).toBe(before);
    },
  );

  it.each([
    ["dated after the last posted row", AFTER],
    ["dated on or before it", WITHIN],
  ])(
    "IMP-17@engine FR 6: a crashed apply finished later keeps the balance the person typed meanwhile (the row %s)",
    async (_name, line) => {
      const { after } = await finishedAfter(line, async (space) => {
        const typed = await call(space, "POST", `/v1/accounts/${space.eur}/opening-balance`, {
          balance: { amount: "500.00", currency: "EUR" },
        });
        expect(typed.statusCode, typed.body).toBe(200);
      });
      expect(after).toBe("500.00");
    },
  );

  /** The first apply is stopped while it writes; `meanwhile` in the account it made, then «Застосувати» again. */
  async function stoppedThenApplied(line: string, meanwhile: (space: Space) => Promise<void>) {
    const space = await newSpace();
    await madeFrom(space, [statement(line)], undefined, async (_space, batchId) => {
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
          const stop = () => call(space, "POST", `/v1/import/batches/${batchId}/apply/stop`);
          await expect.poll(async () => (await stop()).json().stopping, { timeout: 10_000 }).toBe(true);
        } finally {
          await holder.query("SELECT pg_advisory_unlock(2990)");
        }
        expect((await writing).json().code).toBe("IMPORT_APPLY_STOPPED");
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

  it("IMP-08@main-flows FR 8, FR 13: a stopped apply pressed again gives the new account the same balance", async () => {
    expect(await stoppedThenApplied(AFTER, async () => {})).toBe("830.00");
  });

  it.each([
    ["between the statement's end and the row", AFTER, "2026-04-17"],
    ["after every row", AFTER, "2026-04-19"],
    ["long after the statement", WITHIN, "2026-11-10"],
  ])(
    "IMP-17@engine FR 6, IMP-08@main-flows FR 13: an apply after a stopped one never takes an operation the person dated %s into the opening balance",
    async (_name, line, date) => {
      const after = await stoppedThenApplied(line, async (space) => {
        const added = await call(space, "POST", "/v1/transactions", {
          accountId: space.eur,
          amount: { amount: "-10.00", currency: "EUR" },
          date,
          counterparty: "Синтетична пекарня",
        });
        expect(added.statusCode, added.body).toBe(201);
      });
      // The operations alone (-120, -50, -10): no balance was set, the person says it.
      expect(after).toBe("-180.00");
    },
  );

  it("IMP-08@main-flows FR 8: the completed row then moves the balance by the difference alone", async () => {
    const space = await newSpace();
    await madeFrom(space, [statement(AFTER)]);
    // The later list is one bare row: read as today, the figure under test is already on the account.
    newReading.delete(space.householdId);
    const { batchId } = await parsedBatch(space, COMPLETED);
    await apply(space, batchId);
    expect(await balance(space)).toBe("829.80");
  });

  /** The old reading, and no closing figure which every row adds up to. */
  it("IMP-08@main-flows FR 8: a closing balance not shown to hold them — the account is made without a balance", async () => {
    const space = await newSpace(false);
    const { offers, result } = await madeFrom(space, [asToday("880.00", ...POSTED, AFTER)], ([fileId]) => [
      { kind: "balance", fileId, choice: "keep" },
    ]);
    expect(offers).toEqual([null]);
    expect(result!.counts["accounts-without-balance"]).toBe(1);
    expect(await balance(space)).toBe("-170.00");
  });

  it("IMP-08@main-flows FR 8: a closing balance every row adds up to — it is offered and taken as printed", async () => {
    const space = await newSpace(false);
    const { offers } = await madeFrom(space, [asToday("830.00", ...POSTED, AFTER)]);
    expect(offers).toEqual(["830.00"]);
  });
});

describe("IMP-08@main-flows FR 8 (FR 21): a new account from several files, one with «в обробці» rows", () => {
  const LATER = file(
    "880.00",
    "870.00",
    ...posted(
      "880.00",
      ["-10.00", "-20.00", "50.00", "-30.00", "-40.00", "10.00", "5.00", "25.00"],
      "05",
      [4, 5, 6, 7, 11, 12, 13, 14],
    ),
  );
  const EARLIER = SEED;

  it("IMP-08@main-flows FR 8: the file without them ends later — no balance is taken from either", async () => {
    const space = await newSpace();
    const { offers, result } = await madeFrom(space, [statement(AFTER), LATER]);
    expect(offers).toEqual([null]);
    expect(result!.counts["accounts-without-balance"]).toBe(1);
    expect(await balance(space)).toBe("-180.00");
  });

  it("IMP-08@main-flows FR 8: the file with them ends later — its figure with them", async () => {
    const space = await newSpace();
    await madeFrom(space, [EARLIER, statement(AFTER)]);
    expect(await balance(space)).toBe("830.00");
  });
});

describe("IMP-17@engine, IMP-08@main-flows FR 8: the balance of an account the space has", () => {
  it.each([
    ["dated after the last posted row", AFTER],
    ["dated on or before it", WITHIN],
  ])("IMP-17@engine: the row %s — 830,00", async (_name, line) => {
    const space = await newSpace();
    await existing(space);
    await updated(space, statement(line));
    expect(await balance(space)).toBe("830.00");
  });

  it("IMP-17@engine: a «в обробці» row the person leaves out is not taken — 880,00", async () => {
    const space = await newSpace();
    await existing(space);
    await updated(space, statement(WITHIN), (fileId) => [
      { kind: "row", fileId, row: 11, action: "exclude" },
    ]);
    expect(await balance(space)).toBe("880.00");
  });

  it("IMP-17@engine: an apply retried after the rows were written gives the same figure", async () => {
    const space = await newSpace();
    await existing(space);
    await updated(space, statement(WITHIN), () => [], applyRetried);
    expect(await balance(space)).toBe("830.00");
  });
});

describe("IMP-17@engine: a statement that still lists a «в обробці» row the account has completed since", () => {
  /** The account: the statement with the pending row, then the bank's list with it completed on 19.04 — 829,80. */
  async function completedSince(space: Space): Promise<void> {
    await existing(space);
    await updated(space, statement(WITHIN));
    newReading.delete(space.householdId);
    const { batchId } = await parsedBatch(space, COMPLETED);
    await apply(space, batchId);
    newReading.add(space.householdId);
    expect(await balance(space)).toBe("829.80");
  }
  /** A newer export: one more posted row of −10,00, the same pending row still in it. */
  const NEWER = file(
    "1000.00",
    "870.00",
    ...POSTED,
    "17.04.2026;Shop 04-17;-10.00;870.00;Completed;EUR",
    WITHIN,
  );

  it("IMP-17@engine: the same statement again leaves the balance as it is — 829,80", async () => {
    const space = await newSpace();
    await completedSince(space);
    await updated(space, statement(WITHIN));
    expect(await balance(space)).toBe("829.80");
  });

  it("IMP-17@engine: a newer statement moves it by its new row alone — 819,80", async () => {
    const space = await newSpace();
    await completedSince(space);
    await updated(space, NEWER);
    expect(await balance(space)).toBe("819.80");
  });

  it("IMP-17@engine: the newer statement, its apply retried after the rows were written — 819,80", async () => {
    const space = await newSpace();
    await completedSince(space);
    await updated(space, NEWER, () => [], applyRetried);
    expect(await balance(space)).toBe("819.80");
  });
});

/** IMP-17@engine: a mismatch that looks like missing operations asks nothing — the server takes the balance itself. */
describe("IMP-08@main-flows FR 8, IMP-17@engine: a file with operations missing, no balance choice sent", () => {
  const gapOf = (...tail: readonly string[]) =>
    Buffer.from([HEADER, ...POSTED.filter((_, at) => at !== 3), ...tail].join("\r\n") + "\r\n", "utf8");
  /** ENG-08@engine FR 5: a chain that breaks proves no column, so the person names them. */
  async function named(space: Space, batchId: string, fileId: string, pending: boolean) {
    const url = `/v1/import/batches/${batchId}/files/${fileId}/reading`;
    const { parseId } = (await call(space, "GET", url)).json().reading;
    const table = {
      roles: { amount: 2, balance: 3 },
      direction: [{ field: "table", value: "as-marked" }],
      ...(pending && { states: [{ value: PENDING, meaning: "pending" }] }),
    };
    const saved = await call(space, "POST", `${url}/answers`, { parseId, set: { tables: { "1": table } } });
    expect(saved.statusCode, saved.body).toBe(200);
    await work(space);
  }

  it.each([
    ["with a «в обробці» row — no balance is set", [AFTER], null, "keep", "-140.00", 1],
    [
      "with a «в обробці» row and a typed balance — the typed one",
      [AFTER],
      "500.00",
      "keep",
      "500.00",
      undefined,
    ],
    ["without such rows — the closing balance, as before", [], null, "update", "880.00", undefined],
  ] as const)("IMP-08@main-flows FR 8: %s", async (_name, tail, typed, auto, expected, without) => {
    const space = await newSpace();
    const { batchId, fileId } = await parsedBatch(space, gapOf(...tail));
    await named(space, batchId, fileId, tail.length > 0);
    await decide(space, batchId, [
      { ...create(fileId), ...(typed && { balances: [{ currency: "EUR", amount: typed }] }) },
    ]);
    await work(space);
    await answered(space, batchId, [fileId]);
    await looked(space, batchId, [fileId]);
    const told = (await call(space, "GET", `/v1/import/batches/${batchId}/readiness`)).json();
    expect(told.files).toEqual([expect.objectContaining({ balance: auto, balanceAuto: auto })]);
    const { counts } = await apply(space, batchId);
    await onlyAccount(space);
    expect(await balance(space)).toBe(expected);
    expect(counts["accounts-without-balance"]).toBe(without);
  });

  it("IMP-08@main-flows FR 8 (FR 21): the «в обробці» row is in another file of the account — that file's proven balance with the row, not this one's", async () => {
    const space = await newSpace();
    const { batchId, fileIds } = await parsedBatch(space, gapOf(), statement(AFTER));
    const [gap, other] = fileIds as [string, string];
    await named(space, batchId, gap, false);
    await answered(space, batchId, [other]);
    await decide(space, batchId, [create(other)]);
    await work(space);
    await decide(space, batchId, [
      { kind: "file-account", fileId: gap, account: "own", action: "merge", intoFile: other },
    ]);
    await work(space);
    await answered(space, batchId, fileIds);
    await looked(space, batchId, fileIds);
    const told = (await call(space, "GET", `/v1/import/batches/${batchId}/readiness`)).json();
    expect(told.files.find((f: { fileId: string }) => f.fileId === gap)).toMatchObject({
      balanceAuto: "keep",
    });
    const { counts } = await apply(space, batchId);
    await onlyAccount(space);
    expect(await balance(space)).toBe("830.00");
    expect(counts["accounts-without-balance"]).toBeUndefined();
  });

  it("IMP-17@engine FR 6: a plan kept before it named its files still gives way to an operation added meanwhile", async () => {
    const space = await newSpace();
    const { batchId, fileId } = await parsedBatch(space, gapOf());
    await named(space, batchId, fileId, false);
    await decide(space, batchId, [create(fileId)]);
    await work(space);
    await answered(space, batchId, [fileId]);
    await looked(space, batchId, [fileId]);
    crashAfterWrite = true;
    const first = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
    expect(first.statusCode).toBe(500);
    await work(space);
    await onlyAccount(space);
    const added = await call(space, "POST", "/v1/transactions", {
      accountId: space.eur,
      amount: { amount: "-10.00", currency: "EUR" },
      date: "2026-11-20",
      counterparty: "Синтетична пекарня",
    });
    expect(added.statusCode, added.body).toBe(201);
    await work(space);
    const before = await balance(space);
    // The plan as an earlier version kept it: without `given` and `rowsTo`.
    const kept = await db.owner.query(
      `UPDATE import_sessions.batch_applications SET result = result #- '{finish,given}' #- '{finish,rowsTo}'
        WHERE household_id = $1 AND batch_id = $2 AND result->'finish' ? 'given'`,
      [space.householdId, batchId],
    );
    expect(kept.rowCount).toBe(1);
    await apply(space, batchId);
    expect(await balance(space)).toBe(before);
    expect(before).toBe("-100.00");
  });
});

describe("IMP-17@engine FR 6: the «в обробці» amount of a statement's balance is the one the account has at each use", () => {
  const LIST = Buffer.from(
    [
      HEADER,
      "17.04.2026;Shop L1;-10.00;;Completed;EUR",
      "19.04.2026;HOLD SHOP;-50.20;;Completed;EUR",
      "20.04.2026;Shop L2;-5.00;;Completed;EUR",
    ].join("\r\n") + "\r\n",
    "utf8",
  );
  const OLDER_AMOUNTS = ["-10.00", "-20.00", "5.00", "-5.00", "-10.00", "10.00", "-15.00", "15.00"];
  const OLDER = file(
    "1150.00",
    "1120.00",
    ...posted("1150.00", OLDER_AMOUNTS, "02", [2, 3, 4, 5, 9, 10, 11, 12]),
  );
  const OLDEST = file(
    "1180.00",
    "1150.00",
    ...posted("1180.00", OLDER_AMOUNTS, "01", [2, 3, 4, 5, 9, 10, 11, 12]),
  );
  const row = (line: string) => Buffer.from([HEADER, line].join("\r\n") + "\r\n", "utf8");

  /** A list without balances, read as today; returns its batch. */
  async function listed(space: Space, bytes: Buffer): Promise<string> {
    newReading.delete(space.householdId);
    const { batchId } = await parsedBatch(space, bytes);
    await apply(space, batchId);
    newReading.add(space.householdId);
    return batchId;
  }

  it("IMP-17@engine FR 6: an older statement leaves the balance as it is after the row is completed — 814,80", async () => {
    const space = await newSpace();
    await existing(space);
    await updated(space, statement(WITHIN));
    await updated(space, LIST);
    await updated(space, OLDER);
    expect(await balance(space)).toBe("814.80");
  });

  it("IMP-17@engine FR 6: an import finished after another one completed the row — 829,80", async () => {
    const space = await newSpace();
    await existing(space);
    await updated(
      space,
      statement(WITHIN),
      () => [],
      async (_space, batchId) => {
        crashAfterWrite = true;
        const first = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
        expect(first.statusCode).toBe(500);
        await work(space);
        await listed(space, COMPLETED);
        await apply(space, batchId);
      },
    );
    expect(await balance(space)).toBe("829.80");
  });

  it("IMP-17@engine FR 6: completed on a date within the statement, it counts once — 829,80", async () => {
    const space = await newSpace();
    await existing(space);
    await updated(space, statement(WITHIN));
    await listed(space, row("16.04.2026;HOLD SHOP;-50.20;;Completed;EUR"));
    await updated(space, OLDER);
    expect(await balance(space)).toBe("829.80");
  });

  it("IMP-17@engine FR 6: after the completing import is rolled back the row is «в обробці» in the balance again — 830,00", async () => {
    const space = await newSpace();
    await existing(space);
    await updated(space, statement(WITHIN));
    const completing = await listed(space, COMPLETED);
    await updated(space, OLDER);
    expect(await balance(space)).toBe("829.80");
    const back = await call(space, "POST", `/v1/import/batches/${completing}/rollback`, { mode: "all" });
    expect(back.statusCode, back.body).toBe(200);
    await work(space);
    await updated(space, OLDEST);
    expect(await balance(space)).toBe("830.00");
  });

  it("IMP-01 FR 16, IMP-17@engine FR 6: an operation a «Невдала» row reversed counts nothing — 880,00", async () => {
    const space = await newSpace();
    await existing(space);
    await updated(space, statement(WITHIN));
    await listed(space, row("15.04.2026;HOLD SHOP;-50.00;;Failed;EUR"));
    await updated(space, OLDER);
    expect(await balance(space)).toBe("880.00");
  });

  it("IMP-17@engine: a newer statement still listing the «в обробці» row takes it once — 820,00", async () => {
    const space = await newSpace();
    await existing(space);
    await updated(space, statement(WITHIN));
    await updated(
      space,
      file("1000.00", "870.00", ...POSTED, "17.04.2026;Shop 04-17;-10.00;870.00;Completed;EUR", WITHIN),
    );
    expect(await balance(space)).toBe("820.00");
  });

  /** The bank lists the operation twice, «в обробці» and posted; the person merges the two: one, in the printed balance. */
  const TWIN = file(
    "1000.00",
    "830.00",
    ...POSTED,
    "16.04.2026;HOLD SHOP;-50.00;830.00;Completed;EUR",
    WITHIN,
  );
  const LATER_TWIN = file(
    "1000.00",
    "820.00",
    ...POSTED,
    "16.04.2026;HOLD SHOP;-50.00;830.00;Completed;EUR",
    "17.04.2026;Shop 04-17;-10.00;820.00;Completed;EUR",
    WITHIN,
  );

  it.each([
    ["the posted one stays", true, [TWIN], "830.00"],
    ["the «в обробці» one stays", false, [TWIN], "830.00"],
    ["a later statement lists both again, the posted one stays", true, [TWIN, LATER_TWIN], "820.00"],
    ["a later statement lists both again, the «в обробці» one stays", false, [TWIN, LATER_TWIN], "820.00"],
  ] as const)(
    "IMP-17@engine FR 6: merged by the person with its posted row of the statement, it counts once (%s)",
    async (_name, postedStays, statements, expected) => {
      const space = await newSpace();
      await existing(space);
      for (const bytes of statements) await updated(space, bytes);
      const { rows } = await db.owner.query<{ id: string }>(
        `SELECT id FROM transactions.transactions
          WHERE household_id = $1 AND amount = -50 AND occurred_on IN ('2026-04-15', '2026-04-16')
            AND bank_description = 'HOLD SHOP' ORDER BY occurred_on`,
        [space.householdId],
      );
      expect(rows).toHaveLength(2);
      const [pending, done] = [rows[0]!.id, rows[1]!.id];
      const [kept, duplicateId] = postedStays ? [done, pending] : [pending, done];
      const merged = await call(space, "POST", `/v1/transactions/${kept}/merge`, { duplicateId });
      expect(merged.statusCode, merged.body).toBe(200);
      await work(space);
      expect(await balance(space)).toBe(expected);
      await updated(space, OLDER);
      expect(await balance(space)).toBe(expected);
    },
  );
});
