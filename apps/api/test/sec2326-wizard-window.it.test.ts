import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
import {
  createBudgetTransactions,
  createTransactionLookup,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** BUD-01 FR 12: the budget services the category delete removes limits with (created with the server). */
let budgetServices: BudgetServices;

/** Security review of #2326: what the budget wizard's look-back and its chosen base may read. Synthetic data only. */
const WEB = "http://localhost:5173";
const at = (date: string) => Date.parse(`${date}T10:00:00Z`);
const TODAY = "2026-11-18";
let now = at(TODAY);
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

async function account(space: Space, kind = "current", currency = "EUR"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind,
    name: `Синтетичний ${kind}`,
    balance: { amount: "5000.00", currency },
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
async function spend(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  categoryName: string | null,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const { currency = "EUR", ...rest } = extra as { currency?: string };
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    counterparty: "Синтетичний продавець",
    ...rest,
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

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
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
        categories: createCategoriesServices({
          audit,
          clock,
          newId: randomUUID,
          usage: [createBudgetCategoryUsage(db.databases.for("budget"), () => budgetServices)],
        }),
        categorization: createCategorizationServices({ transactions: lookup, categories: directory, audit }),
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
  vi.restoreAllMocks();
  now = at(TODAY);
});

async function wizard(space: Space) {
  const res = await call(space, "GET", "/v1/budget/wizard");
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

/** A month of history on the account: groceries, cafes and the salary, all categorized. */
async function history(
  space: Space,
  acc: string,
  p: string,
  amounts: { groceries?: string; cafes?: string; salary?: string },
) {
  if (amounts.groceries) await spend(space, acc, `-${amounts.groceries}`, `${p}-05`, "Продукти");
  if (amounts.cafes) await spend(space, acc, `-${amounts.cafes}`, `${p}-12`, "Кафе і ресторани");
  if (amounts.salary) await spend(space, acc, amounts.salary, `${p}-25`, "Зарплата");
}

describe("BUD-02@poc FR 2 security: what the wizard's look-back may start from", () => {
  const OLD = ["2023-10", "2023-11", "2023-12"];
  /** 3 months of 2023 and one 2026-10 operation the budget does not count: it must not move the look-back. */
  async function oldHistory() {
    const space = await newSpace();
    const acc = await account(space);
    for (const p of OLD) await history(space, acc, p, { groceries: "100.00", salary: "1000.00" });
    return { space, acc };
  }
  /** `dataTo` — where the data ends: later than the base only with an operation of the current month (FR 2). */
  async function expectOldBase(space: Space, dataTo = "2023-12") {
    expect((await wizard(space)).fromSpending).toMatchObject({
      available: true,
      base: { from: "2023-10", to: "2023-12" },
      dataTo,
      incomePlan: eur("1000"),
      categories: [{ average: eur("100"), limit: eur("100") }],
    });
  }

  it("a hidden operation does not move the look-back and is in no sum", async () => {
    const { space, acc } = await oldHistory();
    const late = await spend(space, acc, "-70.00", "2026-10-05", "Продукти");
    const inBase = await spend(space, acc, "-900.00", "2023-12-06", "Продукти");
    await db.owner.query("UPDATE transactions.transactions SET hidden = true WHERE id = ANY($1::uuid[])", [
      [late, inBase],
    ]);
    await expectOldBase(space);
  });

  it("a marked one-sided transfer does not move the look-back and is in no sum", async () => {
    const { space, acc } = await oldHistory();
    const late = await spend(space, acc, "-70.00", "2026-10-05", "Продукти");
    const inBase = await spend(space, acc, "-900.00", "2023-12-06", "Продукти");
    await db.owner.query(
      "UPDATE transactions.transactions SET one_sided = 'marked' WHERE id = ANY($1::uuid[])",
      [[late, inBase]],
    );
    await expectOldBase(space);
  });

  it("a transfer between own accounts does not move the look-back and is in no sum", async () => {
    const { space, acc } = await oldHistory();
    const other = await account(space, "cash");
    for (const date of ["2026-10-05", "2023-12-06"]) {
      const out = await spend(space, acc, "-900.00", date, null);
      const into = await spend(space, other, "900.00", date, null);
      const id = randomUUID();
      await db.owner.query(
        "INSERT INTO transactions.transfers (household_id, id, outflow_id, inflow_id) VALUES ($1, $2, $3, $4)",
        [space.householdId, id, out, into],
      );
      await db.owner.query(
        "UPDATE transactions.transactions SET transfer_id = $1 WHERE id = ANY($2::uuid[])",
        [id, [out, into]],
      );
    }
    await expectOldBase(space);
  });

  it("an account outside the budget does not move the look-back", async () => {
    const { space } = await oldHistory();
    const savings = await account(space, "savings");
    await spend(space, savings, "-70.00", "2026-10-05", "Продукти");
    await expectOldBase(space);
  });

  it("an operation of the current month does not move the look-back", async () => {
    const { space, acc } = await oldHistory();
    await spend(space, acc, "-70.00", "2026-11-05", "Продукти");
    await expectOldBase(space, "2026-11");
  });

  it("a scoped member gets «not found» with `to` too; another space's base is not available", async () => {
    const { space } = await oldHistory();
    const scoped = await call(space, "GET", "/v1/budget/wizard?to=2023-12", undefined, {
      role: "viewer",
      scoped: true,
    });
    expect(scoped.statusCode).toBe(404);
    const stranger = await newSpace();
    const res = await call(stranger, "GET", "/v1/budget/wizard?to=2023-12");
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([{ in: "query", path: "to", issue: "not_available" }]);
  });

  it("a chosen base measures irregular income over its own 6 months", async () => {
    const space = await newSpace();
    const acc = await account(space);
    const pay = [
      "1000",
      "200",
      "1000",
      "1000",
      "1900",
      "1000",
      "3000",
      "3000",
      "3000",
      "3000",
      "3000",
      "3000",
    ];
    for (const [i, salary] of pay.entries())
      await history(
        space,
        acc,
        `${2025 + Math.floor((10 + i) / 12)}-${String(((10 + i) % 12) + 1).padStart(2, "0")}`,
        {
          salary: `${salary}.00`,
        },
      );
    const res = await call(space, "GET", "/v1/budget/wizard?to=2026-04");
    expect(res.json().fromSpending).toMatchObject({ incomeIrregular: true, incomePlan: eur("200") });
    expect((await wizard(space)).fromSpending).toMatchObject({
      incomeIrregular: false,
      incomePlan: eur("3000"),
    });
  });

  it("the last date is read inside one space: another space's account id gives nothing", async () => {
    const { space, acc } = await oldHistory();
    const stranger = await newSpace();
    const reads = createBudgetTransactions(db.databases.for("transactions"));
    expect(await reads.lastDate(space.householdId, [acc], "2026-10-31")).toBe("2023-12-25");
    expect(await reads.lastDate(stranger.householdId, [acc], "2026-10-31")).toBeNull();
  });

  it("an operation left out for want of a rate does not cut the 6 months of an older base", async () => {
    const space = await newSpace();
    const acc = await account(space);
    const usd = await account(space, "current", "USD");
    const pay = ["1000.00", "200.00", "1000.00", "1000.00", "1900.00", "1000.00"];
    for (const [i, salary] of pay.entries()) await history(space, acc, `2024-0${1 + i}`, { salary });
    const before = (await wizard(space)).fromSpending;
    expect(before).toMatchObject({ incomeIrregular: true, incomePlan: eur("200") });
    await spend(space, usd, "-5.00", "2026-08-05", "Продукти", { currency: "USD" });
    const after = (await wizard(space)).fromSpending;
    expect(after).toEqual({ ...before, dataTo: "2026-08" });
  });

  it("a share of another month does not stop the second look-back after an operation without a rate", async () => {
    const space = await newSpace();
    const acc = await account(space);
    const usd = await account(space, "current", "USD");
    const pay = ["1000.00", "200.00", "1000.00", "1000.00", "1900.00", "1000.00"];
    for (const [i, salary] of pay.entries()) await history(space, acc, `2024-0${1 + i}`, { salary });
    const later = await spend(space, acc, "-120.00", "2024-06-10", null);
    const split = await call(space, "POST", `/v1/transactions/${later}/split`, {
      mode: "months",
      startMonth: "2026-07",
      months: 3,
      categoryId: await category(space, "Продукти"),
    });
    expect(split.statusCode, split.body).toBe(200);
    const before = (await wizard(space)).fromSpending;
    expect(before).toMatchObject({ dataTo: "2024-06", incomeIrregular: true, incomePlan: eur("200") });
    await spend(space, usd, "-5.00", "2026-08-05", "Продукти", { currency: "USD" });
    expect((await wizard(space)).fromSpending).toEqual({ ...before, dataTo: "2026-08" });
  });
});
