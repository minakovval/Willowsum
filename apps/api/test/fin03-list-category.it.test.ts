import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createTransactionLookup, createTransactionsServices } from "../src/modules/transactions/index.ts";

/**
 * FIN-03@PoC FR 13: a row of `GET /v1/transactions` carries the transaction's own category, read once for the whole
 * page, so the screens ask nothing per row — through the real API on a real PostgreSQL. Every name and amount is
 * synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let reads = 0;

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

type Row = { id: string; categoryId: string | null };

async function rows(space: Space, principal: Principal = {}) {
  const res = await call(space, "GET", "/v1/transactions?pageSize=100", undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return new Map((res.json().items as Row[]).map((r) => [r.id, r.categoryId]));
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const ledger = createLedger(db.databases.for("ledger"));
  const categoryOf = createTransactionCategories(db.databases.for("categorization"));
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
          categoryOf: {
            categoriesOf: (householdId, ids) => {
              reads += 1;
              return categoryOf.categoriesOf(householdId, ids);
            },
          },
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
        }),
        categorization: createCategorizationServices({ transactions: lookup, categories: directory, audit }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-03@PoC FR 13: the category of a row of the list", () => {
  it("FIN-03@PoC FR 13: each row carries its own category or null, read once for the whole page", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const first = await bought(space, account, groceries.id);
    const second = await bought(space, account, groceries.id);
    const none = await purchase(space, account, "Синтетичний кіоск");
    reads = 0;
    expect([...(await rows(space))].sort()).toEqual(
      [
        [first, groceries.id],
        [second, groceries.id],
        [none, null],
      ].sort(),
    );
    expect(reads).toBe(1);
  });

  it.each(["owner", "admin", "editor", "viewer", "advisor"])(
    "FIN-03@PoC FR 13: the role %s reads the category of a row",
    async (role) => {
      const space = await newSpace();
      const groceries = await category(space, "Продукти");
      const id = await bought(space, await createAccount(space), groceries.id);
      expect((await rows(space, { role })).get(id)).toBe(groceries.id);
    },
  );

  it.each(["editor", "viewer", "advisor"])(
    "FIN-03@PoC FR 13: a %s with restricted access gets no list, so no category and no record",
    async (role) => {
      const space = await newSpace();
      const groceries = await category(space, "Продукти");
      const id = await bought(space, await createAccount(space), groceries.id);
      reads = 0;
      const res = await call(space, "GET", "/v1/transactions", undefined, { role, scoped: true });
      expect(res.statusCode).toBe(404);
      expect(leakText(res.body)).not.toContain(id);
      expect(leakText(res.body)).not.toContain(groceries.id);
      expect(reads).toBe(0);
    },
  );

  it("FIN-03@PoC FR 13: a category is read inside the space — a row another space keeps for the same transaction id is never shown", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const id = await purchase(mine, await createAccount(mine), "Синтетичний кіоск");
    const foreign = await category(theirs, "Продукти");
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source, version)
       VALUES ($1, $2, $3, 'manual', 1)`,
      [theirs.householdId, id, foreign.id],
    );
    expect((await rows(mine)).get(id)).toBeNull();
    expect((await rows(theirs)).size).toBe(0);
  });
});
