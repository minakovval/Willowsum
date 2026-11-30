import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
import { createTransactionsServices, createTransferCandidates } from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";

/**
 * FIN-03@PoC FR 36 and VAL-04@PoC, through the real API on a real PostgreSQL: `GET
 * /v1/transactions/transfer-rate` — the official NBU rate of a date between two currencies (cross rate through the
 * hryvnia, «приблизно» for an older rate, «Курс недоступний» without one) and the deviation of the entered amounts'
 * rate from it, the 5 % threshold on the server. Read-only. Rates and names are synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: ReturnType<typeof createAuditLog>;
let ledger: ReturnType<typeof createLedger>;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function get(space: Space | null, query: string, principal: { role?: string; scoped?: boolean } = {}) {
  return app.inject({
    method: "GET",
    url: `/v1/transactions/transfer-rate?${query}`,
    headers: {
      origin: WEB,
      ...(space
        ? principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal })
        : {}),
    },
  });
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
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  const base = fakeFlags();
  const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled },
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
          flags: { isEnabled },
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => fx.rates(requests),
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
  // Official NBU rates (VAL-04): Wednesday 2026-10-14 and Friday 2026-10-09; USD only on the Wednesday.
  await rate("2026-10-14", "EUR", "43.5");
  await rate("2026-10-14", "USD", "40");
  await rate("2026-10-09", "EUR", "43");
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

beforeEach(() => off.clear());

describe("FIN-03@PoC FR 36: the official rate of a date for the transfer form", () => {
  it("FIN-03@PoC FR 36: the same currency needs no rate", async () => {
    const space = await newSpace();
    const res = await get(space, "from=EUR&to=EUR&date=2026-10-14");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: "same_currency", rate: null, deviation: null });
  });

  it("FIN-03@PoC FR 36: EUR to UAH — 1 EUR = 43,5 UAH, the NBU's, of the date itself", async () => {
    const space = await newSpace();
    const res = await get(space, "from=EUR&to=UAH&date=2026-10-14");
    expect(res.json()).toEqual({
      status: "available",
      from: "EUR",
      to: "UAH",
      date: "2026-10-14",
      rate: "43.5",
      rateDate: "2026-10-14",
      source: "NBU",
      approximate: false,
      deviation: null,
    });
  });

  it("VAL-04@PoC FR 4: UAH to EUR is the reciprocal, one rate for the pair on one date", async () => {
    const space = await newSpace();
    const res = (await get(space, "from=UAH&to=EUR&date=2026-10-14")).json();
    expect(res.status).toBe("available");
    expect(res.rate.startsWith("0.0229885057471264")).toBe(true);
  });

  it("VAL-04@PoC FR 4: a cross rate EUR to USD goes through the hryvnia (43,5 ÷ 40 = 1,0875)", async () => {
    const space = await newSpace();
    const res = (await get(space, "from=EUR&to=USD&date=2026-10-14")).json();
    expect([res.status, res.rate, res.approximate]).toEqual(["available", "1.0875", false]);
  });

  it("VAL-04@PoC AC4: a weekend takes Friday's rate and is not «приблизно»", async () => {
    const space = await newSpace();
    const res = (await get(space, "from=EUR&to=UAH&date=2026-10-11")).json();
    expect([res.rate, res.rateDate, res.approximate]).toEqual(["43", "2026-10-09", false]);
  });

  it("VAL-04@PoC EC3: a rate older than the date is the nearest earlier one, «приблизно»", async () => {
    const space = await newSpace();
    const res = (await get(space, "from=EUR&to=UAH&date=2026-10-16")).json();
    expect([res.rate, res.rateDate, res.approximate]).toEqual(["43.5", "2026-10-14", true]);
  });

  it("VAL-04@PoC EC1: no rate on or before the date — «Курс недоступний» shape, never a zero rate", async () => {
    const space = await newSpace();
    const res = await get(space, "from=EUR&to=UAH&date=2026-09-01");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: "unavailable",
      from: "EUR",
      to: "UAH",
      date: "2026-09-01",
      rate: null,
      rateDate: null,
      source: null,
      approximate: false,
      deviation: null,
    });
    // A currency the NBU history has no rate of at all.
    expect((await get(space, "from=EUR&to=CHF&date=2026-10-14")).json().status).toBe("unavailable");
  });

  it("FIN-03@PoC FR 29: a future date — tomorrow takes the latest rate, «приблизно»; later is refused", async () => {
    const space = await newSpace();
    const tomorrow = (await get(space, "from=EUR&to=UAH&date=2026-10-18")).json();
    expect([tomorrow.status, tomorrow.approximate]).toEqual(["available", true]);
    const later = await get(space, "from=EUR&to=UAH&date=2026-10-19");
    expect(later.statusCode).toBe(400);
    expect(later.json().errors).toEqual([{ in: "query", path: "date", issue: "date_in_future" }]);
  });

  it("FIN-03@PoC FR 36 (the AC30 numbers, server part): 100,00 EUR → 4 600,00 UAH at the official 43,50 deviates 5,75 % — the warning", async () => {
    const space = await newSpace();
    const res = (await get(space, "from=EUR&to=UAH&date=2026-10-14&sent=100.00&received=4600.00")).json();
    expect(res.deviation).toEqual({ percent: "5.75", exceeds: true, thresholdPercent: "5" });
  });

  it("FIN-03@PoC FR 36: 100,00 EUR → 4 400,00 UAH (1,15 %) — no warning; exactly 5 % — none", async () => {
    const space = await newSpace();
    const near = (await get(space, "from=EUR&to=UAH&date=2026-10-14&sent=100&received=4400")).json();
    expect(near.deviation).toEqual({ percent: "1.15", exceeds: false, thresholdPercent: "5" });
    const edge = (await get(space, "from=EUR&to=USD&date=2026-10-14&sent=100&received=114.1875")).json();
    expect(edge.deviation).toEqual({ percent: "5.00", exceeds: false, thresholdPercent: "5" });
  });

  it("FIN-03@PoC FR 36: no deviation without a rate, in one currency, or for amounts that are not valid", async () => {
    const space = await newSpace();
    const none = (await get(space, "from=EUR&to=UAH&date=2026-09-01&sent=1&received=2")).json();
    expect(none.deviation).toBeNull();
    const same = (await get(space, "from=EUR&to=EUR&date=2026-10-14&sent=1&received=2")).json();
    expect(same.deviation).toBeNull();
    for (const [q, path] of [
      ["sent=100", "received"],
      ["sent=0&received=5", "sent"],
      ["sent=-1&received=5", "sent"],
      ["sent=1&received=1e3", "received"],
    ] as const) {
      const res = await get(space, `from=EUR&to=UAH&date=2026-10-14&${q}`);
      expect(res.statusCode, q).toBe(400);
      expect(res.json().errors[0].path).toBe(path);
    }
    expect((await get(space, "from=EUR&to=XXQ&date=2026-10-14")).statusCode).toBe(400);
    expect((await get(space, "from=EUR&to=UAH&date=2026-02-30")).statusCode).toBe(400);
  });
});

describe("FIN-03@PoC FR 36: who may read the rate", () => {
  it("FIN-03@PoC FR 36: a session is required", async () => {
    expect((await get(null, "from=EUR&to=UAH&date=2026-10-14")).statusCode).toBe(401);
  });

  it("FIN-03@PoC FR 36: a viewer may read it (a read, not a write)", async () => {
    const space = await newSpace();
    const res = await get(space, "from=EUR&to=UAH&date=2026-10-14", { role: "viewer" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rate).toBe("43.5");
  });

  it("FIN-03@PoC FR 36: another space gets the same public rate and the answer carries nothing of any space", async () => {
    const [one, other] = [await newSpace(), await newSpace()];
    const a = await get(one, "from=EUR&to=UAH&date=2026-10-14");
    const b = await get(other, "from=EUR&to=UAH&date=2026-10-14");
    expect(a.body).toBe(b.body);
    for (const id of [one.householdId, one.accountId, other.householdId, other.accountId])
      expect(leakText(a.body)).not.toContain(id);
  });

  it("FIN-03@PoC FR 36: with the transfers feature off the route is closed like the transfers", async () => {
    const space = await newSpace();
    off.add("transactions.transfers");
    expect((await get(space, "from=EUR&to=UAH&date=2026-10-14")).statusCode).toBe(404);
  });
});
