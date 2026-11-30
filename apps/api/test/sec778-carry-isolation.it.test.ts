import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { categorizationTx } from "../src/modules/categorization/adapters/index.ts";
import { takeCarriedBack } from "../src/modules/categorization/application/index.ts";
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
  createCategorizationErasure,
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
import { leakText } from "./leak-text.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
} from "../src/modules/duplicate-matching/index.ts";

/**
 * Security review of PR #778 (FIN-03@PoC FR 11, FR 38, EC3, AC33, AC34): the isolation of `carried_categories`, the
 * restricted members, the pending check under the bank's posting, and the carry under retries and jobs out of order.
 * Helpers as in fin03-unmerge-pending.it.test.ts. Through the real API on a real PostgreSQL:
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

/** The space's own call as a member with `role` (and `scoped`): the restricted members of 00-general. */
function callAs(
  space: Space,
  member: { readonly role: string; readonly scoped: boolean },
  method: "POST" | "DELETE",
  url: string,
  body?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: randomUUID(), householdId: space.householdId, ...member }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const carryRows = async (householdId: string) =>
  (
    await db.owner.query<{ transaction_id: string; merged: boolean; carried_version: number | null }>(
      `SELECT transaction_id, merged, carried_version FROM categorization.carried_categories WHERE household_id = $1
        ORDER BY transaction_id`,
      [householdId],
    )
  ).rows;

describe("sec778: carried_categories is the space's own (RLS, grants, module role)", () => {
  it("the table has forced row-level security and a household policy; the categorization role bound to another space sees, changes and inserts none of it", async () => {
    const { space, bank, hand } = await merged();
    const other = await newSpace();
    const { rows: rls } = await db.owner.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'categorization'
                  AND p.tablename = 'carried_categories') AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'categorization' AND c.relname = 'carried_categories'`,
    );
    expect(rls).toEqual([{ relrowsecurity: true, relforcerowsecurity: true, policies: expect.any(Number) }]);
    expect(rls[0].policies).toBeGreaterThan(0);
    const seen = await db.databases.for("categorization").inHousehold(other.householdId, async (q) => ({
      rows: (await q.query(`SELECT count(*)::int AS n FROM carried_categories`)).rows[0]!.n,
      updated: (await q.query(`UPDATE carried_categories SET merged = false`)).rowCount,
      deleted: (await q.query(`DELETE FROM carried_categories`)).rowCount,
    }));
    expect(seen).toEqual({ rows: 0, updated: 0, deleted: 0 });
    await expect(
      db.databases.for("categorization").inHousehold(other.householdId, (q) =>
        q.query(
          `INSERT INTO carried_categories (household_id, transaction_id, duplicate_id, merged, merge_version)
           VALUES ($1, $2, $3, true, 99)`,
          [space.householdId, bank, hand],
        ),
      ),
    ).rejects.toThrow();
    expect(await carryRows(space.householdId)).toEqual([
      { transaction_id: bank, merged: true, carried_version: expect.any(Number) },
    ]);
  });

  it("another module's role cannot read or write the table (no grant outside categorization)", async () => {
    const { space } = await merged();
    for (const module of ["transactions", "ledger", "audit"] as const)
      await expect(
        db.databases
          .for(module)
          .inHousehold(space.householdId, (q) =>
            q.query(`SELECT count(*) FROM categorization.carried_categories`),
          ),
        module,
      ).rejects.toThrow(/permission denied/);
  });

  it("an unmerge job bound to another space with this space's ids takes nothing off here", async () => {
    const { space, bank, hand, cafe } = await merged();
    const other = await newSpace();
    const before = await carryRows(space.householdId);
    await db.databases.for("categorization").inHousehold(other.householdId, (q) =>
      takeCarriedBack(categorizationTx(q), other.householdId, {
        transactionId: bank,
        duplicateId: hand,
        actorAccountId: other.accountId,
        mergeVersion: 1000,
      }),
    );
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: cafe, source: "manual" });
    expect(await carryRows(space.householdId)).toEqual(before);
  });

  it("the space's erasure deletes its carried categories and leaves another space's", async () => {
    const a = await merged();
    const b = await merged();
    expect(await carryRows(a.space.householdId)).toHaveLength(1);
    await createCategorizationErasure(db.databases.for("categorization")).eraseHousehold(a.space.householdId);
    expect(await carryRows(a.space.householdId)).toEqual([]);
    expect(await carryRows(b.space.householdId)).toHaveLength(1);
  });

  it("the pair's lock holds: an unmerge's take-back waits while another job holds the pair, then applies once", async () => {
    const { space, bank, hand, cafe } = await merged();
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    const unmergeVersion = await versionOf(hand);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = db.databases.for("categorization").inHousehold(space.householdId, async (q) => {
      await categorizationTx(q).lockCarry(space.householdId, bank, hand);
      locked();
      await held;
    });
    await isLocked;
    let done = false;
    const second = db.databases
      .for("categorization")
      .inHousehold(space.householdId, (q) =>
        takeCarriedBack(categorizationTx(q), space.householdId, {
          transactionId: bank,
          duplicateId: hand,
          actorAccountId: space.accountId,
          mergeVersion: unmergeVersion,
        }),
      )
      .then(() => (done = true));
    await new Promise((r) => setTimeout(r, 400));
    expect(done).toBe(false);
    release();
    await holder;
    await second;
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
  });
});

describe("sec778: merge and unmerge across spaces and by restricted members", () => {
  it("another space cannot merge this space's rows, nor learn that the bank's one is «Очікує» (400 not_found, not 409); no id in any body", async () => {
    const { space, hand, bank } = await pendingPair();
    const stranger = await newSpace();
    const sa = await createAccount(stranger, "100.00");
    const own = await manual(stranger, sa, "-30.00", "2026-10-10");
    const named = await call(stranger, "POST", `/v1/transactions/${bank}/merge`, { duplicateId: hand });
    expect(named.statusCode).toBe(404);
    const asDuplicate = await call(stranger, "POST", `/v1/transactions/${own}/merge`, { duplicateId: bank });
    expect(asDuplicate.statusCode, asDuplicate.body).toBe(400);
    expect(asDuplicate.json().code).not.toBe("TRANSACTION_PENDING");
    const unmerge = await call(stranger, "DELETE", `/v1/transactions/${bank}/merge`);
    expect(unmerge.statusCode).toBe(404);
    const own409 = await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: bank });
    expect(own409.statusCode).toBe(409);
    for (const res of [named, asDuplicate, unmerge, own409])
      for (const id of [hand, bank, space.householdId, space.accountId])
        expect(leakText(res.body)).not.toContain(id);
    expect(await get(space, hand)).toMatchObject({ hidden: false, mergedInto: null });
  });

  for (const member of [
    { role: "viewer", scoped: false },
    { role: "advisor", scoped: false },
    { role: "editor", scoped: true },
  ])
    it(`a ${member.scoped ? "scoped " : ""}${member.role} can neither merge nor unmerge; nothing changes`, async () => {
      const { space, a, hand, bank, cafe } = await merged();
      const un = await callAs(space, member, "DELETE", `/v1/transactions/${bank}/merge`);
      expect(un.statusCode).toBe(403);
      const second = await manual(space, a, "-30.00", "2026-10-11");
      const mg = await callAs(space, member, "POST", `/v1/transactions/${second}/merge`, {
        duplicateId: bank,
      });
      expect(mg.statusCode).toBe(403);
      await runWorker(space.householdId);
      expect(await get(space, hand)).toMatchObject({ hidden: true, mergedInto: bank });
      expect(await get(space, second)).toMatchObject({ hidden: false, mergedInto: null });
      expect(await categoryOf(space, bank)).toMatchObject({ categoryId: cafe, source: "manual" });
    });
});

describe("sec778: money — the pending check and the carry under races and retries", () => {
  it("the bank posts while «Об'єднати» runs on the pending pair: the manual one is never merged into the «Очікує» row; afterwards one record, 70,00", async () => {
    for (let round = 0; round < 3; round++) {
      const { space, a, hand, bank, cafe } = await pendingPair();
      const [, res] = await Promise.all([
        imported(space, a, "-30.00", "2026-10-12", undefined, {
          replaces: { transactionId: bank, amount: Money.of("-30.00", "EUR") },
        }),
        call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: bank }),
      ]);
      expect([400, 409], res.body).toContain(res.statusCode);
      const { rows } = await db.owner.query<{ id: string }>(
        `SELECT id FROM transactions.transactions WHERE household_id = $1 AND source = 'imported' AND status = 'posted'`,
        [space.householdId],
      );
      const posted = rows[0]!.id;
      await runWorker(space.householdId);
      expect(await get(space, hand)).toMatchObject({ hidden: false, mergedInto: null });
      expect(await get(space, bank)).toMatchObject({ hidden: true, mergedInto: posted });
      expect(await balance(space, a)).toBe("40");
      const ok = await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: posted });
      expect(ok.statusCode, ok.body).toBe(200);
      await runWorker(space.householdId);
      expect(await balance(space, a)).toBe("70");
      expect(await inCategory(space, cafe)).toEqual({ ids: [posted], expense: "-30" });
    }
  });

  it("the carry run twice at the merge's version (the import's run after the apply, then its job) — «Роз'єднати» still takes the category off", async () => {
    const { space, hand, bank, cafe } = await merged();
    const mergeVersion = await versionOf(hand);
    await createImportCategoryCarry(db.databases.for("categorization"))(space.householdId, {
      transactionId: bank,
      duplicateId: hand,
      actorAccountId: space.accountId,
      mergeVersion,
    });
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
  });

  it("a re-merge's carry job applied before the earlier unmerge's job (a retry, a slow job) keeps the pair's carry: the last «Роз'єднати» still takes the category off", async () => {
    const { space, hand, bank, cafe } = await merged();
    expect((await call(space, "DELETE", `/v1/transactions/${hand}/merge`)).statusCode).toBe(200);
    expect(
      (await call(space, "POST", `/v1/transactions/${bank}/merge`, { duplicateId: hand })).statusCode,
    ).toBe(200);
    const remerge = await versionOf(hand);
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    // The re-merge's job runs first; the earlier unmerge's job (now stale) and the last unmerge's job after it.
    await createImportCategoryCarry(db.databases.for("categorization"))(space.householdId, {
      transactionId: bank,
      duplicateId: hand,
      actorAccountId: space.accountId,
      mergeVersion: remerge,
    });
    await runWorker(space.householdId);
    expect(await get(space, hand)).toMatchObject({ hidden: false, mergedInto: null });
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null, source: "none" });
    expect(await inCategory(space, cafe)).toEqual({ ids: [hand], expense: "-30" });
  });

  it("merge, unmerge and merge again at once from both sides, then the worker: the category counts the expense once, the record matches the rows", async () => {
    for (let round = 0; round < 3; round++) {
      const { space, a, hand, bank, cafe } = await merged();
      await Promise.all([
        call(space, "DELETE", `/v1/transactions/${hand}/merge`),
        call(space, "POST", `/v1/transactions/${bank}/merge`, { duplicateId: hand }),
        call(space, "DELETE", `/v1/transactions/${bank}/merge`),
      ]);
      await Promise.all([runWorker(space.householdId), runWorker(space.householdId)]);
      const now = await get(space, hand);
      const cat = await categoryOf(space, bank);
      const listed = await inCategory(space, cafe);
      if (now.mergedInto === bank) {
        expect(cat).toMatchObject({ categoryId: cafe });
        expect(listed).toEqual({ ids: [bank], expense: "-30" });
        expect(await balance(space, a)).toBe("70");
      } else {
        expect(cat).toMatchObject({ categoryId: null, source: "none" });
        expect(listed).toEqual({ ids: [hand], expense: "-30" });
        expect(await balance(space, a)).toBe("40");
      }
    }
  });
});
