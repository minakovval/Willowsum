import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { createCreditAccounts } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createBudgetCategoryUsage,
  createBudgetObligations,
  type BudgetServices,
} from "../src/modules/budget/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createRecurringCategoryUsage, createRecurringMonth } from "../src/modules/recurring/index.ts";
import { createAccountPayments } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/** BUD-01 FR 12: the budget services the category delete removes limits with (created with the server). */
let budgetServices: BudgetServices;

/**
 * BUD-02@PoC FR 3 (#2949, owner decision 2027-01-01): a limit «Створити за моїми витратами» proposes is not less than the
 * category's regular payments in the budget's first month — through the real API on a real PostgreSQL with the live
 * `BudgetObligations` (recurring, fx-rates). Every name and amount is synthetic; the clock is fixed (18 November 2026).
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-18";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const clock = { now: () => NOW };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let obligations: ReturnType<typeof createBudgetObligations>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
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

async function account(space: Space, body: Record<string, unknown>): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", body);
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

const current = (space: Space) =>
  account(space, {
    kind: "current",
    name: "Синтетичний поточний",
    balance: eur("5000.00"),
    balanceDate: "2026-01-01",
  });

/** The space's expense categories of the default tree, in its order. */
async function expense(space: Space): Promise<string[]> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().groups as { kind: string; categories: { id: string }[] }[])
    .filter((g) => g.kind === "expense")
    .flatMap((g) => g.categories.map((c) => c.id));
}

/** A regular payment added by hand («Додати вручну»), on 1 November (so its November charges are its own). */
async function payment(space: Space, body: Record<string, unknown>): Promise<string> {
  const res = await call(space, "POST", "/v1/recurring/payments", {
    type: "expense",
    frequency: "month",
    name: "Синтетична підписка",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  await db.owner.query(
    `UPDATE recurring.payments SET created_on = '2026-11-01' WHERE household_id = $1 AND id = $2`,
    [space.householdId, id],
  );
  return id;
}

/** The same spending of `categoryId` in each of the three months before today. */
async function spent(space: Space, accountId: string, categoryId: string, amount: string): Promise<void> {
  for (const month of ["08", "09", "10"]) {
    const res = await call(space, "POST", "/v1/transactions", {
      accountId,
      amount: eur(`-${amount}`),
      date: `2026-${month}-10`,
      counterparty: "Синтетичний продавець",
    });
    expect(res.statusCode, res.body).toBe(201);
    const set = await call(space, "PUT", `/v1/transactions/${res.json().id}/category`, { categoryId });
    expect(set.statusCode, set.body).toBe(200);
  }
}

/** Official NBU rate: 1 `currency` = `uah` UAH on `date`. */
async function rate(date: string, currency: string, uah: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())
     ON CONFLICT DO NOTHING`,
    [date, currency, uah],
  );
}

interface Proposed {
  categoryId: string;
  average: { amount: string };
  limit: { amount: string; currency: string } | null;
  nextPeriodLimit?: { amount: string; currency: string } | null;
}
async function proposed(space: Space, categoryId: string): Promise<Proposed | undefined> {
  const res = await call(space, "GET", "/v1/budget/wizard");
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().fromSpending.categories as Proposed[]).find((c) => c.categoryId === categoryId);
}

/** A space with one current account and three months of history in the first expense category. */
async function withHistory(amount = "23.98") {
  const space = await newSpace();
  const accountId = await current(space);
  const categories = await expense(space);
  await spent(space, accountId, categories[0]!, amount);
  return { space, accountId, categories, subscriptions: categories[0]! };
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const liabilities = createLiabilities(db.databases.for("liabilities"), audit);
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const parts = testParts(db, { clock, fx, categoryDirectory: directory, audit, liabilities });
  const recurring = parts.recurring();
  obligations = createBudgetObligations({
    recurring: createRecurringMonth(db.databases.for("recurring"), recurring),
    credit: createCreditAccounts(db.databases.for("accounts")),
    liabilities,
    payments: createAccountPayments(db.databases.for("transactions")),
    fx,
  });
  app = testServer(db, {
    accounts: parts.accounts(),
    transactions: parts.transactions({
      categories: directory,
      flags: fakeFlags(),
    }),
    merchants: parts.merchants(),
    categories: parts.categories({
      usage: [
        createBudgetCategoryUsage(db.databases.for("budget"), () => budgetServices),
        createRecurringCategoryUsage(db.databases.for("recurring")),
      ],
    }),
    categorization: parts.categorization(),
    recurring,
    budget: (budgetServices = parts.budget({
      obligations,
    })),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

afterEach(async () => {
  await db.owner.query(`DELETE FROM fx_rates.rates`);
});

describe("BUD-02@poc FR 3: the proposed limit covers the category's regular payments of the budget month", () => {
  it("BUD-02@poc criterion «23,98 € on average and in regular payments»: 30 €, not 20 €", async () => {
    const { space, subscriptions } = await withHistory();
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("20"));
    await payment(space, { amount: eur("23.98"), anchorDate: "2026-11-25", categoryId: subscriptions });
    expect(await proposed(space, subscriptions)).toMatchObject({ average: eur("23.98"), limit: eur("30") });
  });

  it("BUD-02@poc FR 3: the payments of a category add up; an exact multiple of ten stays (30 € → 30 €)", async () => {
    const { space, subscriptions } = await withHistory("12.00");
    await payment(space, { amount: eur("10"), anchorDate: "2026-11-25", categoryId: subscriptions });
    await payment(space, { amount: eur("20"), anchorDate: "2026-11-05", categoryId: subscriptions });
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("30"));
  });

  it("BUD-02@poc FR 3: an average above the payments is rounded as before", async () => {
    const { space, subscriptions } = await withHistory("405.00");
    await payment(space, { amount: eur("23.98"), anchorDate: "2026-11-25", categoryId: subscriptions });
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("400"));
  });

  it("BUD-02@poc FR 3: every occurrence of the month counts, paid or not — a weekly payment five times in November, four in December", async () => {
    const { space, subscriptions } = await withHistory("1.00");
    await payment(space, {
      amount: eur("7"),
      anchorDate: "2026-11-02",
      frequency: "week",
      categoryId: subscriptions,
    });
    const c = (await proposed(space, subscriptions))!;
    expect(c.limit).toEqual(eur("40"));
    expect(c.nextPeriodLimit).toEqual(eur("30"));
  });

  it("BUD-02@poc FR 3: a category with regular payments and no spending in the base gets a limit too; the next month's payments only there", async () => {
    const { space, categories } = await withHistory();
    await payment(space, { amount: eur("23.98"), anchorDate: "2026-11-25", categoryId: categories[1] });
    await payment(space, {
      amount: eur("99"),
      anchorDate: "2026-12-03",
      frequency: "year",
      categoryId: categories[2],
    });
    expect(await proposed(space, categories[1]!)).toMatchObject({ average: eur("0"), limit: eur("30") });
    expect(await proposed(space, categories[2]!)).toMatchObject({ limit: null, nextPeriodLimit: eur("100") });
  });

  it("BUD-02@poc FR 3: a payment without a category raises no limit, nor does another space's", async () => {
    const { space, subscriptions } = await withHistory();
    await payment(space, { amount: eur("500"), anchorDate: "2026-11-25" });
    const other = await withHistory();
    await payment(other.space, {
      amount: eur("500"),
      anchorDate: "2026-11-25",
      categoryId: other.subscriptions,
    });
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("20"));
  });

  it("BUD-02@poc FR 3: a paused payment does not count", async () => {
    const { space, subscriptions } = await withHistory();
    const id = await payment(space, {
      amount: eur("23.98"),
      anchorDate: "2026-11-25",
      categoryId: subscriptions,
    });
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("30"));
    const paused = await call(space, "POST", `/v1/recurring/payments/${id}/pause`, {});
    expect(paused.statusCode, paused.body).toBe(200);
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("20"));
  });

  it("BUD-02@poc FR 3: a payment in another currency counts at today's rate in the reporting currency (30 USD = 24 EUR)", async () => {
    await rate(TODAY, "EUR", "50.0000");
    await rate(TODAY, "USD", "40.0000");
    const { space, subscriptions } = await withHistory("1.00");
    await payment(space, {
      amount: { amount: "30", currency: "USD" },
      anchorDate: "2026-11-25",
      categoryId: subscriptions,
    });
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("30"));
  });

  it("BUD-02@poc FR 3: a charge already paid in the month still counts", async () => {
    const { space, accountId, subscriptions } = await withHistory();
    const id = await payment(space, {
      amount: eur("23.98"),
      anchorDate: "2026-11-05",
      categoryId: subscriptions,
    });
    const paid = await call(space, "POST", "/v1/transactions", {
      accountId,
      amount: eur("-23.98"),
      date: "2026-11-05",
      counterparty: "Синтетична підписка",
    });
    expect(paid.statusCode, paid.body).toBe(201);
    const settled = await call(space, "POST", `/v1/recurring/payments/${id}/charges/2026-11-05/settle`, {
      transactionId: paid.json().id,
    });
    expect(settled.statusCode, settled.body).toBe(200);
    const month = await obligations.month(space.householdId, "2026-11", "EUR", undefined, TODAY);
    expect(month!.recurring).toMatchObject([{ paid: true }]);
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("30"));
  });

  it("BUD-02@poc FR 3: without a rate for a payment the limit stays by the average, never an error", async () => {
    const { space, subscriptions } = await withHistory();
    await payment(space, {
      amount: { amount: "30", currency: "USD" },
      anchorDate: "2026-11-25",
      categoryId: subscriptions,
    });
    expect((await proposed(space, subscriptions))!.limit).toEqual(eur("20"));
  });
});
