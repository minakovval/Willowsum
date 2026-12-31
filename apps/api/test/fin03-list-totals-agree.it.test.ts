import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import {
  createCategoryTransactions,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createFxRates } from "../src/modules/fx-rates/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * FIN-03 FR 13 (owner decision 2026-12-31): the summary of «Транзакції», the budget and «Грошовий потік» give the same
 * sums on one set of data. Through the real API on a real PostgreSQL, the modules wired as src/main.ts wires them. Every
 * name and amount is synthetic; the clock is the test's own.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-19";
const clock = { now: () => Date.parse(`${TODAY}T10:00:00Z`) };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
testTelemetryForFile();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

async function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  expect(res.statusCode, `${method} ${url} ${res.body}`).toBeLessThan(300);
  return res.json();
}

async function account(space: Space, currency = "EUR"): Promise<string> {
  const { id } = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний рахунок",
    balance: { amount: "50000.00", currency },
    balanceDate: "2026-01-01",
  });
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [space.householdId] });
  try {
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
  return id as string;
}

async function category(space: Space, name: string): Promise<string> {
  const { groups } = await call(space, "GET", "/v1/categories");
  const found = (groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function tx(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  categoryName: string | null,
  currency = "EUR",
): Promise<string> {
  const { id } = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    counterparty: "Синтетичний контрагент",
  });
  if (categoryName !== null)
    await call(space, "PUT", `/v1/transactions/${id}/category`, {
      categoryId: await category(space, categoryName),
    });
  return id as string;
}

/** «Це переказ» / «Не переказ» of a one-sided transfer (IMP-03 FR 14). */
const oneSided = (space: Space, id: string, isTransfer: boolean) =>
  call(space, "PUT", `/v1/transactions/${id}/one-sided-transfer`, { isTransfer });

/** The service category «Переказ», as the user's table or a rule gives it (BUD-21 FR 16): no person can choose it. */
async function transferCategory(space: Space, id: string): Promise<void> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM categories.categories WHERE household_id = $1 AND system_key = 'transfer'`,
    [space.householdId],
  );
  await db.owner.query(
    `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
     VALUES ($1, $2, $3, 'bank')`,
    [space.householdId, id, rows[0]!.id],
  );
}

type Amount = { amount: string; currency: string };
const same = (m: Amount) => Money.of(m.amount, m.currency).toJSON();

/** The list's summary of November: spending as a positive number, like the budget and the cash flow show it. */
async function list(space: Space, filter: string[] = []) {
  const query = ["date.gte:2026-11-01", "date.lte:2026-11-30", ...filter]
    .map((f) => `filter=${encodeURIComponent(f)}`)
    .join("&");
  const { summary, count } = await call(space, "GET", `/v1/transactions?${query}`);
  return {
    count: count as number,
    income: same(summary.income.total),
    spending: Money.of(summary.expense.total.amount, summary.expense.total.currency).negated().toJSON(),
    difference: same(summary.difference.total),
    noRate: [summary.income.noRateCount, summary.expense.noRateCount, summary.difference.noRateCount],
  };
}

/** The list, the budget and the cash flow of November agree on income, spending and the difference. */
async function expectAgree(space: Space, sums: { income: string; spending: string; difference: string }) {
  const eur = (amount: string) => Money.of(amount, "EUR").toJSON();
  const expected = { income: eur(sums.income), spending: eur(sums.spending) };
  const flow = (await call(space, "GET", "/v1/cashflow?type=month&period=2026-11")).months[0];
  const budget = await call(space, "GET", "/v1/budget/compare?type=month&period=2026-11");
  const { income, spending, difference } = await list(space);
  expect({
    list: { income, spending },
    cashflow: { income: same(flow.income), spending: same(flow.expenses) },
    budget: { income: same(budget.income.overall.current), spending: same(budget.expenses.overall.current) },
  }).toEqual({ list: expected, cashflow: expected, budget: expected });
  expect(difference).toEqual(eur(sums.difference));
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  const parts = testParts(db, { clock, audit, fxRates: rates, categoryDirectory: directory });
  const categorization = db.databases.for("categorization");
  app = testServer(db, {
    flags: fakeFlags(),
    accounts: parts.accounts(),
    transactions: parts.transactions({
      categories: directory,
      flags: fakeFlags(),
      rates: (requests) => rates.rates(requests),
      categoryOf: createTransactionCategories(categorization),
      categoryTransactions: createCategoryTransactions(categorization),
    }),
    categories: parts.categories(),
    categorization: parts.categorization(),
    transferMatching: parts.transferMatching(),
    cashflow: parts.cashflow(),
    budget: parts.budget(),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-03@poc FR 13: a one-sided transfer is in no total (owner decision 2026-12-31)", () => {
  it("FIN-03@poc FR 13, AC36: «Це переказ» takes an outflow and an inflow out of the list's totals, as out of the budget and the cash flow; the rows stay listed", async () => {
    const space = await newSpace();
    const acc = await account(space);
    await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11" });
    await tx(space, acc, "3000.00", "2026-11-02", "Зарплата");
    await tx(space, acc, "-200.00", "2026-11-03", "Продукти");
    const out = await tx(space, acc, "-500.00", "2026-11-04", null);
    const into = await tx(space, acc, "150.00", "2026-11-05", null);
    // Not marked: a debit to an account outside the space is an ordinary one, in all three (owner, 2026-12-04).
    expect(await list(space)).toMatchObject({
      income: { amount: "3150" },
      spending: { amount: "700" },
      difference: { amount: "2450" },
    });
    await oneSided(space, out, true);
    await oneSided(space, into, true);
    await expectAgree(space, { income: "3000", spending: "200", difference: "2800" });
    expect((await list(space)).count).toBe(4);
    // «Не переказ» counts it again, everywhere.
    await oneSided(space, out, false);
    await expectAgree(space, { income: "3000", spending: "700", difference: "2300" });
  });

  it("FIN-03@poc FR 13: a row whose category is the service one «Переказ» is in no total either; a filter keeps the rule", async () => {
    const space = await newSpace();
    const acc = await account(space);
    await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11" });
    await tx(space, acc, "3000.00", "2026-11-02", "Зарплата");
    await tx(space, acc, "-200.00", "2026-11-03", "Продукти");
    await transferCategory(space, await tx(space, acc, "-90.00", "2026-11-04", null));
    await transferCategory(space, await tx(space, acc, "40.00", "2026-11-05", null));
    await expectAgree(space, { income: "3000", spending: "200", difference: "2800" });
    expect(await list(space, ["date.gte:2026-11-04"])).toMatchObject({
      count: 2,
      income: { amount: "0" },
      spending: { amount: "0" },
      difference: { amount: "0" },
    });
  });

  it("FIN-03@poc FR 13: a one-sided transfer in a currency without a rate is not «без курсу» of the totals", async () => {
    const space = await newSpace();
    const uah = await account(space, "UAH");
    const id = await tx(space, uah, "-4100.00", "2026-11-04", null, "UAH");
    await oneSided(space, id, true);
    expect((await list(space)).noRate).toEqual([0, 0, 0]);
  });
});

describe("FIN-03@poc FR 13: a refund lowers «Списання» (owner decision 2026-12-31)", () => {
  it("FIN-03@poc FR 13, AC37: money back in an expense category is no income: it lowers the spending, as in the budget and the cash flow; the difference is the same", async () => {
    const space = await newSpace();
    const acc = await account(space);
    await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11" });
    await tx(space, acc, "3000.00", "2026-11-02", "Зарплата");
    await tx(space, acc, "-200.00", "2026-11-03", "Продукти");
    const refund = await tx(space, acc, "50.00", "2026-11-04", "Продукти");
    await expectAgree(space, { income: "3000", spending: "150", difference: "2850" });
    // Another category, and the row counts by it at once.
    await call(space, "PUT", `/v1/transactions/${refund}/category`, {
      categoryId: await category(space, "Зарплата"),
    });
    await expectAgree(space, { income: "3050", spending: "200", difference: "2850" });
  });

  it("FIN-03@poc FR 13: a filter that leaves only refunds shows them in «Списання» with a plus, never as income", async () => {
    const space = await newSpace();
    const acc = await account(space);
    await tx(space, acc, "-200.00", "2026-11-03", "Продукти");
    await tx(space, acc, "50.00", "2026-11-04", "Продукти");
    expect(await list(space, ["type.eq:in"])).toMatchObject({
      count: 1,
      income: { amount: "0" },
      spending: { amount: "-50" },
      difference: { amount: "50" },
    });
  });

  it("FIN-03@poc FR 13: a refund without a rate is «без курсу» of «Списання», not of «Надходження»; an inflow without a category stays income", async () => {
    const space = await newSpace();
    const eur = await account(space);
    const uah = await account(space, "UAH");
    await tx(space, eur, "20.00", "2026-11-04", null);
    await tx(space, eur, "-5.00", "2026-11-04", "Продукти");
    await tx(space, uah, "410.00", "2026-11-04", "Продукти", "UAH");
    expect(await list(space)).toMatchObject({
      income: { amount: "20" },
      spending: { amount: "5" },
      difference: { amount: "15" },
      noRate: [0, 1, 1],
    });
  });
});

describe("security: FIN-03@poc FR 13, the totals of the list stay exact and inside the space", () => {
  it("FIN-03@poc FR 13: a transaction in «Переказ» that was split counts by its parts, as in the budget and the cash flow; cents are exact", async () => {
    const space = await newSpace();
    const acc = await account(space);
    await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11" });
    await tx(space, acc, "3000.10", "2026-11-02", "Зарплата");
    await tx(space, acc, "0.20", "2026-11-02", "Зарплата");
    const id = await tx(space, acc, "-90.33", "2026-11-04", null);
    await transferCategory(space, id);
    const groceries = await category(space, "Продукти");
    await call(space, "POST", `/v1/transactions/${id}/split`, {
      mode: "categories",
      parts: [
        { categoryId: groceries, amount: "-50.11" },
        { categoryId: groceries, amount: "-40.22" },
      ],
    });
    await expectAgree(space, { income: "3000.30", spending: "90.33", difference: "2909.97" });
  });

  it("FIN-03@poc FR 13: refunds, «Переказ» and one-sided transfers of another space change nothing here", async () => {
    const mine = await newSpace();
    const other = await newSpace();
    const acc = await account(mine);
    await tx(mine, acc, "-10.05", "2026-11-03", "Продукти");
    const before = await list(mine);
    const theirs = await account(other);
    await tx(other, theirs, "77.00", "2026-11-03", "Продукти");
    await transferCategory(other, await tx(other, theirs, "-66.00", "2026-11-03", null));
    await oneSided(other, await tx(other, theirs, "-55.00", "2026-11-03", null), true);
    expect(await list(mine)).toEqual(before);
    expect(before).toMatchObject({ count: 1, income: { amount: "0" }, spending: { amount: "10.05" } });
  });
});
