import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountNames,
  createAccountsServices,
} from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createMerchantNames, merchantKey } from "../src/modules/merchants/index.ts";
import { createTransactionsServices } from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";

/**
 * Security review of #1649 (FIN-03@PoC FR 13): the properties the PR's own tests leave unproven — the sort by
 * `baseAmount` really converts at the rate of each record's date (raw `amount`, a missing divisor, an inverted or an
 * undated rate all keep the PR's fixture order), and another space's merchant name never names, orders or finds a row
 * of this space when both spaces hold the same merchant key. Synthetic names, amounts and rates.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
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

async function account(space: Space, name: string, currency = "EUR"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name,
    balance: { amount: "1000.00", currency },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function add(
  space: Space,
  accountId: string,
  amount: string,
  currency: string,
  counterparty: string | null,
  date = "2026-10-14",
) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    ...(counterparty === null ? {} : { counterparty }),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** One page of the list: the ids in order and the count. */
async function list(space: Space, query: string): Promise<{ ids: string[]; count: number }> {
  const res = await call(space, "GET", `/v1/transactions?${query}`);
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as { items: { id: string }[]; count: number };
  return { ids: body.items.map((i) => i.id), count: body.count };
}

/** The merchant of BUD-12 FR 14: its row in `merchants` and the key stored on the transaction. */
async function link(space: Space, transactionId: string, key: string, name: string, mergedInto?: string) {
  await db.owner.query(
    `INSERT INTO merchants.merchants (household_id, match_key, name, merged_into) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING`,
    [space.householdId, key, name, mergedInto ?? null],
  );
  await db.owner.query(
    `UPDATE transactions.transactions SET merchant_source = 'counterparty', merchant_key = $3
      WHERE household_id = $1 AND id = $2`,
    [space.householdId, transactionId, key],
  );
}

async function rate(date: string, currency: string, uah: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())
     ON CONFLICT DO NOTHING`,
    [date, currency, uah],
  );
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const merchants = createMerchantNames(db.databases.for("merchants"));
  const names = createAccountNames(db.databases.for("accounts"));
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
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: createCategoryDirectory({
            db: db.databases.for("categories"),
            audit,
            newId: randomUUID,
          }),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
          merchantNames: {
            namesByKeys: (h, keys) => merchants.namesByKeys(h, keys),
          },
          accountNames: {
            names: (h, ids) => names.names(h, ids),
          },
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
  // Official NBU rates: 1 EUR = 40 UAH on the 14th, 20 UAH on the 16th.
  await rate("2026-10-14", "EUR", "40");
  await rate("2026-10-16", "EUR", "20");
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-03@PoC FR 13 (sort): baseAmount is the amount at the rate of each record's date", () => {
  it("FIN-03@PoC FR 13 (sort): converted and space-currency rows interleave by their space-currency value, each at its own date's rate", async () => {
    const space = await newSpace();
    const eur = await account(space, "Євро");
    const uah = await account(space, "Гривня", "UAH");
    // in EUR: -300 UAH on the 16th at 20 is -15; -200 UAH on the 14th at 40 is -5; +200 UAH on the 14th is +5
    const uahLate = await add(space, uah, "-300.00", "UAH", "a", "2026-10-16");
    const eurTen = await add(space, eur, "-10.00", "EUR", "b");
    const eurSix = await add(space, eur, "-6.00", "EUR", "c");
    const uahOut = await add(space, uah, "-200.00", "UAH", "d");
    const uahIn = await add(space, uah, "200.00", "UAH", "e");
    const order = [uahLate, eurTen, eurSix, uahOut, uahIn];
    expect((await list(space, "sort=baseAmount&pageSize=100")).ids).toEqual(order);
    expect((await list(space, "sort=-baseAmount&pageSize=100")).ids).toEqual([...order].reverse());
  });
});

describe("FIN-03@PoC FR 13: another space's merchant of the same key never reaches this space", () => {
  it("FIN-03@PoC FR 13 (sort, search): a row keyed to a merchant only the other space names keeps its own name in the order and is not found by the other space's name", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const acc = await account(mine, "Мій");
    const keyed = await add(mine, acc, "-1.00", "EUR", "Mid");
    const plain = await add(mine, acc, "-1.00", "EUR", "Bbb");
    const b = await add(theirs, await account(theirs, "Чужий"), "-1.00", "EUR", "Mid");
    const key = merchantKey("Mid")!;
    // only the other space has a merchant of this key, named so it would sort first
    await link(theirs, b, key, "Aaa hidden merchant");
    await db.owner.query(
      `UPDATE transactions.transactions SET merchant_source = 'counterparty', merchant_key = $3
        WHERE household_id = $1 AND id = $2`,
      [mine.householdId, keyed, key],
    );
    expect((await list(mine, "sort=shownName&pageSize=100")).ids).toEqual([plain, keyed]);
    expect((await list(mine, "sort=-shownName&pageSize=100")).ids).toEqual([keyed, plain]);
    const found = await list(mine, "filter=search.has:hidden");
    expect(found.ids).toEqual([]);
    expect(found.count).toBe(0);
    expect((await list(theirs, "filter=search.has:hidden")).ids).toEqual([b]);
  });
});
