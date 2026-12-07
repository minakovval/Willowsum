import { randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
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
import {
  createCashflowServices,
  createLoanInterest,
  type CashflowPorts,
} from "../src/modules/cashflow/index.ts";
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
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FIN-01@PoC FR 26, AC 19–21: a payment to a «Кредит» account — a confirmed pair of a transfer from an own account, or an
 * operation of the loan's account entered by hand or imported — is split into the month's interest (spending in
 * «Відсотки за кредитами», `GET /v1/cashflow`) and the debt's decrease, and the loan's debt in «Рахунки» (the row, the
 * «Кредити» header, the account) holds the split, through the real API on a real PostgreSQL with the real accounts,
 * liabilities, ledger, transactions, transfer-matching, categorization and cashflow modules. Every name and amount is
 * synthetic; the clock is the test's own.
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
          loanInterest: createLoanInterest(cashflowPorts),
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

describe("FIN-01@PoC FR 26: a loan payment is split into the interest and the debt's decrease, and the debt holds it", () => {
  it("FIN-01@PoC AC 19: «Кредит» 12 000,00 € at 6 %, the month's first confirmed transfer of 650,00 € — 60,00 € of spending, the debt lowered by 590,00 € to 11 410,00 €; until the pair is confirmed nothing is spending or split", async () => {
    const space = await newSpace();
    const current = await account(space);
    const credit = await loan(space, "12000.00", "6");
    expect(await debt(space, credit)).toEqual(debtIs("1200000"));
    const out = await tx(space, current, "-650.00", "2026-09-05", null);
    const into = await tx(space, credit, "650.00", "2026-09-05", null);
    expect(await proposals(space)).toEqual([[out, into]]);
    // A proposed pair: the debit is not spending and the credit is not split — it lowers the debt in full.
    expect(await monthCents(space, "2026-09")).toEqual({ expenses: "0", debtRepayment: "0" });
    expect(await debt(space, credit)).toEqual(debtIs("1135000"));
    await confirmPair(space, out, into);
    // 12 000,00 × 6 % ÷ 12 = 60,00 € of interest; 590,00 € lowers the debt.
    expect(await monthCents(space, "2026-09")).toEqual({ expenses: "6000", debtRepayment: "59000" });
    expect(await debt(space, credit)).toEqual(debtIs("1141000"));
  });

  it("FIN-01@PoC AC 20: «Кредит» 12 000,00 € at 6 %, the month's first payment of 40,00 € — 60,00 € of spending, the debt grows by 20,00 € to 12 020,00 €", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    await tx(space, credit, "40.00", "2026-09-05", null);
    expect(await monthCents(space, "2026-09")).toEqual({ expenses: "6000", debtRepayment: "-2000" });
    expect(await debt(space, credit)).toEqual(debtIs("1202000"));
  });

  it("FIN-01@PoC AC 21: 650,00 € split into 60,00 € and 590,00 €, then the bank's interest of the month imported in «Відсотки за кредитами», 58,00 € — the 60,00 € cancelled, the whole 650,00 € lowers the debt, 58,00 € from the bank is the spending", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    await tx(space, credit, "650.00", "2026-09-05", null);
    expect(await debt(space, credit)).toEqual(debtIs("1141000"));
    const bank = await tx(space, credit, "-58.00", "2026-09-30", null);
    await asBankInterest(space, bank);
    expect(await monthCents(space, "2026-09")).toEqual({ expenses: "5800", debtRepayment: "65000" });
    // 12 000,00 − 650,00 + 58,00: nothing calculated is left in the debt.
    expect(await debt(space, credit)).toEqual(debtIs("1140800"));
    // Read again: the same — the cancellation is not applied twice.
    expect(await debt(space, credit)).toEqual(debtIs("1140800"));
  });

  it("FIN-01@PoC FR 26: another payment of the month lowers the debt in full; a month with the bank's interest operation already in place is not calculated", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    await tx(space, credit, "650.00", "2026-09-05", null);
    await tx(space, credit, "100.00", "2026-09-20", null);
    // 12 000 − 750 + 60: only the first payment is split.
    expect(await debt(space, credit)).toEqual(debtIs("1131000"));
    // October: the bank's interest is there first; the payment then lowers the debt in full.
    const bank = await tx(space, credit, "-55.00", "2026-10-01", null);
    await asBankInterest(space, bank);
    await tx(space, credit, "650.00", "2026-10-05", null);
    expect(await monthCents(space, "2026-10")).toEqual({ expenses: "5500", debtRepayment: "65000" });
    // 11 310,00 + 55,00 − 650,00.
    expect(await debt(space, credit)).toEqual(debtIs("1071500"));
  });

  it("FIN-01@PoC FR 26: at 0 % there is no interest — the whole payment lowers the debt (a loan without any rate: the unit test)", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "0");
    await tx(space, credit, "650.00", "2026-09-05", null);
    expect(await debt(space, credit)).toEqual(debtIs("1135000"));
  });

  it("FIN-01@PoC FR 26: the split is in the loan's currency — a transfer from a UAH account counts as the 650,00 € credited", async () => {
    const space = await newSpace();
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ('2026-09-05', 'EUR', '43.5', 'NBU', now())
       ON CONFLICT DO NOTHING`,
    );
    const hryvnia = await account(space, "current", "UAH");
    const credit = await loan(space, "12000.00", "6");
    const res = await post(space, "/v1/transactions/transfers", {
      fromAccountId: hryvnia,
      toAccountId: credit,
      amount: { amount: "28500.00", currency: "UAH" },
      received: eur("650.00"),
      date: "2026-09-05",
    });
    expect(res.statusCode, res.body).toBe(201);
    await runWorker(space.householdId);
    expect(await monthCents(space, "2026-09")).toEqual({ expenses: "6000", debtRepayment: "59000" });
    expect(await debt(space, credit)).toEqual(debtIs("1141000"));
  });

  it("FIN-01@PoC FR 26: the interest of one space's loan never moves another space's debt, and another space reads neither the loan nor its debt", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    const theirs = await loan(other, "9999.00", "6");
    await tx(space, credit, "650.00", "2026-09-05", null);
    expect(await debt(other, theirs)).toEqual(debtIs("999900"));
    const read = await call(other, "GET", `/v1/accounts/${credit}`);
    expect(read.statusCode).toBe(404);
    expect(leakText(read.body)).not.toContain("11410");
    const rows = await call(other, "GET", "/v1/accounts?group=credit");
    expect(leakText(rows.body)).not.toContain(credit);
    expect(leakText(rows.body)).not.toContain("11410");
  });
});

/** Marks a transaction as a row of an imported statement, uncategorised (as the BBVA loan's «INTERESES PRÉSTAMO»). */
async function asImported(space: Space, id: string): Promise<void> {
  await db.owner.query(
    `UPDATE transactions.transactions SET source = 'imported' WHERE household_id = $1 AND id = $2`,
    [space.householdId, id],
  );
}

/** A row of the loan's imported statement. */
async function statementRow(space: Space, loanId: string, amount: string, date: string): Promise<string> {
  const id = await tx(space, loanId, amount, date, null);
  await asImported(space, id);
  return id;
}

describe("FIN-01@PoC FR 26 (#1215; Рішення власника 2026-12-05: схвалено а)): the bank's interest rows of an imported statement replace the calculated interest of their month", () => {
  it("FIN-01@PoC FR 26: a loan statement with the bank's interest rows, uncategorised — nothing calculated for those months, the debt is the statement's closing balance", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    // The statement: September 60,00 interest and 650,00 paid; October 57,05 interest (11 410,00 × 0,5 %) and 650,00.
    await statementRow(space, credit, "-60.00", "2026-09-01");
    await statementRow(space, credit, "650.00", "2026-09-01");
    await statementRow(space, credit, "-57.05", "2026-10-01");
    await statementRow(space, credit, "650.00", "2026-10-01");
    // Closing balance 12 000,00 + 60,00 − 650,00 + 57,05 − 650,00 = 10 817,05: no calculated interest on top.
    expect(await debt(space, credit)).toEqual(debtIs("1081705"));
    expect(await monthCents(space, "2026-09")).toEqual({ expenses: "6000", debtRepayment: "65000" });
    expect(await monthCents(space, "2026-10")).toEqual({ expenses: "5705", debtRepayment: "65000" });
    // Read again: the same.
    expect(await debt(space, credit)).toEqual(debtIs("1081705"));
  });

  it("FIN-01@PoC FR 26: a mixed range — September and November with the bank's rows are not calculated, October without one is calculated as before", async () => {
    const space = await newSpace();
    const credit = await loan(space, "12000.00", "6");
    await statementRow(space, credit, "-60.00", "2026-09-01");
    await statementRow(space, credit, "650.00", "2026-09-01");
    await statementRow(space, credit, "650.00", "2026-10-05");
    // October: 11 410,00 × 6 % ÷ 12 = 57,05 calculated; the debt 11 410,00 − 650,00 + 57,05.
    expect(await debt(space, credit)).toEqual(debtIs("1081705"));
    expect(await monthCents(space, "2026-10")).toEqual({ expenses: "5705", debtRepayment: "59295" });
    await statementRow(space, credit, "-50.00", "2026-11-01");
    await statementRow(space, credit, "650.00", "2026-11-01");
    // November's bank row replaces only November's calculation; October's 57,05 stays in the debt.
    expect(await debt(space, credit)).toEqual(debtIs("1021705"));
    expect(await monthCents(space, "2026-11")).toEqual({ expenses: "5000", debtRepayment: "65000" });
    expect(await monthCents(space, "2026-09")).toEqual({ expenses: "6000", debtRepayment: "65000" });
  });
});
