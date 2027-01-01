import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  createAccountsWorkerQueue,
  createFileAccountCreation,
  createWalletProvisioner,
  type AccountsServices,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { principalHeader } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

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
/** The port of the new engine's flag: off, but for the files whose reading is its own. */
let engineOn = false;
/** The journal has not taken the rows yet: module accounts answers every balance `postings-pending`. */
let journalBusy = false;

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
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: parseModules(),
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
        transactions: createImportedTransactions(db.databases.for("transactions"), {
          accounts,
          wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
          ledger,
          audit,
          newId: randomUUID,
          now: clock.now,
        }),
        accounts: fileAccounts,
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/**
 * IMP-08@main-flows FR 8, FIN-01@main-flows FR 2 (G3 part 2): the balance for today and the opening balance counted back
 * from it, per account of the batch (made by it, or taken), at «Застосувати», on a real PostgreSQL through the real API
 * and the real accounts module and journal. Synthetic files.
 */
const SINGLE = text(["Дата;Опис;Сума;Валюта", "13.03.2026;Кава;-45.00;EUR", "14.03.2026;Хліб;-30.00;EUR"]);
const MIXED = text([
  "Дата;Опис;Сума;Валюта",
  "13.03.2026;Кава;-45.00;EUR",
  "14.03.2026;Coffee;-10.00;USD",
  "15.03.2026;Хліб;-30.00;EUR",
]);
const FILE = text([
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "14.03.2026;Готівка;Ринок;-120.50;EUR",
  "15.03.2026;Готівка;Хліб;-30.00;EUR",
  "16.03.2026;Моно;Аптека;-80.00;EUR",
]);

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
// IMP-05@main-flows AC3: a table with an account column (FILE) has no «залишок не перевірявся» to confirm; a plain statement (SINGLE) still has.
const flag = (fileId: string) => ({ kind: "flag", fileId, code: "balance-not-checked" });
const create = (fileId: string, account: string, extra: object = {}) => ({
  kind: "file-account",
  fileId,
  account,
  action: "create",
  ...extra,
});
const apply = (space: Space, batchId: string, scoped = false) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined, scoped);

async function accountsOfSpace(householdId: string) {
  const { rows } = await db.owner.query<{ id: string; name: string; source: string }>(
    `SELECT id, name, source FROM accounts.accounts WHERE household_id = $1 ORDER BY name`,
    [householdId],
  );
  return rows;
}

/** The balance of each currency of an account as the API shows it, with whether it is set. */
async function balancesOf(space: Space, accountId: string) {
  const res = await call(space, "GET", `/v1/accounts/${accountId}`);
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as {
    currencies: { currency: string; balance: { amount: string }; balanceSet: boolean }[];
  };
  return Object.fromEntries(
    body.currencies.map((c) => [c.currency, { amount: Number(c.balance.amount), set: c.balanceSet }]),
  );
}

/** The live «opening-balance» entries of an account's wallets in the journal (not reversed since). */
async function openingEntries(accountId: string): Promise<number> {
  const { rows } = await db.owner.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM ledger.entries e
       JOIN accounts.subaccounts s ON s.id = e.source_id
      WHERE s.account_id = $1 AND e.event_type = 'opening-balance'
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id AND r.reverses_entry_id = e.id)`,
    [accountId],
  );
  return Number(rows[0]!.n);
}

const resultCounts = async (space: Space, batchId: string) => {
  // An applied batch answers its stored result again (nothing is written twice).
  const res = await apply(space, batchId);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { result: { counts: Record<string, number> } }).result.counts;
};

describe("FIN-01@main-flows FR 2, AC1; IMP-08@main-flows FR 8: the balance for today and the opening balance back-calculated", () => {
  afterEach(() => {
    manual.flag = true;
    manual.plan = true;
  });

  it("FIN-01@main-flows AC1, IMP-17@main-flows FR 1, IMP-17@main-flows AC1: a created account with a balance for today gets «Початковий залишок» back-calculated (today − sum of its rows), and the balance is the one given", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [
      create(file, "own", { name: "Мій рахунок", balances: [{ currency: "EUR", amount: "1000.25" }] }),
      flag(file),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const [made] = await accountsOfSpace(space.householdId);
    expect(await balancesOf(space, made!.id)).toEqual({ EUR: { amount: 1000.25, set: true } });
    expect(await openingEntries(made!.id)).toBe(1);
    // IMP-17 AC1: the balance is reached by the opening balance, no «Коригування» entry is made.
    const adjustments = await db.owner.query(
      `SELECT 1 FROM ledger.entries e JOIN accounts.subaccounts s ON s.id = e.source_id
        WHERE s.account_id = $1 AND e.event_type = 'balance-adjustment'`,
      [made!.id],
    );
    expect(adjustments.rowCount).toBe(0);
    const counts = await resultCounts(space, batch.batchId);
    expect(counts["balances-set"]).toBe(1);
    expect(counts["accounts-without-balance"]).toBeUndefined();
  });

  it("IMP-08@main-flows FR 8: an account made with no balance holds the sum of its operations and asks nothing (no opening event)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [create(file, "own", { name: "Мій рахунок" }), flag(file)]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const [made] = await accountsOfSpace(space.householdId);
    expect((await balancesOf(space, made!.id)).EUR).toEqual({ amount: -75, set: true });
    expect(await openingEntries(made!.id)).toBe(0);
    const counts = await resultCounts(space, batch.batchId);
    expect(counts["accounts-without-balance"]).toBe(1);
    expect(counts["balances-set"]).toBeUndefined();
  });

  it("IMP-08@main-flows FR 8: a file's balance that could not be set is not replaced by the sum of the operations as if it were given", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [
      create(file, "own", { name: "Мій рахунок", balances: [{ currency: "EUR", amount: "1000.25" }] }),
      flag(file),
    ]);
    journalBusy = true;
    try {
      expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    } finally {
      journalBusy = false;
    }
    expect((await resultCounts(space, batch.batchId))["balances-pending"]).toBe(1);
    const [made] = await accountsOfSpace(space.householdId);
    expect((await balancesOf(space, made!.id)).EUR!.set).toBe(false);
  });

  it("IMP-08@main-flows FR 8: a file's balance equal to the sum of its operations counts as given (no opening event)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [
      create(file, "own", { name: "Мій рахунок", balances: [{ currency: "EUR", amount: "-75" }] }),
      flag(file),
    ]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const [made] = await accountsOfSpace(space.householdId);
    expect((await balancesOf(space, made!.id)).EUR).toEqual({ amount: -75, set: true });
    expect(await openingEntries(made!.id)).toBe(0);
  });

  it("IMP-08@main-flows FR 8: of a file with several accounts each account gets its own balance; an account without one holds the sum of its operations", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [
      create(file, "a0", { balances: [{ currency: "EUR", amount: "500" }] }),
      create(file, "a1"),
    ]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const made = await accountsOfSpace(space.householdId);
    const mono = made.find((a) => a.name === "Моно")!;
    const cash = made.find((a) => a.name !== "Моно")!;
    expect((await balancesOf(space, mono.id)).EUR).toEqual({ amount: 500, set: true });
    expect((await balancesOf(space, cash.id)).EUR).toEqual({ amount: -150.5, set: true });
    expect((await resultCounts(space, batch.batchId))["accounts-without-balance"]).toBe(1);
  });

  it.each([
    ["without a balance", []],
    ["with its own balance", [{ currency: "EUR", amount: "1000.25" }]],
  ])(
    "IMP-08@main-flows FR 8, FIN-01@main-flows FR 2: a wallet a later import adds to an account made from a file %s is not asked for its balance",
    async (_, given) => {
      const space = await newSpace();
      const first = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
      await decide(space, first.batchId, [
        create(first.fileIds[0]!, "own", { name: "Мій рахунок", balances: given }),
        flag(first.fileIds[0]!),
      ]);
      expect((await apply(space, first.batchId)).statusCode).toBe(200);
      const [made] = await accountsOfSpace(space.householdId);
      space.eur = made!.id;
      const usd = text(["Дата;Опис;Сума;Валюта", "20.03.2026;Coffee;-10.00;USD", "21.03.2026;Tea;-5.00;USD"]);
      const second = await parsedBatch(space, [{ name: "usd.csv", bytes: usd }]);
      const file = second.fileIds[0]!;
      const decided = await decide(space, second.batchId, [
        {
          kind: "file-account",
          fileId: file,
          account: "own",
          action: "existing",
          accountId: made!.id,
          addCurrencies: ["USD"],
        },
        flag(file),
      ]);
      expect(decided.statusCode, decided.body).toBe(200);
      const applied = await apply(space, second.batchId);
      expect(applied.statusCode, applied.body).toBe(200);
      // The added wallet's ledger account is opened by the accounts hand-off job.
      const worker = createWorker({
        queues: [
          createAccountsWorkerQueue(db.databases.for("accounts"), {
            ledger: createLedger(db.databases.for("ledger")),
            liabilities: accountsServices.deps.liabilities,
            audit,
          }),
        ],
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
      const balances = await balancesOf(space, made!.id);
      expect([balances.EUR!.set, balances.USD!.set]).toEqual([true, true]);
      expect(await openingEntries(made!.id)).toBe(given.length);
    },
  );

  it("IMP-08@main-flows FR 8: an account of the space the person picked («Це мій наявний»), made from a file earlier, takes the balance too; a hand-made one refuses it and the apply stands", async () => {
    const space = await newSpace();
    const first = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    await decide(space, first.batchId, [
      create(first.fileIds[0]!, "own", { name: "З файлу" }),
      flag(first.fileIds[0]!),
    ]);
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    const [fromFile] = await accountsOfSpace(space.householdId);
    const manualAccount = await call(space, "POST", "/v1/accounts", {
      kind: "current",
      name: "Вручну",
      balance: { amount: "10", currency: "EUR" },
      balanceDate: "2026-03-01",
    });
    expect(manualAccount.statusCode, manualAccount.body).toBe(201);
    const manualId = manualAccount.json().id as string;
    const next = text(["Дата;Опис;Сума;Валюта", "20.03.2026;Кава;-5.00;EUR"]);
    const second = await parsedBatch(space, [{ name: "druhyi.csv", bytes: next }], false);
    await decide(space, second.batchId, [
      {
        kind: "file-account",
        fileId: second.fileIds[0]!,
        account: "own",
        action: "existing",
        accountId: fromFile!.id,
        balances: [{ currency: "EUR", amount: "200" }],
      },
      flag(second.fileIds[0]!),
    ]);
    expect((await apply(space, second.batchId)).statusCode).toBe(200);
    expect((await balancesOf(space, fromFile!.id)).EUR).toEqual({ amount: 200, set: true });
    const third = await parsedBatch(space, [{ name: "tretii.csv", bytes: next }], false);
    await decide(space, third.batchId, [
      {
        kind: "file-account",
        fileId: third.fileIds[0]!,
        account: "own",
        action: "existing",
        accountId: manualId,
        balances: [{ currency: "EUR", amount: "999" }],
      },
      flag(third.fileIds[0]!),
    ]);
    expect((await apply(space, third.batchId)).statusCode).toBe(200);
    expect((await balancesOf(space, manualId)).EUR!.amount).not.toBe(999);
    expect((await resultCounts(space, third.batchId))["balances-refused"]).toBe(1);
  });

  it("IMP-08@main-flows FR 8 (multi-currency): a file with two currencies in one account makes one account with a wallet for each, and each wallet takes its balance", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "mix.csv", bytes: MIXED }], false);
    const file = batch.fileIds[0]!;
    const res = await decide(space, batch.batchId, [
      create(file, "own", {
        name: "Мульти",
        currency: "EUR",
        balances: [
          { currency: "EUR", amount: "300" },
          { currency: "USD", amount: "50.5" },
        ],
      }),
      flag(file),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    const applied = await apply(space, batch.batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    const made = await accountsOfSpace(space.householdId);
    expect(made).toHaveLength(1);
    expect(await balancesOf(space, made[0]!.id)).toEqual({
      EUR: { amount: 300, set: true },
      USD: { amount: 50.5, set: true },
    });
    expect(await openingEntries(made[0]!.id)).toBe(2);
  });

  it("IMP-15@main-flows FR 3: a retried apply and two applies at once leave one opening balance per currency (never doubled)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [
      create(file, "own", { name: "Мій", balances: [{ currency: "EUR", amount: "700" }] }),
      flag(file),
    ]);
    const both = await Promise.all([apply(space, batch.batchId), apply(space, batch.batchId)]);
    expect(both.some((r) => r.statusCode === 200)).toBe(true);
    await apply(space, batch.batchId);
    const [made] = await accountsOfSpace(space.householdId);
    expect((await balancesOf(space, made!.id)).EUR).toEqual({ amount: 700, set: true });
    expect(await openingEntries(made!.id)).toBe(1);
    // The accounts module itself: the same figure again corrects the one event, no second one.
    const again = await fileAccounts.setOpeningBalance(space.householdId, space.accountId, made!.id, {
      amount: "700",
      currency: "EUR",
    });
    expect(again.kind).toBe("set");
    expect(await openingEntries(made!.id)).toBe(1);
  });

  it("IMP-08@main-flows FR 8: the decision refuses a repeated currency, an unknown one, more decimals than the currency has and a non-number — nothing stored", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    for (const balances of [
      [
        { currency: "EUR", amount: "1" },
        { currency: "EUR", amount: "2" },
      ],
      [{ currency: "ZZZ", amount: "1" }],
      [{ currency: "EUR", amount: "1.005" }],
      [{ currency: "EUR", amount: "1e3" }],
      [{ currency: "EUR", amount: "12,5" }],
    ]) {
      const res = await decide(space, batch.batchId, [
        create(file, "own", { name: "Мій", balances }),
        flag(file),
      ]);
      expect(res.statusCode, JSON.stringify(balances)).toBe(422);
    }
    const list = await call(space, "GET", `/v1/import/batches/${batch.batchId}/decisions`);
    expect(JSON.stringify(list.json())).not.toContain("balances");
  });

  it("IMP-08@main-flows FR 8: a balance with «create» is still behind `accounts.manual` (403 at the decision and at the apply)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    const file = batch.fileIds[0]!;
    const ok = await decide(space, batch.batchId, [
      create(file, "own", { name: "Мій", balances: [{ currency: "EUR", amount: "5" }] }),
      flag(file),
    ]);
    expect(ok.statusCode, ok.body).toBe(200);
    manual.flag = false;
    expect(
      (
        await decide(space, batch.batchId, [
          create(file, "own", { name: "Мій", balances: [{ currency: "EUR", amount: "5" }] }),
        ])
      ).statusCode,
    ).toBe(403);
    expect((await apply(space, batch.batchId)).statusCode).toBe(403);
    expect(await accountsOfSpace(space.householdId)).toEqual([]);
  });

  const NEXT = text(["Дата;Опис;Сума;Валюта", "20.03.2026;Кава;-5.00;EUR"]);
  async function fileAccountOf(space: Space): Promise<string> {
    const first = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    await decide(space, first.batchId, [
      create(first.fileIds[0]!, "own", { name: "З файлу" }),
      flag(first.fileIds[0]!),
    ]);
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    return (await accountsOfSpace(space.householdId))[0]!.id;
  }
  const existing = (fileId: string, accountId: string, amount: string) => ({
    kind: "file-account",
    fileId,
    account: "own",
    action: "existing",
    accountId,
    balances: [{ currency: "EUR", amount }],
  });

  it("IMP-08@main-flows FR 8: a balance for an account of the space taken («existing») is refused at the decision when `accounts.manual` is off (403) or not in the plan (402), as POST /v1/accounts/{id}/opening-balance refuses it", async () => {
    const space = await newSpace();
    const fromFile = await fileAccountOf(space);
    const batch = await parsedBatch(space, [{ name: "druhyi.csv", bytes: NEXT }], false);
    const file = batch.fileIds[0]!;
    manual.flag = false;
    expect(
      (await decide(space, batch.batchId, [existing(file, fromFile, "200"), flag(file)])).statusCode,
    ).toBe(403);
    manual.flag = true;
    manual.plan = false;
    expect(
      (await decide(space, batch.batchId, [existing(file, fromFile, "200"), flag(file)])).statusCode,
    ).toBe(402);
    // Without a balance the same decision stands (the owner's rule: import offers the space's accounts).
    const plain = { ...existing(file, fromFile, "1"), balances: undefined };
    expect((await decide(space, batch.batchId, [plain, flag(file)])).statusCode).toBe(200);
  });

  it("IMP-08@main-flows FR 8: a balance of an «existing» decision stored while `accounts.manual` was on is not set by an apply after it is turned off (403, nothing written)", async () => {
    const space = await newSpace();
    const fromFile = await fileAccountOf(space);
    const batch = await parsedBatch(space, [{ name: "druhyi.csv", bytes: NEXT }], false);
    const file = batch.fileIds[0]!;
    expect(
      (await decide(space, batch.batchId, [existing(file, fromFile, "200"), flag(file)])).statusCode,
    ).toBe(200);
    manual.flag = false;
    expect((await apply(space, batch.batchId)).statusCode).toBe(403);
    expect(await openingEntries(fromFile)).toBe(0);
  });
  it("IMP-08@main-flows FR 8 (counts of the step): rows, their decisions, the rows merged into an account, the file's closing balance as the offer and who lacks a balance", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "rakhunky.csv", bytes: FILE }], false);
    const file = batch.fileIds[0]!;
    await decide(space, batch.batchId, [
      create(file, "a0", { balances: [{ currency: "EUR", amount: "10" }] }),
      { kind: "file-account", fileId: file, account: "a1", action: "merge", into: "a0" },
    ]);
    const res = await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as {
      accounts: {
        parts: { key: string | null }[];
        rowCount: number | null;
        mergedRows: number;
        mergedFrom: string[];
        balances: { currency: string; amount: string }[];
        balanceMissing: boolean;
      }[];
      counts: Record<string, number>;
    };
    const target = body.accounts.find((a) => a.parts[0]!.key === "a0")!;
    const source = body.accounts.find((a) => a.parts[0]!.key === "a1")!;
    expect(target.rowCount).toBe(4);
    expect(target.mergedRows).toBe(2);
    expect(target.mergedFrom).toEqual(["a1"]);
    expect(target.balances).toEqual([{ currency: "EUR", amount: "10" }]);
    expect(target.balanceMissing).toBe(false);
    expect(source.rowCount).toBe(2);
    expect(body.counts).toMatchObject({ accounts: 2, create: 1, merge: 1, undecided: 0, lackingFigure: 0 });
  });

  it("IMP-08@main-flows FR 8: a file's one account offers the closing balance of its statement as the balance for today, with its date", async () => {
    const space = await newSpace();
    const stmt = text([
      "Дата;Опис;Сума;Валюта;Залишок",
      "13.03.2026;Кава;-45.00;EUR;955.00",
      "14.03.2026;Хліб;-30.00;EUR;925.00",
    ]);
    const batch = await parsedBatch(space, [{ name: "stmt.csv", bytes: stmt }], false);
    const res = await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`);
    expect(res.statusCode, res.body).toBe(200);
    const [row] = (res.json() as { accounts: { suggestedBalance: unknown }[] }).accounts;
    expect(row!.suggestedBalance).toMatchObject({ currency: "EUR", source: "statement", date: "2026-03-14" });
  });

  it("IMP-08@main-flows FR 8: the step is for this space's owner only — another space and a scoped member get «not found»", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await parsedBatch(space, [{ name: "odyn.csv", bytes: SINGLE }], false);
    expect((await call(other, "GET", `/v1/import/batches/${batch.batchId}/accounts`)).statusCode).toBe(404);
    expect([403, 404]).toContain(
      (await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`, undefined, true)).statusCode,
    );
  });
});

describe("IMP-08@main-flows FR 8: an export with a balance beside every row, read by the new engine", () => {
  afterEach(() => {
    engineOn = false;
  });
  /** 1 000,00 before the first row, 880,00 after the last; no line of an opening or a closing balance. */
  const ROWS = [-45, -30, 100, -25, -70, 15, -45, -20].map((amount, at, all) => {
    const balance = all.slice(0, at + 1).reduce((sum, one) => sum + one, 1000);
    return `${13 + at}.03.2026;Крамниця ${at};${amount}.00;EUR;${balance}.00`;
  });
  const HEAD = "Дата;Опис;Сума;Валюта;Залишок";

  it.each([
    ["oldest first", ROWS, false],
    ["newest first", [...ROWS].reverse(), false],
    ["with a row left out", ROWS, true],
  ])(
    "IMP-08@main-flows FR 8: %s — the account made with the offered balance holds the file's last one",
    async (_name, lines, leftOut) => {
      engineOn = true;
      const space = await newSpace();
      const batch = await parsedBatch(space, [{ name: "vytiah.csv", bytes: text([HEAD, ...lines]) }], false);
      const file = batch.fileIds[0]!;
      // ENG-08@engine FR 4: «Створити рахунок» tells the engine «money», and the file is read again.
      const made1 = await decide(space, batch.batchId, [create(file, "own", { name: "Мій рахунок" })]);
      expect(made1.statusCode, made1.body).toBe(200);
      await work(space.householdId);
      const step = await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`);
      expect(step.statusCode, step.body).toBe(200);
      const offer = (step.json().accounts as { suggestedBalance: Record<string, string> | null }[])[0]!
        .suggestedBalance;
      expect(offer).toEqual({ amount: "880", currency: "EUR", source: "statement", date: "2026-03-20" });
      // The server's own figure is no part of the file's checks the API tells.
      const view = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
      expect(leakText(view.body)).not.toContain("closingOfRows");
      if (leftOut) {
        const out = await decide(space, batch.batchId, [
          { kind: "row", fileId: file, row: 3, action: "exclude" },
        ]);
        expect(out.statusCode, out.body).toBe(200);
        await work(space.householdId);
      }
      const read = await call(space, "GET", `/v1/import/batches/${batch.batchId}/files/${file}/reading`);
      const { parseId } = read.json().reading as { parseId: string };
      const res = await decide(space, batch.batchId, [
        create(file, "own", {
          name: "Мій рахунок",
          balances: [{ currency: "EUR", amount: offer!["amount"] }],
        }),
        flag(file),
        { kind: "rows-reviewed", fileId: file, parseId },
      ]);
      expect(res.statusCode, res.body).toBe(200);
      const applied = await apply(space, batch.batchId);
      expect(applied.statusCode, applied.body).toBe(200);
      const [made] = await accountsOfSpace(space.householdId);
      expect(await balancesOf(space, made!.id)).toEqual({ EUR: { amount: 880, set: true } });
      expect(await openingEntries(made!.id)).toBe(1);
    },
  );
});
