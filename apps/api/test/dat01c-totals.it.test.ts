import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, createSpaceTodays, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createTransactionsServices } from "../src/modules/transactions/index.ts";

/**
 * DAT-01@accounts FR 5, FR 13, FR 14, EC5 and CMP-32@accounts AC1 (wave 5 row 10), the server part of the list
 * «Транзакції» on a real PostgreSQL through the real API: totals in the reporting currency (EUR) at the official
 * rate of each transaction's date — the ECB's for the major currencies (crossed through the euro), the NBU's for the
 * hryvnia (fx-rates, VAL-05@accounts FR 3) — with «конвертовано», «приблизно» and «без N записів: немає курсу», and
 * the list with its totals within 1 s (p95) for 10 000 records. «Сьогодні» is the space's own (household
 * `today(space)`, П-27). Every name and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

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

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function createAccount(space: Space, currency: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Рахунок ${currency}`,
    balance: { amount: "100000.00", currency },
    balanceDate: "2025-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function add(space: Space, accountId: string, amount: string, currency: string, date: string) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    counterparty: "Сільпо",
  });
  expect(res.statusCode, res.body).toBe(201);
}

/** An NBU rate: 1 `currency` = `uah` UAH on `date`. */
async function nbu(date: string, currency: string, uah: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())`,
    [date, currency, uah],
  );
}

/** An ECB rate: 1 EUR = `perEur` `currency` on `date`, as published. */
async function ecb(date: string, currency: string, perEur: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'ECB', now())`,
    [date, currency, perEur],
  );
}

type Summary = {
  currency: string;
  income: Total;
  expense: Total;
  difference: Total;
};
type Total = {
  total: { amount: string; currency: string } | null;
  converted: boolean;
  approximate: boolean;
  nearestRateCount: number;
  rateSources: string[];
  partial: boolean;
  noRateCount: number;
};

async function summaryOf(space: Space, query = ""): Promise<{ count: number; summary: Summary }> {
  const res = await call(space, "GET", `/v1/transactions${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

const eur = (total: Total) => (total.total === null ? null : Money.of(total.total.amount, "EUR"));

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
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
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW })),
            now: () => NOW,
          }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          spaceToday: createSpaceTodays(db.databases.for("household"), () => NOW),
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

beforeEach(async () => {
  await db.owner.query("TRUNCATE fx_rates.rates, fx_rates.eur_rates");
});

describe("DAT-01@accounts FR 13: one total in the reporting currency at the ECB's rate for the major currencies and the NBU's for the hryvnia", () => {
  it("DAT-01@accounts FR 13: −125 USD (01.10, ECB 1,25 USD per EUR; NBU cross would be 0,82) + −1 000 UAH (02.10, NBU 40) + −10 EUR → −135,00 € «конвертовано» from ECB and NBU", async () => {
    const space = await newSpace();
    const usd = await createAccount(space, "USD");
    const uah = await createAccount(space, "UAH");
    const eurAccount = await createAccount(space, "EUR");
    await ecb("2026-10-01", "USD", "1.25");
    await nbu("2026-10-01", "USD", "41");
    await nbu("2026-10-01", "EUR", "50");
    await nbu("2026-10-02", "EUR", "40");
    await add(space, usd, "-125.00", "USD", "2026-10-01");
    await add(space, uah, "-1000.00", "UAH", "2026-10-02");
    await add(space, eurAccount, "-10.00", "EUR", "2026-10-03");

    const { count, summary } = await summaryOf(space);
    expect(count).toBe(3);
    expect(summary.currency).toBe("EUR");
    // ECB: 125 / 1,25 = 100 €; NBU's cross (41 / 50) would give 102,50 €. UAH at the NBU's 40 of its own date: 25 €.
    expect(eur(summary.expense)?.equals(Money.of("-135", "EUR"))).toBe(true);
    expect(summary.expense).toMatchObject({
      converted: true,
      approximate: false,
      nearestRateCount: 0,
      rateSources: ["ECB", "NBU"],
      partial: false,
      noRateCount: 0,
    });
    expect(summary.difference.total).toEqual(summary.expense.total);
    expect(summary.income).toMatchObject({ converted: false, rateSources: [], total: { amount: "0" } });
  });

  it("DAT-01@accounts FR 13: each transaction at the rate of its own date, not today's — later rates change nothing", async () => {
    const space = await newSpace();
    const usd = await createAccount(space, "USD");
    await ecb("2026-10-01", "USD", "1.25");
    await nbu("2026-10-01", "USD", "41");
    await nbu("2026-10-01", "EUR", "50");
    await add(space, usd, "-125.00", "USD", "2026-10-01");
    const before = (await summaryOf(space)).summary.expense;
    await ecb("2026-10-16", "USD", "1.00");
    await nbu("2026-10-16", "USD", "40");
    await nbu("2026-10-16", "EUR", "40");
    const after = (await summaryOf(space)).summary.expense;
    expect(before.total).toEqual({ amount: "-100", currency: "EUR" });
    expect(after).toEqual(before);
  });
});

describe("DAT-01@accounts FR 14: a rate older than 3 calendar days makes the sum «приблизно»", () => {
  it("DAT-01@accounts FR 14: a USD transaction on Friday 16.10 whose latest rate is Monday 12.10 (4 days) → «приблизно», 1 за найближчим курсом", async () => {
    const space = await newSpace();
    const usd = await createAccount(space, "USD");
    await ecb("2026-10-12", "USD", "1.25");
    await nbu("2026-10-12", "USD", "41");
    await nbu("2026-10-12", "EUR", "50");
    await add(space, usd, "-125.00", "USD", "2026-10-16");
    const { summary } = await summaryOf(space);
    expect(summary.expense).toMatchObject({
      total: { amount: "-100", currency: "EUR" },
      converted: true,
      approximate: true,
      nearestRateCount: 1,
    });
  });

  it("DAT-01@accounts FR 14: a USD transaction on Sunday 11.10 at Friday 09.10's rate (2 days, the weekend) is the rate of its date — no «приблизно»", async () => {
    const space = await newSpace();
    const usd = await createAccount(space, "USD");
    await ecb("2026-10-09", "USD", "1.25");
    await nbu("2026-10-09", "USD", "41");
    await nbu("2026-10-09", "EUR", "50");
    await add(space, usd, "-125.00", "USD", "2026-10-11");
    const { summary } = await summaryOf(space);
    expect(summary.expense).toMatchObject({ approximate: false, nearestRateCount: 0, converted: true });
  });

  it("DAT-01@accounts FR 14: a value at today's rate — the 3-day age counted from «сьогодні» of the space's own time zone, on both sides of the boundary", async () => {
    // 2026-11-15 22:30 UTC: 00:30 on 16.11 in Kyiv (UTC+2), 22:30 on 15.11 in Lisbon (UTC+0); 21:30 UTC is 23:30 on
    // 15.11 in Kyiv. The latest rate is of Thursday 12.11.
    const late = Date.parse("2026-11-15T22:30:00Z");
    const earlier = Date.parse("2026-11-15T21:30:00Z");
    await ecb("2026-11-12", "USD", "1.25");
    await nbu("2026-11-12", "USD", "41");
    await nbu("2026-11-12", "EUR", "50");
    const kyiv = await newSpace();
    const lisbon = await newSpace();
    const zone = (space: Space, timeZone: string) =>
      db.owner.query(`UPDATE household.households SET time_zone = $2 WHERE household_id = $1`, [
        space.householdId,
        timeZone,
      ]);
    await zone(kyiv, "Europe/Kyiv");
    await zone(lisbon, "Europe/Lisbon");
    const valueToday = [{ currency: "USD", date: null, sum: Money.of("125", "USD"), count: 1 }];
    const totalAt = async (space: Space, now: number) => {
      const today = await createSpaceTodays(db.databases.for("household"), () => now).today(
        space.householdId,
      );
      const totals = createListTotals({
        rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: () => now })),
        now: () => now,
      });
      return { today, total: await totals.total(valueToday, "EUR", { today }) };
    };

    const over = await totalAt(kyiv, late);
    expect(over.today).toBe("2026-11-16");
    expect(over.total).toMatchObject({ approximate: true, staleRateCount: 1, rateSources: ["ECB"] });
    expect(over.total.total?.equals(Money.of("100", "EUR"))).toBe(true);

    const exactlyThree = await totalAt(kyiv, earlier);
    expect(exactlyThree.today).toBe("2026-11-15");
    expect(exactlyThree.total).toMatchObject({ approximate: false, staleRateCount: 0 });

    // The same moment as `over`, in a space whose day is still 15.11: 3 days — no «приблизно».
    const sameMoment = await totalAt(lisbon, late);
    expect(sameMoment.today).toBe("2026-11-15");
    expect(sameMoment.total).toMatchObject({ approximate: false, staleRateCount: 0 });
  });
});

describe("DAT-01@accounts EC5: a record with no rate on or before its date is out of the sum", () => {
  it("DAT-01@accounts EC5: −100 EUR, −50 PLN (PLN never quoted) and −1 000 UAH older than every rate → partial −100,00 € «без 2 записів: немає курсу», never 0 or a later rate", async () => {
    const space = await newSpace();
    const eurAccount = await createAccount(space, "EUR");
    const pln = await createAccount(space, "PLN");
    const uah = await createAccount(space, "UAH");
    await nbu("2026-10-01", "EUR", "40");
    await add(space, eurAccount, "-100.00", "EUR", "2026-10-03");
    await add(space, pln, "-50.00", "PLN", "2026-10-03");
    await add(space, uah, "-1000.00", "UAH", "2026-01-05");
    const { count, summary } = await summaryOf(space);
    expect(count).toBe(3);
    expect(summary.expense).toMatchObject({
      total: { amount: "-100", currency: "EUR" },
      converted: true,
      partial: true,
      noRateCount: 2,
      rateSources: [],
    });
  });

  it("DAT-01@accounts EC5: no record of the list has any rate → no sum, only the marker", async () => {
    const space = await newSpace();
    const pln = await createAccount(space, "PLN");
    await add(space, pln, "-50.00", "PLN", "2026-10-03");
    const { summary } = await summaryOf(space);
    expect(summary.expense).toMatchObject({ total: null, partial: true, noRateCount: 1, converted: true });
    expect(summary.difference).toMatchObject({ total: null, partial: true, noRateCount: 1 });
  });
});

/**
 * DAT-01@accounts FR 5 and CMP-32@accounts AC1. Method: one space with 10 000 transactions in EUR, USD, UAH and PLN on
 * 600 dates (every (currency, date) pair needs its own rate: 1 800 rates per total), NBU rates every day and ECB rates
 * on working days; 3 warm-up requests, then 20 sequential requests per scenario through the whole API in process
 * (routing, session, the list query with count and sums, the rate read, the three totals, serialisation); p95 is the
 * nearest-rank 95th percentile of the 20 (the 19th fastest). The budget is the requirement's 1 s.
 */
describe("DAT-01@accounts FR 5, CMP-32@accounts AC1: the list and its totals within 1 s (p95) for 10 000 records", () => {
  const RUNS = 20;
  const p95 = (ms: number[]) => [...ms].sort((a, b) => a - b)[Math.ceil(0.95 * ms.length) - 1]!;
  async function measure(space: Space, query: string) {
    for (let i = 0; i < 3; i += 1) await call(space, "GET", query);
    const took: number[] = [];
    let last: { count: number; summary: Summary } | undefined;
    for (let i = 0; i < RUNS; i += 1) {
      const started = performance.now();
      const res = await call(space, "GET", query);
      took.push(performance.now() - started);
      expect(res.statusCode).toBe(200);
      last = res.json();
    }
    return { p95: p95(took), last: last! };
  }

  let space: Space;
  let accounts: Record<string, string>;
  beforeEach(async () => {
    if (space) return;
    space = await newSpace();
    accounts = {};
    for (const currency of ["EUR", "USD", "UAH", "PLN"])
      accounts[currency] = await createAccount(space, currency);
  });

  async function seedTenThousand() {
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at)
       SELECT d::date, c.currency, c.base + (extract(doy FROM d) % 7) / 10.0, 'NBU', now()
         FROM generate_series(DATE '2024-12-20', DATE '${TODAY}', interval '1 day') d,
              (VALUES ('EUR', 45.0), ('USD', 41.0), ('PLN', 10.0)) AS c(currency, base)`,
    );
    await db.owner.query(
      `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at)
       SELECT d::date, c.currency, c.base + (extract(doy FROM d) % 5) / 100.0, 'ECB', now()
         FROM generate_series(DATE '2024-12-20', DATE '${TODAY}', interval '1 day') d,
              (VALUES ('USD', 1.08), ('PLN', 4.30)) AS c(currency, base)
        WHERE extract(isodow FROM d) < 6`,
    );
    const { rows } = await db.owner.query(
      `SELECT count(*)::int AS n FROM transactions.transactions WHERE household_id = $1`,
      [space.householdId],
    );
    if (rows[0]!.n >= 10_000) return;
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
       SELECT $1, gen_random_uuid(), (ARRAY[$2, $3, $4, $5]::uuid[])[1 + n % 4], gen_random_uuid(),
              CASE WHEN n % 10 = 0 THEN 100 + n % 900 ELSE -(1 + n % 50) END + (n % 100) / 100.0,
              (ARRAY['EUR', 'USD', 'UAH', 'PLN'])[1 + n % 4],
              DATE '2025-01-01' + (n % 600), 'Сільпо ' || n
         FROM generate_series(1, 10000) n`,
      [space.householdId, accounts["EUR"], accounts["USD"], accounts["UAH"], accounts["PLN"]],
    );
  }

  it("DAT-01@accounts FR 5: the unfiltered list of 10 000 records in four currencies — page, count and the three converted totals — p95 ≤ 1 s", async () => {
    await seedTenThousand();
    const { p95: ms, last } = await measure(space, "/v1/transactions?pageSize=100");
    expect(last.count).toBe(10_000);
    expect(last.summary.difference).toMatchObject({
      converted: true,
      approximate: false,
      partial: false,
      noRateCount: 0,
      rateSources: ["ECB", "NBU"],
    });
    const { income, expense, difference } = last.summary;
    expect(eur(income)!.plus(eur(expense)!).equals(eur(difference)!)).toBe(true);
    expect(ms).toBeLessThanOrEqual(1000);
  });

  it("CMP-32@accounts AC1: a filter over the 10 000 records (period and amount) — the count and the sum in the reporting currency come within the list's 1 s (p95)", async () => {
    await seedTenThousand();
    const query =
      "/v1/transactions?filter=date.gte:2025-03-01&filter=date.lte:2025-12-31&filter=amount.gte:5";
    const { p95: ms, last } = await measure(space, query);
    const { rows } = await db.owner.query(
      `SELECT count(*)::int AS n FROM transactions.transactions
        WHERE household_id = $1 AND occurred_on BETWEEN '2025-03-01' AND '2025-12-31' AND abs(amount) >= 5`,
      [space.householdId],
    );
    expect(last.count).toBe(rows[0]!.n);
    expect(last.count).toBeGreaterThan(3000);
    expect(last.summary.difference).toMatchObject({ converted: true, partial: false, approximate: false });
    expect(last.summary.difference.total).not.toBeNull();
    expect(ms).toBeLessThanOrEqual(1000);
  });
});
