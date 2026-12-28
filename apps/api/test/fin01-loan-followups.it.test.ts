import { randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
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
import {
  createBudgetAccounts,
  createBudgetObligations,
  createBudgetServices,
  type BudgetObligations,
} from "../src/modules/budget/index.ts";
import {
  createCashflowServices,
  createLoanInterest,
  createPendingLoanPayments,
  type CashflowPorts,
} from "../src/modules/cashflow/index.ts";
import { createDebtPayoffServices } from "../src/modules/debt-payoff/index.ts";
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
  createAccountPayments,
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
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FIN-01@poc FR 26 follow-ups of #849: the interest calculated on a loan's payments (module cashflow, read time) is the
 * same everywhere the debt or the spending is used — «Борги» (BUD-19, module debt-payoff), closing the loan (FIN-12 FR 7)
 * and «Оновити залишок» (FIN-12 FR 14), and the budget's actuals of «Відсотки за кредитами» (BUD-02 FR 9, BUD-03 FR 2,
 * FR 10; lead decision 2026-11-30) — through the real API on a real PostgreSQL. Every name and amount is synthetic; the
 * clock is the test's own.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-19";
let today = TODAY;
const clock = { now: () => Date.parse(`${today}T10:00:00Z`) };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
testTelemetryForFile();
const flagsOff = new Set<string>();
/** #588 item 3: the live `BudgetObligations` with the loans' debt (ledger and the calculated interest). */
let obligations: BudgetObligations;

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
  method: "GET" | "POST" | "PUT" | "DELETE",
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
  const cashflowPorts: CashflowPorts = {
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
  };
  const loanInterest = createLoanInterest(cashflowPorts);
  obligations = createBudgetObligations({
    recurring: { chargesIn: async () => [] },
    credit: createCreditAccounts(db.databases.for("accounts")),
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    payments: createAccountPayments(db.databases.for("transactions")),
    fx,
    debts: { ledger, interest: loanInterest },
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
          loanInterest,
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
        cashflow: createCashflowServices({ ...cashflowPorts, clock }),
        debtPayoff: createDebtPayoffServices({
          accounts: createCreditAccounts(db.databases.for("accounts")),
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          ledger,
          fx,
          audit,
          clock,
          newId: randomUUID,
          loanInterest,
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
          // No regular payments (the real ones are in BUD-03's tests); the loans' port is the live one.
          obligations,
          loanInterest,
          pendingLoanPayments: createPendingLoanPayments(cashflowPorts),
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

afterEach(() => {
  today = TODAY;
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

/** An API amount in cents, as a string (the API answers unrounded decimals). */
const cents = (m: { amount: string } | null | undefined) =>
  m == null ? null : new Decimal(m.amount).times(100).toFixed(0);

/** The loan's debt as «Рахунки» shows it, in cents: the account, its row, and the «Кредити» header. */
async function debt(space: Space, loanId: string) {
  const view = await call(space, "GET", `/v1/accounts/${loanId}`);
  expect(view.statusCode, view.body).toBe(200);
  const rows = await call(space, "GET", "/v1/accounts?group=credit");
  expect(rows.statusCode, rows.body).toBe(200);
  const row = (rows.json().items as { id: string; loan: { debt: { amount: string } } | null }[]).find(
    (r) => r.id === loanId,
  );
  const summary = await call(space, "GET", "/v1/accounts/summary");
  expect(summary.statusCode, summary.body).toBe(200);
  return {
    account: cents(view.json().loan.debt),
    row: cents(row?.loan?.debt),
    header: cents(summary.json().credit.loanDebt.total),
  };
}
const debtIs = (value: string) => ({ account: value, row: value, header: value });

/** The month's figures of «Грошовий потік», in cents. */
async function monthCents(space: Space, period: string) {
  const m = await month(space, period);
  return {
    expenses: cents(m.expenses as { amount: string }),
    debtRepayment: cents(m.debtRepayment as { amount: string }),
  };
}

/** Marks a transaction as the bank's own interest operation, as an import writes it. */
async function asBankInterest(space: Space, id: string): Promise<void> {
  await db.owner.query(
    `UPDATE transactions.transactions SET source = 'imported' WHERE household_id = $1 AND id = $2`,
    [space.householdId, id],
  );
  await db.owner.query(
    `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
     VALUES ($1, $2, $3, 'bank')`,
    [space.householdId, id, await category(space, "Відсотки за кредитами")],
  );
}

/** The space's journal entries of a type, oldest first. */
async function entries(space: Space, type: string) {
  const { rows } = await db.owner.query<{ id: string; operation_date: string }>(
    `SELECT e.id, to_char(e.operation_date, 'YYYY-MM-DD') AS operation_date
       FROM ledger.entries e WHERE e.household_id = $1 AND e.event_type = $2 ORDER BY e.recorded_at, e.id`,
    [space.householdId, type],
  );
  return rows;
}

/** «Кредит» 12 000,00 € at 6 % with the month's first confirmed transfer of 650,00 € (AC 19's figures). */
async function paidLoan(space: Space, date = "2026-11-05"): Promise<{ current: string; credit: string }> {
  const current = await account(space);
  const credit = await loan(space, "12000.00", "6");
  const out = await tx(space, current, "-650.00", date, null);
  const into = await tx(space, credit, "650.00", date, null);
  await confirmPair(space, out, into);
  // 12 000,00 − 650,00 + 60,00 of interest.
  expect(await debt(space, credit)).toEqual(debtIs("1141000"));
  return { current, credit };
}

/** «Борги»: the loan's balance in cents. */
async function debtsBalance(space: Space, credit: string): Promise<string | null> {
  const res = await call(space, "GET", "/v1/debts");
  expect(res.statusCode, res.body).toBe(200);
  const d = (res.json().debts as { accountId: string; balance: { amount: string } }[]).find(
    (x) => x.accountId === credit,
  );
  return cents(d?.balance);
}

describe("FIN-01@poc FR 26, BUD-19@poc FR 1: «Борги» shows the loan's debt with the calculated interest", () => {
  it("FIN-01@poc FR 26, BUD-19@poc FR 1: the loan's balance in «Борги» is 11 410,00 € — as in «Рахунки», the journal's 11 350,00 € plus 60,00 € of interest", async () => {
    const space = await newSpace();
    const { credit } = await paidLoan(space);
    expect(await debtsBalance(space, credit)).toBe("1141000");
  });

  it("FIN-01@poc FR 26, BUD-19@poc FR 7: «Погашено N %» counts from the debt with the interest — a debt that grew by unpaid interest (FIN-01@poc AC 20) is 0 % paid", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    await tx(space, credit, "40.00", "2026-11-05", null);
    expect(await debt(space, credit)).toEqual(debtIs("1202000"));
    const res = await call(space, "GET", "/v1/debts");
    const d = (
      res.json().debts as { accountId: string; balance: unknown; progress: { paidPercent: number } }[]
    ).find((x) => x.accountId === credit)!;
    expect(cents(d.balance as { amount: string })).toBe("1202000");
    expect(d.progress.paidPercent).toBe(0);
  });
});

describe("FIN-01@poc FR 26, FIN-12@poc FR 14: «Оновити залишок» on a loan uses the debt with the calculated interest", () => {
  it("FIN-01@poc FR 26, FIN-12@poc AC16: the debt shown, 11 410,00 €, entered again — no transaction, the debt stays 11 410,00 €", async () => {
    const space = await newSpace();
    const { credit } = await paidLoan(space);
    const res = await post(space, `/v1/accounts/${credit}/balance`, { balance: eur("11410.00") });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ changed: false, adjustment: null });
    expect(await entries(space, "balance-adjustment")).toEqual([]);
    await runWorker(space.householdId);
    expect(await debt(space, credit)).toEqual(debtIs("1141000"));
  });

  it("FIN-01@poc FR 26, FIN-12@poc FR 14: 11 400,00 € entered — the debt is 11 400,00 € (the interest neither lost nor counted twice), and the next month's interest is on it: 57,00 €", async () => {
    const space = await newSpace();
    const { current, credit } = await paidLoan(space, "2026-10-05");
    expect(await debtsBalance(space, credit)).toBe("1141000");
    // «Оновити залишок» on 2026-10-20, then the clock's today again.
    today = "2026-10-20";
    const res = await post(space, `/v1/accounts/${credit}/balance`, { balance: eur("11400.00") });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().changed).toBe(true);
    await runWorker(space.householdId);
    today = TODAY;
    expect(await debt(space, credit)).toEqual(debtIs("1140000"));
    expect(await debtsBalance(space, credit)).toBe("1140000");
    // Read again: the same.
    expect(await debt(space, credit)).toEqual(debtIs("1140000"));
    // The October interest stays spending in «Грошовий потік».
    expect((await monthCents(space, "2026-10")).expenses).toBe("6000");
    // November's first payment after the adjustment: 11 400,00 × 6 % ÷ 12 = 57,00.
    const out = await tx(space, current, "-650.00", "2026-11-05", null);
    const into = await tx(space, credit, "650.00", "2026-11-05", null);
    await confirmPair(space, out, into);
    expect(await monthCents(space, "2026-11")).toEqual({ expenses: "5700", debtRepayment: "59300" });
    expect(await debt(space, credit)).toEqual(debtIs("1080700"));
  });
});

describe("FIN-01@poc FR 26, FIN-12@poc FR 7: closing a loan uses the debt with the calculated interest", () => {
  it("FIN-01@poc FR 26, FIN-12@poc AC4: the closing dialog shows 11 410,00 €; «Списати коригуванням» closes the loan at zero with nothing left in the journal", async () => {
    const space = await newSpace();
    const { credit } = await paidLoan(space);
    const preview = await call(space, "GET", `/v1/accounts/${credit}/closing?closedOn=${TODAY}`);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ zero: false });
    expect(cents(preview.json().currencies[0].balance)).toBe("-1141000");
    const closed = await call(space, "POST", `/v1/accounts/${credit}/close`, {
      closedOn: TODAY,
      settlement: { kind: "adjustment" },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    await runWorker(space.householdId);
    const view = await call(space, "GET", `/v1/accounts/${credit}`);
    expect(view.json().status).toBe("closed");
    expect(cents(view.json().loan.debt)).toBe("0");
    expect(cents(view.json().currencies[0].balance)).toBe("0");
  });

  it("FIN-01@poc FR 26, FIN-12@poc AC4: «Перенести на інший рахунок» pays the whole 11 410,00 € from the current account and closes the loan at zero", async () => {
    const space = await newSpace();
    const { current, credit } = await paidLoan(space);
    const closed = await call(space, "POST", `/v1/accounts/${credit}/close`, {
      closedOn: TODAY,
      settlement: { kind: "transfer", toAccountId: current },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    await runWorker(space.householdId);
    const view = await call(space, "GET", `/v1/accounts/${credit}`);
    expect(view.json().status).toBe("closed");
    expect(cents(view.json().currencies[0].balance)).toBe("0");
    // 50 000,00 − 650,00 − 11 410,00.
    const cur = await call(space, "GET", `/v1/accounts/${current}`);
    expect(cents(cur.json().currencies[0].balance)).toBe("3794000");
  });

  it("FIN-01@poc FR 26, FIN-12@poc FR 7: a loan whose debt with the interest is zero (journal −60,00 €, interest 60,00 €) closes without a choice and nothing is left in the journal", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    // The month's first payment, 12 060,00: 60,00 of interest and 12 000,00 of the debt.
    await tx(space, credit, "12060.00", "2026-11-05", null);
    expect(await debt(space, credit)).toEqual(debtIs("0"));
    const preview = await call(space, "GET", `/v1/accounts/${credit}/closing?closedOn=${TODAY}`);
    expect(preview.json()).toMatchObject({ zero: true });
    const closed = await call(space, "POST", `/v1/accounts/${credit}/close`, { closedOn: TODAY });
    expect(closed.statusCode, closed.body).toBe(200);
    await runWorker(space.householdId);
    const view = await call(space, "GET", `/v1/accounts/${credit}`);
    expect(view.json().status).toBe("closed");
    expect(cents(view.json().currencies[0].balance)).toBe("0");
  });
});

describe("FIN-01@poc FR 26, BUD-02@poc FR 9, BUD-03@poc FR 10: the calculated interest is the budget's spending in «Відсотки за кредитами»", () => {
  async function createBudget(space: Space) {
    const res = await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11" });
    expect(res.statusCode, res.body).toBe(201);
  }
  /** BUD-02@poc FR 10: the loan's interest counts only while the loan is on in «Рахунки бюджету». */
  async function budgetOn(space: Space, credit: string) {
    const on = await call(space, "PUT", `/v1/budget/accounts/${credit}`, { included: true });
    expect(on.statusCode, on.body).toBe(200);
  }
  async function outsidePlan(space: Space) {
    const res = await call(space, "GET", "/v1/budget/periods/2026-11");
    expect(res.statusCode, res.body).toBe(200);
    return res.json().outsidePlan as { categories: { categoryId: string; spent: { amount: string } }[] };
  }

  it("FIN-01@poc FR 26, BUD-02@poc FR 9: the confirmed 650,00 € transfer to the loan — 60,00 € spent in «Відсотки за кредитами», as in «Грошовий потік»; the transfer itself is not spending", async () => {
    const space = await newSpace();
    await createBudget(space);
    const { credit } = await paidLoan(space);
    await budgetOn(space, credit);
    const interest = await category(space, "Відсотки за кредитами");
    expect((await outsidePlan(space)).categories.map((c) => [c.categoryId, cents(c.spent)])).toEqual([
      [interest, "6000"],
    ]);
    expect((await monthCents(space, "2026-11")).expenses).toBe("6000");
  });

  it("FIN-01@poc FR 26, BUD-03@poc FR 10: «Можна витратити» counts the 60,00 € of interest in «витрачено»", async () => {
    const space = await newSpace();
    await createBudget(space);
    const { credit } = await paidLoan(space);
    await budgetOn(space, credit);
    const res = await call(space, "GET", "/v1/budget/periods/2026-11/spendable");
    expect(res.statusCode, res.body).toBe(200);
    expect(cents(res.json().figures.spent.total)).toBe("6000");
  });

  it("FIN-01@poc FR 26, BUD-02@poc FR 10: the loan's interest (calculated and the bank's 58,00 €) counts only while the loan is on in «Рахунки бюджету»; on, the bank's interest is counted once", async () => {
    const space = await newSpace();
    await createBudget(space);
    const { credit } = await paidLoan(space);
    const bank = await tx(space, credit, "-58.00", "2026-11-18", null);
    await asBankInterest(space, bank);
    const interest = await category(space, "Відсотки за кредитами");
    const spent = async () =>
      (await outsidePlan(space)).categories.map((c) => [c.categoryId, cents(c.spent)]);
    const off = await call(space, "PUT", `/v1/budget/accounts/${credit}`, { included: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(await spent()).toEqual([]);
    const on = await call(space, "PUT", `/v1/budget/accounts/${credit}`, { included: true });
    expect(on.statusCode, on.body).toBe(200);
    expect(await spent()).toEqual([[interest, "5800"]]);
  });

  it("FIN-01@poc FR 26, BUD-02@poc FR 9: another space's loan interest is not in this space's budget", async () => {
    const space = await newSpace();
    const other = await newSpace();
    await createBudget(space);
    await paidLoan(other);
    expect((await outsidePlan(space)).categories).toEqual([]);
    const res = await call(space, "GET", "/v1/budget/periods/2026-11");
    expect(leakText(res.body)).not.toContain('"amount":"60"');
    expect(leakText(res.body)).not.toContain('"amount":"-60"');
  });
});

describe("#853 security review — FIN-01@poc FR 26, FIN-12@poc FR 14: «Оновити залишок» to the journal's debt with an adjustment in effect", () => {
  it("FIN-01@poc FR 26, FIN-12@poc FR 14: the adjustment is re-dated to today with the same amount — the debt becomes the value entered, 10 750,00 €, not 10 807,00 €", async () => {
    const space = await newSpace();
    const { current, credit } = await paidLoan(space, "2026-10-05");
    today = "2026-10-20";
    const first = await post(space, `/v1/accounts/${credit}/balance`, { balance: eur("11400.00") });
    expect(first.statusCode, first.body).toBe(200);
    await runWorker(space.householdId);
    today = TODAY;
    // November: 11 400,00 × 6 % ÷ 12 = 57,00 of interest; the journal 10 750,00, the debt shown 10 807,00.
    const out = await tx(space, current, "-650.00", "2026-11-05", null);
    const into = await tx(space, credit, "650.00", "2026-11-05", null);
    await confirmPair(space, out, into);
    expect(await debt(space, credit)).toEqual(debtIs("1080700"));
    const res = await post(space, `/v1/accounts/${credit}/balance`, { balance: eur("10750.00") });
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect(await debt(space, credit)).toEqual(debtIs("1075000"));
    expect(await debtsBalance(space, credit)).toBe("1075000");
  });
});

describe("BUD-03@poc AC12, AC13 (owner decision 2026-12-28): paying a loan does not raise «Можна витратити»", () => {
  it("BUD-03@poc AC12, AC13: the same sum before paying, with the pair proposed and after confirming it; the breakdown holds 800 €, then 740 € beside 60 € of interest", async () => {
    const space = await newSpace();
    const created = await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11" });
    expect(created.statusCode, created.body).toBe(201);
    const current = await account(space);
    const credit = await loan(space, "12000.00", "6");
    const on = await call(space, "PUT", `/v1/budget/accounts/${credit}`, { included: true });
    expect(on.statusCode, on.body).toBe(200);
    const figures = async () => {
      const res = await call(space, "GET", "/v1/budget/periods/2026-11/spendable");
      expect(res.statusCode, res.body).toBe(200);
      const f = res.json().figures;
      return {
        amount: cents(f.amount),
        spent: cents(f.spent.total),
        regular: cents(f.regularPayments.total),
        loans: (f.regularPayments.items as { paid: boolean; amount: { amount: string } }[]).map((i) => [
          i.paid,
          cents(i.amount),
        ]),
      };
    };
    const before = await figures();
    expect(before).toMatchObject({ spent: "0", regular: "80000", loans: [[false, "80000"]] });

    const out = await tx(space, current, "-800.00", "2026-11-05", null);
    const into = await tx(space, credit, "800.00", "2026-11-05", null);
    expect(await figures()).toEqual({ ...before, loans: [[true, "80000"]] });

    await confirmPair(space, out, into);
    expect(await figures()).toEqual({
      amount: before.amount,
      spent: "6000",
      regular: "74000",
      loans: [[true, "74000"]],
    });
  });
});

describe("#588 item 3, BUD-03@poc FR 5: a repaid loan adds no monthly payment; the last one is the debt left", () => {
  const minimums = async (space: Space, period: string) =>
    (await obligations.month(space.householdId, period, "EUR", undefined, today))!.debtMinimums.map((d) => [
      d.amount.toDecimalString(),
      d.paid,
    ]);

  it("BUD-03@poc FR 5: a loan repaid in October with its interest (debt 0,00 €) adds no 800,00 € in November or December", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    // October's first payment: 60,00 of interest and the whole 12 000,00 of the debt.
    await tx(space, credit, "12060.00", "2026-10-05", null);
    expect(await debt(space, credit)).toEqual(debtIs("0"));
    expect(await minimums(space, "2026-11")).toEqual([]);
    expect(await minimums(space, "2026-12")).toEqual([]);
    // October itself was paid by that payment: its minimum stays, paid («Розподіл» sums every minimum of the month).
    expect(await minimums(space, "2026-10")).toEqual([["800", true]]);
  });

  it("BUD-03@poc FR 5: before the repayment the loan still owes its 800,00 € every month", async () => {
    const space = await newSpace();
    await loan(space, "12000.00", "6");
    expect(await minimums(space, "2026-11")).toEqual([["800", false]]);
    expect(await minimums(space, "2026-12")).toEqual([["800", false]]);
  });

  it("BUD-03@poc FR 5: the journal at 0,00 € with 60,00 € of interest still owed — December's payment is 60,00 €, not none (FIN-01@poc FR 26)", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    // November's first payment, 12 000,00: 60,00 of it is interest, so 60,00 of the debt is left.
    await tx(space, credit, "12000.00", "2026-11-05", null);
    expect(await debt(space, credit)).toEqual(debtIs("6000"));
    // November was paid: its minimum stays whole, paid; December owes what is left.
    expect(await minimums(space, "2026-11")).toEqual([["800", true]]);
    expect(await minimums(space, "2026-12")).toEqual([["60", false]]);
  });

  it("BUD-03@poc FR 5: a debt of 300,00 € left — the next payment is 300,00 €, not 800,00 €", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    await tx(space, credit, "11760.00", "2026-11-05", null);
    expect(await debt(space, credit)).toEqual(debtIs("30000"));
    expect(await minimums(space, "2026-12")).toEqual([["300", false]]);
  });

  it("BUD-03@poc AC8: the debt is read in the space asked for only — another space's repaid loan neither drops nor adds a payment", async () => {
    const repaid = await newSpace();
    const owing = await newSpace();
    const done = await loan(repaid, "12000.00", "6");
    await tx(repaid, done, "12060.00", "2026-10-05", null);
    await loan(owing, "12000.00", "6");
    expect(await minimums(repaid, "2026-11")).toEqual([]);
    expect(await minimums(owing, "2026-11")).toEqual([["800", false]]);
  });
});

describe("#1107, BUD-08@poc FR 7, FR 12: the budget's «Відсотки за кредитами» equals «Грошовий потік» for the same month", () => {
  it("BUD-08@poc FR 12: a loan paid from a savings account outside the budget and a loan closed later — 120,00 EUR in both", async () => {
    const space = await newSpace();
    const res = await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11" });
    expect(res.statusCode, res.body).toBe(201);
    const current = await account(space);
    // «savings» is not a budget account by default (BUD-02@poc FR 10).
    const savings = await account(space, "savings");
    const fromSavings = await loan(space, "12000.00", "6");
    const closedLater = await loan(space, "24000.00", "6");
    for (const credit of [fromSavings, closedLater]) {
      const on = await call(space, "PUT", `/v1/budget/accounts/${credit}`, { included: true });
      expect(on.statusCode, on.body).toBe(200);
    }
    // 60,00 EUR of interest (12 000,00 × 6 % ÷ 12) paid from outside the budget; 120,00 EUR (24 000,00) from the current
    // account. Before #1107 the budget took the first and missed the second: 60,00 EUR against 120,00 EUR.
    await confirmPair(
      space,
      await tx(space, savings, "-650.00", "2026-11-05", null),
      await tx(space, fromSavings, "650.00", "2026-11-05", null),
    );
    await confirmPair(
      space,
      await tx(space, current, "-650.00", "2026-11-05", null),
      await tx(space, closedLater, "650.00", "2026-11-05", null),
    );
    const closed = await call(space, "POST", `/v1/accounts/${closedLater}/close`, {
      closedOn: TODAY,
      settlement: { kind: "adjustment" },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    await runWorker(space.householdId);

    const period = await call(space, "GET", "/v1/budget/periods/2026-11");
    expect(period.statusCode, period.body).toBe(200);
    const interest = await category(space, "Відсотки за кредитами");
    const spent = (
      period.json().outsidePlan as {
        categories: { categoryId: string; spent: { amount: string; currency: string } }[];
      }
    ).categories.find((c) => c.categoryId === interest)?.spent;
    expect(spent?.currency).toBe("EUR");
    const flow = await month(space, "2026-11");
    expect((flow.expenses as { currency: string }).currency).toBe("EUR");
    expect(cents(spent)).toBe(cents(flow.expenses as { amount: string }));
    expect(cents(spent)).toBe("12000");
  });
});
