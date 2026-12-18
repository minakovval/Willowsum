import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { bulkActionsServicesFor } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationCategoryUsage,
  createCategorizationServices,
  createCategoryTransactions,
} from "../src/modules/categorization/index.ts";
import {
  createTransactionCategoryUsage,
  createTransactionLookup,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";

/**
 * BUD-12@main-flows AC 1, server part: `filter=category.eq:none` lists the transactions «Без категорії» — the item «Без
 * категорії: N» of «Готово» opens it — through the real API on a real PostgreSQL. Every name and amount is synthetic; the
 * clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Principal {
  role?: string;
  scoped?: boolean;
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
  principal: Principal = {},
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

interface Category {
  id: string;
  name: string;
}

async function category(space: Space, name: string): Promise<Category> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: Category[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

async function addCategory(space: Space, name: string, groupName = "Харчування"): Promise<Category> {
  const res = await call(space, "GET", "/v1/categories");
  const group = (res.json().groups as { id: string; name: string }[]).find((g) => g.name === groupName)!;
  const created = await call(space, "POST", "/v1/categories", { groupId: group.id, name });
  expect(created.statusCode, created.body).toBe(201);
  return created.json() as Category;
}

async function createAccount(space: Space, name = "Синтетичний рахунок"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name,
    balance: { amount: "5000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function purchase(space: Space, accountId: string, counterparty: string, amount = "-12.40") {
  const t = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date: "2026-10-15",
    counterparty,
  });
  expect(t.statusCode, t.body).toBe(201);
  return t.json().id as string;
}

async function bought(space: Space, accountId: string, categoryId: string, amount = "-12.40") {
  const id = await purchase(space, accountId, "Синтетична кав'ярня", amount);
  const set = await call(space, "PUT", `/v1/transactions/${id}/category`, { categoryId });
  expect(set.statusCode, set.body).toBe(200);
  return id;
}

/** A purchase of 4.00 € split into `a` (3.20) and `b` (0.80) (BUD-01 FR 6). */
async function split(space: Space, accountId: string, a: string, b: string): Promise<string> {
  const t = await purchase(space, accountId, "Синтетичний супермаркет", "-4.00");
  const res = await call(space, "POST", `/v1/transactions/${t}/split`, {
    mode: "categories",
    parts: [
      { categoryId: a, amount: "-3.20" },
      { categoryId: b, amount: "-0.80" },
    ],
  });
  expect(res.statusCode, res.body).toBe(200);
  return t;
}

function list(space: Space, filters: string[], principal: Principal = {}) {
  const query = filters.map((f) => `filter=${encodeURIComponent(f)}`).join("&");
  return call(space, "GET", `/v1/transactions?pageSize=100&${query}`, undefined, principal);
}

const ids = (body: { items: { id: string }[] }) => body.items.map((i) => i.id).sort();

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const ledger = createLedger(db.databases.for("ledger"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          walletUsage: [],
          pendingPostings: [],
        }),
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW })),
            now: () => NOW,
          }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: directory,
          categoryTransactions: createCategoryTransactions(db.databases.for("categorization")),
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [
            createTransactionCategoryUsage(db.databases.for("transactions")),
            createCategorizationCategoryUsage(db.databases.for("categorization"), lookup),
          ],
        }),
        categorization: createCategorizationServices({ transactions: lookup, categories: directory, audit }),
        bulkActions: bulkActionsServicesFor(audit, db.databases, { now: () => NOW }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("BUD-12@main-flows AC1 (server part): «Без категорії: N» opens «Транзакції» with the filter «без категорії»", () => {
  it("BUD-12@main-flows AC1: `category.eq:none` lists exactly the transactions without a category — the count of the import's «Без категорії: N» — and not the categorized or split ones", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const coffee = await addCategory(space, "Кава");
    const groceries = await category(space, "Продукти");
    await bought(space, account, coffee.id);
    await bought(space, account, groceries.id);
    await split(space, account, coffee.id, groceries.id);
    const bare: string[] = [];
    for (let i = 0; i < 4; i++) bare.push(await purchase(space, account, "Синтетичний кіоск", "-1.00"));
    // A category taken off (null) is «без категорії» again, as `categoriesOf` reads it.
    const cleared = await bought(space, account, coffee.id);
    const off = await call(space, "PUT", `/v1/transactions/${cleared}/category`, { categoryId: null });
    expect(off.statusCode, off.body).toBe(200);
    bare.push(cleared);

    const res = await list(space, ["category.eq:none"]);
    expect(res.statusCode, res.body).toBe(200);
    expect(ids(res.json())).toEqual([...bare].sort());
    expect(res.json()).toMatchObject({ count: 5 });
    // With another filter all must hold; with a category filter the sets are ANDed (none is in both).
    expect((await list(space, ["category.eq:none", `category.eq:${coffee.id}`])).json().count).toBe(0);
    expect((await list(space, ["category.eq:none", "amount.gte:1"])).json().count).toBe(5);
  });

  it("BUD-12@main-flows AC1: another space's transactions are not listed, and a scoped member is refused as for the whole list", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const mine = await purchase(space, await createAccount(space), "Синтетичний кіоск");
    await purchase(other, await createAccount(other), "Синтетичний кіоск");
    const res = await list(space, ["category.eq:none"]);
    expect(ids(res.json())).toEqual([mine]);
    const scoped = await list(space, ["category.eq:none"], { scoped: true });
    expect(scoped.statusCode, scoped.body).toBeGreaterThanOrEqual(400);
    expect(scoped.json()).not.toHaveProperty("items");
  });

  it("BUD-12@main-flows AC1: `none` only as `category.eq:none` — in `category.in` or with another operator it is 400 VALIDATION_FAILED, never a partial list", async () => {
    const space = await newSpace();
    const coffee = await addCategory(space, "Кава");
    for (const f of [`category.in:none,${coffee.id}`, "category.in:none", "category.gte:none"]) {
      const res = await list(space, [f]);
      expect(res.statusCode, f).toBe(400);
    }
  });
});
