import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createFxRates } from "../src/modules/fx-rates/index.ts";
import { createAccountNames } from "../src/modules/accounts/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createMerchantNames, merchantKey } from "../src/modules/merchants/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { leakText } from "./leak-text.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * FIN-03@poc FR 43 (search that forgives typos), through the real API on a real PostgreSQL: a search that matches
 * nothing answers with a corrected query built only from what the caller's list may show. Synthetic data only.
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

async function bankDescription(space: Space, id: string, text: string) {
  await db.owner.query(
    `UPDATE transactions.transactions SET bank_description = $3 WHERE household_id = $1 AND id = $2`,
    [space.householdId, id, text],
  );
}

async function describeRow(space: Space, id: string, text: string) {
  await db.owner.query(
    `UPDATE transactions.transactions SET description = $3 WHERE household_id = $1 AND id = $2`,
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

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const merchants = createMerchantNames(db.databases.for("merchants"));
  const names = createAccountNames(db.databases.for("accounts"));
  const parts = testParts(db, { now: () => NOW, audit, fxRates: fx });
  app = testServer(db, {
    accounts: parts.accounts(),
    transactions: parts.transactions({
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
    categories: parts.categories(),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

async function search(
  space: Space,
  text: string,
  extra = "",
  principal: { role?: string; scoped?: boolean } = {},
) {
  const query = `filter=${encodeURIComponent(`search.has:${text}`)}${extra}`;
  const res = await call(space, "GET", `/v1/transactions?${query}`, undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as { count: number; items: unknown[]; correctedSearch: string | null };
  return { count: body.count, corrected: body.correctedSearch, items: body.items.length };
}

async function seed() {
  const space = await newSpace();
  const acc = await account(space, "Основний");
  const ids = {
    silpo: await add(space, acc, "-10.00", "EUR", "Сільпо", "2026-10-14"),
    netflix: await add(space, acc, "-12.00", "EUR", "Netflix", "2026-09-02"),
    bank: await add(space, acc, "-5.00", "EUR", null),
    merchant: await add(space, acc, "-7.00", "EUR", "ZK 5541"),
  };
  await bankDescription(space, ids.bank, "Аптека Подорожник");
  await link(space, ids.merchant, merchantKey("ZK 5541")!, "Rozetka");
  return { space, acc, ids };
}

describe("FIN-03@poc FR 43: the search forgives typos", () => {
  it("FIN-03@poc AC38: a typo finds nothing and names the query that does; asked again, it finds the row", async () => {
    const { space } = await seed();
    expect(await search(space, "Сільппо")).toEqual({ count: 0, corrected: "Сільпо", items: 0 });
    expect(await search(space, "Сільпо")).toEqual({ count: 1, corrected: null, items: 1 });
    expect((await search(space, "Подорожнік")).corrected).toBe("Подорожник");
    expect((await search(space, "Rozetca")).corrected).toBe("Rozetka");
  });

  it("FIN-03@poc AC38: the words of a description and of the second account of a transfer count too", async () => {
    const space = await newSpace();
    const acc = await account(space, "Основний");
    const savings = await account(space, "Скарбничка");
    await describeRow(space, await add(space, acc, "-3.00", "EUR", "ZK 7"), "оренда велосипеда");
    const out = await add(space, acc, "-50.00", "EUR", null);
    const into = await add(space, savings, "50.00", "EUR", null);
    const paired = await call(space, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
    expect(paired.statusCode, paired.body).toBeLessThan(300);
    expect((await search(space, "велосепеда")).corrected).toBe("велосипеда");
    expect((await search(space, "Скарбнчка")).corrected).toBe("Скарбничка");
  });

  it("FIN-03@poc AC38: a search that finds rows is never corrected — a part of a word included", async () => {
    const { space } = await seed();
    expect(await search(space, "Сіль")).toEqual({ count: 1, corrected: null, items: 1 });
    expect((await call(space, "GET", "/v1/transactions")).json().correctedSearch).toBeNull();
  });

  it("FIN-03@poc AC39: the other keyboard layout and transliteration", async () => {
    const { space } = await seed();
    expect((await search(space, "cskmgj")).corrected).toBe("Сільпо");
    expect((await search(space, "silpo")).corrected).toBe("Сільпо");
    expect((await search(space, "туеадшч")).corrected).toBe("Netflix");
  });

  it("FIN-03@poc AC40: the other filters stay; a correction with no rows under them is not offered", async () => {
    const { space } = await seed();
    const october = "&filter=date.gte:2026-10-01";
    expect((await search(space, "Сільппо", october)).corrected).toBe("Сільпо");
    expect((await search(space, "Netflics", october)).corrected).toBeNull();
    expect((await search(space, "Netflics")).corrected).toBe("Netflix");
    expect((await search(space, "xxxxxxxx")).corrected).toBeNull();
    expect((await search(space, "Сільппо", "&filter=search.has:zzz")).corrected).toBeNull();
  });

  it("FIN-03@poc EC4: the words of a hidden row and of another space are never offered", async () => {
    const { space, ids } = await seed();
    const theirs = await newSpace();
    await add(theirs, await account(theirs, "Чужий"), "-1.00", "EUR", "Фокстрот");
    expect((await search(space, "Фокстротт")).corrected).toBeNull();
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true WHERE household_id = $1 AND id = $2`,
      [space.householdId, ids.silpo],
    );
    expect((await search(space, "Сільппо")).corrected).toBeNull();
    // the list that shows hidden rows corrects from them
    expect((await search(space, "Сільппо", "&filter=hidden.eq:true")).corrected).toBe("Сільпо");
  });

  it("FIN-03@poc EC4: a word of another space does not even change which word is chosen", async () => {
    const space = await newSpace();
    await add(space, await account(space, "Основний"), "-1.00", "EUR", "Сільпу");
    const theirs = await newSpace();
    await add(theirs, await account(theirs, "Чужий"), "-1.00", "EUR", "Сільпо");
    // «Сільпо» would win the tie by the alphabet, find no row here and leave no correction
    expect((await search(space, "Сільпи")).corrected).toBe("Сільпу");
  });

  it("FIN-03@poc EC4: the words of a row rolled back with its import take no part, hidden rows asked or not", async () => {
    const { space, acc, ids } = await seed();
    const kept = await add(space, acc, "-3.00", "EUR", "Сільпу");
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true, rolled_back_at = CASE WHEN id = $2 THEN now() END
        WHERE household_id = $1 AND id = ANY($3::uuid[])`,
      [space.householdId, ids.silpo, [ids.silpo, kept]],
    );
    // «Сільпо» would win the tie by the alphabet if its rolled-back row were read
    expect((await search(space, "Сільпи", "&filter=hidden.eq:true")).corrected).toBe("Сільпу");
    expect((await search(space, "Сільпи")).corrected).toBeNull();
  });

  it.each(["owner", "admin", "editor", "viewer"])(
    "FIN-03@poc EC4: %s gets the correction from their own space only",
    async (role) => {
      const { space } = await seed();
      expect((await search(space, "Сільппо", "", { role })).corrected).toBe("Сільпо");
    },
  );

  it("FIN-03@poc EC4: a scoped member and a person of another space get no word at all", async () => {
    const { space } = await seed();
    const query = `/v1/transactions?filter=${encodeURIComponent("search.has:Сільппо")}`;
    const scoped = await call(space, "GET", query, undefined, { role: "editor", scoped: true });
    expect(scoped.statusCode).toBe(404);
    expect(leakText(scoped.body)).not.toContain("Сільпо");
    const outsider = await newSpace();
    expect((await search(outsider, "Сільппо")).corrected).toBeNull();
  });
});
