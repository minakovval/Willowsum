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
  createCategorizationServices,
  createCategoryTransactions,
  createImportCategoryCarry,
} from "../src/modules/categorization/index.ts";
import {
  createDuplicateCandidates,
  createImportedTransactions,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
} from "../src/modules/duplicate-matching/index.ts";

/**
 * FIN-03@PoC FR 11, FR 38, EC3, AC33, AC34 (owner, 2026-11-28: «ок і ок»), through the real API on a real PostgreSQL:
 * «Роз'єднати» of a manual transaction merged into the bank's takes the category the bank's row took at the merge off
 * it again, so the expense is never counted twice in the category (unless that category was changed after the merge);
 * a manual one and the bank's «Очікує» one are merged only once the bank posts it — before that the server refuses
 * (409 TRANSACTION_PENDING) and nothing changes. Every name and amount is synthetic; the session is the test's
 * principal header; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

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

interface Transaction {
  id: string;
  amount: { amount: string; currency: string };
  counterparty: string | null;
  description: string | null;
  bankDescription: string | null;
  source: string;
  hidden: boolean;
  mergedInto: string | null;
  mergedDuplicates: string[];
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
) {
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

async function createAccount(space: Space, amount: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Синтетичний EUR ${randomUUID().slice(0, 6)}`,
    balance: { amount, currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function manual(space: Space, accountId: string, amount: string, date: string): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: "Синтетична кав'ярня",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** One statement row written by the import's apply step (module transactions' `createImportedTransactions`). */
async function imported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  texts: { readonly counterparty: string; readonly description: string } = {
    counterparty: "SYNTH CAFE",
    description: "SYNTH CAFE *0001",
  },
  link: { readonly replaces?: { readonly transactionId: string; readonly amount: Money } } = {},
): Promise<string> {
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
      await context.create([
        {
          fileId,
          row: 1,
          accountId,
          amount: Money.of(amount, "EUR"),
          date,
          description: texts.description,
          counterparty: texts.counterparty,
          balanceAfter: null,
          ...link,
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
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

const balance = async (space: Space, accountId: string) =>
  (await call(space, "GET", `/v1/accounts/${accountId}`)).json().currencies[0].balance.amount as string;

const get = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json() as Transaction;

async function categoryId(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function categoryOf(space: Space, id: string) {
  const res = await call(space, "GET", `/v1/transactions/${id}/category`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { categoryId: string | null; source: string };
}

/** The live journal entries of the space from the transactions module, by the transaction they are of. */
async function liveEntriesOf(householdId: string): Promise<string[]> {
  const { rows } = await db.owner.query<{ source_id: string }>(
    `SELECT e.source_id FROM ledger.entries e
      WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id
                          AND r.reverses_entry_id = e.id)
      ORDER BY e.recorded_at`,
    [householdId],
  );
  return rows.map((r) => r.source_id);
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  directory = createAccountDirectory(db.databases.for("accounts"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const categories = createCategoryDirectory({
    db: db.databases.for("categories"),
    audit,
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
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
          categories,
          flags: fakeFlags(),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
          categoryTransactions: createCategoryTransactions(db.databases.for("categorization")),
        }),
        duplicateMatching: createDuplicateMatchingServices({
          candidates: createDuplicateCandidates(db.databases.for("transactions")),
        }),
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
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories,
          audit,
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

/** 100,00 EUR, a manual −30,00 EUR «Кафе і ресторани», the bank's −30,00 EUR a day later (40,00), merged: 70,00. */
async function merged() {
  const space = await newSpace();
  const a = await createAccount(space, "100.00");
  const hand = await manual(space, a, "-30.00", "2026-10-10");
  const cafe = await categoryId(space, "Кафе і ресторани");
  const set = await call(space, "PUT", `/v1/transactions/${hand}/category`, { categoryId: cafe });
  expect(set.statusCode, set.body).toBe(200);
  const bank = await imported(space, a, "-30.00", "2026-10-11");
  expect(await balance(space, a)).toBe("40");
  const res = await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: bank });
  expect(res.statusCode, res.body).toBe(200);
  await runWorker(space.householdId);
  expect(await balance(space, a)).toBe("70");
  expect(await categoryOf(space, bank)).toMatchObject({ categoryId: cafe, source: "manual" });
  return { space, a, hand, bank, cafe };
}

/** The shown transactions of a category and their expense total (the list «Транзакції» with «Категорія: …»). */
async function inCategory(space: Space, category: string) {
  const res = await call(
    space,
    "GET",
    `/v1/transactions?filter=${encodeURIComponent(`category.eq:${category}`)}`,
  );
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as {
    items: { id: string }[];
    summary: { expense: { total: { amount: string } | null } };
  };
  return { ids: body.items.map((t) => t.id).sort(), expense: body.summary.expense.total?.amount ?? null };
}

const versionOf = async (id: string) =>
  (
    await db.owner.query<{ version: number }>(`SELECT version FROM transactions.transactions WHERE id = $1`, [
      id,
    ])
  ).rows[0]!.version;

describe("FIN-03@PoC AC33, EC3: «Роз'єднати» takes the carried category off the bank's row", () => {
  for (const on of ["bank", "manual"] as const)
    it(`FIN-03@PoC AC33: «Роз'єднати» on the ${on} one — the manual one «Кафе і ресторани», the bank's «Без категорії»; «Кафе і ресторани» −30,00, not −60,00; 40,00`, async () => {
      const { space, a, hand, bank, cafe } = await merged();
      expect(await inCategory(space, cafe)).toEqual({ ids: [bank], expense: "-30" });
      const res = await call(space, "DELETE", `/v1/transactions/${on === "bank" ? bank : hand}/merge`);
      expect(res.statusCode, res.body).toBe(200);
      await runWorker(space.householdId);
      expect(await get(space, hand)).toMatchObject({ hidden: false, mergedInto: null });
      expect(await categoryOf(space, hand)).toMatchObject({ categoryId: cafe, source: "manual" });
      expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
      expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
      expect(await balance(space, a)).toBe("40");
    });

  it("FIN-03@PoC AC33: the bank's category changed to «Продукти» after the merge is the user's choice — it stays after «Роз'єднати»", async () => {
    const { space, hand, bank, cafe } = await merged();
    const food = await categoryId(space, "Продукти");
    const set = await call(space, "PUT", `/v1/transactions/${bank}/category`, { categoryId: food });
    expect(set.statusCode, set.body).toBe(200);
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: food, source: "manual" });
    expect(await categoryOf(space, hand)).toMatchObject({ categoryId: cafe, source: "manual" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
  });

  it("FIN-03@PoC AC33: the category changed after the merge and back to «Кафе і ресторани» is still the user's choice — it stays", async () => {
    const { space, bank, cafe } = await merged();
    const food = await categoryId(space, "Продукти");
    expect(
      (await call(space, "PUT", `/v1/transactions/${bank}/category`, { categoryId: food })).statusCode,
    ).toBe(200);
    expect(
      (await call(space, "PUT", `/v1/transactions/${bank}/category`, { categoryId: cafe })).statusCode,
    ).toBe(200);
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: cafe, source: "manual" });
  });

  it("FIN-03@PoC EC3: the category taken off is in the audit log, by the user who unmerged", async () => {
    const { space, bank, cafe } = await merged();
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.transaction-category",
      id: bank,
    });
    const off = entries.filter((e) =>
      e.changes.some((c) => c.field === "categoryId" && c.before === cafe && c.after === null),
    );
    expect(off, JSON.stringify(entries)).toHaveLength(1);
    expect(off[0]).toMatchObject({ actorKind: "user", actorId: space.accountId });
  });

  it("FIN-03@PoC FR 11: merged again after «Роз'єднати» — the bank's row takes the category again; unmerged again — taken off again", async () => {
    const { space, hand, bank, cafe } = await merged();
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(
      (await call(space, "POST", `/v1/transactions/${bank}/merge`, { duplicateId: hand })).statusCode,
    ).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: cafe, source: "manual" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [bank], expense: "-30" });
    expect((await call(space, "DELETE", `/v1/transactions/${hand}/merge`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
  });

  it("FIN-03@PoC FR 11: merged and unmerged before the worker ran — the bank's row ends «Без категорії», counted once (the two jobs run side by side, five times)", async () => {
    for (let round = 0; round < 5; round++) {
      const space = await newSpace();
      const a = await createAccount(space, "100.00");
      const hand = await manual(space, a, "-30.00", "2026-10-10");
      const cafe = await categoryId(space, "Кафе і ресторани");
      expect(
        (await call(space, "PUT", `/v1/transactions/${hand}/category`, { categoryId: cafe })).statusCode,
      ).toBe(200);
      const bank = await imported(space, a, "-30.00", "2026-10-11");
      expect(
        (await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: bank })).statusCode,
      ).toBe(200);
      expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
      await runWorker(space.householdId);
      expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
      expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
    }
  });

  it("FIN-03@PoC FR 11: the merge's carry run again after «Роз'єднати» (a retry, a dead job put back) carries nothing", async () => {
    const { space, hand, bank, cafe } = await merged();
    const mergeVersion = await versionOf(hand);
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    await createImportCategoryCarry(db.databases.for("categorization"))(space.householdId, {
      transactionId: bank,
      duplicateId: hand,
      actorAccountId: space.accountId,
      mergeVersion,
    });
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
  });

  it("FIN-03@PoC FR 11: two manual ones unmerged — nothing was carried, so the one that stays keeps its own category", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const first = await manual(space, a, "-30.00", "2026-10-10");
    const second = await manual(space, a, "-30.00", "2026-10-11");
    const cafe = await categoryId(space, "Кафе і ресторани");
    expect(
      (await call(space, "PUT", `/v1/transactions/${first}/category`, { categoryId: cafe })).statusCode,
    ).toBe(200);
    expect(
      (await call(space, "POST", `/v1/transactions/${first}/merge`, { duplicateId: second })).statusCode,
    ).toBe(200);
    await runWorker(space.householdId);
    expect((await call(space, "DELETE", `/v1/transactions/${first}/merge`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOf(space, first)).toMatchObject({ categoryId: cafe, source: "manual" });
  });
});

describe("sec-fin03-unmerge: the expense is never counted twice in the category", () => {
  it("FIN-03@PoC AC33: two «Роз'єднати» at once — one unmerge, the category taken off once (one audit entry), «Кафе і ресторани» −30,00, 40,00", async () => {
    const { space, a, hand, bank, cafe } = await merged();
    const answers = await Promise.all([
      call(space, "DELETE", `/v1/transactions/${bank}/merge`),
      call(space, "DELETE", `/v1/transactions/${hand}/merge`),
    ]);
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200]);
    await runWorker(space.householdId);
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
    expect(await balance(space, a)).toBe("40");
    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.transaction-category",
      id: bank,
    });
    expect(
      entries.filter((e) =>
        e.changes.some((c) => c.field === "categoryId" && c.before === cafe && c.after === null),
      ),
    ).toHaveLength(1);
  });

  it("FIN-03@PoC AC33: the carried category taken off and the user's new one at once — the user's «Продукти» is never lost, «Кафе і ресторани» counts the expense once", async () => {
    const { space, hand, bank, cafe } = await merged();
    const food = await categoryId(space, "Продукти");
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    const [set] = await Promise.all([
      call(space, "PUT", `/v1/transactions/${bank}/category`, { categoryId: food }),
      runWorker(space.householdId),
    ]);
    expect(set.statusCode, set.body).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: food, source: "manual" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
  });

  it("FIN-03@PoC AC33: «Роз'єднати» of another space's transaction is «not found» and takes nothing off", async () => {
    const { space, bank, cafe } = await merged();
    const stranger = await newSpace();
    const res = await call(stranger, "DELETE", `/v1/transactions/${bank}/merge`);
    expect(res.statusCode).toBe(404);
    await runWorker(space.householdId);
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: cafe, source: "manual" });
  });
});

/** A pending row of the bank (as an apply that reads the bank's status will write it): no journal event. */
async function pendingImported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
): Promise<string> {
  const id = randomUUID();
  const { rowCount } = await db.owner.query(
    `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                            description, status, source, import_batch_id, import_file_id, import_row,
                                            bank_description, review)
     SELECT $1, $2, $3, s.id, $4, 'EUR', $5, 'SYNTH CAFE', 'pending', 'imported', $6, $7, 1, 'SYNTH CAFE *0001',
            'queued'
       FROM accounts.subaccounts s WHERE s.household_id = $1 AND s.account_id = $3 AND s.currency = 'EUR'`,
    [space.householdId, id, accountId, amount, date, randomUUID(), randomUUID()],
  );
  expect(rowCount).toBe(1);
  return id;
}

/** 100,00 EUR, a manual −30,00 EUR «Кафе і ресторани» (70,00) and the bank's −30,00 EUR «Очікує» a day later. */
async function pendingPair() {
  const space = await newSpace();
  const a = await createAccount(space, "100.00");
  const hand = await manual(space, a, "-30.00", "2026-10-10");
  const cafe = await categoryId(space, "Кафе і ресторани");
  expect(
    (await call(space, "PUT", `/v1/transactions/${hand}/category`, { categoryId: cafe })).statusCode,
  ).toBe(200);
  const bank = await pendingImported(space, a, "-30.00", "2026-10-11");
  expect(await balance(space, a)).toBe("70");
  const proposals = (await call(space, "GET", "/v1/duplicate-proposals")).json();
  expect(
    proposals.items.map((p: { first: { transactionId: string }; second: { transactionId: string } }) =>
      [p.first.transactionId, p.second.transactionId].sort(),
    ),
  ).toEqual([[hand, bank].sort()]);
  return { space, a, hand, bank, cafe };
}

describe("FIN-03@PoC AC34, FR 38: a manual one and the bank's «Очікує» one are merged only once the bank posts it", () => {
  for (const from of ["manual", "pending"] as const)
    it(`FIN-03@PoC AC34: «Об'єднати» on the ${from} one is refused (409 TRANSACTION_PENDING); nothing changes, 70,00`, async () => {
      const { space, a, hand, bank, cafe } = await pendingPair();
      const [acted, other] = from === "manual" ? [hand, bank] : [bank, hand];
      const res = await call(space, "POST", `/v1/transactions/${acted}/merge`, { duplicateId: other });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ code: "TRANSACTION_PENDING" });
      await runWorker(space.householdId);
      expect(await get(space, hand)).toMatchObject({ hidden: false, mergedInto: null, mergedDuplicates: [] });
      expect(await get(space, bank)).toMatchObject({ hidden: false, mergedInto: null, mergedDuplicates: [] });
      expect(await versionOf(hand)).toBe(1);
      expect(await balance(space, a)).toBe("70");
      expect(await liveEntriesOf(space.householdId)).toEqual([hand]);
      expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
      expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
    });

  it("FIN-03@PoC AC34: the pending manual one with the bank's pending one — refused too", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const res0 = await call(space, "POST", "/v1/transactions", {
      accountId: a,
      amount: { amount: "-30.00", currency: "EUR" },
      date: "2026-10-10",
      counterparty: "Синтетична кав'ярня",
      status: "pending",
    });
    expect(res0.statusCode, res0.body).toBe(201);
    const hand = res0.json().id as string;
    await runWorker(space.householdId);
    const bank = await pendingImported(space, a, "-30.00", "2026-10-11");
    const res = await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: bank });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ code: "TRANSACTION_PENDING" });
    expect(await get(space, hand)).toMatchObject({ hidden: false, mergedInto: null });
  });

  it("FIN-03@PoC AC34: once the bank posts it (the posted row replaces the pending one) «Об'єднати» goes: one record with the bank's posting, 70,00", async () => {
    const { space, a, hand, bank, cafe } = await pendingPair();
    const posted = await imported(space, a, "-30.00", "2026-10-12", undefined, {
      replaces: { transactionId: bank, amount: Money.of("-30.00", "EUR") },
    });
    expect(await get(space, bank)).toMatchObject({ hidden: true, mergedInto: posted });
    expect(await balance(space, a)).toBe("40");
    const res = await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: posted });
    expect(res.statusCode, res.body).toBe(200);
    // The pending one the posted row replaced is merged into it too (IMP-04 FR 6).
    expect(res.json()).toMatchObject({ id: posted });
    expect(res.json().mergedDuplicates).toContain(hand);
    await runWorker(space.householdId);
    expect(await balance(space, a)).toBe("70");
    expect(await liveEntriesOf(space.householdId)).toEqual([posted]);
    expect(await categoryOf(space, posted)).toMatchObject({ categoryId: cafe, source: "manual" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [posted], expense: "-30" });
  });

  it("FIN-03@PoC AC34: «Об'єднати» from both sides at once on the pending pair — both refused, nothing merged, 70,00", async () => {
    const { space, a, hand, bank } = await pendingPair();
    const answers = await Promise.all([
      call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: bank }),
      call(space, "POST", `/v1/transactions/${bank}/merge`, { duplicateId: hand }),
    ]);
    expect(answers.map((r) => r.statusCode)).toEqual([409, 409]);
    await runWorker(space.householdId);
    expect(await balance(space, a)).toBe("70");
    expect(await liveEntriesOf(space.householdId)).toEqual([hand]);
  });

  it("FIN-03@PoC FR 38: a pending pair on another account or amount is refused for that reason (400), as before", async () => {
    const { space, hand } = await pendingPair();
    const b = await createAccount(space, "100.00");
    const elsewhere = await pendingImported(space, b, "-30.00", "2026-10-11");
    const res = await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: elsewhere });
    expect(res.statusCode, res.body).toBe(400);
  });
});
