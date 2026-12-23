import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createGoalsServices } from "../src/modules/goals/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createGoalTransactions,
  createTransactionLookup,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of #2373 (BUD-05@poc FR 10, AC16): which operations move the window of the average, the refusal of a
 * scoped member, rates of old months. Real API and PostgreSQL; synthetic data; the test's own clock (15 November 2026).
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-15T10:00:00Z");
const clock = { now: () => NOW };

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
  method: "GET" | "POST",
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
    for (let i = 0; i < 50; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

async function account(
  space: Space,
  kind = "current",
  currency = "EUR",
  amount = "50000.00",
): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind,
    name: `Синтетичний ${kind} ${currency}`,
    balance: { amount, currency },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function transaction(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  extra: { currency?: string; counterparty?: string } = {},
): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: extra.currency ?? "EUR" },
    date,
    ...(extra.counterparty ? { counterparty: extra.counterparty } : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** Official NBU rate: 1 `currency` = `uah` UAH on `date`. */
async function rate(date: string, currency: string, uah: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())`,
    [date, currency, uah],
  );
}

/** Sets the category of a transaction by its name in the space's tree (BUD-01). */
async function categoryId(space: Space, name: string): Promise<string> {
  const tree = await call(space, "GET", "/v1/categories");
  expect(tree.statusCode, tree.body).toBe(200);
  const id = (tree.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name)?.id;
  expect(id, name).toBeDefined();
  return id!;
}

const average = async (space: Space, query = "") => {
  const res = await call(space, "GET", `/v1/goals/emergency-average${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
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
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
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
          rates: (requests) =>
            createFxRates({ db: db.databases.for("fx-rates"), now: clock.now }).rates(requests),
          audit,
          clock,
          newId: randomUUID,
        }),
        categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
        }),
        goals: createGoalsServices({
          accounts,
          ledger,
          transactions: createTransactionLookup(db.databases.for("transactions")),
          reads: {
            transactions: createGoalTransactions(db.databases.for("transactions")),
            fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
            categorization: createTransactionCategories(db.databases.for("categorization")),
            categories: directory,
          },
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

describe("sec2373 BUD-05@poc FR 10: what may move the window of the average (#2306)", () => {
  const AUGUST = { average: eur("600"), months: 1, from: "2026-03-01", to: "2026-08-31", outdated: true };
  /** One 600 € expense in August; a second operation in October that the space does not count. */
  async function augustAnd(change: string): Promise<Space> {
    const space = await newSpace();
    const current = await account(space);
    const august = await transaction(space, current, "-600.00", "2026-08-10");
    const later = await transaction(space, current, "-70.00", "2026-10-10");
    expect(await average(space)).toMatchObject({ to: "2026-10-31", outdated: false });
    await db.owner.query(
      `UPDATE transactions.transactions SET ${change} WHERE id = $1 AND $2::uuid IS NOT NULL`,
      [later, august],
    );
    return space;
  }

  it("a later hidden operation does not move the window", async () => {
    expect(await average(await augustAnd("hidden = true"))).toMatchObject(AUGUST);
  });

  it("a later merged duplicate does not move the window", async () => {
    expect(await average(await augustAnd("merged_into = $2"))).toMatchObject(AUGUST);
  });

  it("a later one-sided transfer marked as such does not move the window; a flagged or dismissed one does", async () => {
    expect(await average(await augustAnd("one_sided = 'marked'"))).toMatchObject(AUGUST);
    for (const state of ["flagged", "dismissed"])
      expect(await average(await augustAnd(`one_sided = '${state}'`))).toMatchObject({
        to: "2026-10-31",
        outdated: false,
      });
  });

  it("a later transfer between own accounts does not move the window", async () => {
    const space = await newSpace();
    const current = await account(space);
    const savings = await account(space, "savings");
    await transaction(space, current, "-600.00", "2026-08-10");
    const res = await call(space, "POST", "/v1/transactions/transfers", {
      fromAccountId: current,
      toAccountId: savings,
      amount: eur("100.00"),
      date: "2026-10-10",
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(await average(space)).toMatchObject(AUGUST);
  });

  it("the last day of the previous month moves the window, the first day of this month does not", async () => {
    const space = await newSpace();
    const current = await account(space);
    await transaction(space, current, "-600.00", "2026-08-10");
    await transaction(space, current, "-70.00", "2026-11-01");
    expect(await average(space)).toMatchObject(AUGUST);
    await transaction(space, current, "10.00", "2026-10-31");
    expect(await average(space)).toMatchObject({ average: eur("200"), months: 3, to: "2026-10-31" });
  });

  it("a scoped member gets the same refusal for an old, a fresh and an empty history: no window, no mark", async () => {
    const bodies: string[] = [];
    for (const date of ["2025-03-10", "2026-10-10", null]) {
      const space = await newSpace();
      if (date) await transaction(space, await account(space), "-600.00", date);
      for (const role of ["viewer", "editor"]) {
        const res = await call(space, "GET", "/v1/goals/emergency-average", undefined, {
          role,
          scoped: true,
        });
        expect(res.statusCode).toBe(404);
        const { code, title, status, ...rest } = res.json();
        for (const key of ["outdated", "from", "to", "months", "average"])
          expect(rest).not.toHaveProperty(key);
        bodies.push(JSON.stringify({ code, title, status, keys: Object.keys(rest).sort() }));
      }
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it("an old month is converted at its own day's rate, not today's or the window's end", async () => {
    const space = await newSpace();
    const uah = await account(space, "current", "UAH", "900000.00");
    await rate("2025-01-10", "EUR", "40.00");
    await rate("2025-02-10", "EUR", "50.00");
    await rate("2026-11-14", "EUR", "80.00");
    await transaction(space, uah, "-4000.00", "2025-01-10", { currency: "UAH" });
    await transaction(space, uah, "-4000.02", "2025-02-10", { currency: "UAH" });
    // 100 € + 80,0004 € = 180,0004 € ÷ 2 = 90,0002 € → 90,00 €.
    expect(await average(space)).toMatchObject({
      average: eur("90"),
      months: 2,
      to: "2025-02-28",
      outdated: true,
      approximate: false,
      unavailableCount: 0,
    });
  });

  it("an old month without any rate gives no average and says so", async () => {
    const space = await newSpace();
    const uah = await account(space, "current", "UAH", "900000.00");
    await transaction(space, uah, "-4000.00", "2019-02-10", { currency: "UAH" });
    expect(await average(space)).toMatchObject({
      average: null,
      months: 0,
      unavailableCount: 1,
      approximate: true,
    });
  });

  it("the earliest date the database takes does not break the window", async () => {
    const space = await newSpace();
    await transaction(space, await account(space), "-600.00", "1900-01-01");
    expect(await average(space)).toMatchObject({ from: "1899-08-01", to: "1900-01-31", outdated: true });
  });

  it("only a transaction of this month, shared over earlier months: no average", async () => {
    const space = await newSpace();
    const id = await transaction(space, await account(space), "-300.00", "2026-11-03");
    await db.owner.query(`UPDATE transactions.transactions SET split_mode = 'months' WHERE id = $1`, [id]);
    await db.owner.query(
      `INSERT INTO transactions.transaction_parts (household_id, transaction_id, position, category_id, month, amount, currency)
       VALUES ($1, $2, 0, $3, '2026-10-01', '-150.00', 'EUR'), ($1, $2, 1, $3, '2026-11-01', '-150.00', 'EUR')`,
      [space.householdId, id, await categoryId(space, "Одяг")],
    );
    expect(await average(space)).toMatchObject({ average: null, months: 0, outdated: false });
  });
});
