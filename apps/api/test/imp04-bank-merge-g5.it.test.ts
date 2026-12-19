import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  type AccountDirectory,
} from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createDuplicateCandidates,
  createImportCandidates,
  createImportedTransactions,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createImportBatchDirectory } from "../src/modules/import-sessions/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
  fingerprintRows,
  outcomeCounts,
  planImport,
  type SheetRow,
} from "../src/modules/duplicate-matching/index.ts";

/**
 * G5 «Злиття з банком і повторний імпорт» (IMP-04@main-flows FR 3, FR 5–7, IMP-18@main-flows FR 1, FR 2, FIN-03@main-flows FR 5),
 * through the real API on a real PostgreSQL: the merge plan of a statement with a table's transactions, the re-import
 * comparison by fingerprints, and the import's share of «Можливий дубль» that one decision closes in both places. Every
 * name and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let directory: AccountDirectory;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}
interface Principal {
  role?: string;
  scoped?: boolean;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  principal: Principal = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    for (let i = 0; i < 20; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

async function createAccount(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Синтетичний EUR ${randomUUID().slice(0, 6)}`,
    balance: { amount: "1000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

const EUR = (a: string) => Money.of(a, "EUR");

/** One row written by an import's apply step: a statement row, or a table row with its fingerprint. */
async function imported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  options: {
    sheetFingerprint?: string;
    batchId?: string;
    description?: string;
    mergeInto?: string;
    bankCategory?: string;
    /** The write may skip the row (its fingerprint is held already): then "" is returned. */
    mayBeSkipped?: boolean;
  } = {},
): Promise<string> {
  const batchId = options.batchId ?? randomUUID();
  const fileId = randomUUID();
  await createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
  }).write(
    space.householdId,
    {
      batchId,
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [accountId],
      fileIds: [fileId],
    },
    async (context) => {
      await context.create([
        {
          fileId,
          row: 1,
          accountId,
          amount: EUR(amount),
          date,
          description: options.description ?? "SYNTH CAFE *0001",
          counterparty: "SYNTH CAFE",
          balanceAfter: null,
          ...(options.sheetFingerprint ? { sheetFingerprint: options.sheetFingerprint } : {}),
          ...(options.mergeInto ? { mergeInto: options.mergeInto } : {}),
          ...(options.bankCategory ? { bankCategory: options.bankCategory } : {}),
        },
      ]);
      return { imported: 1 };
    },
  );
  await runWorker(space.householdId);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2`,
    [space.householdId, fileId],
  );
  if (options.mayBeSkipped && rows.length === 0) return "";
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

/** An import-sessions batch of the space (as sec638-dedup-isolation writes one), so `?batchId=` names a real batch. */
async function importBatch(space: Space): Promise<string> {
  const batchId = randomUUID();
  await db.owner.query(
    `INSERT INTO import_sessions.batches (household_id, id, state, created_by) VALUES ($1, $2, 'parsed', $3)`,
    [space.householdId, batchId, space.accountId],
  );
  return batchId;
}

const money = (amount: string) => ({ amount, currency: "EUR" });
const mergePlan = (space: Space, body: unknown, principal: Principal = {}) =>
  call(space, "POST", "/v1/import/bank-merge-plan", body, principal);
const comparison = (space: Space, body: unknown, principal: Principal = {}) =>
  call(space, "POST", "/v1/import/sheet-comparison", body, principal);
const transactionCount = async (space: Space) =>
  Number(
    (
      await db.owner.query<{ n: string }>(
        `SELECT count(*) AS n FROM transactions.transactions WHERE household_id = $1`,
        [space.householdId],
      )
    ).rows[0]!.n,
  );

function sheetRow(
  accountId: string,
  description: string,
  amount: string,
  date: string,
  category = "Їжа",
): SheetRow {
  return { accountId, date, amount: EUR(amount), description, category };
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  directory = createAccountDirectory(db.databases.for("accounts"));
  const base = fakeFlags();
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled: async () => true },
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: directory,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: createCategoryDirectory({
            db: db.databases.for("categories"),
            audit,
            newId: randomUUID,
          }),
          flags: { isEnabled: async () => true },
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        duplicateMatching: createDuplicateMatchingServices(
          { candidates: createDuplicateCandidates(db.databases.for("transactions")) },
          { importCandidates: createImportCandidates(db.databases.for("transactions")) },
          // FIN-03@main-flows FR 5: `?batchId=` must be a batch of the space — wired as main.ts does.
          createImportBatchDirectory(db.databases.for("import-sessions")),
        ),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => fx.rates(requests),
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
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

describe("G5 the merge plan of a statement with a table", () => {
  it("IMP-04@main-flows FR 6: a statement row exactly 3 days from a table's transaction pairs automatically; 4 days is doubtful", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const t3 = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fingerprintRows([sheetRow(a, "Онлайн", "-25.00", "2026-05-10")])[0]!,
    });
    const t4 = await imported(space, a, "-40.00", "2026-06-10", {
      sheetFingerprint: fingerprintRows([sheetRow(a, "Інше", "-40.00", "2026-06-10")])[0]!,
    });
    const before = await transactionCount(space);
    const res = await mergePlan(space, {
      accountId: a,
      kind: "statement",
      rows: [
        { row: 1, date: "2026-05-13", amount: money("-25.00") },
        { row: 2, date: "2026-06-14", amount: money("-40.00") },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      auto: [{ first: t3, second: "row:1" }],
      doubtful: [{ first: t4, second: "row:2", reason: "date", defaultKeep: "both" }],
      unpaired: [],
    });
    // The plan is read only, and asking again gives the same answer.
    expect(await transactionCount(space)).toBe(before);
    expect(
      (
        await mergePlan(space, {
          accountId: a,
          kind: "statement",
          rows: [
            { row: 1, date: "2026-05-13", amount: money("-25.00") },
            { row: 2, date: "2026-06-14", amount: money("-40.00") },
          ],
        })
      ).json(),
    ).toEqual(res.json());
  });

  it("IMP-04@main-flows FR 6: the same amount in another currency is not a candidate", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fingerprintRows([sheetRow(a, "Онлайн", "-25.00", "2026-05-10")])[0]!,
    });
    const res = await mergePlan(space, {
      accountId: a,
      kind: "statement",
      rows: [{ row: 1, date: "2026-05-10", amount: { amount: "-25.00", currency: "USD" } }],
    });
    expect(res.json()).toEqual({ auto: [], doubtful: [], unpaired: ["row:1"] });
  });

  it("IMP-04@main-flows FR 5: a table's rows pair with an already imported statement transaction, in the other order", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const bank = await imported(space, a, "-1284.60", "2025-11-02");
    const res = await mergePlan(space, {
      accountId: a,
      kind: "table",
      rows: [{ row: 1, date: "2025-11-02", amount: money("-1284.60") }],
    });
    expect(res.json().auto).toEqual([{ first: bank, second: "row:1" }]);
  });

  it("IMP-04@main-flows FR 6: a manual entry made before «Застосувати» is the table row's partner", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const manual = await call(space, "POST", "/v1/transactions", {
      accountId: a,
      amount: money("-146.00"),
      date: "2025-11-02",
      counterparty: "Таксі",
    });
    expect(manual.statusCode, manual.body).toBe(201);
    const res = await mergePlan(space, {
      accountId: a,
      kind: "table",
      rows: [{ row: 1, date: "2025-11-02", amount: money("-146.00") }],
    });
    expect(res.json().auto).toEqual([{ first: manual.json().id, second: "row:1" }]);
  });

  it("IMP-04@main-flows FR 7: permission — a viewer is refused (403), a scoped member and another space see nothing", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const a = await createAccount(mine);
    const b = await createAccount(theirs);
    await imported(theirs, b, "-25.00", "2026-05-10", {
      sheetFingerprint: fingerprintRows([sheetRow(b, "Онлайн", "-25.00", "2026-05-10")])[0]!,
    });
    const body = {
      accountId: b,
      kind: "statement",
      rows: [{ row: 1, date: "2026-05-10", amount: money("-25.00") }],
    };
    expect((await mergePlan(mine, body, { role: "viewer" })).statusCode).toBe(403);
    expect((await mergePlan(mine, body, { role: "editor", scoped: true })).statusCode).toBe(403);
    // Another space's account answers as an account without transactions: nothing of theirs is paired or named.
    expect((await mergePlan(mine, body)).json()).toEqual({ auto: [], doubtful: [], unpaired: ["row:1"] });
    expect((await mergePlan(mine, { ...body, accountId: a, extra: 1 })).statusCode).toBe(400);
  });
});

describe("G5 the re-import of a table", () => {
  it("IMP-18@main-flows AC2, IMP-04@main-flows FR 1, BUD-11@main-flows FR 2: the same table again is «без змін» for every row, and nothing is created", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const rows = [sheetRow(a, "Кава", "-65.00", "2025-11-03"), sheetRow(a, "Кава", "-65.00", "2025-11-03")];
    const prints = fingerprintRows(rows);
    const t1 = await imported(space, a, "-65.00", "2025-11-03", { sheetFingerprint: prints[0]! });
    const t2 = await imported(space, a, "-65.00", "2025-11-03", { sheetFingerprint: prints[1]! });
    const before = await transactionCount(space);
    const body = {
      accountId: a,
      rows: rows.map((r, i) => ({
        row: i + 1,
        date: r.date,
        amount: money("-65.00"),
        description: r.description,
        category: r.category,
      })),
    };
    const res = await comparison(space, body);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rows).toEqual([
      { row: 1, fingerprint: expect.any(String), kind: "unchanged", of: t1 },
      { row: 2, fingerprint: expect.any(String), kind: "unchanged", of: t2 },
    ]);
    expect(res.json().counts).toEqual({ all: 2, changed: 0, new: 0, missing: 0, unchanged: 2 });
    expect(await transactionCount(space)).toBe(before);
  });

  it("IMP-04@main-flows AC8: a row with one changed field is «Змінені»; the row gone from the table is «Зниклі» and stays", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const cafe = sheetRow(a, "Кафе Львівська", "-180.00", "2025-11-07");
    const netflix = sheetRow(a, "Netflix", "-8.99", "2025-11-04");
    const tCafe = await imported(space, a, "-180.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([cafe])[0]!,
    });
    const tNetflix = await imported(space, a, "-8.99", "2025-11-04", {
      sheetFingerprint: fingerprintRows([netflix])[0]!,
    });
    const res = await comparison(space, {
      accountId: a,
      rows: [
        {
          row: 1,
          date: cafe.date,
          amount: money("-185.00"),
          description: cafe.description,
          category: cafe.category,
        },
      ],
    });
    expect(res.json().rows).toEqual([
      {
        row: 1,
        fingerprint: expect.any(String),
        kind: "changed",
        of: tCafe,
        field: "amount",
        take: "sheet",
        yourChange: false,
      },
    ]);
    expect(res.json().missing).toEqual([{ transactionId: tNetflix, decision: "keep" }]);
    expect(res.json().counts).toEqual({ all: 2, changed: 1, new: 0, missing: 1, unchanged: 0 });
  });

  it("IMP-04@main-flows FR 3: permission — a viewer is refused (403), a scoped member 403, another space's rows are never matched", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const a = await createAccount(mine);
    const b = await createAccount(theirs);
    const row = sheetRow(b, "Кава", "-65.00", "2025-11-03");
    await imported(theirs, b, "-65.00", "2025-11-03", { sheetFingerprint: fingerprintRows([row])[0]! });
    const body = {
      accountId: b,
      rows: [{ row: 1, date: row.date, amount: money("-65.00"), description: "Кава", category: "Їжа" }],
    };
    expect((await comparison(mine, body, { role: "viewer" })).statusCode).toBe(403);
    expect((await comparison(mine, body, { role: "editor", scoped: true })).statusCode).toBe(403);
    expect((await comparison(mine, body)).json().rows).toEqual([
      { row: 1, fingerprint: expect.any(String), kind: "new" },
    ]);
    expect((await comparison(mine, { accountId: a, rows: [] })).json().counts.all).toBe(0);
  });
});

describe("G5 one doubtful pair in two places", () => {
  it("FIN-03@main-flows FR 5: the pair of an import batch is listed for the batch, and «Не дубль» in «До розбору» closes it there too", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const batchId = await importBatch(space);
    const manual = await call(space, "POST", "/v1/transactions", {
      accountId: a,
      amount: money("-9.99"),
      date: "2025-10-04",
      counterparty: "Spotify",
    });
    const bank = await imported(space, a, "-9.99", "2025-10-05", { batchId });
    const listed = async (query = "") =>
      (await call(space, "GET", `/v1/duplicate-proposals${query}`)).json() as { count: number };
    expect((await listed()).count).toBe(1);
    expect((await listed(`?batchId=${batchId}`)).count).toBe(1);
    // FIN-03@main-flows FR 5: a batch that does not exist is «not found».
    expect((await call(space, "GET", `/v1/duplicate-proposals?batchId=${randomUUID()}`)).statusCode).toBe(
      404,
    );
    const closed = await call(space, "POST", `/v1/transactions/${manual.json().id}/not-duplicate`, {
      counterpartId: bank,
    });
    expect(closed.statusCode, closed.body).toBe(200);
    expect((await listed(`?batchId=${batchId}`)).count).toBe(0);
    expect((await listed()).count).toBe(0);
  });

  it("FIN-03@main-flows FR 5: the batch filter sees only the caller's space, and a scoped member 404", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const b = await createAccount(theirs);
    const batchId = await importBatch(theirs);
    await call(theirs, "POST", "/v1/transactions", {
      accountId: b,
      amount: money("-9.99"),
      date: "2025-10-04",
      counterparty: "Spotify",
    });
    await imported(theirs, b, "-9.99", "2025-10-05", { batchId });
    // FIN-03@main-flows FR 5: another space's batch is «not found», as one that does not exist.
    expect((await call(mine, "GET", `/v1/duplicate-proposals?batchId=${batchId}`)).statusCode).toBe(404);
    expect(
      (
        await call(theirs, "GET", `/v1/duplicate-proposals?batchId=${batchId}`, undefined, {
          role: "editor",
          scoped: true,
        })
      ).statusCode,
    ).toBe(404);
  });
});

interface Row {
  hidden: boolean;
  merged_into: string | null;
  sheet_fingerprint: string | null;
  version: number;
  description: string | null;
  date: string;
}
const rowOf = async (id: string): Promise<Row> =>
  (
    await db.owner.query<Row>(
      `SELECT hidden, merged_into, sheet_fingerprint, version, description, occurred_on::text AS date
         FROM transactions.transactions WHERE id = $1`,
      [id],
    )
  ).rows[0]!;
/** What the books count: every shown posted row once, so a merged pair is not doubled. */
const shownSum = async (space: Space): Promise<string> =>
  (
    await db.owner.query<{ s: string }>(
      `SELECT coalesce(sum(amount), 0)::numeric(20,2)::text AS s FROM transactions.transactions
        WHERE household_id = $1 AND NOT hidden AND merged_into IS NULL`,
      [space.householdId],
    )
  ).rows[0]!.s;
const fp = (accountId: string, description: string, amount: string, date: string) =>
  fingerprintRows([sheetRow(accountId, description, amount, date)])[0]!;
const unmerge = (space: Space, id: string, principal: Principal = {}) =>
  call(space, "DELETE", `/v1/transactions/${id}/merge`, undefined, principal);

describe("G5 part 2 the merge written in apply", () => {
  it("IMP-04@main-flows AC14, BUD-11@main-flows FR 3: a statement row 2 days from a table's transaction is merged on apply: the table side hidden, the fingerprint on the bank's row, the balance not doubled", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key = fp(a, "Онлайн", "-25.00", "2026-05-10");
    const table = await imported(space, a, "-25.00", "2026-05-10", { sheetFingerprint: key });
    const bank = await imported(space, a, "-25.00", "2026-05-12", { mergeInto: table });
    const kept = await rowOf(bank);
    const twin = await rowOf(table);
    expect(kept.hidden).toBe(false);
    expect(kept.sheet_fingerprint).toBe(key);
    expect(twin.hidden).toBe(true);
    expect(twin.merged_into).toBe(bank);
    expect(await shownSum(space)).toBe("-25.00");
  });

  it("IMP-04@main-flows AC1: the merged transaction has the bank's date and description", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const table = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fp(a, "Онлайн", "-25.00", "2026-05-10"),
      description: "Онлайн",
    });
    const bank = await imported(space, a, "-25.00", "2026-05-12", {
      mergeInto: table,
      description: "SYNTH BANK *7",
    });
    expect(await rowOf(bank)).toMatchObject({ date: "2026-05-12", description: "SYNTH BANK *7" });
  });

  it("IMP-04@main-flows AC11: a table row applied onto an existing bank transaction hides itself and gives the bank's row its fingerprint", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const bank = await imported(space, a, "-25.00", "2026-05-12");
    const key = fp(a, "Онлайн", "-25.00", "2026-05-10");
    const table = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: key,
      mergeInto: bank,
    });
    expect((await rowOf(bank)).sheet_fingerprint).toBe(key);
    expect(await rowOf(table)).toMatchObject({ hidden: true, merged_into: bank });
    expect(await shownSum(space)).toBe("-25.00");
  });

  it("IMP-18@main-flows AC3: a table row applied onto a manual entry of the same day keeps its fingerprint and takes the manual one as its merged twin", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const manual = await call(space, "POST", "/v1/transactions", {
      accountId: a,
      amount: money("-25.00"),
      date: "2026-05-10",
      counterparty: "Онлайн",
    });
    expect(manual.statusCode, manual.body).toBe(201);
    const typed = manual.json().id as string;
    const key = fp(a, "Онлайн", "-25.00", "2026-05-10");
    const table = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: key,
      mergeInto: typed,
    });
    expect(await rowOf(table)).toMatchObject({ hidden: false, merged_into: null, sheet_fingerprint: key });
    expect(await rowOf(typed)).toMatchObject({ hidden: true, merged_into: table });
    expect(await shownSum(space)).toBe("-25.00");
  });

  it("FIN-03@main-flows FR 4: «Роз'єднати» gives the table's twin back and takes the fingerprint off the bank's row", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key = fp(a, "Онлайн", "-25.00", "2026-05-10");
    const table = await imported(space, a, "-25.00", "2026-05-10", { sheetFingerprint: key });
    const bank = await imported(space, a, "-25.00", "2026-05-12", { mergeInto: table });
    const res = await unmerge(space, bank);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect(await rowOf(bank)).toMatchObject({ sheet_fingerprint: null, hidden: false });
    expect(await rowOf(table)).toMatchObject({ hidden: false, merged_into: null, sheet_fingerprint: key });
    expect(await shownSum(space)).toBe("-50.00");
  });

  it("FIN-03@main-flows FR 4: permission — a viewer and a scoped member cannot «Роз'єднати», nothing changes", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const table = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fp(a, "Онлайн", "-25.00", "2026-05-10"),
    });
    const bank = await imported(space, a, "-25.00", "2026-05-12", { mergeInto: table });
    expect((await unmerge(space, bank, { role: "viewer" })).statusCode).toBe(403);
    expect((await unmerge(space, bank, { role: "editor", scoped: true })).statusCode).toBe(403);
    expect((await rowOf(table)).hidden).toBe(true);
  });
});

const decide = (space: Space, decisions: unknown[], principal: Principal = {}) =>
  call(space, "POST", "/v1/import/sheet-decisions", { decisions }, principal);
const hiddenOf = async (id: string) => (await rowOf(id)).hidden;

describe("G5 part 2 «Зниклі» only within the window", () => {
  it("IMP-04@main-flows AC4: a known row 10 days outside the new file's dates is missing, one 11 days outside is not counted", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const inside = await imported(space, a, "-5.00", "2025-11-20", {
      sheetFingerprint: fp(a, "Кава", "-5.00", "2025-11-20"),
    });
    await imported(space, a, "-6.00", "2025-11-19", {
      sheetFingerprint: fp(a, "Чай", "-6.00", "2025-11-19"),
    });
    const res = await comparison(space, {
      accountId: a,
      rows: [rowBody(sheetRow(a, "Нова", "-1.00", "2025-11-30"))],
    });
    expect(res.json().missing).toEqual([{ transactionId: inside, decision: "keep" }]);
    expect(res.json().counts).toMatchObject({ missing: 1, new: 1, all: 2 });
  });
});

describe("G5 part 2 «Прибрати» and «Взяти» on the re-import of a table", () => {
  it("IMP-04@main-flows AC9: a row missing from the table stays without a decision; «Прибрати» hides it as an imported one, its journal entry stays", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key = fp(a, "Netflix", "-8.99", "2025-11-04");
    const netflix = await imported(space, a, "-8.99", "2025-11-04", { sheetFingerprint: key });
    const plan = await comparison(space, {
      accountId: a,
      rows: [rowBody(sheetRow(a, "Кава", "-3.00", "2025-11-09"))],
    });
    expect(plan.json().missing).toEqual([{ transactionId: netflix, decision: "keep" }]);
    expect(await hiddenOf(netflix)).toBe(false);
    const res = await decide(space, [{ kind: "remove", transactionId: netflix }]);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ applied: 1 });
    expect(await hiddenOf(netflix)).toBe(true);
    // Asking again changes nothing and is no error.
    expect((await decide(space, [{ kind: "remove", transactionId: netflix }])).statusCode).toBe(200);
  });

  it("IMP-04@main-flows AC7: «З банку» leaves the amount and the row takes the new fingerprint, so the next re-import shows no change", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const old = sheetRow(a, "APTEKA", "-312.90", "2025-11-25");
    const next = sheetRow(a, "APTEKA", "-321.90", "2025-11-25");
    const t = await imported(space, a, "-312.90", "2025-11-25", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const before = await comparison(space, { accountId: a, rows: [rowBody(next)] });
    expect(before.json().rows[0]).toMatchObject({ kind: "changed", of: t, field: "amount" });
    // IMP-04@main-flows FR 4: the plan hands the screen the new fingerprint it sends back with «Взяти».
    const planned = before.json().rows[0].fingerprint as string;
    expect(planned).toBe(fingerprintRows([next])[0]);
    const res = await decide(space, [{ kind: "take", transactionId: t, fingerprint: planned, take: "bank" }]);
    expect(res.statusCode, res.body).toBe(200);
    const kept = await db.owner.query<{ amount: string }>(
      `SELECT trim_scale(amount)::text AS amount FROM transactions.transactions WHERE id = $1`,
      [t],
    );
    expect(kept.rows[0]!.amount).toBe("-312.9");
    expect((await rowOf(t)).sheet_fingerprint).toBe(fingerprintRows([next])[0]);
    const after = await comparison(space, { accountId: a, rows: [rowBody(next)] });
    expect(after.json().rows).toEqual([
      { row: 1, fingerprint: expect.any(String), kind: "unchanged", of: t },
    ]);
  });

  it("IMP-04@main-flows FR 4: «З таблиці» writes the table's amount as an edit would — the balance follows — and the fingerprint is the new one", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const old = sheetRow(a, "Кафе", "-180.00", "2025-11-07");
    const next = sheetRow(a, "Кафе", "-185.00", "2025-11-07");
    const t = await imported(space, a, "-180.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const res = await decide(space, [
      {
        kind: "take",
        transactionId: t,
        fingerprint: fingerprintRows([next])[0]!,
        take: "sheet",
        amount: money("-185.00"),
      },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect(await shownSum(space)).toBe("-185.00");
    expect((await rowOf(t)).sheet_fingerprint).toBe(fingerprintRows([next])[0]);
  });

  it("IMP-04@main-flows FR 4: all or nothing — one refused decision (a manual transaction) writes none of the others", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const t = await imported(space, a, "-8.99", "2025-11-04", {
      sheetFingerprint: fp(a, "Netflix", "-8.99", "2025-11-04"),
    });
    const manual = await call(space, "POST", "/v1/transactions", {
      accountId: a,
      amount: money("-5.00"),
      date: "2025-11-05",
      counterparty: "Кава",
    });
    const res = await decide(space, [
      { kind: "remove", transactionId: t },
      { kind: "remove", transactionId: manual.json().id },
    ]);
    expect(res.statusCode).toBe(400);
    expect(await hiddenOf(t)).toBe(false);
  });

  it("IMP-04@main-flows FR 4: a fingerprint another transaction already stands for is refused, nothing is written", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const keyA = fp(a, "Кафе", "-1.00", "2025-11-07");
    const keyB = fp(a, "Кафе", "-2.00", "2025-11-07");
    const t1 = await imported(space, a, "-1.00", "2025-11-07", { sheetFingerprint: keyA });
    await imported(space, a, "-2.00", "2025-11-07", { sheetFingerprint: keyB });
    const res = await decide(space, [{ kind: "take", transactionId: t1, fingerprint: keyB, take: "as-is" }]);
    expect(res.statusCode).toBe(400);
    expect((await rowOf(t1)).sheet_fingerprint).toBe(keyA);
  });

  it("IMP-04@main-flows FR 4: permission — a viewer is refused (403), a scoped member too, another space's row is not found; nothing changes", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const a = await createAccount(mine);
    const b = await createAccount(theirs);
    const t = await imported(mine, a, "-8.99", "2025-11-04", {
      sheetFingerprint: fp(a, "N", "-8.99", "2025-11-04"),
    });
    const other = await imported(theirs, b, "-8.99", "2025-11-04", {
      sheetFingerprint: fp(b, "N", "-8.99", "2025-11-04"),
    });
    const body = [{ kind: "remove", transactionId: t }];
    expect((await decide(mine, body, { role: "viewer" })).statusCode).toBe(403);
    expect((await decide(mine, body, { role: "editor", scoped: true })).statusCode).toBeGreaterThanOrEqual(
      403,
    );
    expect(await hiddenOf(t)).toBe(false);
    expect((await decide(mine, [{ kind: "remove", transactionId: other }])).statusCode).toBe(404);
    expect(await hiddenOf(other)).toBe(false);
  });

  it("IMP-04@main-flows FR 4: two applies of the same decisions at once end in one consistent state (no double write of the amount)", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const old = sheetRow(a, "Кафе", "-180.00", "2025-11-07");
    const next = sheetRow(a, "Кафе", "-185.00", "2025-11-07");
    const t = await imported(space, a, "-180.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const body = [
      {
        kind: "take",
        transactionId: t,
        fingerprint: fingerprintRows([next])[0]!,
        take: "sheet",
        amount: money("-185.00"),
      },
    ];
    const [one, two] = await Promise.all([decide(space, body), decide(space, body)]);
    expect([one.statusCode, two.statusCode]).toEqual([200, 200]);
    await runWorker(space.householdId);
    expect(await shownSum(space)).toBe("-185.00");
    expect(await transactionCount(space)).toBe(1);
  });

  it("IMP-04@main-flows FR 4: «Прибрати» racing a «Взяти» of the same row ends consistent: hidden once, one fingerprint", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const old = sheetRow(a, "Кафе", "-180.00", "2025-11-07");
    const next = sheetRow(a, "Кафе", "-185.00", "2025-11-07");
    const t = await imported(space, a, "-180.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const [one, two] = await Promise.all([
      decide(space, [{ kind: "remove", transactionId: t }]),
      decide(space, [
        { kind: "take", transactionId: t, fingerprint: fingerprintRows([next])[0]!, take: "as-is" },
      ]),
    ]);
    expect([one.statusCode, two.statusCode]).toEqual([200, 200]);
    const row = await rowOf(t);
    expect(row.hidden).toBe(true);
    expect(row.sheet_fingerprint).toBe(fingerprintRows([next])[0]);
  });
});

function rowBody(r: SheetRow) {
  return {
    row: 1,
    date: r.date,
    amount: { amount: r.amount.toDecimalString(), currency: r.amount.currency },
    description: r.description,
    category: r.category,
  };
}

describe("G5 part 2 «Взяти» on a merged pair", () => {
  it("IMP-04@main-flows FR 4, FIN-03@main-flows FR 4: «Взяти» on a merged bank row moves the twin to the new fingerprint, so «Роз'єднати» takes it off the bank's row", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key = fp(a, "Онлайн", "-25.00", "2026-05-10");
    const next = fp(a, "Онлайн2", "-25.00", "2026-05-10");
    const table = await imported(space, a, "-25.00", "2026-05-10", { sheetFingerprint: key });
    const bank = await imported(space, a, "-25.00", "2026-05-12", { mergeInto: table });
    const res = await decide(space, [
      { kind: "take", transactionId: bank, fingerprint: next, take: "as-is" },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    const un = await unmerge(space, bank);
    expect(un.statusCode, un.body).toBe(200);
    await runWorker(space.householdId);
    expect((await rowOf(bank)).sheet_fingerprint).toBeNull();
    expect((await rowOf(table)).sheet_fingerprint).toBe(next);
  });
});

describe("SEC #1700 «Взяти» on a statement transaction a table's twin is merged into", () => {
  it("FIN-03@main-flows FR 4, IMP-04@main-flows FR 4: after «З банку» with the table's new fingerprint the twin follows, and «Роз'єднати» still gives the table's values back", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const old = sheetRow(a, "Онлайн", "-25.00", "2026-05-10");
    const next = sheetRow(a, "Онлайн оплата", "-25.00", "2026-05-10");
    const table = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const bank = await imported(space, a, "-25.00", "2026-05-12", { mergeInto: table });
    const res = await decide(space, [
      { kind: "take", transactionId: bank, fingerprint: fingerprintRows([next])[0]!, take: "bank" },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    // The statement transaction keeps a statement source: its twin stands for the same table row.
    expect((await rowOf(table)).sheet_fingerprint).toBe(fingerprintRows([next])[0]);
    const un = await unmerge(space, bank);
    expect(un.statusCode, un.body).toBe(200);
    await runWorker(space.householdId);
    expect((await rowOf(bank)).sheet_fingerprint).toBeNull();
    expect(await shownSum(space)).toBe("-50.00");
  });
});

describe("SEC #1700 one row named twice in one «Застосувати»", () => {
  it("IMP-04@main-flows FR 4: two decisions of one transaction are refused (400), nothing is written", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const keyA = fp(a, "Кафе", "-1.00", "2025-11-07");
    const t = await imported(space, a, "-1.00", "2025-11-07", { sheetFingerprint: keyA });
    const keyB = fp(a, "Кафе", "-1.50", "2025-11-07");
    const res = await decide(space, [
      { kind: "take", transactionId: t, fingerprint: keyB, take: "as-is" },
      { kind: "remove", transactionId: t.toUpperCase() },
    ]);
    expect(res.statusCode).toBe(400);
    expect(await rowOf(t)).toMatchObject({ hidden: false, sheet_fingerprint: keyA });
  });
});

const accountBalance = async (space: Space, accountId: string): Promise<string> => {
  const res = await call(space, "GET", `/v1/accounts/${accountId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().currencies[0].balance.amount as string;
};

describe("G5 part 3 (#1705) the bank's date in the duplicate key, one fingerprint under two applies", () => {
  it("IMP-04@poc AC2: a merged transaction whose date the person changed is still the duplicate of its bank row — the key and the window use the bank's date", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const t = await imported(space, a, "-42.00", "2026-05-04", { description: "SHOP ONLINE" });
    // The person moves it far out of the statement's window and the dates no longer agree.
    const edit = await call(space, "PATCH", `/v1/transactions/${t}`, { date: "2026-05-30" });
    expect(edit.statusCode, edit.body).toBe(200);
    const stored = await db.owner.query<{ bank_date: string; occurred_on: string }>(
      `SELECT bank_date::text, occurred_on::text FROM transactions.transactions WHERE id = $1`,
      [t],
    );
    expect(stored.rows[0]).toEqual({ bank_date: "2026-05-04", occurred_on: "2026-05-30" });
    const candidates = createImportCandidates(db.databases.for("transactions"));
    const out = await planImport({ candidates }, space.householdId, {
      batchId: randomUUID(),
      accountId: a,
      rows: [
        {
          row: 1,
          date: "2026-05-04",
          amount: EUR("-42.00"),
          description: "SHOP ONLINE",
          balance: null,
          status: "posted",
        },
      ],
      sameFileAppliedIn: null,
    });
    expect(outcomeCounts(out).duplicate).toBe(1);
    expect(outcomeCounts(out).import).toBe(0);
  });

  it("IMP-04@poc AC2: a row written before the bank date existed (no value) is read at its own date", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const t = await imported(space, a, "-7.00", "2026-05-04", { description: "OLD ROW" });
    await db.owner.query(`UPDATE transactions.transactions SET bank_date = NULL WHERE id = $1`, [t]);
    const candidates = createImportCandidates(db.databases.for("transactions"));
    const page = await candidates.page(space.householdId, {
      accountId: a,
      from: "2026-05-01",
      to: "2026-05-10",
      limit: 10,
    });
    expect(page.map((c) => c.date)).toEqual(["2026-05-04"]);
  });

  it("IMP-04@main-flows FR 4: two applies at once that take the same fingerprint for two rows — one wins, the other is refused, the account balance moves by the winner only", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key1 = fp(a, "Кафе", "-1.00", "2025-11-07");
    const key2 = fp(a, "Кафе", "-2.00", "2025-11-07");
    const target = fp(a, "Кафе", "-9.00", "2025-11-07");
    const t1 = await imported(space, a, "-1.00", "2025-11-07", { sheetFingerprint: key1 });
    const t2 = await imported(space, a, "-2.00", "2025-11-07", { sheetFingerprint: key2 });
    await runWorker(space.householdId);
    const before = await accountBalance(space, a);
    const take = (id: string, amount: string) => [
      { kind: "take", transactionId: id, fingerprint: target, take: "sheet", amount: money(amount) },
    ];
    const [one, two] = await Promise.all([
      decide(space, take(t1, "-11.00")),
      decide(space, take(t2, "-22.00")),
    ]);
    expect([one.statusCode, two.statusCode].sort()).toEqual([200, 400]);
    await runWorker(space.householdId);
    const held = await db.owner.query<{ id: string; amount: string }>(
      `SELECT id, trim_scale(amount)::text AS amount FROM transactions.transactions
        WHERE household_id = $1 AND sheet_fingerprint = $2`,
      [space.householdId, target],
    );
    expect(held.rows).toHaveLength(1);
    const winner = held.rows[0]!;
    expect(winner.id).toBe(one.statusCode === 200 ? t1 : t2);
    // The loser is untouched; the balance moved by the winner's change only.
    const loser = winner.id === t1 ? t2 : t1;
    expect((await rowOf(loser)).sheet_fingerprint).toBe(winner.id === t1 ? key2 : key1);
    // Exact decimals, never `Number`: the balance is compared as the database adds it.
    const delta = winner.id === t1 ? "-10.00" : "-20.00";
    const expected = await db.owner.query<{ sum: string }>(
      `SELECT ($1::numeric + $2::numeric)::text AS sum`,
      [before, delta],
    );
    expect(
      Money.of(await accountBalance(space, a), "EUR").equals(Money.of(expected.rows[0]!.sum, "EUR")),
    ).toBe(true);
    expect(await shownSum(space)).toBe(winner.id === t1 ? "-13.00" : "-23.00");
  });
});

const LOCK_KEY = `SELECT hashtextextended('transactions.fingerprints:' || $1, 0) AS k`;
/** Settles within `ms`, or "pending". */
const within = <T>(p: Promise<T>, ms: number): Promise<T | "pending"> =>
  Promise.race([p, new Promise<"pending">((r) => setTimeout(() => r("pending"), ms))]);

describe("SEC #1794 the space's lock of fingerprints", () => {
  it("IMP-04@main-flows FR 4: the lock is per space — an apply waits on its own space's lock and never on another space's", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const accA = await createAccount(a);
    const accB = await createAccount(b);
    const tA = await imported(a, accA, "-1.00", "2025-11-07", {
      sheetFingerprint: fp(accA, "Кафе", "-1.00", "2025-11-07"),
    });
    const tB = await imported(b, accB, "-1.00", "2025-11-07", {
      sheetFingerprint: fp(accB, "Кафе", "-1.00", "2025-11-07"),
    });
    const take = (id: string, key: string) => [
      { kind: "take", transactionId: id, fingerprint: key, take: "as-is" },
    ];
    // Space A's lock held by another transaction (the owner's session), as a running apply would hold it.
    await db.owner.query("BEGIN");
    let applyA: ReturnType<typeof decide> | undefined;
    try {
      const { rows } = await db.owner.query<{ k: string }>(LOCK_KEY, [a.householdId]);
      await db.owner.query("SELECT pg_advisory_xact_lock($1::bigint)", [rows[0]!.k]);
      applyA = decide(a, take(tA, fp(accA, "Кафе", "-3.00", "2025-11-07")));
      const resB = await within(decide(b, take(tB, fp(accB, "Кафе", "-3.00", "2025-11-07"))), 5_000);
      expect(resB === "pending" ? "pending" : resB.statusCode).toBe(200);
      expect(await within(applyA, 500)).toBe("pending");
    } finally {
      await db.owner.query("COMMIT");
    }
    expect((await applyA!).statusCode).toBe(200);
  });

  it("IMP-04@main-flows FR 4: a refused apply releases the space's lock with its transaction", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key1 = fp(a, "Кафе", "-1.00", "2025-11-07");
    const key2 = fp(a, "Кафе", "-2.00", "2025-11-07");
    const t1 = await imported(space, a, "-1.00", "2025-11-07", { sheetFingerprint: key1 });
    await imported(space, a, "-2.00", "2025-11-07", { sheetFingerprint: key2 });
    // key2 is another row's: refused, all rolled back.
    const refused = await decide(space, [
      { kind: "take", transactionId: t1, fingerprint: key2, take: "as-is" },
    ]);
    expect(refused.statusCode).toBe(400);
    const { rows } = await db.owner.query<{ k: string }>(LOCK_KEY, [space.householdId]);
    await db.owner.query("BEGIN");
    try {
      const got = await db.owner.query<{ ok: boolean }>(
        "SELECT pg_try_advisory_xact_lock($1::bigint) AS ok",
        [rows[0]!.k],
      );
      expect(got.rows[0]!.ok).toBe(true);
    } finally {
      await db.owner.query("COMMIT");
    }
  });

  it("IMP-04@main-flows FR 4: another space's row with the same fingerprint never refuses a «Взяти» here", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const accA = await createAccount(a);
    const accB = await createAccount(b);
    const shared = fp(accA, "Кафе", "-9.00", "2025-11-07");
    await imported(b, accB, "-9.00", "2025-11-07", { sheetFingerprint: shared });
    const tA = await imported(a, accA, "-1.00", "2025-11-07", {
      sheetFingerprint: fp(accA, "Кафе", "-1.00", "2025-11-07"),
    });
    const res = await decide(a, [{ kind: "take", transactionId: tA, fingerprint: shared, take: "as-is" }]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await rowOf(tA)).sheet_fingerprint).toBe(shared);
  });

  it("IMP-04@poc AC2: «З таблиці» with a date changes the date shown, never the bank's date", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const t = await imported(space, a, "-4.00", "2025-11-07", {
      sheetFingerprint: fp(a, "Кафе", "-4.00", "2025-11-07"),
    });
    const res = await decide(space, [
      {
        kind: "take",
        transactionId: t,
        fingerprint: fp(a, "Кафе", "-4.00", "2025-11-09"),
        take: "sheet",
        date: "2025-11-09",
      },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ bank_date: string; occurred_on: string }>(
      `SELECT bank_date::text, occurred_on::text FROM transactions.transactions WHERE id = $1`,
      [t],
    );
    expect(rows[0]).toEqual({ bank_date: "2025-11-07", occurred_on: "2025-11-09" });
  });

  it("IMP-04@main-flows FR 4: two imports of the same sheet at once — the fingerprint is written once, the balance moves once", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key = fp(a, "Кафе", "-5.00", "2025-11-07");
    const before = await accountBalance(space, a);
    const [one, two] = await Promise.all([
      imported(space, a, "-5.00", "2025-11-07", { sheetFingerprint: key, mayBeSkipped: true }),
      imported(space, a, "-5.00", "2025-11-07", { sheetFingerprint: key, mayBeSkipped: true }),
    ]);
    expect([one, two].filter((id) => id !== "")).toHaveLength(1);
    const held = await db.owner.query(
      `SELECT 1 FROM transactions.transactions WHERE household_id = $1 AND sheet_fingerprint = $2`,
      [space.householdId, key],
    );
    expect(held.rows).toHaveLength(1);
    const expected = await db.owner.query<{ sum: string }>(`SELECT ($1::numeric - 5)::text AS sum`, [before]);
    expect(
      Money.of(await accountBalance(space, a), "EUR").equals(Money.of(expected.rows[0]!.sum, "EUR")),
    ).toBe(true);
  });
});

describe("SEC #1808 the import's write under the space's lock of fingerprints", () => {
  const importWriter = () =>
    createImportedTransactions(db.databases.for("transactions"), {
      accounts: directory,
      ledger,
      audit,
      newId: randomUUID,
      now: () => NOW,
    });
  const tableRow = (fileId: string, accountId: string, amount: string, sheetFingerprint: string) => ({
    fileId,
    row: 1,
    accountId,
    amount: EUR(amount),
    date: "2025-11-07",
    description: "SYNTH CAFE *0001",
    counterparty: "SYNTH CAFE",
    balanceAfter: null,
    sheetFingerprint,
  });
  const holders = async (space: Space, key: string) =>
    (
      await db.owner.query(
        `SELECT 1 FROM transactions.transactions
          WHERE household_id = $1 AND sheet_fingerprint = $2 AND rolled_back_at IS NULL`,
        [space.householdId, key],
      )
    ).rows.length;

  it("IMP-04@main-flows FR 4: an import waits for an apply of the comparison that holds the space's lock and never writes the fingerprint that apply gave a row meanwhile", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key = fp(a, "Кафе", "-6.00", "2025-11-07");
    const t0 = await imported(space, a, "-6.00", "2025-11-06", {
      sheetFingerprint: fp(a, "Кафе", "-6.00", "2025-11-06"),
    });
    const { rows } = await db.owner.query<{ k: string }>(LOCK_KEY, [space.householdId]);
    let write: Promise<string> | undefined;
    await db.owner.query("BEGIN");
    try {
      // As a running «Взяти» does: the space's lock, then the fingerprint given to t0, not committed yet.
      await db.owner.query("SELECT pg_advisory_xact_lock($1::bigint)", [rows[0]!.k]);
      await db.owner.query(`UPDATE transactions.transactions SET sheet_fingerprint = $2 WHERE id = $1`, [
        t0,
        key,
      ]);
      write = imported(space, a, "-6.00", "2025-11-07", { sheetFingerprint: key, mayBeSkipped: true });
      expect(await within(write, 1_500)).toBe("pending");
    } finally {
      await db.owner.query("COMMIT");
    }
    expect(await write!).toBe("");
    expect(await holders(space, key)).toBe(1);
  });

  it("IMP-04@main-flows FR 4: an import that locked a row for a link before its table rows holds the space's lock of fingerprints from before that row lock — an apply of the comparison never deadlocks with it", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    // A table-only row: a statement row may be merged onto it (its lock), and a «Взяти» locks it after the space's lock.
    const x = await imported(space, a, "-7.00", "2025-11-07", {
      sheetFingerprint: fp(a, "Кафе", "-7.00", "2025-11-07"),
    });
    const { rows } = await db.owner.query<{ k: string }>(LOCK_KEY, [space.householdId]);
    const file1 = randomUUID();
    const file2 = randomUUID();
    let open!: () => void;
    const opened = new Promise<void>((r) => (open = r));
    let first!: () => void;
    const afterFirst = new Promise<void>((r) => (first = r));
    // One file after another, as the apply writes them: a statement file with a link, then a table file.
    const write = importWriter()
      .write(
        space.householdId,
        {
          batchId: randomUUID(),
          attemptId: randomUUID(),
          actorId: space.accountId,
          accountIds: [a],
          fileIds: [file1, file2],
        },
        async (context) => {
          await context.create([
            {
              fileId: file1,
              row: 1,
              accountId: a,
              amount: EUR("-7.00"),
              date: "2025-11-07",
              description: "SYNTH BANK *0007",
              counterparty: "SYNTH BANK",
              balanceAfter: null,
              mergeInto: x,
              ifUnlinked: "skip",
            },
          ]);
          first();
          await opened;
          await context.create([tableRow(file2, a, "-8.00", fp(a, "Кафе", "-8.00", "2025-11-07"))]);
          return { imported: 2 };
        },
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    await afterFirst;
    let applyError: unknown = null;
    await db.owner.query("BEGIN");
    try {
      // The apply of the comparison: the space's lock first …
      const lock = db.owner.query("SELECT pg_advisory_xact_lock($1::bigint)", [rows[0]!.k]);
      await within(lock, 500);
      open();
      await lock;
      // … then the row's.
      await db.owner.query(`SELECT 1 FROM transactions.transactions WHERE id = $1 FOR UPDATE`, [x]);
    } catch (e) {
      applyError = e;
    } finally {
      await db.owner.query("COMMIT").catch(() => undefined);
    }
    open();
    const writeError = await write;
    expect({ applyError, writeError }).toEqual({ applyError: null, writeError: null });
  });

  it("IMP-04@main-flows FR 4: a table row skipped because another row holds its fingerprint is handed back with that row — never reported as written", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const key = fp(a, "Кафе", "-11.00", "2025-11-07");
    const holder = await imported(space, a, "-11.00", "2025-11-07", { sheetFingerprint: key });
    const fileId = randomUUID();
    let created: unknown;
    await importWriter().write(
      space.householdId,
      {
        batchId: randomUUID(),
        attemptId: randomUUID(),
        actorId: space.accountId,
        accountIds: [a],
        fileIds: [fileId],
      },
      async (context) => {
        created = await context.create([tableRow(fileId, a, "-11.00", key)]);
        return { imported: 0 };
      },
    );
    expect(created).toMatchObject({ held: [{ fileId, row: 1, of: holder }] });
    expect(await holders(space, key)).toBe(1);
  });
});

describe("G5 «Взяти» of the table's category and split (#1702)", () => {
  const categoryIds = async (space: Space, count: number): Promise<string[]> => {
    const res = await call(space, "GET", "/v1/categories");
    expect(res.statusCode, res.body).toBe(200);
    const all = (
      res.json().groups as { kind: string; categories: { id: string; kind?: string }[] }[]
    ).flatMap((g) => (g.kind === "expense" ? g.categories : []));
    expect(all.length).toBeGreaterThanOrEqual(count);
    return all.slice(0, count).map((c) => c.id);
  };
  const splitOf = async (space: Space, id: string) =>
    (await call(space, "GET", `/v1/transactions/${id}`)).json().split as {
      mode: string;
      parts: { categoryId: string; amount: { amount: string } }[];
    } | null;
  const categoryOfRow = async (id: string) =>
    (
      await db.owner.query<{ category_id: string | null; source: string }>(
        `SELECT category_id, source FROM categorization.transaction_categories WHERE transaction_id = $1`,
        [id],
      )
    ).rows[0];
  const take = (t: string, fingerprint: string, extra: object) => ({
    kind: "take",
    transactionId: t,
    fingerprint,
    take: "sheet",
    ...extra,
  });

  it("IMP-04@main-flows FR 4: «З таблиці» saves the table's split as the person's own split, and a table row without a split makes it whole again", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const [c1, c2] = await categoryIds(space, 2);
    const old = sheetRow(a, "Супермаркет", "-100.00", "2025-11-07");
    const next = sheetRow(a, "Супермаркет", "-100.00", "2025-11-07", "Інше");
    const t = await imported(space, a, "-100.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const parts = [
      { categoryId: c1!, amount: "-60.00" },
      { categoryId: c2!, amount: "-40.00" },
    ];
    const res = await decide(space, [
      take(t, fingerprintRows([next])[0]!, { split: { mode: "categories", parts } }),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await splitOf(space, t))?.parts.map((p) => p.categoryId)).toEqual([c1, c2]);
    expect((await rowOf(t)).sheet_fingerprint).toBe(fingerprintRows([next])[0]);
    const whole = await decide(space, [take(t, fingerprintRows([old])[0]!, { split: null })]);
    expect(whole.statusCode, whole.body).toBe(200);
    expect(await splitOf(space, t)).toBeNull();
  });

  it("IMP-04@main-flows FR 4: «Як є» and «З банку» leave the split and the category even when the decision carries them", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const [c1] = await categoryIds(space, 1);
    const old = sheetRow(a, "Аптека", "-50.00", "2025-11-07");
    const next = sheetRow(a, "Аптека", "-50.00", "2025-11-07", "Здоров'я");
    const t = await imported(space, a, "-50.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const res = await decide(space, [
      {
        kind: "take",
        transactionId: t,
        fingerprint: fingerprintRows([next])[0]!,
        take: "as-is",
        categoryId: c1,
        split: null,
      },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOfRow(t)).toBeUndefined();
    expect((await rowOf(t)).sheet_fingerprint).toBe(fingerprintRows([next])[0]);
  });

  it("IMP-04@main-flows AC6, FR 4: «З таблиці» gives the row the table's category with the source «з файлу»; a category of another space is refused and nothing is written", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const a = await createAccount(space);
    const [mine] = await categoryIds(space, 1);
    const [theirs] = await categoryIds(other, 1);
    const old = sheetRow(a, "Таксі", "-20.00", "2025-11-07");
    const next = sheetRow(a, "Таксі", "-20.00", "2025-11-07", "Транспорт");
    const t = await imported(space, a, "-20.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const refused = await decide(space, [take(t, fingerprintRows([next])[0]!, { categoryId: theirs })]);
    expect(refused.statusCode, refused.body).toBe(400);
    expect((await rowOf(t)).sheet_fingerprint).toBe(fingerprintRows([old])[0]);
    const res = await decide(space, [take(t, fingerprintRows([next])[0]!, { categoryId: mine })]);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOfRow(t)).toMatchObject({ category_id: mine, source: "file" });
  });

  it("IMP-04@main-flows FR 4: all or nothing — a split that does not add up refuses the whole request, the other row's fingerprint stays", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const [c1, c2] = await categoryIds(space, 2);
    const oldA = sheetRow(a, "Магазин", "-100.00", "2025-11-07");
    const nextA = sheetRow(a, "Магазин", "-100.00", "2025-11-07", "Інше");
    const oldB = sheetRow(a, "Кафе", "-30.00", "2025-11-08");
    const nextB = sheetRow(a, "Кафе", "-35.00", "2025-11-08");
    const ta = await imported(space, a, "-100.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([oldA])[0]!,
    });
    const tb = await imported(space, a, "-30.00", "2025-11-08", {
      sheetFingerprint: fingerprintRows([oldB])[0]!,
    });
    const res = await decide(space, [
      take(tb, fingerprintRows([nextB])[0]!, { amount: money("-35.00") }),
      take(ta, fingerprintRows([nextA])[0]!, {
        split: {
          mode: "categories",
          parts: [
            { categoryId: c1!, amount: "-60.00" },
            { categoryId: c2!, amount: "-30.00" },
          ],
        },
      }),
    ]);
    expect(res.statusCode, res.body).toBe(400);
    expect(await splitOf(space, ta)).toBeNull();
    expect((await rowOf(ta)).sheet_fingerprint).toBe(fingerprintRows([oldA])[0]);
    expect((await rowOf(tb)).sheet_fingerprint).toBe(fingerprintRows([oldB])[0]);
  });

  it("IMP-04@main-flows FR 4: permission — a viewer is refused (403) a «Взяти» with a split and a category; nothing changes", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const [c1] = await categoryIds(space, 1);
    const old = sheetRow(a, "Кіно", "-12.00", "2025-11-07");
    const next = sheetRow(a, "Кіно", "-12.00", "2025-11-07", "Розваги");
    const t = await imported(space, a, "-12.00", "2025-11-07", {
      sheetFingerprint: fingerprintRows([old])[0]!,
    });
    const res = await decide(space, [take(t, fingerprintRows([next])[0]!, { categoryId: c1, split: null })], {
      role: "viewer",
    });
    expect(res.statusCode, res.body).toBe(403);
    expect((await rowOf(t)).sheet_fingerprint).toBe(fingerprintRows([old])[0]);
  });
});

/** One write of many rows in one apply (as the import's apply does); returns the ids by row number. */
async function importedMany(
  space: Space,
  accountId: string,
  rows: {
    amount: string;
    date: string;
    description: string;
    sheetFingerprint?: string;
    mergeInto?: string;
    fromTable?: boolean;
  }[],
): Promise<string[]> {
  const fileId = randomUUID();
  await createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
  }).write(
    space.householdId,
    {
      batchId: randomUUID(),
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [accountId],
      fileIds: [fileId],
    },
    async (context) => {
      await context.create(
        rows.map((r, i) => ({
          fileId,
          row: i + 1,
          accountId,
          amount: EUR(r.amount),
          date: r.date,
          description: r.description,
          counterparty: r.description,
          balanceAfter: null,
          ...(r.sheetFingerprint ? { sheetFingerprint: r.sheetFingerprint } : {}),
          ...(r.mergeInto ? { mergeInto: r.mergeInto } : {}),
          ...(r.fromTable ? { fromTable: true } : {}),
        })),
      );
      return { imported: rows.length };
    },
  );
  await runWorker(space.householdId);
  const { rows: found } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2 ORDER BY import_row`,
    [space.householdId, fileId],
  );
  expect(found).toHaveLength(rows.length);
  return found.map((r) => r.id);
}

describe("BUD-12@main-flows AC2 (main-flows PR 2): a statement merged with a table's rows is not queued", () => {
  it("BUD-12@main-flows AC2: a Revolut EUR statement of 214 rows, 198 merged with the table's rows and 16 new — «До розбору» gets 16, the merged 198 none", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const description = (i: number) => `Синтетичний рядок ${i}`;
    const amount = (i: number) => `-${i + 1}.00`;
    const tableIds = await importedMany(
      space,
      a,
      Array.from({ length: 198 }, (_, i) => ({
        amount: amount(i),
        date: "2026-05-10",
        description: description(i),
        sheetFingerprint: fp(a, description(i), amount(i), "2026-05-10"),
        fromTable: true,
      })),
    );
    // Table rows are never in the queue (BUD-12@main-flows FR 1).
    expect((await call(space, "GET", "/v1/transaction-review")).json().count).toBe(0);
    const bankIds = await importedMany(space, a, [
      ...tableIds.map((id, i) => ({
        amount: amount(i),
        date: "2026-05-12",
        description: `BANK ${i}`,
        mergeInto: id,
      })),
      ...Array.from({ length: 16 }, (_, i) => ({
        amount: `-${300 + i}.00`,
        date: "2026-05-12",
        description: `BANK NEW ${i}`,
      })),
    ]);
    expect(bankIds).toHaveLength(214);
    const queue = await call(space, "GET", "/v1/transactions?filter=review.eq:queued&sort=date&pageSize=100");
    expect(queue.statusCode, queue.body).toBe(200);
    expect(queue.json().count).toBe(16);
    expect((await call(space, "GET", "/v1/transaction-review")).json().count).toBe(16);
    const { rows: queued } = await db.owner.query<{ id: string }>(
      `SELECT id FROM transactions.transactions WHERE household_id = $1 AND review = 'queued' AND NOT hidden`,
      [space.householdId],
    );
    expect(queued.map((r) => r.id).sort()).toEqual(bankIds.slice(198).sort());
    expect((await rowOf(bankIds[0]!)).merged_into).toBeNull();
    expect((await rowOf(tableIds[0]!)).merged_into).toBe(bankIds[0]);
  });
});

describe("FIN-03@main-flows AC2: «Роз'єднати» gives each row its split and its category back", () => {
  it("FIN-03@main-flows AC2: a merged «LIDL 0412» −85,00 € with the table's split 60,00 + 25,00 — «Роз'єднати» leaves the bank's row with no split and gives the table's row its split again", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const cats = (await call(space, "GET", "/v1/categories")).json().groups as {
      categories: { id: string; name: string }[];
    }[];
    const byName = (n: string) => cats.flatMap((g) => g.categories).find((c) => c.name === n)!.id;
    const [food, home] = [byName("Продукти"), byName("Подарунки")];
    const key = fp(a, "LIDL 0412", "-85.00", "2025-11-02");
    const table = await imported(space, a, "-85.00", "2025-11-02", {
      sheetFingerprint: key,
      description: "LIDL 0412",
    });
    const split = await call(space, "POST", `/v1/transactions/${table}/split`, {
      mode: "categories",
      parts: [
        { categoryId: food, amount: "-60.00" },
        { categoryId: home, amount: "-25.00" },
      ],
    });
    expect(split.statusCode, split.body).toBe(200);
    const bank = await imported(space, a, "-85.00", "2025-11-02", {
      mergeInto: table,
      description: "LIDL 0412",
      bankCategory: "Супермаркети",
    });
    const splitOf = async (id: string) =>
      (await call(space, "GET", `/v1/transactions/${id}`)).json().split as {
        parts: { categoryId: string; amount: { amount: string } }[];
      } | null;
    const bankLabel = async (id: string) =>
      (
        await db.owner.query<{ bank_category: string | null }>(
          `SELECT bank_category FROM transactions.transactions WHERE id = $1`,
          [id],
        )
      ).rows[0]!.bank_category;
    const parts = [
      { categoryId: food, amount: "-60" },
      { categoryId: home, amount: "-25" },
    ];
    const partsOf = async (id: string) =>
      (await splitOf(id))?.parts.map((p) => ({ categoryId: p.categoryId, amount: p.amount.amount }));
    // Merged: the kept bank row carries the table's split, and keeps the bank's own label.
    expect(await partsOf(bank)).toEqual(parts);
    expect(await bankLabel(bank)).toBe("Супермаркети");
    const res = await unmerge(space, bank);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    // «Роз'єднати»: the bank's row — its own category «Супермаркети», no split; the table's row — separate, with its split.
    expect(await splitOf(bank)).toBeNull();
    expect(await bankLabel(bank)).toBe("Супермаркети");
    expect(await rowOf(table)).toMatchObject({ hidden: false, merged_into: null, sheet_fingerprint: key });
    expect(await partsOf(table)).toEqual(parts);
  });
});

async function manualEntry(space: Space, accountId: string, amount: string, date: string): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: money(amount),
    date,
    counterparty: "Онлайн",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}
const shownCount = async (space: Space): Promise<number> =>
  Number(
    (
      await db.owner.query<{ n: string }>(
        `SELECT count(*) AS n FROM transactions.transactions WHERE household_id = $1 AND NOT hidden AND merged_into IS NULL`,
        [space.householdId],
      )
    ).rows[0]!.n,
  );

describe("SEC #2023 IMP-18@main-flows AC3: a fingerprinted table row merges only with a manual entry it may take", () => {
  it("IMP-18@main-flows AC3: a manual entry of another space is never merged into this space's table row", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const a = await createAccount(mine);
    const b = await createAccount(theirs);
    const typed = await manualEntry(theirs, b, "-25.00", "2026-05-10");
    const before = await rowOf(typed);
    const key = fp(a, "Онлайн", "-25.00", "2026-05-10");
    const table = await imported(mine, a, "-25.00", "2026-05-10", {
      sheetFingerprint: key,
      mergeInto: typed,
    });
    expect(await rowOf(typed)).toEqual(before);
    expect(await rowOf(table)).toMatchObject({ hidden: false, merged_into: null, sheet_fingerprint: key });
    expect(await shownSum(theirs)).toBe("-25.00");
  });

  it("IMP-18@main-flows AC3: a manual entry of another account of the space is never merged into the table row", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const other = await createAccount(space);
    const typed = await manualEntry(space, other, "-25.00", "2026-05-10");
    const key = fp(a, "Онлайн", "-25.00", "2026-05-10");
    const table = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: key,
      mergeInto: typed,
    });
    expect(await rowOf(typed)).toMatchObject({ hidden: false, merged_into: null });
    expect(await rowOf(table)).toMatchObject({ hidden: false, merged_into: null });
  });

  it("IMP-18@main-flows AC3: a manual entry of another amount is never merged — no money disappears", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const typed = await manualEntry(space, a, "-25.01", "2026-05-10");
    const key = fp(a, "Онлайн", "-25.00", "2026-05-10");
    await imported(space, a, "-25.00", "2026-05-10", { sheetFingerprint: key, mergeInto: typed });
    expect(await rowOf(typed)).toMatchObject({ hidden: false, merged_into: null });
    expect(await shownSum(space)).toBe("-50.01");
  });

  it("IMP-18@main-flows AC3: a manual entry with a split keeps it — the table row is not merged onto it", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const typed = await manualEntry(space, a, "-4.00", "2026-05-10");
    const cats = (await call(space, "GET", "/v1/categories")).json().groups as { id: string; name: string }[];
    const made = await Promise.all(
      ["Синт А", "Синт Б"].map((name) =>
        call(space, "POST", "/v1/categories", { groupId: cats[0]!.id, name }),
      ),
    );
    for (const m of made) expect(m.statusCode, m.body).toBe(201);
    const split = await call(space, "POST", `/v1/transactions/${typed}/split`, {
      mode: "categories",
      parts: [
        { categoryId: made[0]!.json().id, amount: "-3.20" },
        { categoryId: made[1]!.json().id, amount: "-0.80" },
      ],
    });
    expect(split.statusCode, split.body).toBe(200);
    await runWorker(space.householdId);
    const key = fp(a, "Онлайн", "-4.00", "2026-05-10");
    await imported(space, a, "-4.00", "2026-05-10", { sheetFingerprint: key, mergeInto: typed });
    expect(await rowOf(typed)).toMatchObject({ hidden: false, merged_into: null });
  });

  it("IMP-04@main-flows FR 5: a table row is never merged onto another table's transaction — two table sides never pair", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const first = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fp(a, "Онлайн", "-25.00", "2026-05-10"),
      description: "Перша",
    });
    await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fp(a, "Друга", "-25.00", "2026-05-10"),
      description: "Друга",
      mergeInto: first,
    });
    expect(await rowOf(first)).toMatchObject({ hidden: false, merged_into: null });
    expect(await shownCount(space)).toBe(2);
  });

  it("IMP-18@main-flows AC3: a manual entry merged into one table row is never taken by a second one — counted once", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const typed = await manualEntry(space, a, "-25.00", "2026-05-10");
    const one = await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fp(a, "Онлайн", "-25.00", "2026-05-10"),
      mergeInto: typed,
    });
    expect(await rowOf(typed)).toMatchObject({ hidden: true, merged_into: one });
    await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fp(a, "Інша", "-25.00", "2026-05-10"),
      description: "Інша",
      mergeInto: typed,
    });
    expect(await rowOf(typed)).toMatchObject({ hidden: true, merged_into: one });
    expect(await shownSum(space)).toBe("-50.00");
  });

  it("IMP-18@main-flows AC3: the manual entry merged into the table row leaves the account's balance moved once", async () => {
    const space = await newSpace();
    const a = await createAccount(space);
    const typed = await manualEntry(space, a, "-25.00", "2026-05-10");
    await imported(space, a, "-25.00", "2026-05-10", {
      sheetFingerprint: fp(a, "Онлайн", "-25.00", "2026-05-10"),
      mergeInto: typed,
    });
    await runWorker(space.householdId);
    const acc = await call(space, "GET", `/v1/accounts/${a}`);
    expect(acc.statusCode, acc.body).toBe(200);
    const balance = acc.json().currencies[0].balance.amount as string;
    expect(Money.of(balance, "EUR").equals(EUR("975.00"))).toBe(true);
  });
});
