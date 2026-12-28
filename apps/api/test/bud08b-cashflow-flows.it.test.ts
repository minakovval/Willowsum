import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import {
  createAccountDirectory,
  createAccountList,
  createAccountsServices,
  createCreditAccounts,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createBudgetAccounts, createBudgetServices } from "../src/modules/budget/index.ts";
import { createCashflowServices, createPendingLoanPayments } from "../src/modules/cashflow/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalFlows, createGoalSpends, createGoalsServices } from "../src/modules/goals/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createBudgetTransactions,
  createCashflowMovements,
  createGoalTransactions,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import {
  createTransferMatchingServices,
  createTransferProposalSides,
} from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-08@poc b) (wave 2 row 37, gap before plan row 134), the rest of `GET /v1/cashflow`: contributions to goals (FR 5),
 * the loan payment's interest and «Погашення боргу» (FR 7), «Залишилось на рахунках» (FR 4) and the layer «з цілей»
 * (FR 10), through the real API on a real PostgreSQL with the real goals, accounts, liabilities, ledger and transactions
 * modules. Every name and amount is synthetic; the clock is the test's own.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-19";
/** A test may move «сьогодні» back to create a budget of an earlier month; it restores it. */
let today = TODAY;
const clock = { now: () => Date.parse(`${today}T10:00:00Z`) };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
testTelemetryForFile();
/** Release flags switched off for the space while a test runs (security review, #580). */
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
  method: "GET" | "POST" | "PUT",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const eur = (amount: string) => ({ amount, currency: "EUR" });

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    // Until nothing is left: a ledger event becomes a goals job on one pass, its hand-off on a later one.
    for (let i = 0; i < 50; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

async function account(space: Space, kind = "current", currency = "EUR"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind,
    name: `Синтетичний ${kind}`,
    balance: { amount: "50000.00", currency },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

const categoryIds = new Map<string, Map<string, string>>();
async function category(space: Space, name: string): Promise<string> {
  let ids = categoryIds.get(space.householdId);
  if (!ids) {
    const res = await call(space, "GET", "/v1/categories");
    expect(res.statusCode, res.body).toBe(200);
    ids = new Map(
      (res.json().groups as { categories: { id: string; name: string }[] }[]).flatMap((g) =>
        g.categories.map((c) => [c.name, c.id] as const),
      ),
    );
    categoryIds.set(space.householdId, ids);
  }
  expect(ids.get(name), name).toBeDefined();
  return ids.get(name)!;
}

/** A transaction of the account in `categoryName` (null — «Без категорії»). */
async function tx(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  categoryName: string | null,
  currency = "EUR",
): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    counterparty: "Синтетичний контрагент",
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

async function cashflow(space: Space, type: string, period: string) {
  const res = await call(space, "GET", `/v1/cashflow?type=${type}&period=${period}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  const transfers = createTransferProposalSides({
    candidates: createTransferCandidates(db.databases.for("transactions")),
    rates: (requests) => rates.rates(requests),
  });
  const pendingLoanPayments = createPendingLoanPayments({
    transfers,
    credit: createCreditAccounts(db.databases.for("accounts")),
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
          totals: createListTotals({ rates: officialDatedRates(rates), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          categories: directory,
          flags: fakeFlags(),
          rates: (requests) => rates.rates(requests),
        }),
        categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
        categorization: createCategorizationServices({ transactions: lookup, categories: directory, audit }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => rates.rates(requests),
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
          pendingLoanPayments,
        }),
        cashflow: createCashflowServices({
          categories: directory,
          budgetAccounts: createBudgetAccounts(
            db.databases.for("budget"),
            createAccountList(db.databases.for("accounts")),
          ),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          transfers,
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
        goals: createGoalsServices({
          accounts,
          ledger,
          transactions: lookup,
          audit,
          clock,
          newId: randomUUID,
          reads: {
            transactions: createGoalTransactions(db.databases.for("transactions")),
            fx,
            categorization: createTransactionCategories(db.databases.for("categorization")),
            categories: directory,
            pendingLoanPayments,
          },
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

const post = (space: Space, url: string, body: unknown) =>
  call(space, "POST", url, body, {}, { "idempotency-key": randomUUID() });

async function transfer(
  space: Space,
  fromAccountId: string,
  toAccountId: string,
  amount: string,
  date: string,
) {
  const res = await post(space, "/v1/transactions/transfers", {
    fromAccountId,
    toAccountId,
    amount: eur(amount),
    date,
    counterparty: "Синтетичний переказ",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
}

async function goal(space: Space, name: string, part?: Record<string, unknown>): Promise<string> {
  const res = await post(space, "/v1/goals", {
    template: "custom",
    name,
    target: eur("10000.00"),
    targetDate: "2027-12-01",
    ...(part ? { part } : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function contribute(space: Space, goalId: string, amount: string, date: string) {
  const res = await post(space, `/v1/goals/${goalId}/contributions`, { amount: eur(amount), date });
  expect(res.statusCode, res.body).toBe(201);
}

async function loan(space: Space, debt: string, annualRate: string, monthlyPayment: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "loan",
    name: "Іпотека",
    balance: eur(debt),
    balanceDate: "2026-01-01",
    annualRate,
    monthlyPayment,
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

describe("BUD-08@poc b: where the net flow went", () => {
  it("BUD-08@poc FR 2, FR 5, FR 4, AC4: a transfer to a goal's own account and a «Внести» mark are contributions; a transfer to a savings account without a goal is not; the rest is left on the accounts", async () => {
    const space = await newSpace();
    const current = await account(space);
    const tripAccount = await account(space, "savings");
    const plain = await account(space, "savings");
    const trip = await goal(space, "Відпустка", { kind: "account", accountId: tripAccount });
    const cushion = await goal(space, "Подушка");
    await tx(space, current, "6000.00", "2026-11-02", "Зарплата");
    await tx(space, current, "-4500.00", "2026-11-03", "Продукти");
    await transfer(space, current, tripAccount, "300.00", "2026-11-19");
    await transfer(space, current, plain, "1000.00", "2026-11-19");
    await contribute(space, cushion, "200.00", "2026-11-19");
    const view = await cashflow(space, "month", "2026-11");
    expect(view.months[0]).toMatchObject({
      income: eur("6000"),
      expenses: eur("4500"),
      netFlow: eur("1500"),
      savingsRate: "25.0",
      goalContributions: {
        total: eur("500"),
        goals: [
          { goalId: trip, amount: eur("300") },
          { goalId: cushion, amount: eur("200") },
        ],
      },
      investmentContributions: eur("0"),
      investmentWithdrawals: eur("0"),
      debtRepayment: eur("0"),
      leftOnAccounts: eur("1000"),
      fromGoals: eur("0"),
    });
    expect(view.totals).toMatchObject({
      goalContributions: { total: eur("500") },
      leftOnAccounts: eur("1000"),
    });
    expect(view.loansWithoutRate).toEqual([]);
  });

  it("BUD-08@poc AC2, FR 10: 2 900 € spent from the goal «Відпустка» in July is in July's spending and its layer «з цілей»; the year's rate counts all 12 months", async () => {
    const space = await newSpace();
    const current = await account(space);
    const vacation = await goal(space, "Відпустка", { kind: "marks", startAmount: "3000.00" });
    await tx(space, current, "6000.00", "2026-07-01", "Зарплата");
    await tx(space, current, "-100.00", "2026-07-02", "Продукти");
    const trip = await tx(space, current, "-2900.00", "2026-07-15", "Подорожі");
    await tx(space, current, "-500.00", "2026-10-02", "Продукти");
    await runWorker(space.householdId);
    const spent = await post(space, `/v1/goals/${vacation}/spends`, {
      transactions: [{ transactionId: trip, accountId: current }],
    });
    expect(spent.statusCode, spent.body).toBe(201);
    const view = await cashflow(space, "year", "2026");
    expect(view.view).toBe("monthly");
    expect(view.months).toHaveLength(12);
    const july = view.months[6];
    expect(july).toMatchObject({ month: "2026-07", expenses: eur("3000"), fromGoals: eur("2900") });
    expect(
      view.months.filter(
        (m: { fromGoals: unknown }) => JSON.stringify(m.fromGoals) !== JSON.stringify(eur("0")),
      ),
    ).toHaveLength(1);
    // (6 000 − 3 500) ÷ 6 000 over the 12 months; spending from goals is no contribution.
    expect(view.totals).toMatchObject({
      expenses: eur("3500"),
      savingsRate: "41.7",
      fromGoals: eur("2900"),
      goalContributions: { total: eur("0"), goals: [] },
    });
  });

  it("BUD-08@poc AC7, FR 7: «Іпотека» 120 000,00 € at 4,2 %, the month's first confirmed transfer 650,00 € — 420,00 € spending, 230,00 € «Погашення боргу», the rate not lowered by it", async () => {
    const space = await newSpace();
    const current = await account(space);
    const mortgage = await loan(space, "120000.00", "4.2", "650.00");
    await tx(space, current, "6000.00", "2026-09-01", "Зарплата");
    await transfer(space, current, mortgage, "650.00", "2026-09-05");
    // The second payment of the month lowers the debt in full.
    await transfer(space, current, mortgage, "100.00", "2026-09-20");
    const view = await cashflow(space, "month", "2026-09");
    expect(view.months[0]).toMatchObject({
      income: eur("6000"),
      expenses: eur("420"),
      netFlow: eur("5580"),
      savingsRate: "93.0",
      debtRepayment: eur("330"),
      leftOnAccounts: eur("5250"),
    });
    expect(view.loansWithoutRate).toEqual([]);
  });

  it("BUD-08@poc FR 7, FR 8: a debit proposed as a pair to «Іпотека» is no spending before the confirmation; one to another own account is", async () => {
    const space = await newSpace();
    const current = await account(space);
    const savings = await account(space, "savings");
    const mortgage = await loan(space, "120000.00", "4.2", "650.00");
    await tx(space, current, "-650.00", "2026-09-05", null);
    await tx(space, mortgage, "650.00", "2026-09-05", null);
    await tx(space, current, "-80.00", "2026-09-12", null);
    await tx(space, savings, "80.00", "2026-09-12", null);
    const view = await cashflow(space, "month", "2026-09");
    expect(view.months[0]).toMatchObject({ expenses: eur("80"), debtRepayment: eur("0") });
    // The sides on budget accounts: the debit to the loan and the one to the savings account.
    expect(view.unpairedTransfers).toBe(2);
  });

  it("BUD-02@poc FR 12, AC33, BUD-05@poc FR 10, AC17: the budget and «Подушка безпеки» count the same 180 € as «Грошовий потік» — the unconfirmed loan payment is in none of them", async () => {
    const space = await newSpace();
    const current = await account(space);
    const savings = await account(space, "savings");
    const mortgage = await loan(space, "120000.00", "4.2", "650.00");
    await tx(space, current, "-100.00", "2026-10-02", "Продукти");
    await tx(space, current, "-650.00", "2026-10-05", null);
    await tx(space, mortgage, "650.00", "2026-10-05", null);
    // A proposed pair that is not a loan's still counts by its category until confirmed.
    await tx(space, current, "-80.00", "2026-10-12", null);
    await tx(space, savings, "80.00", "2026-10-12", null);
    today = "2026-10-19";
    try {
      const made = await call(space, "POST", "/v1/budget", { firstPeriod: "2026-10" });
      expect(made.statusCode, made.body).toBe(201);
    } finally {
      today = TODAY;
    }
    const flow = await cashflow(space, "month", "2026-10");
    expect(flow.months[0]).toMatchObject({ expenses: eur("180") });
    const budget = await call(space, "GET", "/v1/budget/periods/2026-10");
    expect(budget.statusCode, budget.body).toBe(200);
    // No limits yet: the spending is all «Поза планом».
    expect(budget.json().outsidePlan.total).toEqual(eur("180"));
    const cushion = await call(space, "GET", "/v1/goals/emergency-average");
    expect(cushion.statusCode, cushion.body).toBe(200);
    expect(cushion.json()).toMatchObject({ average: eur("180"), months: 1 });
  });

  it("BUD-08@poc FR 7: a debit proposed as a pair to a loan closed since is still no spending", async () => {
    const space = await newSpace();
    const current = await account(space);
    const mortgage = await loan(space, "120000.00", "4.2", "650.00");
    await tx(space, current, "-650.00", "2026-09-05", null);
    await tx(space, mortgage, "650.00", "2026-09-05", null);
    const closed = await call(space, "POST", `/v1/accounts/${mortgage}/close`, {
      closedOn: TODAY,
      settlement: { kind: "adjustment" },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    await runWorker(space.householdId);
    const view = await cashflow(space, "month", "2026-09");
    expect(view.unpairedTransfers).toBe(1);
    expect(view.months[0]).toMatchObject({ expenses: eur("0"), debtRepayment: eur("0") });
  });

  it("BUD-08@poc FR 7, FR 8: another space's proposed pair and loan change nothing here", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const current = await account(mine);
    await tx(mine, current, "-650.00", "2026-09-05", null);
    const foreign = await account(other);
    const mortgage = await loan(other, "120000.00", "4.2", "650.00");
    await tx(other, foreign, "-650.00", "2026-09-05", null);
    await tx(other, mortgage, "650.00", "2026-09-05", null);
    const view = await cashflow(mine, "month", "2026-09");
    expect(view.months[0]).toMatchObject({ expenses: eur("650") });
    expect(view.unpairedTransfers).toBe(0);
    const theirs = await cashflow(other, "month", "2026-09");
    expect(theirs.months[0]).toMatchObject({ expenses: eur("0") });
    expect(theirs.unpairedTransfers).toBe(1);
  });

  it("BUD-08@poc FR 4, FR 12: a payment to the loan from a savings account outside the budget adds no interest spending and does not lower «Залишилось на рахунках»; one from the current account does", async () => {
    const space = await newSpace();
    const current = await account(space);
    const savings = await account(space, "savings");
    const mortgage = await loan(space, "120000.00", "4.2", "650.00");
    await tx(space, current, "6000.00", "2026-09-01", "Зарплата");
    await transfer(space, savings, mortgage, "650.00", "2026-09-05");
    const outside = await cashflow(space, "month", "2026-09");
    expect(outside.months[0]).toMatchObject({
      expenses: eur("0"),
      debtRepayment: eur("0"),
      leftOnAccounts: eur("6000"),
    });
    await transfer(space, current, mortgage, "100.00", "2026-09-20");
    const both = await cashflow(space, "month", "2026-09");
    // The savings payment was the month's first: it took the interest, so the current account's one is the principal only.
    expect(both.months[0]).toMatchObject({
      expenses: eur("0"),
      debtRepayment: eur("100"),
      leftOnAccounts: eur("5900"),
    });
  });

  it("BUD-08@poc FR 7, FR 12: the past payment of a loan closed later is still in the month it was made", async () => {
    const space = await newSpace();
    const current = await account(space);
    const mortgage = await loan(space, "120000.00", "4.2", "650.00");
    await tx(space, current, "6000.00", "2026-09-01", "Зарплата");
    await transfer(space, current, mortgage, "650.00", "2026-09-05");
    const closed = await call(space, "POST", `/v1/accounts/${mortgage}/close`, {
      closedOn: TODAY,
      settlement: { kind: "adjustment" },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    await runWorker(space.householdId);
    const view = await cashflow(space, "month", "2026-09");
    expect(view.months[0]).toMatchObject({
      expenses: eur("420"),
      debtRepayment: eur("230"),
    });
    expect(view.unavailableFlows).toEqual({ count: 0, months: [] });
  });

  it("BUD-08@poc EC4: a «Внести» mark in a currency with no rate is left out and counted in the month's unavailableFlows, the months with none are not listed", async () => {
    const space = await newSpace();
    const current = await account(space);
    const chf = await post(space, "/v1/goals", {
      template: "custom",
      name: "Франки",
      target: { amount: "10000.00", currency: "CHF" },
      targetDate: "2027-12-01",
    });
    expect(chf.statusCode, chf.body).toBe(201);
    const eurGoal = await goal(space, "Подушка");
    await tx(space, current, "6000.00", "2026-10-02", "Зарплата");
    await tx(space, current, "6000.00", "2026-11-02", "Зарплата");
    const noRate = await post(space, `/v1/goals/${chf.json().id}/contributions`, {
      amount: { amount: "50.00", currency: "CHF" },
      date: "2026-11-19",
    });
    expect(noRate.statusCode, noRate.body).toBe(201);
    await contribute(space, eurGoal, "200.00", "2026-11-19");
    const quarter = await cashflow(space, "quarter", "2026-Q4");
    expect(quarter.unavailableFlows).toEqual({ count: 1, months: [{ month: "2026-11", count: 1 }] });
    expect(
      quarter.months.map((m: { goalContributions: { total: unknown } }) => m.goalContributions.total),
    ).toEqual([eur("0"), eur("200"), eur("0")]);
    expect((await cashflow(space, "month", "2026-10")).unavailableFlows).toEqual({ count: 0, months: [] });
  });

  it("BUD-08@poc FR 7: «empty» is false when the month has a goal contribution but no transaction of a budget account", async () => {
    const space = await newSpace();
    await account(space);
    const g = await goal(space, "Відпустка");
    await contribute(space, g, "100.00", "2026-11-19");
    expect((await cashflow(space, "month", "2026-11")).empty).toBe(false);
    expect((await cashflow(space, "month", "2026-10")).empty).toBe(true);
  });

  it("BUD-08@poc FR 7: month by month on the real journal — 650,00 € a month on 120 000,00 € at 4,2 %: interest 420,00, 419,20, 418,39 €", async () => {
    const space = await newSpace();
    const current = await account(space);
    const mortgage = await loan(space, "120000.00", "4.2", "650.00");
    for (const date of ["2026-09-05", "2026-10-05", "2026-11-05"])
      await transfer(space, current, mortgage, "650.00", date);
    const months = (await cashflow(space, "ytd", "2026")).months.slice(8);
    expect(
      months.map((m: { expenses: unknown; debtRepayment: unknown }) => [m.expenses, m.debtRepayment]),
    ).toEqual([
      [eur("420"), eur("230")],
      [eur("419.2"), eur("230.8")],
      [eur("418.39"), eur("231.61")],
    ]);
    // A month alone gives the same: the earlier months' interest is read from the loan's opening.
    expect((await cashflow(space, "month", "2026-11")).months[0]).toMatchObject({ expenses: eur("418.39") });
  });

  it("BUD-08@poc FR 5: another space's goals, contributions and loans are not counted", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const current = await account(mine);
    await tx(mine, current, "1000.00", "2026-11-02", "Зарплата");
    const theirs = await account(other);
    const theirGoal = await goal(other, "Чужа ціль");
    await contribute(other, theirGoal, "700.00", "2026-11-19");
    const theirLoan = await loan(other, "50000.00", "6", "500.00");
    await transfer(other, theirs, theirLoan, "500.00", "2026-11-06");
    const view = await cashflow(mine, "month", "2026-11");
    expect(view.months[0]).toMatchObject({
      expenses: eur("0"),
      goalContributions: { total: eur("0"), goals: [] },
      debtRepayment: eur("0"),
      leftOnAccounts: eur("1000"),
    });
    expect((await cashflow(other, "month", "2026-11")).months[0]).toMatchObject({
      goalContributions: { total: eur("700") },
      debtRepayment: eur("250"),
      expenses: eur("250"),
    });
  });
});

describe("BUD-08@poc b: security review #642", () => {
  it("BUD-08@poc «Права доступу»: a scoped member — not found, with no goal, loan or sum of part b in the answer", async () => {
    const s = await newSpace();
    const current = await account(s);
    const g = await goal(s, "Таємна ціль");
    await contribute(s, g, "777.00", "2026-11-19");
    const l = await loan(s, "50000.00", "6", "500.00");
    await transfer(s, current, l, "500.00", "2026-11-06");
    for (const role of ["viewer", "editor"]) {
      const r = await call(s, "GET", "/v1/cashflow?type=month&period=2026-11", undefined, {
        role,
        scoped: true,
      });
      expect(r.statusCode).toBe(404);
      expect(leakText(r.body)).not.toContain(g);
      expect(leakText(r.body)).not.toContain(l);
      expect(leakText(r.body)).not.toContain("777");
      expect(leakText(r.body)).not.toContain("250");
    }
  });

  it("BUD-08@poc FR 5: a hidden or merged transfer to a goal's own account is not a contribution", async () => {
    const s = await newSpace();
    const current = await account(s);
    const own = await account(s, "savings");
    const g = await goal(s, "Власний рахунок", { kind: "account", accountId: own });
    await tx(s, current, "1000.00", "2026-11-02", "Зарплата");
    await transfer(s, current, own, "300.00", "2026-11-19");
    await transfer(s, current, own, "200.00", "2026-11-19");
    expect((await cashflow(s, "month", "2026-11")).months[0].goalContributions).toEqual({
      total: eur("500"),
      goals: [{ goalId: g, amount: eur("500") }],
    });
    const hide = await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true
        WHERE household_id = $1 AND account_id = $2 AND transfer_id IS NOT NULL AND amount = -300`,
      [s.householdId, current],
    );
    expect(hide.rowCount).toBe(1);
    const merge = await db.owner.query(
      `UPDATE transactions.transactions SET merged_into = id
        WHERE household_id = $1 AND account_id = $2 AND transfer_id IS NOT NULL AND amount = -200`,
      [s.householdId, current],
    );
    expect(merge.rowCount).toBe(1);
    expect((await cashflow(s, "month", "2026-11")).months[0].goalContributions).toEqual({
      total: eur("0"),
      goals: [],
    });
  });

  it("BUD-08@poc FR 7: a hidden or merged operation of a loan's account is not a payment", async () => {
    const s = await newSpace();
    const current = await account(s);
    await tx(s, current, "1000.00", "2026-10-02", "Зарплата");
    const l = await loan(s, "50000.00", "6", "500.00");
    const pay = async (date: string) => {
      const r = await call(s, "POST", "/v1/transactions", {
        accountId: l,
        amount: eur("500.00"),
        date,
        counterparty: "x",
      });
      expect(r.statusCode, r.body).toBe(201);
      return r.json().id as string;
    };
    const a = await pay("2026-10-05");
    const b = await pay("2026-11-05");
    await runWorker(s.householdId);
    expect((await cashflow(s, "month", "2026-10")).months[0]).toMatchObject({
      expenses: eur("250"),
      debtRepayment: eur("250"),
    });
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true WHERE household_id = $1 AND id = $2`,
      [s.householdId, a],
    );
    await db.owner.query(
      `UPDATE transactions.transactions SET merged_into = id WHERE household_id = $1 AND id = $2`,
      [s.householdId, b],
    );
    for (const m of ["2026-10", "2026-11"])
      expect((await cashflow(s, "month", m)).months[0]).toMatchObject({
        expenses: eur("0"),
        debtRepayment: eur("0"),
      });
  });

  it("BUD-08@poc FR 7: a payment to a credit card is not «Погашення боргу» and adds no interest spending", async () => {
    const s = await newSpace();
    const current = await account(s);
    await tx(s, current, "1000.00", "2026-11-02", "Зарплата");
    const res = await call(s, "POST", "/v1/accounts", {
      kind: "credit-card",
      name: "Картка",
      balance: eur("3000.00"),
      balanceDate: "2026-01-01",
      annualRate: "24",
    });
    expect(res.statusCode, res.body).toBe(201);
    await runWorker(s.householdId);
    await transfer(s, current, res.json().id as string, "200.00", "2026-11-06");
    const v = await cashflow(s, "month", "2026-11");
    expect(v.months[0]).toMatchObject({
      expenses: eur("0"),
      debtRepayment: eur("0"),
      leftOnAccounts: eur("1000"),
    });
    expect(v.loansWithoutRate).toEqual([]);
  });
});

describe("BUD-08@poc b: «Оновити залишок» (security review #642, round 3)", () => {
  it("BUD-08@poc FR 7: after «Оновити залишок» on the loan the carried interest is not added again — December 418,39 €; another space's update is not read", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const current = await account(space);
    const mortgage = await loan(space, "120000.00", "4.2", "650.00");
    const theirs = await account(other);
    const theirLoan = await loan(other, "120000.00", "4.2", "650.00");
    for (const date of ["2026-09-05", "2026-10-05"]) {
      await transfer(space, current, mortgage, "650.00", date);
      await transfer(other, theirs, theirLoan, "650.00", date);
    }
    // The bank's debt: 120 000 + 420,00 + 419,20 − 1 300 = 119 539,20 (the journal had 118 700,00).
    const up = await post(space, `/v1/accounts/${mortgage}/balance`, { balance: eur("119539.20") });
    expect(up.statusCode, up.body).toBe(200);
    await runWorker(space.householdId);
    const now = clock.now;
    clock.now = () => Date.parse("2026-12-10T10:00:00Z");
    try {
      await transfer(space, current, mortgage, "650.00", "2026-12-05");
      await transfer(other, theirs, theirLoan, "650.00", "2026-12-05");
      expect((await cashflow(space, "month", "2026-12")).months[0]).toMatchObject({
        expenses: eur("418.39"),
        debtRepayment: eur("231.61"),
      });
      // No update in the other space: its carry stays — (118 700 + 839,20) × 4,2 % ÷ 12 = 418,39 as well, on the journal.
      expect((await cashflow(other, "month", "2026-12")).months[0]).toMatchObject({
        expenses: eur("418.39"),
        debtRepayment: eur("231.61"),
      });
    } finally {
      clock.now = now;
    }
  });
});

describe("IMP-03@poc FR 9: an exchange in the cash flow (security review #688)", () => {
  it("IMP-03@poc FR 9: a confirmed exchange between two wallets of a goal's own account is not a contribution to the goal", async () => {
    const s = await newSpace();
    const res = await call(s, "POST", "/v1/accounts", {
      kind: "current",
      name: "Синтетична мультивалютна",
      balance: { amount: "100.00", currency: "EUR" },
      balanceDate: "2026-01-01",
      extraCurrencies: [{ amount: "5000.00", currency: "UAH", date: "2026-01-01" }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const card = res.json().id as string;
    await runWorker(s.householdId);
    const g = await goal(s, "Власний рахунок", { kind: "account", accountId: card });
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ('2026-11-19', 'EUR', '44.5', 'NBU', now())
       ON CONFLICT DO NOTHING`,
    );
    const out = await tx(s, card, "-1000.00", "2026-11-19", null, "UAH");
    const into = await tx(s, card, "22.50", "2026-11-19", null, "EUR");
    const proposals = await call(s, "GET", "/v1/transfer-proposals");
    expect(proposals.json().items).toMatchObject([{ pairKind: "exchange" }]);
    const marked = await call(s, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
    expect(marked.statusCode, marked.body).toBe(200);
    await runWorker(s.householdId);
    const month = (await cashflow(s, "month", "2026-11")).months[0];
    expect(month.goalContributions).toEqual({ total: eur("0"), goals: [] });
    void g;
  });
});
