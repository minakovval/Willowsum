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
import { createBudgetAccounts } from "../src/modules/budget/index.ts";
import { createCashflowServices } from "../src/modules/cashflow/index.ts";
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
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import {
  createTransferMatchingServices,
  createTransferProposalSides,
} from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FIN-03@PoC FR 14, AC20: a loan payment — an inflow on a «Кредит» account: a confirmed pair of a transfer from an own
 * account, or an operation of the loan's account entered by hand — is split into the interest (spending in «Відсотки за
 * кредитами») and the debt's decrease («Погашення боргу»), as `GET /v1/cashflow` shows it, through the real API on a real
 * PostgreSQL with the real accounts, liabilities, ledger, transactions, transfer-matching, categorization and cashflow
 * modules. Every name and amount is synthetic; the clock is the test's own.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-19";
const clock = { now: () => Date.parse(`${TODAY}T10:00:00Z`) };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
testTelemetryForFile();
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
        goals: createGoalsServices({
          accounts,
          ledger,
          transactions: lookup,
          audit,
          clock,
          newId: randomUUID,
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

async function loan(space: Space, debt: string, annualRate: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "loan",
    name: "Синтетичний кредит",
    balance: eur(debt),
    balanceDate: "2026-01-01",
    monthlyPayment: "800.00",
    annualRate,
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

/** The proposals of the space: [debit id, credit id]. */
async function proposals(space: Space): Promise<[string, string][]> {
  const res = await call(space, "GET", "/v1/transfer-proposals");
  expect(res.statusCode, res.body).toBe(200);
  return (
    res.json().items as { outflow: { transactionId: string }; inflow: { transactionId: string } }[]
  ).map((p) => [p.outflow.transactionId, p.inflow.transactionId]);
}

async function confirmPair(space: Space, outflow: string, inflow: string): Promise<void> {
  const res = await call(space, "POST", `/v1/transactions/${outflow}/transfer`, { counterpartId: inflow });
  expect(res.statusCode, res.body).toBe(200);
  await runWorker(space.householdId);
}

async function month(space: Space, period: string) {
  const view = await cashflow(space, "month", period);
  const m = view.months[0] as { expenses: unknown; income: unknown; debtRepayment: unknown };
  return {
    expenses: m.expenses,
    income: m.income,
    debtRepayment: m.debtRepayment,
    withoutRate: view.loansWithoutRate,
  };
}

describe("FIN-03@PoC FR 14: a loan payment is split into the interest and the debt's decrease", () => {
  it("FIN-03@PoC AC20: «Кредит» 30 000,00 € at 6 %, «Підтвердити» on the pair of the month's first transfer of 800,00 € — 150,00 € spending, the debt lowered by 650,00 € (the next month's interest is on 29 350,00 €); before the confirmation nothing is spending", async () => {
    const space = await newSpace();
    const current = await account(space);
    const credit = await loan(space, "30000.00", "6");
    // The debit from the own account and the credit on the loan: a proposed pair (FR 5), not marked automatically.
    const out = await tx(space, current, "-800.00", "2026-09-05", null);
    const into = await tx(space, credit, "800.00", "2026-09-05", null);
    expect(await proposals(space)).toEqual([[out, into]]);
    // FR 14: until the pair is confirmed, the debit is not spending and nothing is split.
    expect(await month(space, "2026-09")).toMatchObject({
      expenses: eur("0"),
      income: eur("0"),
      debtRepayment: eur("0"),
    });
    await confirmPair(space, out, into);
    // 30 000,00 × 6 % ÷ 12 = 150,00 € of interest; the rest, 650,00 €, lowers the debt.
    expect(await month(space, "2026-09")).toMatchObject({
      expenses: eur("150"),
      income: eur("0"),
      debtRepayment: eur("650"),
      withoutRate: [],
    });
    // The debt is 29 350,00 € now: October's first payment (an operation of the loan's account entered by hand) pays
    // 29 350,00 × 6 % ÷ 12 = 146,75 € of interest.
    await tx(space, credit, "800.00", "2026-10-05", null);
    expect(await month(space, "2026-10")).toMatchObject({
      expenses: eur("146.75"),
      debtRepayment: eur("653.25"),
    });
  });

  it("FIN-03@PoC FR 14: a payment less than the interest — the whole interest is spending and its unpaid part is added to the debt; another payment of the month lowers the debt in full", async () => {
    const space = await newSpace();
    const credit = await loan(space, "30000.00", "6");
    // 100,00 € against 150,00 € of interest: 150,00 € spending, the debt grows by 50,00 €; then 300,00 € lowers it in full.
    await tx(space, credit, "100.00", "2026-09-05", null);
    await tx(space, credit, "300.00", "2026-09-20", null);
    expect(await month(space, "2026-09")).toMatchObject({
      expenses: eur("150"),
      debtRepayment: eur("250"),
    });
    // October: the debt before is 30 000 − 400 + 150 = 29 750,00 € — interest 148,75 €.
    await tx(space, credit, "800.00", "2026-10-05", null);
    expect(await month(space, "2026-10")).toMatchObject({ expenses: eur("148.75") });
  });

  it("FIN-03@PoC FR 14: the bank's interest operation of the month (imported, in «Відсотки за кредитами») replaces the calculation; when it appears later the calculated interest is cancelled and the whole payment lowers the debt (FLW-19@PoC FR 6)", async () => {
    const space = await newSpace();
    const credit = await loan(space, "30000.00", "6");
    await tx(space, credit, "800.00", "2026-09-05", null);
    expect(await month(space, "2026-09")).toMatchObject({ expenses: eur("150"), debtRepayment: eur("650") });
    // The bank's own interest of September arrives afterwards — as an import writes it: source «imported», category
    // «Відсотки за кредитами» from the bank.
    const bank = await tx(space, credit, "-148.20", "2026-09-30", null);
    await db.owner.query(
      `UPDATE transactions.transactions SET source = 'imported' WHERE household_id = $1 AND id = $2`,
      [space.householdId, bank],
    );
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'bank')`,
      [space.householdId, bank, await category(space, "Відсотки за кредитами")],
    );
    expect(await month(space, "2026-09")).toMatchObject({
      expenses: eur("148.2"),
      debtRepayment: eur("800"),
    });
  });

  it("FIN-03@PoC FR 14: the split is in the loan's currency — a transfer from a UAH account counts as the amount credited to the EUR loan", async () => {
    const space = await newSpace();
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ('2026-09-05', 'EUR', '43.5', 'NBU', now())
       ON CONFLICT DO NOTHING`,
    );
    const hryvnia = await account(space, "current", "UAH");
    const credit = await loan(space, "30000.00", "6");
    // 35 000,00 UAH leave; the bank credits 800,00 € to the loan (its own rate, not 43,50).
    const res = await post(space, "/v1/transactions/transfers", {
      fromAccountId: hryvnia,
      toAccountId: credit,
      amount: { amount: "35000.00", currency: "UAH" },
      received: eur("800.00"),
      date: "2026-09-05",
    });
    expect(res.statusCode, res.body).toBe(201);
    await runWorker(space.householdId);
    // 30 000,00 × 6 % ÷ 12 = 150,00 € of interest from the 800,00 € credited (not from 35 000,00 UAH at any rate).
    expect(await month(space, "2026-09")).toMatchObject({
      expenses: eur("150"),
      debtRepayment: eur("650"),
      withoutRate: [],
    });
  });
});
