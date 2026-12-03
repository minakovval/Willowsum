import { randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import {
  createAccountDirectory,
  createAccountList,
  createAccountsServices,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createBudgetCategoryUsage,
  createBudgetServices,
  type BudgetServices,
} from "../src/modules/budget/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createMerchantDirectory, createMerchantsServices } from "../src/modules/merchants/index.ts";
import {
  createRecurringCategoryUsage,
  createRecurringHistory,
  createRecurringServices,
} from "../src/modules/recurring/index.ts";
import {
  createBudgetTransactions,
  createTransactionHistory,
  createTransactionLookup,
  createTransactionsServices,
  createTransactionTexts,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FLW-38@PoC (wave 2 row 149, the server part of S-135 «Підсумок періоду»): `GET /v1/budget/periods/{period}/summary` —
 * a finished month's income and expenses against the snapshot's plan, the net flow, the savings rate and the month's
 * regular payments with their status, through the real API on a real PostgreSQL with the real categories, accounts,
 * transactions, categorization, recurring and fx-rates modules. Every name and amount is synthetic; the clock is the
 * test's own (the budget starts on 1 October 2026, «today» is 18 November 2026, Kyiv).
 */
const WEB = "http://localhost:5173";
const at = (date: string) => Date.parse(`${date}T10:00:00Z`);
const TODAY = "2026-11-18";
let now = at(TODAY);
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let budgetServices: BudgetServices;
/** Release flags switched off for the space while a test runs. */
const flagsOff = new Set<string>();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PUT" | "PATCH",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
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

const eur = (amount: string) => ({ amount, currency: "EUR" });

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

async function account(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний поточний",
    balance: eur("9000.00"),
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function category(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

/** A transaction of the account in `categoryName` (null — «Без категорії»). */
async function spend(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  categoryName: string | null,
): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: eur(amount),
    date,
    counterparty: "Синтетичний продавець",
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  if (categoryName !== null) {
    const set = await call(space, "PUT", `/v1/transactions/${id}/category`, {
      categoryId: await category(space, categoryName),
    });
    expect(set.statusCode, set.body).toBe(200);
  }
  return id;
}

/** A regular payment added by hand on 1 October (so its October charges are its own). */
async function payment(space: Space, body: Record<string, unknown>): Promise<string> {
  const res = await call(space, "POST", "/v1/recurring/payments", {
    type: "expense",
    frequency: "month",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  await db.owner.query(
    `UPDATE recurring.payments SET created_on = '2026-10-01' WHERE household_id = $1 AND id = $2`,
    [space.householdId, id],
  );
  return id;
}

/** The budget from 1 October 2026 (created on that day). */
async function octoberBudget(space: Space, body: Record<string, unknown>) {
  now = at("2026-10-01");
  try {
    const res = await call(space, "POST", "/v1/budget", { firstPeriod: "2026-10", ...body });
    expect(res.statusCode, res.body).toBe(201);
  } finally {
    now = at(TODAY);
  }
}

const summaryUrl = (period: string) => `/v1/budget/periods/${period}/summary`;

interface Summary {
  period: string;
  currency: string;
  window: { from: string; to: string };
  income: { actual: Money; plan: Money; difference: Money };
  expenses: { actual: Money; plan: Money; difference: Money };
  netFlow: Money;
  savingsRate: string | null;
  regularPayments: {
    count: number;
    paid: number;
    late: number;
    missed: number;
    items: {
      paymentId: string;
      categoryId: string | null;
      dueOn: string;
      expected: Money;
      status: string;
      paidOn: string | null;
      overdueDays: number | null;
    }[];
  } | null;
  approximate: { nearestRateCount: number; unavailableCount: number };
}
type Money = { amount: string; currency: string };

async function summary(space: Space, period: string): Promise<Summary> {
  const res = await call(space, "GET", summaryUrl(period));
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Summary;
}

/** The exact decimal of an amount: «900» and «900.00» are one amount. */
const value = (m: Money) => ({ amount: new Decimal(m.amount).toFixed(2), currency: m.currency });

/**
 * The October of AC5: income 4 000 € («Зарплата»), limits 3 000 € («Продукти» 2 000 €, «Кафе і ресторани» 1 000 €),
 * spent 1 800 € + 1 200 € in them and 100 € «Без категорії» (outside the plan) — 3 100 € of expenses.
 */
async function october(space: Space) {
  const groceries = await category(space, "Продукти");
  const cafes = await category(space, "Кафе і ресторани");
  await octoberBudget(space, {
    incomePlan: eur("4000.00"),
    limits: [
      { categoryId: groceries, amount: eur("2000.00") },
      { categoryId: cafes, amount: eur("1000.00") },
    ],
  });
  const acc = await account(space);
  await spend(space, acc, "4000.00", "2026-10-03", "Зарплата");
  await spend(space, acc, "-150.00", "2026-10-10", "Продукти");
  await spend(space, acc, "-1650.00", "2026-10-20", "Продукти");
  await spend(space, acc, "-1200.00", "2026-10-15", "Кафе і ресторани");
  await spend(space, acc, "-100.00", "2026-10-22", null);
  return { acc, groceries, cafes };
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const recurring = createRecurringServices({
    history: createTransactionHistory(db.databases.for("transactions")),
    transactionCategories: createTransactionCategories(db.databases.for("categorization")),
    fx,
    merchants: createMerchantDirectory(db.databases.for("merchants")),
    accounts,
    categories: directory,
    audit,
    clock,
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled: async (_h: string, flag: string) => !flagsOff.has(flag) },
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx,
          audit,
          clock,
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
          categories: directory,
          flags: fakeFlags(),
        }),
        merchants: createMerchantsServices({
          transactions: createTransactionTexts(db.databases.for("transactions")),
          audit,
        }),
        categories: createCategoriesServices({
          audit,
          clock,
          newId: randomUUID,
          usage: [
            createBudgetCategoryUsage(db.databases.for("budget"), () => budgetServices),
            createRecurringCategoryUsage(db.databases.for("recurring")),
          ],
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
        }),
        recurring,
        budget: (budgetServices = createBudgetServices({
          planEnabled: async () => true,
          categories: directory,
          accounts: createAccountList(db.databases.for("accounts")),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          fx,
          audit,
          clock,
          newId: randomUUID,
          chargeHistory: createRecurringHistory(db.databases.for("recurring"), recurring),
        })),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

afterEach(() => {
  now = at(TODAY);
  flagsOff.clear();
});

describe("FLW-38@PoC FR 1 (security review of PR #681): «Підсумок періоду»", () => {
  it("FLW-38@PoC FR 1 (BUD-02 FR 10): an account switched out in «Рахунки бюджету» counts in no figure of the summary", async () => {
    const space = await newSpace();
    await october(space);
    const second = await account(space);
    await spend(space, second, "777.00", "2026-10-04", "Зарплата");
    await spend(space, second, "-333.00", "2026-10-09", "Продукти");
    await spend(space, second, "-55.00", "2026-10-11", null);
    const withBoth = await summary(space, "2026-10");
    expect(value(withBoth.income.actual)).toEqual(eur("4777.00"));
    expect(value(withBoth.expenses.actual)).toEqual(eur("3488.00"));
    const out = await call(space, "PUT", `/v1/budget/accounts/${second}`, { included: false });
    expect(out.statusCode, out.body).toBe(200);
    const s = await summary(space, "2026-10");
    expect(value(s.income.actual)).toEqual(eur("4000.00"));
    expect(value(s.expenses.actual)).toEqual(eur("3100.00"));
    expect(value(s.netFlow)).toEqual(eur("900.00"));
    expect(s.savingsRate).toBe("22.5");
  });

  it("FLW-38@PoC FR 1 (BUD-02 FR 11): the plan is the snapshot's — a later change of the limits and the income plan leaves the finished month's plan", async () => {
    const space = await newSpace();
    const { groceries } = await october(space);
    const before = await summary(space, "2026-10");
    const b = (await call(space, "GET", "/v1/budget")).json().budget;
    const changed = await call(space, "PATCH", "/v1/budget/plan", {
      version: b.version,
      incomePlan: eur("9999.00"),
      limits: [{ categoryId: groceries, amount: eur("5555.00") }],
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const after = await summary(space, "2026-10");
    expect(value(after.income.plan)).toEqual(eur("4000.00"));
    expect(value(after.expenses.plan)).toEqual(eur("3000.00"));
    expect(after).toEqual(before);
  });

  it("FLW-38@PoC FR 1 (isolation of the recurring reader): two spaces with a payment each — each reads its own charge only, and one space's transaction never pays the other's charge", async () => {
    const owner = await newSpace();
    const { groceries } = await october(owner);
    const ownersPayment = await payment(owner, {
      name: "Синтетична доставка",
      amount: eur("150.00"),
      anchorDate: "2026-10-10",
      categoryId: groceries,
    });
    const other = await newSpace();
    await octoberBudget(other, { incomePlan: eur("77.00") });
    const theirPayment = await payment(other, {
      name: "Синтетична доставка",
      amount: eur("150.00"),
      anchorDate: "2026-10-10",
      categoryId: await category(other, "Продукти"),
    });
    const theirs = await summary(other, "2026-10");
    // The owner's 150 € «Продукти» transaction of 10 October pays the owner's charge, never the other space's.
    expect(theirs.regularPayments!.items.map((c) => [c.paymentId, c.status, c.paidOn])).toEqual([
      [theirPayment, "overdue", null],
    ]);
    const mine = await summary(owner, "2026-10");
    expect(mine.regularPayments!.items.map((c) => [c.paymentId, c.status, c.paidOn])).toEqual([
      [ownersPayment, "paid", "2026-10-10"],
    ]);
    expect(leakText(JSON.stringify(theirs))).not.toContain(ownersPayment);
    expect(leakText(JSON.stringify(mine))).not.toContain(theirPayment);
  });

  it("FLW-38@PoC FR 1 (leak): the errors of the summary carry no sum, and a scoped member learns nothing of the month", async () => {
    const space = await newSpace();
    await october(space);
    for (const [url, principal] of [
      [summaryUrl("2026-11"), {}],
      [summaryUrl("2026-09"), {}],
      [summaryUrl("2026-10"), { role: "viewer", scoped: true }],
      [summaryUrl("2026-11"), { role: "viewer", scoped: true }],
      [summaryUrl("2026-09"), { role: "viewer", scoped: true }],
    ] as const) {
      const res = await call(space, "GET", url, undefined, principal);
      expect(res.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(leakText(res.body)).not.toMatch(/4000|3100|3000|900|22\.5/);
      if ("scoped" in principal) expect([res.statusCode, res.json().code]).toEqual([404, "NOT_FOUND"]);
    }
  });
});
