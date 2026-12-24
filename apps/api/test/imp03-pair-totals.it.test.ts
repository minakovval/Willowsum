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
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createRefundCategories,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import {
  createHoldSettlement,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createRefundPairLookup } from "../src/modules/transfer-matching/index.ts";
import type { OneSidedDeps } from "../src/modules/transfer-matching/application/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";

/**
 * IMP-03@poc FR 34 «Загальна сума»: `GET /v1/pair-totals` — the sum of every open element of one part of «Пари» in the
 * space's reporting currency, through the real API on a real PostgreSQL. Every name, amount and rate is synthetic.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
/** The size of every conversion the totals asked for: one per sum, whatever the number of pairs. */
const conversions: number[] = [];

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}
interface Principal {
  role?: string;
  scoped?: boolean;
}

const newSpace = async (): Promise<Space> => {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
};

const call = (
  space: Space,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  principal: Principal = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

async function account(space: Space, name = "Картка", currency = "EUR"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name,
    balance: { amount: "5000.00", currency },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function add(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  counterparty = "Синтетичний маркет",
  extra: { status?: string; description?: string; currency?: string } = {},
) {
  const { currency = "EUR", ...rest } = extra;
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    counterparty,
    ...rest,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; transfer: unknown };
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const flags = { ...fakeFlags(), isEnabled: async () => true };
  const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags,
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
          inRefundPair: lookup.inPair,
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: directory,
          flags: { isEnabled: flags.isEnabled },
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        transferMatching: createTransferMatchingServices({
          candidates,
          rates: (requests) => fx.rates(requests),
          paired: lookup.pairedIds,
          sideFacts: {
            texts: (householdId, ids) => candidates.pairingTexts(householdId, ids),
            categories: (householdId, ids) =>
              createTransactionCategories(db.databases.for("categorization")).categoriesOf(householdId, ids),
          },
          oneSided: {
            oneSided: (householdId, limit) => candidates.oneSided(householdId, limit),
            confirmed: (householdId, limit) => candidates.confirmed(householdId, limit),
          } as OneSidedDeps,
          totals: (amounts) => {
            conversions.push(amounts.length);
            return createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }).total(amounts);
          },
          holds: {
            audit,
            sides: candidates,
            settlement: createHoldSettlement(db.databases.for("transactions"), {
              accounts: createAccountDirectory(db.databases.for("accounts")),
              ledger,
              audit,
            }),
          },
          refunds: {
            audit,
            sides: candidates,
            categories: createRefundCategories(db.databases.for("categorization"), directory),
          },
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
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

const list = async (space: Space, url: string, principal: Principal = {}) => {
  const res = await call(space, "GET", url, undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as unknown[];
};

type Part = "proposals" | "one-sided" | "confirmed";
interface Sum {
  direction: "all" | "in" | "out";
  amount: { amount: string; currency: string } | null;
  approximate: boolean;
  withoutRateCount: number;
  count: number;
}

const totals = async (space: Space, part: Part, principal: Principal = {}) => {
  const res = await call(space, "GET", `/v1/pair-totals?part=${part}`, undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { currency: string; directions: Sum[] };
};
const only = async (space: Space, part: Part) => {
  const { currency, directions } = await totals(space, part);
  expect(currency).toBe("EUR");
  expect(directions).toHaveLength(1);
  const sum = directions[0]!;
  expect(sum.direction).toBe("all");
  return { ...sum, amount: sum.amount && Number(sum.amount.amount) };
};

const ok = async (pending: ReturnType<typeof call>) => {
  const res = await pending;
  expect(res.statusCode, res.body).toBeLessThan(300);
};

/** `count` transfer pairs of 10.00 EUR, five days apart so that each has one other side only. */
async function manyPairs(space: Space, count: number) {
  const from = await account(space);
  const to = await account(space, "Ощадний");
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
     SELECT $1, gen_random_uuid(), s.account, gen_random_uuid(), s.amount, 'EUR', DATE '2019-01-01' + 5 * n,
            'Олена Синтетична'
       FROM generate_series(0, $4::int - 1) n,
            (VALUES ($2::uuid, -10.00), ($3::uuid, 10.00)) AS s(account, amount)`,
    [space.householdId, from, to, count],
  );
}

/** NBU: UAH for one unit. EUR 50 and USD 40 make 1 USD = 0.8 EUR. */
async function rates(date: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at)
     VALUES ($1, 'EUR', 50, 'NBU', now()), ($1, 'USD', 40, 'NBU', now()) ON CONFLICT DO NOTHING`,
    [date],
  );
}

describe("IMP-03@poc FR 34: the total of a part of «Пари»", () => {
  it("IMP-03@poc AC45: a transfer counts the sent amount, a refund the refunded one, a hold the charge — 626.00", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    await add(space, card, "-500.00", "2026-09-01", "Олена Синтетична");
    await add(space, savings, "498.00", "2026-09-01", "Олена Синтетична");
    await add(space, card, "-80.00", "2026-10-01");
    await add(space, card, "80.00", "2026-10-21");
    await add(space, card, "-45.20", "2026-11-10", "Синтетична кав'ярня", { status: "pending" });
    await add(space, card, "-46.00", "2026-11-11", "Синтетична кав'ярня");
    expect(await list(space, "/v1/transfer-proposals")).toHaveLength(3);
    expect(await only(space, "proposals")).toEqual({
      direction: "all",
      amount: 626,
      approximate: false,
      withoutRateCount: 0,
      count: 3,
    });
  });

  it("IMP-03@poc AC46: 250 proposals of 10.00 — 2 500.00 by one conversion, not only the 200 a screen loads", async () => {
    const space = await newSpace();
    await manyPairs(space, 250);
    conversions.length = 0;
    expect(await only(space, "proposals")).toMatchObject({ amount: 2500, count: 250 });
    expect(conversions).toEqual([250]);
  });

  it("IMP-03@poc FR 34: proposals past the 500 candidates one read of the list looks at are in the total", async () => {
    const space = await newSpace();
    await manyPairs(space, 520);
    expect(await only(space, "proposals")).toMatchObject({ amount: 5200, count: 520 });
  });

  it("IMP-03@poc AC47: «Односторонні» — money out and money in as two sums, 400.00 and 250.00", async () => {
    const space = await newSpace();
    const card = await account(space);
    for (const [amount, date] of [
      ["-300.00", "2026-11-02"],
      ["-100.00", "2026-11-03"],
      ["250.00", "2026-11-04"],
    ] as const) {
      const t = await add(space, card, amount, date);
      await ok(call(space, "PUT", `/v1/transactions/${t.id}/one-sided-transfer`, { isTransfer: true }));
    }
    const { directions } = await totals(space, "one-sided");
    expect(directions.map((s) => [s.direction, Number(s.amount?.amount), s.count])).toEqual([
      ["out", 400, 2],
      ["in", 250, 1],
    ]);
  });

  it("IMP-03@poc AC48: confirmed pairs of 500.00 and 80.00 — 580.00; the open proposals are not in it", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    const out = await add(space, card, "-500.00", "2026-09-01", "Олена Синтетична");
    const inn = await add(space, savings, "498.00", "2026-09-01", "Олена Синтетична");
    const purchase = await add(space, card, "-80.00", "2026-10-01");
    const refund = await add(space, card, "80.00", "2026-10-21");
    await ok(call(space, "POST", `/v1/transactions/${out.id}/transfer`, { counterpartId: inn.id }));
    await ok(call(space, "POST", "/v1/refund-pairs", { purchaseId: purchase.id, refundId: refund.id }));
    await add(space, card, "-33.00", "2026-08-01", "Олена Синтетична");
    await add(space, savings, "33.00", "2026-08-01", "Олена Синтетична");
    expect(await only(space, "confirmed")).toMatchObject({ amount: 580, count: 2 });
    expect(await only(space, "proposals")).toMatchObject({ amount: 33, count: 1 });
  });

  it("IMP-03@poc AC49: a currency with no rate at all is left out and counted", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    const lari = await account(space, "Ларі", "GEL");
    const lariSavings = await account(space, "Ларі ощадні", "GEL");
    await add(space, card, "-100.00", "2026-09-01", "Олена Синтетична");
    await add(space, savings, "100.00", "2026-09-01", "Олена Синтетична");
    await add(space, lari, "-50.00", "2026-10-01", "Олена Синтетична", { currency: "GEL" });
    await add(space, lariSavings, "50.00", "2026-10-01", "Олена Синтетична", { currency: "GEL" });
    expect(await only(space, "proposals")).toMatchObject({
      amount: 100,
      approximate: false,
      withoutRateCount: 1,
      count: 2,
    });
  });

  it("IMP-03@poc FR 34: the rate of the operation's date; an earlier one makes the total approximate; none before it — left out", async () => {
    await rates("2026-11-02");
    const space = await newSpace();
    const usd = await account(space, "Долари", "USD");
    const usdSavings = await account(space, "Долари ощадні", "USD");
    const pair = async (amount: string, date: string) => {
      await add(space, usd, `-${amount}`, date, "Олена Синтетична", { currency: "USD" });
      await add(space, usdSavings, amount, date, "Олена Синтетична", { currency: "USD" });
    };
    await pair("100.00", "2026-11-02");
    expect(await only(space, "proposals")).toMatchObject({ amount: 80, approximate: false });
    await pair("10.00", "2026-11-10");
    expect(await only(space, "proposals")).toMatchObject({
      amount: 88,
      approximate: true,
      withoutRateCount: 0,
    });
    await pair("1.00", "2026-01-15");
    expect(await only(space, "proposals")).toMatchObject({
      amount: 88,
      approximate: true,
      withoutRateCount: 1,
    });
  });

  it("IMP-03@poc AC51: a refund two purchases fit counts once, as 80.00", async () => {
    const space = await newSpace();
    const card = await account(space);
    const first = await add(space, card, "-80.00", "2026-10-01");
    await add(space, card, "-80.00", "2026-10-03");
    const refund = await add(space, card, "80.00", "2026-10-12");
    expect(await only(space, "proposals")).toMatchObject({ amount: 80, count: 1 });
    await ok(call(space, "POST", "/v1/refund-pairs", { purchaseId: first.id, refundId: refund.id }));
    expect(await only(space, "proposals")).toMatchObject({ count: 0 });
    expect(await only(space, "confirmed")).toMatchObject({ amount: 80, count: 1 });
  });

  it("IMP-03@poc FR 34: every member who reads the lists reads the total; another space and a scoped member get nothing of it", async () => {
    const space = await newSpace();
    await manyPairs(space, 2);
    for (const role of ["editor", "viewer", "advisor"]) {
      expect((await totals(space, "proposals", { role })).directions[0]!.count).toBe(2);
      for (const part of ["proposals", "one-sided", "confirmed"]) {
        const res = await call(space, "GET", `/v1/pair-totals?part=${part}`, undefined, {
          role,
          scoped: true,
        });
        expect(res.statusCode, `${role} ${part}`).toBe(404);
        expect(leakText(res.body)).not.toContain('"directions"');
      }
    }
    const other = await newSpace();
    for (const part of ["proposals", "one-sided", "confirmed"] as const)
      for (const sum of (await totals(other, part)).directions) expect(sum.count).toBe(0);
    const bad = await call(space, "GET", "/v1/pair-totals?part=all");
    expect(bad.statusCode).toBe(400);
  });

  it("IMP-03@poc FR 34: a partial refund counts what came back and a hold its charge, open and confirmed", async () => {
    const space = await newSpace();
    const card = await account(space);
    const purchase = await add(space, card, "-80.00", "2026-10-01");
    const refund = await add(space, card, "50.00", "2026-10-06");
    const hold = await add(space, card, "-45.20", "2026-11-10", "Синтетична кав'ярня", { status: "pending" });
    const charge = await add(space, card, "-46.00", "2026-11-11", "Синтетична кав'ярня");
    expect(await only(space, "proposals")).toMatchObject({ amount: 96, count: 2 });
    await ok(call(space, "POST", "/v1/refund-pairs", { purchaseId: purchase.id, refundId: refund.id }));
    await ok(call(space, "POST", "/v1/hold-pairs", { holdId: hold.id, chargeId: charge.id }));
    expect(await only(space, "confirmed")).toMatchObject({ amount: 96, count: 2 });
  });

  it("IMP-03@poc FR 34: an operation in a transfer and in a refund proposal counts once", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    await add(space, card, "-80.00", "2026-10-01");
    await add(space, card, "80.00", "2026-10-04");
    await add(space, savings, "-80.00", "2026-10-04", "Олена Синтетична");
    expect(await list(space, "/v1/transfer-proposals")).toHaveLength(2);
    expect(await only(space, "proposals")).toMatchObject({ amount: 80, count: 1 });
  });

  it("IMP-03@poc FR 34: a ticked «обмін валют» proposal can be summed", async () => {
    await rates("2026-10-07");
    const space = await newSpace();
    const res = await call(space, "POST", "/v1/accounts", {
      kind: "current",
      name: "Картка мультивалютна",
      balance: { amount: "5000.00", currency: "UAH" },
      balanceDate: "2026-01-01",
      extraCurrencies: [{ amount: "0.00", currency: "EUR", date: "2026-01-01" }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const card = res.json().id as string;
    await add(space, card, "-1000.00", "2026-10-07", "Олена Синтетична", { currency: "UAH" });
    const into = await add(space, card, "20.00", "2026-10-07", "Олена Синтетична");
    const picked = await call(space, "POST", "/v1/pair-totals/selection", {
      part: "proposals",
      proposals: [{ pairKind: "exchange", inflowTransactionId: into.id }],
    });
    expect(picked.statusCode, picked.body).toBe(200);
    expect(picked.json().directions).toMatchObject([
      { direction: "all", count: 1, amount: { currency: "EUR" }, approximate: false, withoutRateCount: 0 },
    ]);
    // The sent −1 000,00 UAH by the rate of its date (50 UAH for 1 EUR), once also when the card is named twice.
    const sent = { pairKind: "exchange", inflowTransactionId: into.id };
    const twice = await call(space, "POST", "/v1/pair-totals/selection", {
      part: "proposals",
      proposals: [sent, sent, { ...sent, pairKind: "transfer" }],
    });
    for (const res of [picked, twice]) {
      expect(res.statusCode, res.body).toBe(200);
      expect(Number(res.json().directions[0].amount.amount)).toBe(20);
      expect(res.json().directions[0].count).toBe(1);
    }
    expect(await only(space, "proposals")).toMatchObject({ amount: 20, count: 1 });
  });

  it("IMP-03@poc FR 34: the chosen exchange counts the sent side, not the received one; another space and a scoped member get nothing", async () => {
    await rates("2026-10-07");
    const space = await newSpace();
    const opened = await call(space, "POST", "/v1/accounts", {
      kind: "current",
      name: "Картка мультивалютна",
      balance: { amount: "5000.00", currency: "UAH" },
      balanceDate: "2026-01-01",
      extraCurrencies: [{ amount: "0.00", currency: "EUR", date: "2026-01-01" }],
    });
    expect(opened.statusCode, opened.body).toBe(201);
    const card = opened.json().id as string;
    // Within 3 % of the reference rate: 1 000,00 UAH is 20,00 EUR, the bank gave 19,80.
    await add(space, card, "-1000.00", "2026-10-07", "Олена Синтетична", { currency: "UAH" });
    const into = await add(space, card, "19.80", "2026-10-07", "Олена Синтетична");
    const body = { part: "proposals", proposals: [{ pairKind: "exchange", inflowTransactionId: into.id }] };
    const own = await call(space, "POST", "/v1/pair-totals/selection", body);
    expect(own.statusCode, own.body).toBe(200);
    expect(Number(own.json().directions[0].amount.amount)).toBe(20);
    const other = await call(await newSpace(), "POST", "/v1/pair-totals/selection", body);
    expect(other.statusCode, other.body).toBe(200);
    expect(other.json().directions[0].count).toBe(0);
    for (const role of ["editor", "viewer", "advisor"]) {
      const scoped = await call(space, "POST", "/v1/pair-totals/selection", body, { role, scoped: true });
      expect(scoped.statusCode, role).toBe(404);
      expect(leakText(scoped.body)).not.toContain('"directions"');
    }
  });

  it("IMP-03@poc FR 34: one-sided transfers past the 200 rows of the lists are in the total", async () => {
    const space = await newSpace();
    await manyPairs(space, 210);
    await db.owner.query(
      `UPDATE transactions.transactions SET one_sided = 'marked' WHERE household_id = $1`,
      [space.householdId],
    );
    const { directions } = await totals(space, "one-sided");
    expect(directions.map((s) => [Number(s.amount?.amount), s.count])).toEqual([
      [2100, 210],
      [2100, 210],
    ]);
  });

  it("IMP-03@poc FR 34: a part with more than one read takes has no amount, not a part of the sum", async () => {
    // 320 debits and 320 credits of one day: 102 400 candidate pairs, above TOTAL_MAX.
    const space = await newSpace();
    const from = await account(space);
    const to = await account(space, "Ощадний");
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
       SELECT $1, gen_random_uuid(), s.account, gen_random_uuid(), s.amount, 'EUR', DATE '2026-03-02',
              'Олена Синтетична'
         FROM generate_series(1, 320) n,
              (VALUES ($2::uuid, -10.00), ($3::uuid, 10.00)) AS s(account, amount)`,
      [space.householdId, from, to],
    );
    const sum = await only(space, "proposals");
    expect(sum.amount).toBeNull();
    expect(sum.count).toBeGreaterThan(0);
  }, 60_000);

  it("IMP-03@poc FR 34: one-sided transfers above one read have no amount in either direction", async () => {
    const space = await newSpace();
    const card = await account(space);
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, one_sided)
       SELECT $1, gen_random_uuid(), $2, gen_random_uuid(), CASE WHEN n % 2 = 0 THEN 1.00 ELSE -1.00 END, 'EUR',
              DATE '2026-03-02', 'Олена Синтетична', 'marked'
         FROM generate_series(1, 100001) n`,
      [space.householdId, card],
    );
    const { directions } = await totals(space, "one-sided");
    expect(directions.map((s) => s.amount)).toEqual([null, null]);
  }, 60_000);

  const joinAll = (space: Space) =>
    db.owner.query(
      `WITH pairs AS (
         INSERT INTO transactions.transfers (household_id, id, outflow_id, inflow_id)
         SELECT $1, gen_random_uuid(), o.id, i.id
           FROM (SELECT id, row_number() OVER (ORDER BY occurred_on, id) n FROM transactions.transactions
                  WHERE household_id = $1 AND amount < 0) o
           JOIN (SELECT id, row_number() OVER (ORDER BY occurred_on, id) n FROM transactions.transactions
                  WHERE household_id = $1 AND amount > 0) i USING (n)
         RETURNING id, outflow_id, inflow_id),
       sides AS (SELECT id, outflow_id side FROM pairs UNION ALL SELECT id, inflow_id FROM pairs)
       UPDATE transactions.transactions t SET transfer_id = s.id
         FROM sides s WHERE t.household_id = $1 AND t.id = s.side`,
      [space.householdId],
    );

  it("IMP-03@poc FR 34: confirmed transfers past the 200 rows of the list are in the total", async () => {
    const space = await newSpace();
    await manyPairs(space, 210);
    await joinAll(space);
    expect(await only(space, "confirmed")).toMatchObject({ amount: 2100, count: 210 });
  });

  it("IMP-03@poc FR 34: of two proposals with one operation the one with the higher score is in the total", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    await add(space, card, "-80.00", "2026-10-01");
    await add(space, savings, "80.00", "2026-10-01");
    await add(space, card, "50.00", "2026-10-06");
    const items = (await list(space, "/v1/transfer-proposals")) as { pairKind: string; score: number }[];
    const scores = Object.fromEntries(items.map((p) => [p.pairKind, p.score]));
    expect(Object.keys(scores).sort()).toEqual(["refund", "transfer"]);
    expect(scores.transfer).not.toBe(scores.refund);
    expect(await only(space, "proposals")).toMatchObject({
      amount: scores.transfer! > scores.refund! ? 80 : 50,
      count: 1,
    });
  });
});
