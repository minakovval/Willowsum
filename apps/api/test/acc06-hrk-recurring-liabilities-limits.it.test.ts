import { randomUUID } from "node:crypto";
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
import { createAuditLog } from "../src/modules/audit/index.ts";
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
import { createSpaceKeys, createSpaceTodays, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createMerchantDirectory, createMerchantsServices } from "../src/modules/merchants/index.ts";
import { createRecurringCategoryUsage, createRecurringServices } from "../src/modules/recurring/index.ts";
import {
  createBudgetTransactions,
  createTransactionHistory,
  createTransactionLookup,
  createTransactionsServices,
  createTransactionTexts,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ACC-06@accounts AC6, owner decision 2026-12-05: the HRK cut-off of decision «1а» (HRK amounts only for dates before
 * 2023-01-01) extends to regular payments, liabilities and budget limits — through the real API on a real PostgreSQL,
 * on every path that takes such an amount. The boundary is the space's day in Kyiv: 2022-12-31T21:59:59Z is still
 * 31 December (accepted), 2022-12-31T22:00:00Z is already 1 January 2023 (refused). Synthetic names and amounts only.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-16T10:00:00Z");
/** The last second of 2022-12-31 in Kyiv (UTC+2). */
const LAST = Date.parse("2022-12-31T21:59:59Z");
/** The first second of 2023-01-01 in Kyiv. */
const FIRST = Date.parse("2022-12-31T22:00:00Z");
let current = NOW;
const clock = { now: () => current };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
let budgetServices: BudgetServices;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId,
    displayName: "Ірина Синтетична",
    timeZone: "Europe/Kyiv",
  });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST" | "PATCH" | "PUT", url: string, body?: unknown) {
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
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

async function n(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
}

const hrk = (amount: string) => ({ amount, currency: "HRK" });
const eur = (amount: string) => ({ amount, currency: "EUR" });
const errors = (path: string, issue: string) => [{ in: "body", path, issue }];

async function categoryId(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const all = (res.json().groups as { categories: { id: string; name: string }[] }[]).flatMap(
    (g) => g.categories,
  );
  return all.find((c) => c.name === name)!.id;
}

/** Official NBU rates of 2022-12-30 (Friday): 1 HRK and 1 EUR in UAH — HRK still had a market rate then. */
async function rates2022(): Promise<void> {
  for (const [currency, uah] of [
    ["HRK", "5.1856"],
    ["EUR", "38.9510"],
  ])
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at)
       VALUES ('2022-12-30', $1, $2, 'NBU', now()) ON CONFLICT DO NOTHING`,
      [currency, uah],
    );
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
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
          spaceToday: createSpaceTodays(db.databases.for("household"), clock.now),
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
          spaceToday: createSpaceTodays(db.databases.for("household"), clock.now),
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
            createRecurringCategoryUsage(db.databases.for("recurring")),
            createBudgetCategoryUsage(db.databases.for("budget"), () => budgetServices),
          ],
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
        }),
        recurring: createRecurringServices({
          history: createTransactionHistory(db.databases.for("transactions")),
          transactionCategories: createTransactionCategories(db.databases.for("categorization")),
          fx,
          merchants: createMerchantDirectory(db.databases.for("merchants")),
          accounts,
          categories: directory,
          audit,
          clock,
          newId: randomUUID,
          spaceToday: createSpaceTodays(db.databases.for("household"), clock.now),
        }),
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
          spaceToday: createSpaceTodays(db.databases.for("household"), clock.now),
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
  current = NOW;
});

describe("ACC-06@accounts AC6 (owner decision 2026-12-05): HRK regular payments", () => {
  const payment = (anchorDate: string) => ({
    name: "Синтетична оренда",
    amount: hrk("4900.00"),
    frequency: "month",
    anchorDate,
    type: "expense",
  });

  it("ACC-06@accounts AC6: «Додати вручну» a HRK payment on 2022-12-31 (Kyiv) is accepted; on 2023-01-01, later or anchored from 2023-01-01 its amount is invalid", async () => {
    const space = await newSpace();
    current = LAST;
    const ok = await call(space, "POST", "/v1/recurring/payments", payment("2022-12-31"));
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().expectedAmount).toEqual(hrk("4900"));
    const refused = await call(space, "POST", "/v1/recurring/payments", payment("2023-01-01"));
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().errors).toEqual(errors("amount", "invalid"));
    for (const at of [FIRST, NOW]) {
      current = at;
      const late = await call(space, "POST", "/v1/recurring/payments", payment("2022-12-01"));
      expect(late.statusCode, String(at)).toBe(400);
      expect(late.json().errors).toEqual(errors("amount", "invalid"));
    }
    const euro = await call(space, "POST", "/v1/recurring/payments", {
      ...payment("2026-11-05"),
      amount: eur("650.00"),
    });
    expect(euro.statusCode, euro.body).toBe(201);
    expect(await n("recurring.payments WHERE household_id = $1", space.householdId)).toBe(2);
  });

  it("ACC-06@accounts AC6: a proposal confirmed with its amount edited to HRK on 2022-12-31 (Kyiv) is accepted; on 2023-01-01 it is refused and the proposal stays", async () => {
    const confirmWithHrk = async (at: number) => {
      const space = await newSpace();
      current = at;
      const opened = await call(space, "POST", "/v1/accounts", {
        kind: "current",
        name: "Синтетичний рахунок",
        balance: eur("5000.00"),
        balanceDate: "2022-01-01",
      });
      expect(opened.statusCode, opened.body).toBe(201);
      for (const date of ["2022-10-14", "2022-11-14", "2022-12-14"]) {
        const t = await call(space, "POST", "/v1/transactions", {
          accountId: opened.json().id,
          amount: eur("-15.49"),
          date,
          counterparty: "NETFLIX.COM 8812",
        });
        expect(t.statusCode, t.body).toBe(201);
      }
      const listed = await call(space, "GET", "/v1/recurring/proposals");
      expect(listed.statusCode, listed.body).toBe(200);
      const [proposal] = listed.json().items as { key: string }[];
      expect(proposal).toBeDefined();
      const res = await call(space, "POST", "/v1/recurring/proposals/confirm", {
        key: proposal!.key,
        amount: hrk("116.00"),
      });
      return { space, res, key: proposal!.key };
    };

    const before = await confirmWithHrk(LAST);
    expect(before.res.statusCode, before.res.body).toBe(201);
    expect(before.res.json().expectedAmount).toEqual(hrk("116"));

    const after = await confirmWithHrk(FIRST);
    expect(after.res.statusCode, after.res.body).toBe(400);
    expect(after.res.json().errors).toEqual(errors("amount", "invalid"));
    expect(await n("recurring.payments WHERE household_id = $1", after.space.householdId)).toBe(0);
    // As proposed (EUR), the same proposal is confirmed on the same day.
    const asProposed = await call(after.space, "POST", "/v1/recurring/proposals/confirm", { key: after.key });
    expect(asProposed.statusCode, asProposed.body).toBe(201);
  });
});

describe("ACC-06@accounts AC6 (owner decision 2026-12-05): HRK liabilities", () => {
  const loan = (extra: Record<string, unknown> = {}) => ({
    kind: "loan",
    name: "Синтетичний кредит у кунах",
    balance: hrk("30000.00"),
    balanceDate: "2022-12-01",
    annualRate: "6",
    monthlyPayment: "1500.00",
    ...extra,
  });
  const card = (extra: Record<string, unknown> = {}) => ({
    kind: "credit-card",
    name: "Синтетична картка у кунах",
    balance: hrk("0.00"),
    balanceDate: "2022-12-01",
    ...extra,
  });

  it("ACC-06@accounts AC6: a HRK loan's monthly payment and a HRK card's credit limit entered on 2022-12-31 (Kyiv) are accepted; on 2023-01-01 and later they are invalid", async () => {
    const space = await newSpace();
    current = LAST;
    for (const body of [loan(), card({ creditLimit: "7500.00" })]) {
      const ok = await call(space, "POST", "/v1/accounts", body);
      expect(ok.statusCode, ok.body).toBe(201);
    }
    for (const at of [FIRST, NOW]) {
      current = at;
      const refusedLoan = await call(space, "POST", "/v1/accounts", loan());
      expect(refusedLoan.statusCode, String(at)).toBe(400);
      expect(refusedLoan.json().errors).toEqual(errors("monthlyPayment", "invalid"));
      const refusedCard = await call(space, "POST", "/v1/accounts", card({ creditLimit: "7500.00" }));
      expect(refusedCard.statusCode, String(at)).toBe(400);
      expect(refusedCard.json().errors).toEqual(errors("creditLimit", "invalid"));
    }
    // A HRK card without a limit carries no HRK amount of its terms: its balance date decides alone (as before).
    const noLimit = await call(space, "POST", "/v1/accounts", card());
    expect(noLimit.statusCode, noLimit.body).toBe(201);
    expect(await n("accounts.accounts WHERE household_id = $1", space.householdId)).toBe(3);
  });

  it("ACC-06@accounts AC6: a HRK loan accepted on 2022-12-31 is registered by its hand-off after midnight; its «Реквізити» payment changes on 2022-12-31, not from 2023-01-01, and the refusal writes nothing", async () => {
    const space = await newSpace();
    current = LAST;
    const opened = await call(space, "POST", "/v1/accounts", loan());
    expect(opened.statusCode, opened.body).toBe(201);
    const accountId = opened.json().id as string;
    const details = (body: Record<string, unknown>) =>
      call(space, "PATCH", `/v1/accounts/${accountId}/details`, body);
    const terms = async () => {
      const { rows } = await db.owner.query<{ payment: string; rate: string; history: number }>(
        `SELECT l.monthly_payment::text AS payment, l.annual_rate::text AS rate,
                (SELECT count(*)::int FROM liabilities.liability_terms t WHERE t.household_id = l.household_id) AS history
           FROM liabilities.liabilities l WHERE l.household_id = $1`,
        [space.householdId],
      );
      return rows[0];
    };

    // The account's hand-off runs after midnight: what was accepted is registered, never refused.
    current = FIRST;
    await runWorker(space.householdId);
    expect(await n("liabilities.liabilities WHERE household_id = $1", space.householdId)).toBe(1);

    current = LAST;
    const ok = await details({ monthlyPayment: "1400.00" });
    expect(ok.statusCode, ok.body).toBe(200);
    const accepted = await terms();
    expect(Number(accepted!.payment)).toBe(1400);

    for (const at of [FIRST, NOW]) {
      current = at;
      const refused = await details({ note: "Синтетична нотатка", monthlyPayment: "1300.00" });
      expect(refused.statusCode, String(at)).toBe(400);
      expect(refused.json().errors).toEqual(errors("monthlyPayment", "invalid"));
    }
    expect(await terms()).toEqual(accepted);
    const { rows } = await db.owner.query<{ note: string | null }>(
      `SELECT note FROM accounts.accounts WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows.map((r) => r.note)).toEqual([null]);
    // The rate carries no currency: it still changes from 2023-01-01.
    const rate = await details({ annualRate: "5.5" });
    expect(rate.statusCode, rate.body).toBe(200);
  });
});

describe("ACC-06@accounts AC6 (owner decision 2026-12-05): HRK budget limits", () => {
  it("ACC-06@accounts AC6: a HRK limit set with a new budget on 2022-12-31 (Kyiv) is accepted; from 2023-01-01 a HRK limit in «План», the wizard and a month's cell is refused, though HRK converts at the fixed rate", async () => {
    await rates2022();
    const space = await newSpace();
    const groceries = await categoryId(space, "Продукти");
    current = LAST;
    const created = await call(space, "POST", "/v1/budget", {
      firstPeriod: "2022-12",
      limits: [{ categoryId: groceries, amount: hrk("300.00") }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const version = created.json().version as number;
    const cell = (period: string, amount: { amount: string; currency: string }) =>
      call(space, "PUT", "/v1/budget/plan-grid/cells", {
        period,
        kind: "limit",
        lineId: groceries,
        amount,
        version: 0,
      });
    const okCell = await cell("2022-12", hrk("280.00"));
    expect(okCell.statusCode, okCell.body).toBe(200);
    const limitsBefore = await n("budget.limits WHERE household_id = $1", space.householdId);
    const cellsBefore = await n("budget.plan_cells WHERE household_id = $1", space.householdId);

    for (const at of [FIRST, NOW]) {
      current = at;
      const plan = await call(space, "PATCH", "/v1/budget/plan", {
        version,
        limits: [{ categoryId: groceries, amount: hrk("350.00") }],
      });
      expect(plan.statusCode, String(at)).toBe(400);
      expect(plan.json().errors).toEqual(errors("limits.0.amount.currency", "currency"));
      const month = at === FIRST ? "2023-01" : "2026-11";
      const wizard = await call(space, "POST", "/v1/budget/allocation", {
        firstPeriod: month,
        limits: [{ categoryId: groceries, amount: hrk("350.00") }],
      });
      expect(wizard.statusCode, String(at)).toBe(400);
      expect(wizard.json().errors).toEqual(errors("limits.0.amount.currency", "currency"));
      const refusedCell = await cell(month, hrk("260.00"));
      expect(refusedCell.statusCode, String(at)).toBe(400);
      expect(refusedCell.json().errors).toEqual(errors("amount.currency", "currency"));
    }
    expect(await n("budget.limits WHERE household_id = $1", space.householdId)).toBe(limitsBefore);
    expect(await n("budget.plan_cells WHERE household_id = $1", space.householdId)).toBe(cellsBefore);
    // «Прибрати ліміт» and a EUR limit are not affected.
    current = FIRST;
    const euro = await call(space, "PATCH", "/v1/budget/plan", {
      version,
      limits: [{ categoryId: groceries, amount: eur("40.00") }],
    });
    expect(euro.statusCode, euro.body).toBe(200);
  });
});

describe("ACC-06@accounts AC6 (owner decision 2026-12-05, п. 3 «а»): an existing HRK liability stays editable while its amount stays the same", () => {
  async function oldLoanAndCard(space: Space): Promise<{ loanId: string; cardId: string }> {
    current = LAST;
    const loan = await call(space, "POST", "/v1/accounts", {
      kind: "loan",
      name: "Синтетичний кредит у кунах",
      balance: hrk("30000.00"),
      balanceDate: "2022-12-01",
      annualRate: "6",
      monthlyPayment: "1500.00",
    });
    expect(loan.statusCode, loan.body).toBe(201);
    const card = await call(space, "POST", "/v1/accounts", {
      kind: "credit-card",
      name: "Синтетична картка у кунах",
      balance: hrk("0.00"),
      balanceDate: "2022-12-01",
      creditLimit: "7500.00",
    });
    expect(card.statusCode, card.body).toBe(201);
    current = NOW;
    await runWorker(space.householdId);
    return { loanId: loan.json().id as string, cardId: card.json().id as string };
  }
  const notes = async (space: Space) =>
    (
      await db.owner.query<{ note: string | null }>(
        `SELECT note FROM accounts.accounts WHERE household_id = $1 ORDER BY note NULLS LAST`,
        [space.householdId],
      )
    ).rows.map((r) => r.note);
  const amounts = async (space: Space) =>
    (
      await db.owner.query<{ payment: string | null; limit: string | null }>(
        `SELECT monthly_payment::text AS payment, credit_limit::text AS limit FROM liabilities.liabilities
          WHERE household_id = $1 ORDER BY monthly_payment NULLS LAST`,
        [space.householdId],
      )
    ).rows.map((r) => [
      r.payment === null ? null : Number(r.payment),
      r.limit === null ? null : Number(r.limit),
    ]);

  it("ACC-06@accounts AC6: «Реквізити» of an existing HRK loan and card after 2023-01-01 (Kyiv) with a new note, resending the same HRK amount, is accepted", async () => {
    const space = await newSpace();
    const { loanId, cardId } = await oldLoanAndCard(space);
    for (const at of [FIRST, NOW]) {
      current = at;
      const loan = await call(space, "PATCH", `/v1/accounts/${loanId}/details`, {
        note: "Синтетична нотатка кредиту",
        monthlyPayment: "1500.00",
      });
      expect(loan.statusCode, loan.body).toBe(200);
      const card = await call(space, "PATCH", `/v1/accounts/${cardId}/details`, {
        note: "Синтетична нотатка картки",
        creditLimit: "7500",
      });
      expect(card.statusCode, card.body).toBe(200);
    }
    expect(await notes(space)).toEqual(["Синтетична нотатка картки", "Синтетична нотатка кредиту"]);
    expect(await amounts(space)).toEqual([
      [1500, null],
      [null, 7500],
    ]);
  });

  it("ACC-06@accounts AC6: «Реквізити» of an existing HRK loan and card after 2023-01-01 (Kyiv) with a changed HRK amount is refused and writes nothing", async () => {
    const space = await newSpace();
    const { loanId, cardId } = await oldLoanAndCard(space);
    for (const at of [FIRST, NOW]) {
      current = at;
      const loan = await call(space, "PATCH", `/v1/accounts/${loanId}/details`, {
        note: "Синтетична нотатка кредиту",
        monthlyPayment: "1500.01",
      });
      expect(loan.statusCode, String(at)).toBe(400);
      expect(loan.json().errors).toEqual(errors("monthlyPayment", "invalid"));
      const card = await call(space, "PATCH", `/v1/accounts/${cardId}/details`, {
        note: "Синтетична нотатка картки",
        creditLimit: "8000.00",
      });
      expect(card.statusCode, String(at)).toBe(400);
      expect(card.json().errors).toEqual(errors("creditLimit", "invalid"));
    }
    expect(await notes(space)).toEqual([null, null]);
    expect(await amounts(space)).toEqual([
      [1500, null],
      [null, 7500],
    ]);
  });

  it("ACC-06@accounts AC6: a new HRK loan or card limit after 2023-01-01 (Kyiv), with the same amounts as an existing one, is refused", async () => {
    const space = await newSpace();
    await oldLoanAndCard(space);
    current = FIRST;
    const loan = await call(space, "POST", "/v1/accounts", {
      kind: "loan",
      name: "Ще один синтетичний кредит",
      balance: hrk("30000.00"),
      balanceDate: "2022-12-01",
      annualRate: "6",
      monthlyPayment: "1500.00",
    });
    expect(loan.statusCode, loan.body).toBe(400);
    expect(loan.json().errors).toEqual(errors("monthlyPayment", "invalid"));
    const card = await call(space, "POST", "/v1/accounts", {
      kind: "credit-card",
      name: "Ще одна синтетична картка",
      balance: hrk("0.00"),
      balanceDate: "2022-12-01",
      creditLimit: "7500.00",
    });
    expect(card.statusCode, card.body).toBe(400);
    expect(card.json().errors).toEqual(errors("creditLimit", "invalid"));
    expect(await n("accounts.accounts WHERE household_id = $1", space.householdId)).toBe(2);
  });
});

describe("ACC-06@accounts AC6 security review #1212: HRK limit with a new budget, unchanged terms resent", () => {
  it("ACC-06@accounts AC6: a new budget with a HRK limit is refused from 2023-01-01 (Kyiv) and writes nothing; a EUR limit is accepted", async () => {
    const space = await newSpace();
    const groceries = await categoryId(space, "Продукти");
    for (const at of [FIRST, NOW]) {
      current = at;
      const refused = await call(space, "POST", "/v1/budget", {
        firstPeriod: at === FIRST ? "2023-01" : "2026-11",
        limits: [{ categoryId: groceries, amount: hrk("300.00") }],
      });
      expect(refused.statusCode, String(at)).toBe(400);
      expect(refused.json().errors).toEqual(errors("limits.0.amount.currency", "currency"));
    }
    expect(await n("budget.limits WHERE household_id = $1", space.householdId)).toBe(0);
    expect(await n("budget.budgets WHERE household_id = $1", space.householdId)).toBe(0);
    current = NOW;
    const ok = await call(space, "POST", "/v1/budget", {
      firstPeriod: "2026-11",
      limits: [{ categoryId: groceries, amount: eur("300.00") }],
    });
    expect(ok.statusCode, ok.body).toBe(201);
  });

  it("ACC-06@accounts AC6: «Реквізити» of an existing HRK loan resending its unchanged payment together with a new rate after 2023-01-01 is not refused", async () => {
    const space = await newSpace();
    current = LAST;
    const opened = await call(space, "POST", "/v1/accounts", {
      kind: "loan",
      name: "Синтетичний кредит у кунах",
      balance: hrk("30000.00"),
      balanceDate: "2022-12-01",
      annualRate: "6",
      monthlyPayment: "1500.00",
    });
    expect(opened.statusCode, opened.body).toBe(201);
    current = NOW;
    await runWorker(space.householdId);
    const res = await call(space, "PATCH", `/v1/accounts/${opened.json().id as string}/details`, {
      annualRate: "5.5",
      monthlyPayment: "1500.00",
    });
    expect(res.statusCode, res.body).toBe(200);
  });
});
