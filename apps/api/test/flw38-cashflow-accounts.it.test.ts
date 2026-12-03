import { randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  createCreditAccounts,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createBudgetAccounts, createBudgetServices } from "../src/modules/budget/index.ts";
import { createCashflowServices } from "../src/modules/cashflow/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalFlows, createGoalSpends } from "../src/modules/goals/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createBudgetTransactions,
  createCashflowMovements,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferProposalSides } from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FLW-38@PoC AC5 with BUD-02@PoC FR 10 (#682, item 3): «Грошовий потік» (`GET /v1/cashflow`) and «Підсумок періоду»
 * (`GET /v1/budget/periods/{period}/summary`) count the same accounts — those of «Рахунки бюджету» — so a finished
 * month's income, expenses and net flow are one figure on both. Through the real API on a real PostgreSQL with the
 * real modules; every name and amount is synthetic; the clock is the test's own (the budget starts on 1 October 2026,
 * «today» is 18 November 2026, Kyiv).
 */
const WEB = "http://localhost:5173";
const at = (date: string) => Date.parse(`${date}T10:00:00Z`);
let now = at("2026-11-18");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown) {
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

type Money = { amount: string; currency: string };
const eur = (amount: string) => ({ amount, currency: "EUR" });
/** The exact decimal of an amount: «900» and «900.00» are one amount. */
const value = (m: Money) => ({ amount: new Decimal(m.amount).toFixed(2), currency: m.currency });

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

async function account(space: Space, kind: string, name: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind,
    name,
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
) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: eur(amount),
    date,
    counterparty: "Синтетичний продавець",
  });
  expect(res.statusCode, res.body).toBe(201);
  if (categoryName !== null) {
    const set = await call(space, "PUT", `/v1/transactions/${res.json().id as string}/category`, {
      categoryId: await category(space, categoryName),
    });
    expect(set.statusCode, set.body).toBe(200);
  }
}

/** The October of AC5 on the first account: income 4 000 €, expenses 3 100 € (100 € of them «Без категорії»). */
async function october(space: Space): Promise<void> {
  const groceries = await category(space, "Продукти");
  now = at("2026-10-01");
  try {
    const res = await call(space, "POST", "/v1/budget", {
      firstPeriod: "2026-10",
      incomePlan: eur("4000.00"),
      limits: [{ categoryId: groceries, amount: eur("2000.00") }],
    });
    expect(res.statusCode, res.body).toBe(201);
  } finally {
    now = at("2026-11-18");
  }
  const acc = await account(space, "current", "Синтетичний поточний");
  await spend(space, acc, "4000.00", "2026-10-03", "Зарплата");
  await spend(space, acc, "-1800.00", "2026-10-10", "Продукти");
  await spend(space, acc, "-1200.00", "2026-10-15", "Кафе і ресторани");
  await spend(space, acc, "-100.00", "2026-10-22", null);
}

/** One more account's October: income 777 €, expenses 388 €. */
async function second(space: Space, kind: string): Promise<string> {
  const acc = await account(space, kind, "Синтетичний другий");
  await spend(space, acc, "777.00", "2026-10-04", "Зарплата");
  await spend(space, acc, "-333.00", "2026-10-09", "Продукти");
  await spend(space, acc, "-55.00", "2026-10-11", null);
  return acc;
}

async function switchAccount(space: Space, accountId: string, included: boolean): Promise<void> {
  const res = await call(space, "PUT", `/v1/budget/accounts/${accountId}`, { included });
  expect(res.statusCode, res.body).toBe(200);
}

/** October's income, expenses and net flow on both screens. */
async function figures(space: Space) {
  const s = await call(space, "GET", "/v1/budget/periods/2026-10/summary");
  expect(s.statusCode, s.body).toBe(200);
  const summary = s.json();
  const c = await call(space, "GET", "/v1/cashflow?type=month&period=2026-10");
  expect(c.statusCode, c.body).toBe(200);
  const month = c.json().months[0];
  return {
    summary: {
      income: value(summary.income.actual),
      expenses: value(summary.expenses.actual),
      netFlow: value(summary.netFlow),
    },
    cashflow: { income: value(month.income), expenses: value(month.expenses), netFlow: value(month.netFlow) },
  };
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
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
          fx,
          audit,
          clock,
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(rates), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          categories: directory,
          flags: fakeFlags(),
        }),
        categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
        }),
        budget: createBudgetServices({
          planEnabled: async () => true,
          categories: directory,
          accounts: createAccountList(db.databases.for("accounts")),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          fx,
          audit,
          clock,
          newId: randomUUID,
        }),
        cashflow: createCashflowServices({
          categories: directory,
          budgetAccounts: createBudgetAccounts(
            db.databases.for("budget"),
            createAccountList(db.databases.for("accounts")),
          ),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          transfers: createTransferProposalSides({
            candidates: createTransferCandidates(db.databases.for("transactions")),
            rates: (requests) => rates.rates(requests),
          }),
          fx,
          movements: createCashflowMovements(db.databases.for("transactions")),
          goals: {
            ...createGoalFlows(db.databases.for("goals")),
            ...createGoalSpends(db.databases.for("goals")),
          },
          credit: createCreditAccounts(db.databases.for("accounts")),
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          ledger,
          clock,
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

describe("FLW-38@PoC AC5 (#682 item 3): «Грошовий потік» counts the accounts of «Рахунки бюджету»", () => {
  it("FLW-38@PoC AC5 (BUD-02 FR 10): a current account switched out — /v1/cashflow and the period summary report the same income, expenses and net flow", async () => {
    const space = await newSpace();
    await october(space);
    const acc = await second(space, "current");
    const both = await figures(space);
    expect(both.summary).toEqual({
      income: eur("4777.00"),
      expenses: eur("3488.00"),
      netFlow: eur("1289.00"),
    });
    expect(both.cashflow).toEqual(both.summary);

    await switchAccount(space, acc, false);
    const out = await figures(space);
    expect(out.summary).toEqual({ income: eur("4000.00"), expenses: eur("3100.00"), netFlow: eur("900.00") });
    expect(out.cashflow).toEqual(out.summary);

    await switchAccount(space, acc, true);
    expect((await figures(space)).cashflow).toEqual(both.summary);
  });

  it("FLW-38@PoC AC5 (BUD-02 FR 10): a savings account switched in counts on both, as it is left out of both by default", async () => {
    const space = await newSpace();
    await october(space);
    const acc = await second(space, "savings");
    const byDefault = await figures(space);
    expect(byDefault.summary).toEqual({
      income: eur("4000.00"),
      expenses: eur("3100.00"),
      netFlow: eur("900.00"),
    });
    expect(byDefault.cashflow).toEqual(byDefault.summary);

    await switchAccount(space, acc, true);
    const included = await figures(space);
    expect(included.summary).toEqual({
      income: eur("4777.00"),
      expenses: eur("3488.00"),
      netFlow: eur("1289.00"),
    });
    expect(included.cashflow).toEqual(included.summary);
  });
});
