import { randomBytes, randomUUID } from "node:crypto";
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
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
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
 * IMP-17@engine: a balance mismatch that looks like missing operations asks nothing — the server takes the file's closing
 * balance itself, never over a newer one — and a misread amount still blocks the apply, whether or not the client sends a
 * choice. Real PostgreSQL, the real API, parse worker, accounts module and journal. Synthetic files.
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
/** The port of the new engine's flag: off, but for the files whose reading is its own. */
let engineOn = false;
/** The journal has not taken the rows yet: module accounts answers every balance `postings-pending`. */
let journalBusy = false;
let failWrite = false;
/** The next apply's process ends after its rows are committed, before the finish. */
let crashAfterWrite = false;
let imported: ReturnType<typeof createImportedTransactions>;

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

const parser = isolatedStatementParser();
type Ports = Parameters<typeof createImportParsePorts>[0];

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser,
  newEngine: () => Promise.resolve(engineOn),
  readEngine: (...[bytes, input, answers]: Parameters<NonNullable<Ports["readEngine"]>>) =>
    parser.readEngine(() => Promise.resolve(bytes), input, answers),
  readBoth: (...[bytes, statement, input, answers]: Parameters<NonNullable<Ports["readBoth"]>>) =>
    parser.readBoth(() => Promise.resolve(bytes), statement, input, answers),
});

/** Runs the space's import queue until nothing is due (the parse jobs, then their audit hand-offs). */
async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(
        db.databases.for("import-sessions"),
        audit,
        { modules: parseModules(), now: clock.now, newId: randomUUID },
        undefined,
        {
          accounts: createAccountStatements(db.databases.for("accounts"), accountsServices),
          newId: randomUUID,
          outsideSum: createImportOutsideSum(db.databases.for("transactions")),
        },
      ),
    ],
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 20; i++) {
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
  const serverParts = testParts(db, { clock, audit, keys });
  const servicesWith = (l: typeof ledger) =>
    serverParts.accounts({
      mergeTransactions: [],
      ledger: l,
    });
  accountsServices = servicesWith(ledger);
  const real = createFileAccountCreation(db.databases.for("accounts"), accountsServices);
  fileAccounts = {
    create: (householdId, actor, input) => real.create(householdId, actor, input),
    setOpeningBalance: (householdId, actor, accountId, balance) =>
      journalBusy
        ? Promise.resolve({ kind: "postings-pending" as const })
        : real.setOpeningBalance(householdId, actor, accountId, balance),
  };
  app = testServer(db, {
    accounts: accountsServices,
    transactions: serverParts.transactions({}),
    importSessions: serverParts.importSessions({
      files,
      accountCreation: createAccountCreationGate({
        flags: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.flag },
        entitlements: { isEnabled: async (_h, f) => f !== "accounts.manual" || manual.plan },
      }),
      parse: {
        recipes: createImportRecipesReader(db.databases.for("import-recipes")),
        accounts,
        keys,
        reparse: createImportParsePorts(parseModules()),
      },
      apply: {
        transactions: (() => {
          const real = (imported = createImportedTransactions(db.databases.for("transactions"), {
            accounts,
            ledger,
            audit,
            newId: randomUUID,
            now: clock.now,
          }));
          return {
            ...real,
            write: (...args: Parameters<typeof real.write>) => {
              if (failWrite) {
                failWrite = false;
                return Promise.reject(new Error("synthetic outage"));
              }
              if (crashAfterWrite) {
                crashAfterWrite = false;
                return real.write(...args).then(() => {
                  throw new Error("synthetic: the process ended");
                });
              }
              return real.write(...args);
            },
          };
        })(),
        accounts: fileAccounts,
        cleanup: {
          accounts: createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
          categories: {
            plan: () => Promise.reject(new Error("no category is made here")),
            remove: () => Promise.reject(new Error("no category is made here")),
          },
        },
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

const HEAD = "Дата;Опис;Сума;Валюта;Залишок";
const AMOUNTS = [-45, -30, 100, -25, -70, 15, -45, -20, -10, -35, 60, -15, -5, -40, 30, -55];
/** 1 000,00 before the first row of the month, a balance beside every row, 810,00 after the last. */
const month = (mm: string) =>
  AMOUNTS.map((amount, at) => {
    const balance = AMOUNTS.slice(0, at + 1).reduce((sum, one) => sum + one, 1000);
    return `${13 + at}.${mm}.2026;Крамниця ${at};${amount}.00;EUR;${balance}.00`;
  });
/** The fourth row is not in the file: the balance moves by 25,00 more than the next row says. */
const missing = (mm: string) => month(mm).filter((_, at) => at !== 3);
/** The fifth row's amount with its sign swapped, the balances as printed. */
const swapped = (mm: string) =>
  month(mm).map((line, at) => (at === 4 ? line.replace(";-70.00;", ";70.00;") : line));

interface Told {
  readonly ready: boolean;
  readonly codes: string[];
  readonly files: { balance: string | null; balanceAuto?: string }[];
}

/** A batch of one such file, its account decided and its rows looked at; no balance choice is ever sent. */
async function reviewed(space: Space, lines: readonly string[], accountId?: string, typed?: string) {
  if (accountId === undefined) delete space.eur;
  else space.eur = accountId;
  const batch = await parsedBatch(
    space,
    [{ name: "vytiah.csv", bytes: text([HEAD, ...lines]) }],
    accountId !== undefined,
  );
  const file = batch.fileIds[0]!;
  if (accountId === undefined) {
    const made = await decide(space, batch.batchId, [
      {
        kind: "file-account",
        fileId: file,
        account: "own",
        action: "create",
        name: "Мій рахунок",
        ...(typed !== undefined && { balances: [{ currency: "EUR", amount: typed }] }),
      },
    ]);
    expect(made.statusCode, made.body).toBe(200);
    await work(space.householdId);
  }
  // ENG-08@engine FR 5: a chain that breaks proves no column, so the person names them; the breaks are told after.
  const reading = `/v1/import/batches/${batch.batchId}/files/${file}/reading`;
  const shown = await call(space, "GET", reading);
  const answered = await call(space, "POST", `${reading}/answers`, {
    parseId: (shown.json() as { reading: { parseId: string } }).reading.parseId,
    set: {
      tables: {
        "1": { roles: { amount: 2, balance: 4 }, direction: [{ field: "table", value: "as-marked" }] },
      },
    },
  });
  expect(answered.statusCode, answered.body).toBe(200);
  await work(space.householdId);
  const ask = () => call(space, "GET", `/v1/import/batches/${batch.batchId}/readiness`);
  let told = await ask();
  // ENG-07@engine FR 9: the look at the rows, where this reading asks for one.
  if ((told.json() as Told).codes.includes("review-rows")) {
    const read = await call(space, "GET", `/v1/import/batches/${batch.batchId}/files/${file}/reading`);
    const { parseId } = read.json().reading as { parseId: string };
    const looked = await decide(space, batch.batchId, [{ kind: "rows-reviewed", fileId: file, parseId }]);
    expect(looked.statusCode, looked.body).toBe(200);
    told = await ask();
  }
  expect(told.statusCode, told.body).toBe(200);
  const view = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
  expect(view.body).toContain("checksum-mismatch");
  return { batchId: batch.batchId, file, told: told.json() as Told };
}

async function accountOfSpace(householdId: string): Promise<string | undefined> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM accounts.accounts WHERE household_id = $1`,
    [householdId],
  );
  return rows[0]?.id;
}

async function balanceOf(space: Space, accountId: string): Promise<number> {
  const res = await call(space, "GET", `/v1/accounts/${accountId}`);
  expect(res.statusCode, res.body).toBe(200);
  return Number(
    (res.json() as { currencies: { balance: { amount: string } }[] }).currencies[0]!.balance.amount,
  );
}

async function steps(batchId: string) {
  const { rows } = await db.owner.query<{ choice: string | null; state: string }>(
    `SELECT choice, state FROM import_sessions.statement_steps WHERE batch_id = $1`,
    [batchId],
  );
  return rows;
}

async function chosen(space: Space, batchId: string) {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/decisions`);
  expect(res.statusCode, res.body).toBe(200);
  return (
    res.json().decisions as { decision?: { kind: string; choice?: string }; kind?: string; choice?: string }[]
  )
    .map((item) => item.decision ?? item)
    .filter((d) => d.kind === "balance")
    .map((d) => d.choice);
}

async function choose(space: Space, b: { batchId: string; file: string }, choice: string) {
  const read = await call(space, "GET", `/v1/import/batches/${b.batchId}/files/${b.file}/reading`);
  const { parseId } = read.json().reading as { parseId: string };
  return decide(space, b.batchId, [{ kind: "balance", fileId: b.file, choice, parseId }]);
}

describe("IMP-17@engine: a mismatch and what the apply does with it", () => {
  beforeAll(() => {
    engineOn = true;
  });
  afterAll(() => {
    engineOn = false;
  });

  it("IMP-17@engine FR 6, IMP-17@engine AC8: missing operations in a new account — applied with no choice sent, the balance is the file's last one", async () => {
    const space = await newSpace();
    const { batchId, told } = await reviewed(space, missing("03"));
    expect(told.codes).toEqual([]);
    expect(told.files).toEqual([expect.objectContaining({ balance: "update", balanceAuto: "update" })]);
    const applied = await apply(space, batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    await work(space.householdId);
    const made = (await accountOfSpace(space.householdId))!;
    expect(await balanceOf(space, made)).toBe(810);
    expect(await chosen(space, batchId)).toEqual(["update"]);
  });

  it("IMP-08@main-flows FR 8: the file's last balance the server takes by itself and could not set is not shown as given", async () => {
    const space = await newSpace();
    const { batchId } = await reviewed(space, missing("03"));
    journalBusy = true;
    try {
      const applied = await apply(space, batchId);
      expect(applied.statusCode, applied.body).toBe(200);
    } finally {
      journalBusy = false;
    }
    const res = await call(space, "GET", `/v1/accounts/${(await accountOfSpace(space.householdId))!}`);
    expect((res.json() as { currencies: { balanceSet: boolean }[] }).currencies[0]!.balanceSet).toBe(false);
  });

  it("IMP-17@engine AC9: an existing account takes a newer file's closing balance; an older file changes nothing", async () => {
    const space = await newSpace();
    const first = await reviewed(space, missing("03"));
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const made = (await accountOfSpace(space.householdId))!;
    // The account the import opened is dated today, and a statement that ends before that cannot adjust it.
    const early = await reviewed(space, missing("05"), made);
    expect(early.told.files).toEqual([expect.objectContaining({ balance: "keep", balanceAuto: "keep" })]);
    await db.owner.query(`UPDATE accounts.accounts SET opened_on = '2026-01-01' WHERE id = $1`, [made]);

    const later = await reviewed(space, missing("05"), made);
    expect(later.told.files).toEqual([expect.objectContaining({ balance: "update", balanceAuto: "update" })]);
    expect((await apply(space, later.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    expect(await steps(later.batchId)).toEqual([{ choice: "update", state: "done" }]);
    expect(await balanceOf(space, made)).toBe(810);

    const older = await reviewed(space, missing("04"), made);
    expect(older.told.files).toEqual([
      expect.objectContaining({ balance: "keep", balanceAuto: "keep-newer" }),
    ]);
    const applied = await apply(space, older.batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    await work(space.householdId);
    expect(await steps(older.batchId)).toEqual([]);
    expect(await chosen(space, older.batchId)).toEqual(["keep"]);
  });

  it("IMP-17@engine AC8: a last row that is not certain gives the account no balance", async () => {
    const lines = missing("03");
    const [before, last] = [lines.at(-2)!, lines.at(-1)!];
    const date = before.slice(0, 10);
    // 810,00 at 18:00 is written above 865,00 at 09:00 of the same day.
    const timed = lines
      .slice(0, -2)
      .map((line, at) => `${line.slice(0, 10)} 1${at % 10}:15${line.slice(10)}`);
    const swappedTimes = [...timed, `${date} 18:00${last.slice(10)}`, `${date} 09:00${before.slice(10)}`];
    // The amount of the last row, the one with 810,00, is not read, and the person leaves the row out.
    const unread = [...lines.slice(0, -1), last.replace(";-55.00;", ";abc;")];
    for (const [file, leave] of [
      [swappedTimes, false],
      [unread, true],
    ] as const) {
      const space = await newSpace();
      const { batchId, file: fileId, told } = await reviewed(space, file);
      expect(told.files[0]!.balance).not.toBe("update");
      if (leave) {
        const row = file.length + 1;
        expect(
          (await decide(space, batchId, [{ kind: "row", fileId, row, action: "exclude" }])).statusCode,
        ).toBe(200);
        const read = await call(space, "GET", `/v1/import/batches/${batchId}/files/${fileId}/reading`);
        const { parseId } = read.json().reading as { parseId: string };
        await decide(space, batchId, [{ kind: "rows-reviewed", fileId, parseId }]);
      }
      const applied = await apply(space, batchId);
      expect(applied.statusCode, applied.body).toBe(200);
      await work(space.householdId);
      const made = (await accountOfSpace(space.householdId))!;
      expect(await balanceOf(space, made)).not.toBe(865);
    }
  });

  it("IMP-17@engine FR 6: the balance the person typed for a new account wins over the file's, no adjustment queued", async () => {
    const space = await newSpace();
    const { batchId } = await reviewed(space, missing("03"), undefined, "1234.50");
    expect((await apply(space, batchId)).statusCode).toBe(200);
    expect((await steps(batchId)).map(({ choice }) => choice)).toEqual([null]);
    await work(space.householdId);
    expect(await balanceOf(space, (await accountOfSpace(space.householdId))!)).toBe(1234.5);
  });

  it("IMP-17@engine AC10: a swapped sign still asks — the apply is refused while the client sends no choice", async () => {
    const space = await newSpace();
    const { batchId, told } = await reviewed(space, swapped("03"));
    expect(told.ready).toBe(false);
    expect(told.codes).toContain("flags");
    expect(told.files[0]).not.toHaveProperty("balanceAuto");
    const refused = await apply(space, batchId);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(await accountOfSpace(space.householdId)).toBeUndefined();
  });

  it("IMP-17@engine AC8: an apply retried after its write failed still sets the new account's balance", async () => {
    const space = await newSpace();
    const { batchId } = await reviewed(space, missing("03"));
    failWrite = true;
    expect((await apply(space, batchId)).statusCode).toBeGreaterThanOrEqual(500);
    expect(await accountOfSpace(space.householdId)).toBeDefined();
    const again = await apply(space, batchId);
    expect(again.statusCode, again.body).toBe(200);
    await work(space.householdId);
    expect(await chosen(space, batchId)).toEqual(["update"]);
    expect(await balanceOf(space, (await accountOfSpace(space.householdId))!)).toBe(810);
  });

  /** The apply of the batch, its process ended after the rows were committed. */
  async function crashed(space: Space, batchId: string): Promise<void> {
    crashAfterWrite = true;
    expect((await apply(space, batchId)).statusCode).toBeGreaterThanOrEqual(500);
  }

  /** The scheduler's daily recovery, an hour after the applies started, as src/wiring.ts gives it. */
  const recover = (space: Space) =>
    createImportSessionsApplyRecovery({
      db: db.databases.for("import-sessions"),
      transactions: imported,
      cleanup: {
        accounts: {
          ...createFileAccountCreation(db.databases.for("accounts"), accountsServices),
          ...createImportedAccountRollback(db.databases.for("accounts"), accountsServices),
        },
        categories: { remove: () => Promise.reject(new Error("no category is made here")) },
      },
      audit,
      households: async () => [space.householdId],
      now: () => now + 3_600_000,
      newId: randomUUID,
    }).run();

  it("IMP-17@engine AC8, IMP-04@main-flows FR 7: the recovery of a crashed apply gives the account the batch made the file's closing balance", async () => {
    const space = await newSpace();
    const { batchId } = await reviewed(space, missing("03"));
    await crashed(space, batchId);
    await recover(space);
    await work(space.householdId);
    expect(await balanceOf(space, (await accountOfSpace(space.householdId))!)).toBe(810);
    expect(await chosen(space, batchId)).toEqual(["update"]);
    expect((await steps(batchId)).map(({ choice }) => choice)).toEqual([null]);
  });

  it("IMP-17@engine AC9: a crashed apply of an older file leaves no step after the recovery", async () => {
    const space = await newSpace();
    const first = await reviewed(space, missing("05"));
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const made = (await accountOfSpace(space.householdId))!;
    await db.owner.query(`UPDATE accounts.accounts SET opened_on = '2026-01-01' WHERE id = $1`, [made]);
    const older = await reviewed(space, missing("04"), made);
    await crashed(space, older.batchId);
    await recover(space);
    expect(await steps(older.batchId)).toEqual([]);
    expect(await chosen(space, older.batchId)).toEqual(["keep"]);
  });

  it("IMP-17@engine AC9, IMP-04@main-flows FR 7: apply pressed again after a crash leaves no step when a newer file was applied meanwhile", async () => {
    const space = await newSpace();
    const first = await reviewed(space, missing("03"));
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const made = (await accountOfSpace(space.householdId))!;
    await db.owner.query(`UPDATE accounts.accounts SET opened_on = '2026-01-01' WHERE id = $1`, [made]);
    const crashedOne = await reviewed(space, missing("05"), made);
    await crashed(space, crashedOne.batchId);
    const newer = await reviewed(space, missing("06"), made);
    expect((await apply(space, newer.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const again = await apply(space, crashedOne.batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect(await steps(crashedOne.batchId)).toEqual([]);
  });

  /** An account of the space that existed before the crashed apply. */
  async function existing(space: Space): Promise<string> {
    const first = await reviewed(space, missing("03"));
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    await work(space.householdId);
    const made = (await accountOfSpace(space.householdId))!;
    await db.owner.query(`UPDATE accounts.accounts SET opened_on = '2026-01-01' WHERE id = $1`, [made]);
    return made;
  }

  const finishes = {
    "the daily recovery": recover,
    "apply pressed again": async (space: Space, batchId: string) => {
      const again = await apply(space, batchId);
      expect(again.statusCode, again.body).toBe(200);
    },
  };

  it.each(Object.entries(finishes))(
    "IMP-17@engine FR 6, IMP-17@engine AC9: %s of a crashed older file never overwrites the balance a newer file set meanwhile",
    async (_, finished) => {
      const space = await newSpace();
      const made = await existing(space);
      const older = await reviewed(space, missing("05"), made);
      await crashed(space, older.batchId);
      const newer = await reviewed(space, missing("06"), made);
      expect((await apply(space, newer.batchId)).statusCode).toBe(200);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(810);
      await finished(space, older.batchId);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(810);
      expect(await steps(older.batchId)).toEqual([]);
      expect(await chosen(space, older.batchId)).toEqual(["keep"]);
    },
  );

  it.each(Object.entries(finishes))(
    "IMP-17@engine FR 6: %s of a crashed file never overwrites the balance the person set meanwhile",
    async (_, finished) => {
      const space = await newSpace();
      const made = await existing(space);
      const older = await reviewed(space, missing("05"), made);
      await crashed(space, older.batchId);
      await work(space.householdId);
      const typed = await call(space, "POST", `/v1/accounts/${made}/balance`, {
        balance: { amount: "777.00", currency: "EUR" },
      });
      expect(typed.statusCode, typed.body).toBe(200);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(777);
      await finished(space, older.batchId);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(777);
    },
  );

  it.each(Object.entries(finishes))(
    "IMP-17@engine FR 6: %s of a crashed file that made the account leaves the balance a newer file set meanwhile",
    async (_, finished) => {
      const space = await newSpace();
      const older = await reviewed(space, missing("05"));
      await crashed(space, older.batchId);
      const made = (await accountOfSpace(space.householdId))!;
      await db.owner.query(`UPDATE accounts.accounts SET opened_on = '2026-01-01' WHERE id = $1`, [made]);
      const newer = await reviewed(space, missing("06"), made);
      expect((await apply(space, newer.batchId)).statusCode).toBe(200);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(810);
      await finished(space, older.batchId);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(810);
    },
  );

  it.each(Object.entries(finishes))(
    "IMP-17@engine AC9, IMP-04@main-flows FR 7: %s of a crashed newest file still gives an existing account its balance",
    async (_, finished) => {
      const space = await newSpace();
      const made = await existing(space);
      const newest = await reviewed(space, missing("05"), made);
      await crashed(space, newest.batchId);
      await finished(space, newest.batchId);
      await work(space.householdId);
      expect(await steps(newest.batchId)).toEqual([{ choice: "update", state: "done" }]);
      expect(await balanceOf(space, made)).toBe(810);
    },
  );

  it.each(Object.entries(finishes))(
    "IMP-17@engine FR 6: %s of a crashed older file leaves the balance a newer file set, though the person chose «update»",
    async (_, finished) => {
      const space = await newSpace();
      const made = await existing(space);
      const older = await reviewed(space, swapped("05"), made);
      const said = await choose(space, older, "update");
      expect(said.statusCode, said.body).toBe(200);
      await crashed(space, older.batchId);
      const newer = await reviewed(space, missing("06"), made);
      expect((await apply(space, newer.batchId)).statusCode).toBe(200);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(810);
      await finished(space, older.batchId);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(810);
      expect(await steps(older.batchId)).toEqual([]);
    },
  );

  it.each(Object.entries(finishes))(
    "IMP-17@engine FR 6: %s of a crashed file never takes an operation the person added meanwhile into the opening balance of the account it made",
    async (_, finished) => {
      const space = await newSpace();
      const older = await reviewed(space, missing("05"));
      await crashed(space, older.batchId);
      await work(space.householdId);
      const made = (await accountOfSpace(space.householdId))!;
      const added = await call(space, "POST", "/v1/transactions", {
        accountId: made,
        amount: { amount: "-10.00", currency: "EUR" },
        date: "2026-11-20",
        counterparty: "Синтетична пекарня",
      });
      expect(added.statusCode, added.body).toBe(201);
      await work(space.householdId);
      const before = await balanceOf(space, made);
      await finished(space, older.batchId);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(before);
      expect(await chosen(space, older.batchId)).toEqual(["keep"]);
    },
  );

  const typedOperation = async (space: Space, accountId: string, date: string) => {
    const added = await call(space, "POST", "/v1/transactions", {
      accountId,
      amount: { amount: "-10.00", currency: "EUR" },
      date,
      counterparty: "Синтетична пекарня",
    });
    expect(added.statusCode, added.body).toBe(201);
    await work(space.householdId);
  };

  it.each(Object.entries(finishes))(
    "IMP-17@poc FR 3, IMP-04@main-flows FR 7: %s keeps the «update» the person chose when the account has newer operations but no newer balance",
    async (_, finished) => {
      const space = await newSpace();
      const made = await existing(space);
      await typedOperation(space, made, "2026-11-19");
      const older = await reviewed(space, swapped("05"), made);
      expect((await choose(space, older, "update")).statusCode).toBe(200);
      await crashed(space, older.batchId);
      await finished(space, older.batchId);
      await work(space.householdId);
      expect(await steps(older.batchId)).toEqual([{ choice: "update", state: "done" }]);
      // 810,00 at the end of the file, the later operation on top of it.
      expect(await balanceOf(space, made)).toBe(800);
    },
  );

  it.each(Object.entries(finishes))(
    "IMP-17@poc FR 3, IMP-04@main-flows FR 7: %s keeps the «update» the person chose for a file when another file of the batch brings later operations",
    async (_, finished) => {
      const space = await newSpace();
      const made = await existing(space);
      space.eur = made;
      const batch = await parsedBatch(space, [
        { name: "traven.csv", bytes: text([HEAD, ...swapped("05")]) },
        { name: "cherven.csv", bytes: text([HEAD, ...month("06")]) },
      ]);
      const read = async (file: string) =>
        (
          (await call(space, "GET", `/v1/import/batches/${batch.batchId}/files/${file}/reading`)).json() as {
            reading: { parseId: string };
          }
        ).reading.parseId;
      for (const fileId of batch.fileIds) {
        const answered = await call(
          space,
          "POST",
          `/v1/import/batches/${batch.batchId}/files/${fileId}/reading/answers`,
          {
            parseId: await read(fileId),
            set: {
              tables: {
                "1": {
                  roles: { amount: 2, balance: 4 },
                  direction: [{ field: "table", value: "as-marked" }],
                },
              },
            },
          },
        );
        expect(answered.statusCode, answered.body).toBe(200);
        await work(space.householdId);
      }
      for (const fileId of batch.fileIds)
        await decide(space, batch.batchId, [{ kind: "rows-reviewed", fileId, parseId: await read(fileId) }]);
      const said = await choose(space, { batchId: batch.batchId, file: batch.fileIds[0]! }, "update");
      expect(said.statusCode, said.body).toBe(200);
      await crashed(space, batch.batchId);
      await finished(space, batch.batchId);
      await work(space.householdId);
      expect(await steps(batch.batchId)).toContainEqual({ choice: "update", state: "done" });
      // As an apply that did not crash: 810,00 at the end of May, June's −190,00 on top of it.
      expect(await balanceOf(space, made)).toBe(620);
    },
  );

  it.each(Object.entries(finishes))(
    "IMP-17@engine FR 6: %s leaves the balance the person typed meanwhile, though they chose «update» for the file",
    async (_, finished) => {
      const space = await newSpace();
      const made = await existing(space);
      const older = await reviewed(space, swapped("05"), made);
      expect((await choose(space, older, "update")).statusCode).toBe(200);
      await crashed(space, older.batchId);
      await work(space.householdId);
      const typed = await call(space, "POST", `/v1/accounts/${made}/balance`, {
        balance: { amount: "777.00", currency: "EUR" },
      });
      expect(typed.statusCode, typed.body).toBe(200);
      await work(space.householdId);
      await finished(space, older.batchId);
      await work(space.householdId);
      expect(await balanceOf(space, made)).toBe(777);
      expect(await steps(older.batchId)).toEqual([]);
    },
  );
});
