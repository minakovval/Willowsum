import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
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
  createCreditAccounts,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createBudgetCategoryUsage,
  createBudgetObligations,
  createBudgetPlanSources,
  createBudgetServices,
  type BudgetServices,
} from "../src/modules/budget/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalPlans, createGoalsServices, createGoalSpends } from "../src/modules/goals/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createMerchantDirectory, createMerchantsServices } from "../src/modules/merchants/index.ts";
import {
  createRecurringCategoryUsage,
  createRecurringMonth,
  createRecurringServices,
} from "../src/modules/recurring/index.ts";
import {
  createAccountPayments,
  createBudgetTransactions,
  createTransactionHistory,
  createTransactionLookup,
  createTransactionsServices,
  createTransactionTexts,
} from "../src/modules/transactions/index.ts";
import { sameDayAndAmount } from "../src/modules/transactions/adapters/db/store.ts";
import {
  SIMILAR_CANDIDATES_MAX,
  similarTransactionRoute,
} from "../src/modules/transactions/adapters/http/similar.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** BUD-01 FR 12: the budget services the category delete removes limits with (created with the server). */
let budgetServices: BudgetServices;

/**
 * BUD-11@PoC «Ручний режим без підключення банку» through the real API on a real PostgreSQL: a manual expense in
 * «Можна витратити» (AC1), a manual account in the budget like an account with imported statements (FR 4), «Схожа
 * витрата вже є» (FR 3, AC4, edge case 1) and «Оновити залишок» with «Коригування» (FR 8, AC5, edge case 2). The same
 * wiring as bud03c-spendable.it.test.ts (modules accounts, transactions, categorization, budget, goals, recurring), with
 * categorization's `TransactionCategories` behind the transactions routes as src/main.ts wires it. Every name and amount
 * is synthetic; the clock is the test's own (Kyiv): 12 November 2026.
 */
const WEB = "http://localhost:5173";
const at = (date: string) => Date.parse(`${date}T10:00:00Z`);
let now = at("2026-11-12");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let obligations: ReturnType<typeof createBudgetObligations>;
/** The test's planned expenses of saved payoff plans (module debt-payoff's port), by space. */
const extras = new Map<string, { accountId: string; amount: Money }[]>();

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
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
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

async function category(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function transaction(space: Space, accountId: string, amount: string, date: string): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: eur(amount),
    date,
    counterparty: "Синтетичний продавець",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function createBudget(space: Space, body: Record<string, unknown>) {
  const res = await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11", ...body });
  expect(res.statusCode, res.body).toBe(201);
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const liabilities = createLiabilities(db.databases.for("liabilities"), audit);
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const recurring = createRecurringServices({
    history: createTransactionHistory(db.databases.for("transactions")),
    transactionCategories: createTransactionCategories(db.databases.for("categorization")),
    fx,
    merchants: createMerchantDirectory(db.databases.for("merchants")),
    accounts: createAccountDirectory(db.databases.for("accounts")),
    categories: directory,
    audit,
    clock,
    newId: randomUUID,
  });
  const goals = createGoalsServices({
    accounts: createAccountDirectory(db.databases.for("accounts")),
    ledger,
    // BUD-03@PoC EC5: «Витратити з цілі» needs the transactions' lookup.
    transactions: createTransactionLookup(db.databases.for("transactions")),
    audit,
    clock,
    newId: randomUUID,
  });
  obligations = createBudgetObligations({
    recurring: createRecurringMonth(db.databases.for("recurring"), recurring),
    credit: createCreditAccounts(db.databases.for("accounts")),
    liabilities,
    payments: createAccountPayments(db.databases.for("transactions")),
    fx,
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
          liabilities,
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx,
          audit,
          clock,
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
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
          categoryOf: createTransactionCategories(db.databases.for("categorization")),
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
        goals,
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
          obligations,
          planSources: createBudgetPlanSources({
            goals: createGoalPlans(db.databases.for("goals"), goals),
            debts: { inMonth: async (householdId) => extras.get(householdId) ?? [] },
            fx,
          }),
          goalSpends: createGoalSpends(db.databases.for("goals")),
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
  now = at("2026-11-12");
});

const TODAY = "2026-11-12";

async function spendable(space: Space): Promise<{ amount: unknown; spent: unknown }> {
  const res = await call(space, "GET", "/v1/budget/periods/2026-11/spendable");
  expect(res.statusCode, res.body).toBe(200);
  const figures = res.json().figures as { amount: unknown; mini: { row: string; amount: unknown }[] };
  return { amount: figures.amount, spent: figures.mini.find((m) => m.row === "spent")!.amount };
}

/** A manual account of the kind «Готівка» named «Гаманець» with its opening balance on 1 January. */
const wallet = (space: Space, balance: string) =>
  account(space, { kind: "cash", name: "Гаманець", balance: eur(balance), balanceDate: "2026-01-01" });

async function categorised(space: Space, acc: string, amount: string, date: string, name: string) {
  const id = await transaction(space, acc, amount, date);
  const set = await call(space, "PUT", `/v1/transactions/${id}/category`, {
    categoryId: await category(space, name),
  });
  expect(set.statusCode, set.body).toBe(200);
  return id;
}

const similar = (
  space: Space,
  query: Record<string, string>,
  principal: { scoped?: boolean; role?: string } = {},
) =>
  call(
    space,
    "GET",
    `/v1/transactions/similar?${new URLSearchParams(query).toString()}`,
    undefined,
    principal,
  );

describe("BUD-11@PoC: a manual expense and a manual account in the budget", () => {
  it("BUD-11@PoC AC1: «Можна витратити» 800 € — a manual 25 € in «Кафе і ресторани» saved through «Нова транзакція» makes it 775 €", async () => {
    const space = await newSpace();
    const acc = await wallet(space, "300.00");
    await createBudget(space, { incomePlan: eur("800") });
    expect((await spendable(space)).amount).toEqual(eur("800"));
    await categorised(space, acc, "-25.00", TODAY, "Кафе і ресторани");
    const after = await spendable(space);
    expect(after.amount).toEqual(eur("775"));
    expect(after.spent).toEqual(eur("25"));
  });

  it("BUD-11@PoC FR 4: a manual account counts in the budget the same as an account with imported statements — the same expense on each lowers «Можна витратити» by the same sum", async () => {
    const space = await newSpace();
    const manual = await wallet(space, "300.00");
    const imported = await current(space);
    await db.owner.query(
      `UPDATE accounts.accounts SET source = 'import' WHERE household_id = $1 AND id = $2`,
      [space.householdId, imported],
    );
    await createBudget(space, { incomePlan: eur("800") });
    await categorised(space, manual, "-25.00", TODAY, "Кафе і ресторани");
    expect((await spendable(space)).amount).toEqual(eur("775"));
    await categorised(space, imported, "-25.00", TODAY, "Кафе і ресторани");
    const after = await spendable(space);
    expect(after.amount).toEqual(eur("750"));
    expect(after.spent).toEqual(eur("50"));
  });
});

describe("BUD-11@PoC FR 3: «Схожа витрата вже є» while «Нова транзакція» is saved", () => {
  it("BUD-11@PoC AC4: a manual 25 € «Кафе і ресторани» today — another 25 € «Кафе і ресторани» today is «схожа», and it is saved all the same", async () => {
    const space = await newSpace();
    const acc = await wallet(space, "300.00");
    const cafes = await category(space, "Кафе і ресторани");
    const query = { date: TODAY, amount: "-25.00", currency: "EUR", categoryId: cafes };
    const before = await similar(space, query);
    expect([before.statusCode, before.json()]).toEqual([200, { similar: false }]);
    await categorised(space, acc, "-25.00", TODAY, "Кафе і ресторани");

    const check = await similar(space, query);
    expect([check.statusCode, check.json()]).toEqual([200, { similar: true }]);
    // Never a refusal: the second one is saved.
    await categorised(space, acc, "-25.00", TODAY, "Кафе і ресторани");
    const list = await call(space, "GET", "/v1/transactions");
    expect((list.json().items as unknown[]).length).toBe(2);
  });

  it("BUD-11@PoC EC1: only the same date, amount and category is «схожа» — another day, amount, currency or category, a hidden or uncategorised one is not", async () => {
    const space = await newSpace();
    const acc = await wallet(space, "300.00");
    const cafes = await category(space, "Кафе і ресторани");
    await categorised(space, acc, "-25.00", TODAY, "Кафе і ресторани");
    await transaction(space, acc, "-30.00", TODAY);
    const base = { date: TODAY, amount: "-25", currency: "EUR", categoryId: cafes };
    // The amount compares as a number: «-25» is «-25.00».
    expect((await similar(space, base)).json()).toEqual({ similar: true });
    for (const other of [
      { date: "2026-11-11" },
      { amount: "-25.01" },
      { amount: "25.00" },
      { currency: "USD" },
      { categoryId: await category(space, "Продукти") },
      { amount: "-30.00" },
    ])
      expect((await similar(space, { ...base, ...other })).json(), JSON.stringify(other)).toEqual({
        similar: false,
      });
  });

  it("BUD-11@PoC EC1: an uncategorised one of the same date and amount is not «схожа»; a hidden one stops being «схожа»", async () => {
    const space = await newSpace();
    const acc = await wallet(space, "300.00");
    const cafes = await category(space, "Кафе і ресторани");
    const query = { date: TODAY, amount: "-25.00", currency: "EUR", categoryId: cafes };
    await transaction(space, acc, "-25.00", TODAY);
    expect((await similar(space, query)).json()).toEqual({ similar: false });
    const hidden = await categorised(space, acc, "-25.00", TODAY, "Кафе і ресторани");
    expect((await similar(space, query)).json()).toEqual({ similar: true });
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true WHERE household_id = $1 AND id = $2`,
      [space.householdId, hidden],
    );
    expect((await similar(space, query)).json()).toEqual({ similar: false });
  });

  it("BUD-11@PoC FR 3: the check is bound to the space — another space's expense is never «схожа»; a scoped member gets «not found»; a bad query names the field, not the value", async () => {
    const space = await newSpace();
    const acc = await wallet(space, "300.00");
    const cafes = await category(space, "Кафе і ресторани");
    await categorised(space, acc, "-25.00", TODAY, "Кафе і ресторани");
    const query = { date: TODAY, amount: "-25.00", currency: "EUR", categoryId: cafes };

    const stranger = await newSpace();
    const theirs = await similar(stranger, {
      ...query,
      categoryId: await category(stranger, "Кафе і ресторани"),
    });
    expect([theirs.statusCode, theirs.json()]).toEqual([200, { similar: false }]);
    // Even with this space's category id: nothing of another space is read.
    expect((await similar(stranger, query)).json()).toEqual({ similar: false });

    const scoped = await similar(space, query, { role: "editor", scoped: true });
    expect(scoped.statusCode).toBe(404);
    expect(leakText(scoped.body)).not.toContain("similar");

    for (const [path, bad] of [
      ["amount", { amount: "-25,00" }],
      ["amount", { amount: "-0.000" }],
      ["currency", { currency: "XXQ" }],
      ["date", { date: "2026-11-31" }],
      ["date", { date: "2026-11-20" }],
    ] as const) {
      const res = await similar(space, { ...query, ...bad });
      expect(res.statusCode, path).toBe(400);
      expect(res.json().errors).toEqual([expect.objectContaining({ in: "query", path })]);
      expect(leakText(res.body)).not.toContain(Object.values(bad)[0]!);
    }
  });

  it("BUD-11@PoC FR 3: the check is a read behind transactions.duplicates and household.data.read; a scoped member gets «not found» before the query is read, a bad query too", async () => {
    expect(similarTransactionRoute.access).toEqual({
      permission: "household.data.read",
      feature: "transactions.duplicates",
    });
    const space = await newSpace();
    const res = await similar(
      space,
      { date: "2026-11-31", amount: "x", currency: "XXQ", categoryId: randomUUID() },
      { role: "editor", scoped: true },
    );
    expect(res.statusCode).toBe(404);
    expect(leakText(res.body)).not.toMatch(/date|amount|currency/);
  });

  it("BUD-11@PoC FR 3: the candidates are bound to the space by the query itself, not only by row policies, and at most 50 are compared", async () => {
    const space = await newSpace();
    const acc = await wallet(space, "300.00");
    for (let i = 0; i < 3; i++) await transaction(space, acc, "-25.00", TODAY);
    const stranger = await newSpace();
    const amount = Money.of("-25.00", "EUR");
    // The owner connection bypasses row policies: only the WHERE clause keeps another space out.
    const asOwner = async (householdId: string, limit: number): Promise<string[]> => {
      await db.owner.query("BEGIN");
      try {
        await db.owner.query("SET LOCAL search_path = transactions");
        return await sameDayAndAmount(db.owner, householdId, TODAY, amount, limit);
      } finally {
        await db.owner.query("ROLLBACK");
      }
    };
    expect(await asOwner(stranger.householdId, 50)).toEqual([]);
    expect(await asOwner(space.householdId, 50)).toHaveLength(3);
    expect(await asOwner(space.householdId, 2)).toHaveLength(2);
    expect(SIMILAR_CANDIDATES_MAX).toBe(50);
  });
});

describe("BUD-11@PoC FR 3: the «Схожа витрата вже є» hint leaves out what is not a live expense", () => {
  const excluded: [string, string][] = [
    ["a hidden", "hidden = true"],
    ["a merged-away (duplicate)", "merged_into = gen_random_uuid()"],
    ["a transfer's side", "transfer_id = gen_random_uuid()"],
    ["a split", "split_mode = 'categories'"],
    ["a rolled-back", "hidden = true, rolled_back_at = now()"],
  ];
  for (const [name, set] of excluded)
    it(`BUD-11@PoC FR 3: ${name} transaction of the same date, amount and category is not «схожа»`, async () => {
      const space = await newSpace();
      const acc = await wallet(space, "300.00");
      const cafes = await category(space, "Кафе і ресторани");
      const query = { date: TODAY, amount: "-25.00", currency: "EUR", categoryId: cafes };
      const id = await categorised(space, acc, "-25.00", TODAY, "Кафе і ресторани");
      expect((await similar(space, query)).json()).toEqual({ similar: true });
      await db.owner.query(
        `UPDATE transactions.transactions SET ${set} WHERE household_id = $1 AND id = $2`,
        [space.householdId, id],
      );
      expect((await similar(space, query)).json()).toEqual({ similar: false });
    });
});

describe("BUD-11@PoC FR 8: «Оновити залишок» on a manual account — «Коригування»", () => {
  it("BUD-11@PoC AC5, FR 8: «Гаманець» at 140 €, 120 € entered — −20 € «Коригування», neither in spending nor in «Можна витратити»; deleting it brings 140 € back; both in the audit log (EC2)", async () => {
    const space = await newSpace();
    const acc = await wallet(space, "140.00");
    await createBudget(space, { incomePlan: eur("800") });
    const res = await call(space, "POST", `/v1/accounts/${acc}/balance`, { balance: eur("120.00") });
    expect(res.statusCode, res.body).toBe(200);
    const made = res.json();
    expect(made).toMatchObject({
      changed: true,
      balance: eur("120"),
      adjustment: { amount: eur("-20"), date: TODAY },
    });
    // Against the service account «Коригування», not «Зовнішні кошти»: neither income nor spending.
    const { rows: sides } = await db.owner.query<{ service_kind: string }>(
      `SELECT a.service_kind FROM ledger.postings p
         JOIN ledger.accounts a ON a.household_id = p.household_id
          AND a.id IN (p.debit_account_id, p.credit_account_id) AND a.service_kind IS NOT NULL
        WHERE p.household_id = $1 AND p.entry_id = $2`,
      [space.householdId, made.adjustment.id],
    );
    expect(sides.map((s) => s.service_kind)).toEqual(["adjustment"]);
    const after = await spendable(space);
    expect(after).toEqual({ amount: eur("800"), spent: eur("0") });
    // Seen among the account's entries (the card's list).
    const view = (await call(space, "GET", `/v1/accounts/${acc}`)).json();
    expect(view.adjustments).toEqual([
      expect.objectContaining({ id: made.adjustment.id, amount: eur("-20") }),
    ]);

    const del = await call(space, "DELETE", `/v1/accounts/${acc}/balance-adjustments/${made.adjustment.id}`);
    expect([del.statusCode, del.json()]).toEqual([200, { balance: eur("140") }]);
    await runWorker(space.householdId);
    // The space has this one account: its adjustment's entries are the only ones of the type.
    const { rows: entries } = await db.owner.query<{ action: string }>(
      `SELECT action FROM audit.entries WHERE household_id = $1 AND entity_type = 'accounts.balance-adjustment'
        ORDER BY occurred_at, action`,
      [space.householdId],
    );
    expect(entries.map((e) => e.action)).toEqual(["create", "delete"]);
  });
});
