import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, createSpaceTodays, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createTransactionCategories } from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import { createGoalsServices } from "../src/modules/goals/index.ts";
import { createRecurringServices } from "../src/modules/recurring/index.ts";
import { createTransactionHistory, createTransactionsServices } from "../src/modules/transactions/index.ts";

/**
 * ARC-03@PoC FR 7 (wave 2 plan row 178): transactions, recurring and goals take «сьогодні» from `today(space)` (module
 * household) — the space's own time zone, not Kyiv's. Each moment below is near midnight in one zone, where the space's
 * date and the Kyiv date differ, so each assertion fails with the old Kyiv «today»:
 * - 2026-11-17 00:30 UTC: America/Los_Angeles — 2026-11-16 16:30; Kyiv — already 2026-11-17 02:30;
 * - 2026-11-16 21:30 UTC: Pacific/Kiritimati — already 2026-11-17 11:30; Kyiv — still 2026-11-16 23:30.
 * Synthetic names and amounts only.
 */
const WEB = "http://localhost:5173";
const LA_MOMENT = Date.parse("2026-11-17T00:30:00Z");
const KIRITIMATI_MOMENT = Date.parse("2026-11-16T21:30:00Z");
let now = LA_MOMENT;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(timeZone: string): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId,
    displayName: "Ганна Синтетична",
    timeZone,
  });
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

async function account(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний поточний",
    balance: { amount: "1000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const addTransaction = (space: Space, accountId: string, date: string) =>
  call(space, "POST", "/v1/transactions", { accountId, amount: { amount: "-12.30", currency: "EUR" }, date });

async function payment(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/recurring/payments", {
    type: "expense",
    frequency: "month",
    name: "Синтетичний інтернет",
    amount: { amount: "14.00", currency: "EUR" },
    anchorDate: "2026-11-05",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function paymentCreatedOn(space: Space, id: string): Promise<string> {
  const { rows } = await db.owner.query<{ d: string }>(
    `SELECT to_char(created_on, 'YYYY-MM-DD') AS d FROM recurring.payments WHERE household_id = $1 AND id = $2`,
    [space.householdId, id],
  );
  return rows[0]!.d;
}

const pause = (space: Space, id: string, until: string) =>
  call(space, "POST", `/v1/recurring/payments/${id}/pause`, { until });

const goal = (space: Space, targetDate: string) =>
  call(space, "POST", "/v1/goals", {
    template: "travel",
    name: "Синтетична подорож",
    target: { amount: "900.00", currency: "EUR" },
    targetDate,
  });

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const clock = { now: () => now };
  // The one `today(space)` of the three modules, as src/main.ts wires it.
  const spaceToday = createSpaceTodays(db.databases.for("household"), clock.now);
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
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
          spaceToday,
        }),
        recurring: createRecurringServices({
          history: createTransactionHistory(db.databases.for("transactions")),
          transactionCategories: createTransactionCategories(db.databases.for("categorization")),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
          merchants: createMerchantDirectory(db.databases.for("merchants")),
          accounts: createAccountDirectory(db.databases.for("accounts")),
          categories: createCategoryDirectory({
            db: db.databases.for("categories"),
            audit,
            newId: randomUUID,
          }),
          audit,
          clock,
          newId: randomUUID,
          spaceToday,
        }),
        goals: createGoalsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          audit,
          clock,
          newId: randomUUID,
          spaceToday,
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

describe("ARC-03@PoC FR 7: transactions take «сьогодні» from today(space)", () => {
  it("ARC-03@PoC FR 7 (FIN-03@PoC AC29): America/Los_Angeles, 2026-11-16 16:30 local — 2026-11-17 is saved (one-day margin), 2026-11-18 is a future date", async () => {
    now = LA_MOMENT;
    const space = await newSpace("America/Los_Angeles");
    const accountId = await account(space);
    expect((await addTransaction(space, accountId, "2026-11-17")).statusCode).toBe(201);
    const future = await addTransaction(space, accountId, "2026-11-18");
    expect(future.statusCode, future.body).toBe(400);
    expect(future.json().errors).toEqual([{ in: "body", path: "date", issue: "date_in_future" }]);
  });

  it("ARC-03@PoC FR 7 (FIN-03@PoC AC29): Pacific/Kiritimati, already 2026-11-17 11:30 local — 2026-11-18 is saved, 2026-11-19 is a future date", async () => {
    now = KIRITIMATI_MOMENT;
    const space = await newSpace("Pacific/Kiritimati");
    const accountId = await account(space);
    const margin = await addTransaction(space, accountId, "2026-11-18");
    expect(margin.statusCode, margin.body).toBe(201);
    const future = await addTransaction(space, accountId, "2026-11-19");
    expect(future.statusCode).toBe(400);
    expect(future.json().errors).toEqual([{ in: "body", path: "date", issue: "date_in_future" }]);
  });
});

describe("ARC-03@PoC FR 7: recurring takes «сьогодні» from today(space)", () => {
  it("ARC-03@PoC FR 7: America/Los_Angeles — a payment added on 2026-11-16; «Призупинити» to 2026-11-16 is not after today, to 2026-11-17 is", async () => {
    now = LA_MOMENT;
    const space = await newSpace("America/Los_Angeles");
    const id = await payment(space);
    expect(await paymentCreatedOn(space, id)).toBe("2026-11-16");
    const today = await pause(space, id, "2026-11-16");
    expect(today.statusCode, today.body).toBe(400);
    expect(today.json().errors).toEqual([{ in: "body", path: "until", issue: "not_after_today" }]);
    const tomorrow = await pause(space, id, "2026-11-17");
    expect(tomorrow.statusCode, tomorrow.body).toBe(200);
  });

  it("ARC-03@PoC FR 7: Pacific/Kiritimati — a payment added on 2026-11-17; «Призупинити» to 2026-11-17 is not after today, to 2026-11-18 is", async () => {
    now = KIRITIMATI_MOMENT;
    const space = await newSpace("Pacific/Kiritimati");
    const id = await payment(space);
    expect(await paymentCreatedOn(space, id)).toBe("2026-11-17");
    const today = await pause(space, id, "2026-11-17");
    expect(today.statusCode, today.body).toBe(400);
    expect(today.json().errors).toEqual([{ in: "body", path: "until", issue: "not_after_today" }]);
    expect((await pause(space, id, "2026-11-18")).statusCode).toBe(200);
  });
});

describe("ARC-03@PoC FR 7: goals take «сьогодні» from today(space)", () => {
  it("ARC-03@PoC FR 7: America/Los_Angeles — a goal to 2026-11-16 is not in the past and is created on 2026-11-16", async () => {
    now = LA_MOMENT;
    const space = await newSpace("America/Los_Angeles");
    const res = await goal(space, "2026-11-16");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ targetDate: "2026-11-16", createdOn: "2026-11-16" });
  });

  it("ARC-03@PoC FR 7: Pacific/Kiritimati — a goal to 2026-11-16 is in the past; one to 2026-11-17 is created on 2026-11-17", async () => {
    now = KIRITIMATI_MOMENT;
    const space = await newSpace("Pacific/Kiritimati");
    const past = await goal(space, "2026-11-16");
    expect(past.statusCode, past.body).toBe(400);
    expect(past.json().errors).toContainEqual(expect.objectContaining({ path: "targetDate", issue: "past" }));
    const res = await goal(space, "2026-11-17");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ targetDate: "2026-11-17", createdOn: "2026-11-17" });
  });

  it("ARC-03@PoC FR 7: two spaces at one moment keep their own «сьогодні» — Los Angeles 2026-11-16, Kiritimati 2026-11-17", async () => {
    now = LA_MOMENT;
    const la = await newSpace("America/Los_Angeles");
    const kiritimati = await newSpace("Pacific/Kiritimati");
    expect((await goal(la, "2026-11-16")).json().createdOn).toBe("2026-11-16");
    expect((await goal(kiritimati, "2026-11-17")).json().createdOn).toBe("2026-11-17");
    expect((await goal(kiritimati, "2026-11-16")).statusCode).toBe(400);
  });
});
