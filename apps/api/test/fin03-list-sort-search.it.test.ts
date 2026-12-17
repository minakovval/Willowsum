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
 * FIN-03@poc FR 13 (server part of the sort and the search), through the real API on a real PostgreSQL: the list orders
 * and searches by the name a row SHOWS (pair account, merchant, counterparty, bank description) and «Сума» orders by the
 * amount in the space's currency, a row with no rate last in both directions. Synthetic names, amounts and rates.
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

const byId = (ids: string[]) => [...ids].sort();

async function bankDescription(space: Space, id: string, text: string) {
  await db.owner.query(
    `UPDATE transactions.transactions SET bank_description = $3 WHERE household_id = $1 AND id = $2`,
    [space.householdId, id, text],
  );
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
  // Official NBU rates: 1 EUR = 40 UAH on the 14th; no rate for USD at all.
  await rate("2026-10-14", "EUR", "40");
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-03@poc FR 13 (sort): by the shown name", () => {
  async function names(space: Space) {
    const from = await account(space, "Foxtrot");
    const to = await account(space, "Echo");
    const other = await account(space, "Other");
    const ids = {
      beta: await add(space, other, "-1.00", "EUR", "Beta"),
      alpha: await add(space, other, "-2.00", "EUR", "alpha"),
      // the merchant's cleaned name wins over the counterparty
      merchant: await add(space, other, "-3.00", "EUR", "Zulu"),
      // no counterparty: the bank's description as it is
      bank: await add(space, other, "-4.00", "EUR", null),
      // a tie with «Beta» (same name, other case): the id decides
      betaTwin: await add(space, other, "-5.00", "EUR", "BETA"),
      // nothing to show
      none: await add(space, other, "-6.00", "EUR", null),
      out: await add(space, from, "-7.00", "EUR", "SILPO"),
      into: await add(space, to, "7.00", "EUR", "SILPO"),
    };
    await link(space, ids.merchant, merchantKey("Zulu")!, "Delta");
    await bankDescription(space, ids.bank, "Charlie");
    const res = await call(space, "POST", `/v1/transactions/${ids.out}/transfer`, {
      counterpartId: ids.into,
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return ids;
  }
  const tie = (a: string, b: string) => byId([a, b]);

  it("FIN-03@poc FR 13 (sort): ascending follows the shown name — pair account, merchant, counterparty, bank description — ties by id, nameless last", async () => {
    const space = await newSpace();
    const i = await names(space);
    const asc = await list(space, "sort=shownName&pageSize=100");
    // out shows «Echo» (the account it goes to), into shows «Foxtrot»
    expect(asc.ids).toEqual([i.alpha, ...tie(i.beta, i.betaTwin), i.bank, i.merchant, i.out, i.into, i.none]);
  });

  it("FIN-03@poc FR 13 (sort): descending reverses the names, ties stay by id, the nameless row stays last", async () => {
    const space = await newSpace();
    const i = await names(space);
    const desc = await list(space, "sort=-shownName&pageSize=100");
    expect(desc.ids).toEqual([
      i.into,
      i.out,
      i.merchant,
      i.bank,
      ...tie(i.beta, i.betaTwin),
      i.alpha,
      i.none,
    ]);
  });

  it("FIN-03@poc FR 13 (sort): pages are stable — page 1 and 2 together are the whole order, no row twice or missing, in both directions", async () => {
    const space = await newSpace();
    const acc = await account(space, "Основний");
    const ids: string[] = [];
    for (let n = 0; n < 30; n++) ids.push(await add(space, acc, "-1.00", "EUR", `Name ${n % 6}`));
    for (const sort of ["shownName", "-shownName"]) {
      const all = await list(space, `sort=${sort}&pageSize=100`);
      const one = await list(space, `sort=${sort}&pageSize=25&page=1`);
      const two = await list(space, `sort=${sort}&pageSize=25&page=2`);
      expect(all.ids).toHaveLength(30);
      expect([...one.ids, ...two.ids]).toEqual(all.ids);
      expect(byId(all.ids)).toEqual(byId(ids));
      expect(two.count).toBe(30);
    }
  });

  it("FIN-03@poc FR 13 (sort): another space's rows and merchants never appear or change the order", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const a = await add(mine, await account(mine, "Мій"), "-1.00", "EUR", "Mid");
    const b = await add(theirs, await account(theirs, "Чужий"), "-1.00", "EUR", "Aaa");
    // the same merchant key in both spaces, another name in the other one
    const key = merchantKey("Mid")!;
    await link(theirs, b, key, "Aaa merchant");
    await db.owner.query(
      `UPDATE transactions.transactions SET merchant_source = 'counterparty', merchant_key = $3
        WHERE household_id = $1 AND id = $2`,
      [mine.householdId, a, key],
    );
    const mineList = await list(mine, "sort=shownName&pageSize=100");
    expect(mineList.ids).toEqual([a]);
    expect(mineList.count).toBe(1);
    expect((await list(theirs, "sort=-shownName")).ids).toEqual([b]);
  });

  it("FIN-03@poc FR 13 (sort): an unknown sort is 400, more than three keys is 400", async () => {
    const space = await newSpace();
    expect((await call(space, "GET", "/v1/transactions?sort=nope")).statusCode).toBe(400);
    expect(
      (await call(space, "GET", "/v1/transactions?sort=shownName,baseAmount,date,amount")).statusCode,
    ).toBe(400);
  });
});

describe("FIN-03@poc FR 13 (sort): by the amount in the space's currency", () => {
  async function amounts(space: Space) {
    const eur = await account(space, "Євро");
    const uah = await account(space, "Гривня", "UAH");
    const usd = await account(space, "Долари", "USD");
    return {
      eur: await add(space, eur, "-10.00", "EUR", "a"),
      eurTwin: await add(space, eur, "-10.00", "EUR", "b"),
      // 1000 UAH at 40 UAH per EUR is 25 EUR: -25 and +10 in the space's currency
      uahOut: await add(space, uah, "-1000.00", "UAH", "c"),
      uahIn: await add(space, uah, "400.00", "UAH", "d"),
      // no rate for USD at all
      usdOut: await add(space, usd, "-100.00", "USD", "e"),
      usdIn: await add(space, usd, "5.00", "USD", "f"),
    };
  }

  it("FIN-03@poc FR 13 (sort): ascending by baseAmount — converted rows by their space-currency value, ties by id, rows with no rate last", async () => {
    const space = await newSpace();
    const i = await amounts(space);
    const asc = await list(space, "sort=baseAmount&pageSize=100");
    expect(asc.ids).toEqual([i.uahOut, ...byId([i.eur, i.eurTwin]), i.uahIn, ...byId([i.usdOut, i.usdIn])]);
  });

  it("FIN-03@poc FR 13 (sort): descending by baseAmount — rows with no rate still last", async () => {
    const space = await newSpace();
    const i = await amounts(space);
    const desc = await list(space, "sort=-baseAmount&pageSize=100");
    expect(desc.ids).toEqual([i.uahIn, ...byId([i.eur, i.eurTwin]), i.uahOut, ...byId([i.usdOut, i.usdIn])]);
  });

  it("FIN-03@poc FR 13 (sort): baseAmount pages are stable and household-scoped", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const acc = await account(space, "Основний");
    const ids: string[] = [];
    for (let n = 0; n < 30; n++) ids.push(await add(space, acc, `-${(n % 7) + 1}.00`, "EUR", "x"));
    const foreign = await add(other, await account(other, "Чужий"), "-1.00", "EUR", "x");
    for (const sort of ["baseAmount", "-baseAmount"]) {
      const all = await list(space, `sort=${sort}&pageSize=100`);
      const one = await list(space, `sort=${sort}&pageSize=25&page=1`);
      const two = await list(space, `sort=${sort}&pageSize=25&page=2`);
      expect([...one.ids, ...two.ids]).toEqual(all.ids);
      expect(byId(all.ids)).toEqual(byId(ids));
      expect(all.ids).not.toContain(foreign);
    }
  });

  it("FIN-03@poc FR 13 (sort): the old sort by amount is unchanged (compatible contract)", async () => {
    const space = await newSpace();
    const i = await amounts(space);
    const asc = await list(space, "sort=amount&pageSize=100");
    expect(asc.ids[0]).toBe(i.uahOut);
    expect(asc.ids).toHaveLength(6);
  });
});

describe("FIN-03@poc FR 13 (search): by the shown name", () => {
  it("FIN-03@poc FR 13 (search): finds a row by its shown name — pair account, merchant, bank description — and still by counterparty and description", async () => {
    const space = await newSpace();
    const from = await account(space, "Foxtrot");
    const to = await account(space, "Echo");
    const other = await account(space, "Other");
    const merchant = await add(space, other, "-3.00", "EUR", "Zulu");
    const bank = await add(space, other, "-4.00", "EUR", null);
    const out = await add(space, from, "-7.00", "EUR", "SILPO");
    const into = await add(space, to, "7.00", "EUR", "SILPO");
    await link(space, merchant, merchantKey("Zulu")!, "Delta");
    await bankDescription(space, bank, "Charlie");
    const res = await call(space, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
    expect(res.statusCode, res.body).toBeLessThan(300);
    const find = async (text: string) => byId((await list(space, `filter=search.has:${text}`)).ids);
    expect(await find("delt")).toEqual([merchant]);
    expect(await find("CHARL")).toEqual([bank]);
    expect(await find("echo")).toEqual([out]);
    expect(await find("foxt")).toEqual([into]);
    // the counterparty as typed is still searched
    expect(await find("zulu")).toEqual([merchant]);
    expect(await find("silpo")).toEqual(byId([out, into]));
    expect((await list(space, "filter=search.has:nothing-like-it")).count).toBe(0);
  });

  it("FIN-03@poc FR 13 (search): the text is literal (% and _), combines with another filter and with the count, and pages keep the same set", async () => {
    const space = await newSpace();
    const acc = await account(space, "Основний");
    const hit = await add(space, acc, "-1.00", "EUR", "100% milk");
    await add(space, acc, "-2.00", "EUR", "100 milk");
    const hit2 = await add(space, acc, "-30.00", "EUR", "100% bread");
    expect(byId((await list(space, `filter=${encodeURIComponent("search.has:100%")}`)).ids)).toEqual(
      byId([hit, hit2]),
    );
    const both = await list(
      space,
      `filter=${encodeURIComponent("search.has:100%")}&filter=${encodeURIComponent("amount.gte:10")}`,
    );
    expect(both.ids).toEqual([hit2]);
    expect(both.count).toBe(1);
    expect(
      (await call(space, "GET", `/v1/transactions?filter=${encodeURIComponent("search.has:")}`)).statusCode,
    ).toBe(400);
  });

  it("FIN-03@poc FR 13 (search): never finds a row of another space, even by a merchant name of the same key", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const a = await add(mine, await account(mine, "Мій"), "-1.00", "EUR", "Mine");
    const b = await add(theirs, await account(theirs, "Чужий"), "-1.00", "EUR", "Theirs");
    await link(theirs, b, merchantKey("Theirs")!, "Secret merchant");
    expect((await list(mine, "filter=search.has:secret")).ids).toEqual([]);
    expect((await list(theirs, "filter=search.has:secret")).ids).toEqual([b]);
    expect((await list(mine, "filter=search.has:mine")).ids).toEqual([a]);
  });
});
