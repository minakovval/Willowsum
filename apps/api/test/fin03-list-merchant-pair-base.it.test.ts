import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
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
 * FIN-03@accounts FR 13 (E-2, part 2), through the real API on a real PostgreSQL: a row of `GET /v1/transactions` also
 * carries the merchant's name (BUD-12 FR 14 link), the pair account of a transfer and the amount in the base currency.
 * Two spaces and a restricted member prove nothing crosses; the names, amounts and rates are synthetic.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
const reads = { merchants: 0, accounts: 0 };
/** SEC #1526: when set, module accounts answers no name (an account the caller may not read). */
let unreadableAccounts = false;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Row {
  id: string;
  merchantName: string | null;
  pairAccount: { id: string; name: string } | null;
  baseAmount: {
    amount: { amount: string; currency: string } | null;
    converted: boolean;
    approximate: boolean;
    rate: { source: string; date: string } | null;
    unavailable: string | null;
  };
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

async function add(space: Space, accountId: string, amount: string, currency: string, date = "2026-10-14") {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    counterparty: "SILPO KYIV 123",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function rows(space: Space, principal = {}): Promise<Map<string, Row>> {
  const res = await call(space, "GET", "/v1/transactions?pageSize=100", undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return new Map((res.json().items as Row[]).map((r) => [r.id, r]));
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
            namesByKeys: (h, keys) => {
              reads.merchants += 1;
              return merchants.namesByKeys(h, keys);
            },
          },
          accountNames: {
            names: (h, ids) => {
              reads.accounts += 1;
              return unreadableAccounts ? Promise.resolve(new Map()) : names.names(h, ids);
            },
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
  // Official NBU rates: 1 EUR = 40 UAH on the 14th; no rate for USD at all.
  await rate("2026-10-14", "EUR", "40");
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-03@accounts FR 13: the merchant name of a row", () => {
  it("FIN-03@accounts FR 13: the row shows the name of the merchant it is linked to, a merged one under the merchant it joined; none — null", async () => {
    const space = await newSpace();
    const acc = await account(space, "Mono Black");
    const linked = await add(space, acc, "-10.00", "EUR");
    const joined = await add(space, acc, "-11.00", "EUR");
    const plain = await add(space, acc, "-12.00", "EUR");
    await link(space, linked, merchantKey("Сільпо")!, "Сільпо");
    const root = await db.owner.query(
      `SELECT id FROM merchants.merchants WHERE household_id = $1 AND match_key = $2`,
      [space.householdId, merchantKey("Сільпо")!],
    );
    await link(space, joined, merchantKey("Silpo Kyiv")!, "Silpo Kyiv", root.rows[0].id as string);
    const list = await rows(space);
    expect(list.get(linked)?.merchantName).toBe("Сільпо");
    expect(list.get(joined)?.merchantName).toBe("Сільпо");
    expect(list.get(plain)?.merchantName).toBeNull();
  });

  it("FIN-03@accounts FR 13: a merchant of another space with the same key is never shown; a key the space has no merchant for gives null", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const key = merchantKey("Сільпо")!;
    const a = await add(mine, await account(mine, "Мій рахунок"), "-10.00", "EUR");
    const b = await add(theirs, await account(theirs, "Чужий рахунок"), "-10.00", "EUR");
    // Only the other space has the merchant; the transaction of this one points at the same key.
    await link(theirs, b, key, "Чужий мерчант");
    await db.owner.query(
      `UPDATE transactions.transactions SET merchant_source = 'counterparty', merchant_key = $3
        WHERE household_id = $1 AND id = $2`,
      [mine.householdId, a, key],
    );
    expect((await rows(mine)).get(a)?.merchantName).toBeNull();
    expect((await rows(theirs)).get(b)?.merchantName).toBe("Чужий мерчант");
    expect(JSON.stringify([...(await rows(mine)).values()])).not.toContain("Чужий");
  });

  it("FIN-03@accounts FR 13: a member with restricted access gets no list at all, so no merchant or account name", async () => {
    const space = await newSpace();
    const acc = await account(space, "Приватний рахунок");
    const id = await add(space, acc, "-10.00", "EUR");
    await link(space, id, merchantKey("Сільпо")!, "Приватний мерчант");
    const res = await call(space, "GET", "/v1/transactions", undefined, { role: "editor", scoped: true });
    expect(res.statusCode).toBe(404);
    expect(leakText(res.body)).not.toContain("Приватний");
  });

  it("FIN-03@accounts FR 13: the names of a page are read once for all its rows, not once per row", async () => {
    const space = await newSpace();
    const a = await account(space, "Перший");
    const b = await account(space, "Другий");
    for (let i = 0; i < 5; i++) {
      const out = await add(space, a, "-5.00", "EUR");
      const into = await add(space, b, "5.00", "EUR");
      await link(space, out, merchantKey("Сільпо")!, "Сільпо");
      const res = await call(space, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
      expect(res.statusCode, res.body).toBeLessThan(300);
    }
    reads.merchants = 0;
    reads.accounts = 0;
    const list = await rows(space);
    expect(list.size).toBe(10);
    expect(reads).toEqual({ merchants: 1, accounts: 1 });
  });
});

describe("FIN-03@accounts FR 13: the pair account of a transfer", () => {
  it("FIN-03@accounts FR 13: each side shows the other account's id and name; a row that is no transfer shows none", async () => {
    const space = await newSpace();
    const from = await account(space, "Зарплатна");
    const to = await account(space, "Накопичувальна");
    const out = await add(space, from, "-50.00", "EUR");
    const into = await add(space, to, "50.00", "EUR");
    const other = await add(space, from, "-1.00", "EUR");
    const res = await call(space, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
    expect(res.statusCode, res.body).toBeLessThan(300);
    const list = await rows(space);
    expect(list.get(out)?.pairAccount).toEqual({ id: to, name: "Накопичувальна" });
    expect(list.get(into)?.pairAccount).toEqual({ id: from, name: "Зарплатна" });
    expect(list.get(other)?.pairAccount).toBeNull();
  });

  it("FIN-03@accounts FR 13: the names of accounts are read inside the space: another space's account id gives no name", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const own = await account(mine, "Мій");
    const foreign = await account(theirs, "Чужий приватний");
    const names = await createAccountNames(db.databases.for("accounts")).names(mine.householdId, [
      own,
      foreign,
    ]);
    expect([...names]).toEqual([[own, "Мій"]]);
  });
});

describe("SEC #1526: a pair account the caller may not read", () => {
  it("SEC #1526: a transfer whose other account has no readable name shows pairAccount null, not its id", async () => {
    const space = await newSpace();
    const from = await account(space, "Синтетичний перший");
    const to = await account(space, "Синтетичний другий");
    const out = await add(space, from, "-7.00", "EUR");
    const into = await add(space, to, "7.00", "EUR");
    const res = await call(space, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
    expect(res.statusCode, res.body).toBeLessThan(300);
    unreadableAccounts = true;
    try {
      const list = await rows(space);
      expect(list.get(out)?.pairAccount).toBeNull();
      expect(list.get(into)?.pairAccount).toBeNull();
    } finally {
      unreadableAccounts = false;
    }
  });
});

describe("FIN-03@accounts FR 13: the amount in the base currency", () => {
  it("FIN-03@accounts FR 13: a row in the base currency is as it is; one in another currency is converted at its date's official rate, exact", async () => {
    const space = await newSpace();
    const eur = await add(space, await account(space, "Євро"), "-10.00", "EUR");
    const uah = await add(space, await account(space, "Гривня", "UAH"), "-1000.00", "UAH");
    const list = await rows(space);
    expect(list.get(eur)?.baseAmount).toMatchObject({
      amount: { amount: "-10", currency: "EUR" },
      converted: false,
      unavailable: null,
    });
    expect(list.get(uah)?.baseAmount).toMatchObject({
      amount: { amount: "-25", currency: "EUR" },
      converted: true,
      approximate: false,
      rate: { source: "NBU", date: "2026-10-14" },
      unavailable: null,
    });
  });

  it("FIN-03@accounts FR 13: a currency with no rate gives amount null and the reason «no-rate», never 0; the list still answers 200", async () => {
    const space = await newSpace();
    const usd = await add(space, await account(space, "Долари", "USD"), "-100.00", "USD");
    const list = await rows(space);
    expect(list.get(usd)?.baseAmount).toEqual({
      amount: null,
      converted: true,
      approximate: false,
      rate: null,
      unavailable: "no-rate",
    });
  });
});
