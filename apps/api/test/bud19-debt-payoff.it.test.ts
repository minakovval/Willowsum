import { randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { schedulerDailyTasks, workerQueues } from "../src/wiring.ts";
import { createAccountsServices, createCreditAccounts } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createDebtPayoffErasure,
  createDebtPayoffServices,
  createDebtPlannedExpenses,
} from "../src/modules/debt-payoff/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-19@PoC a) (wave 2 row 33), the server part of the module `debt-payoff`, through the real API on a real PostgreSQL:
 * the debts with their base calculation and progress, a scenario, both strategies, the saved plans, the space's boundary
 * and the audit hand-off with its daily recovery (ARC-04, #249). Every name and amount is synthetic; the clock is the
 * test's own (November 2026, Kyiv).
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-16";
const at = (date: string) => Date.parse(`${date}T10:00:00Z`);
let now = at(TODAY);
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const telemetry = testTelemetryForFile();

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
  method: "GET" | "POST" | "PUT" | "DELETE",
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
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

/** A loan of the space (FIN-01): its debt, rate and monthly payment. */
async function loan(
  space: Space,
  name: string,
  debt: string,
  rate: string,
  payment: string,
  date = "2026-11-01",
) {
  return account(space, {
    kind: "loan",
    name,
    balance: eur(debt),
    balanceDate: date,
    annualRate: rate,
    monthlyPayment: payment,
  });
}

/** A credit card of the space: no monthly payment (FIN-01 FR 2), a rate if given. */
async function card(space: Space, name: string, debt: string, rate?: string) {
  return account(space, {
    kind: "credit-card",
    name,
    balance: eur(debt),
    balanceDate: "2026-11-01",
    ...(rate ? { annualRate: rate } : {}),
  });
}

async function account(space: Space, body: Record<string, unknown>): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", body);
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

interface DebtJson {
  readonly accountId: string;
  readonly [field: string]: unknown;
}

async function debts(space: Space): Promise<DebtJson[]> {
  const res = await call(space, "GET", "/v1/debts");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().debts;
}

async function n(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
}

const planAudit = (householdId: string, action: string) =>
  n(
    "audit.entries WHERE household_id = $1 AND entity_type = 'debt-payoff.plan' AND action = $2",
    householdId,
    action,
  );

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const liabilities = createLiabilities(db.databases.for("liabilities"), audit);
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
          liabilities,
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
        }),
        debtPayoff: createDebtPayoffServices({
          accounts: createCreditAccounts(db.databases.for("accounts")),
          liabilities,
          ledger,
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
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

afterEach(() => {
  vi.restoreAllMocks();
  now = at(TODAY);
});

describe("BUD-19@PoC: «Борги → План погашення»", () => {
  it("BUD-19@PoC AC1, FR 1 (server part): «Visa Loan» 5 000 € at 24 % with 250 € — «Погашення через 26 міс.» with its month, 1 449,37 € of interest, from the liability", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa Loan", "5000.00", "24", "250.00");
    const [d] = await debts(space);
    expect(d).toMatchObject({
      accountId: visa,
      kind: "loan",
      name: "Visa Loan",
      balance: eur("5000"),
      annualRate: "24",
      monthlyPayment: eur("250"),
      cardMonthlyAmount: null,
      termsMissing: false,
      base: { status: "paid", months: 26, payoffMonth: "2029-01", totalInterest: eur("1449.37") },
      plan: null,
    });
    const base = d!.base as { schedule: { month: string; balance: unknown }[] };
    // The chart «Лінії» and its table: the balance at the end of each month, the first month the next one.
    expect(base.schedule).toHaveLength(26);
    expect(base.schedule[0]).toEqual({ month: "2026-12", balance: eur("4850") });
    expect(base.schedule.at(-1)).toEqual({ month: "2029-01", balance: eur("0") });
  });

  it("BUD-19@PoC FR 11: the debts are the space's credit cards and loans only; none — an empty list", async () => {
    const space = await newSpace();
    expect(await debts(space)).toEqual([]);
    await account(space, {
      kind: "savings",
      name: "Скарбничка",
      balance: eur("100.00"),
      balanceDate: "2026-11-01",
    });
    const visa = await card(space, "Visa", "300.00", "24");
    const car = await loan(space, "Автокредит", "4100.00", "9.9", "310.00");
    expect((await debts(space)).map((d) => [d.accountId, d.kind])).toEqual([
      [visa, "credit-card"],
      [car, "loan"],
    ]);
  });

  it("BUD-19@PoC AC2: an extra 100 € / month — 17 months, 946,99 €, «На 9 міс. раніше, економія 502,38 €»; nothing is written", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const res = await call(space, "POST", `/v1/debts/${visa}/scenario`, { extraMonthly: "100.00" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      base: { status: "paid", months: 26, totalInterest: eur("1449.37") },
      scenario: { status: "paid", months: 17, payoffMonth: "2028-04", totalInterest: eur("946.99") },
      saving: { months: 9, interest: eur("502.38") },
    });
    // The base and the new scenario side by side: two lines of the chart.
    expect(res.json().base.schedule).toHaveLength(26);
    expect(res.json().scenario.schedule).toHaveLength(17);
    expect(await n("debt_payoff.plans WHERE household_id = $1", space.householdId)).toBe(0);
  });

  it("BUD-19@PoC AC2: «Зберегти план» with «Додати до запланованих витрат» makes 100 € a planned expense up to the payoff month; no payment is made", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const journal = await n("ledger.entries WHERE household_id = $1", space.householdId);
    const res = await call(space, "PUT", `/v1/debts/${visa}/plan`, {
      extraMonthly: "100.00",
      addToPlannedExpenses: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      startMonth: "2026-11",
      extraMonthly: eur("100"),
      months: 17,
      totalInterest: eur("946.99"),
      payoffMonth: "2028-04",
      addToPlannedExpenses: true,
      version: 1,
    });
    const planned = createDebtPlannedExpenses(
      db.databases.for("debt-payoff"),
      createCreditAccounts(db.databases.for("accounts")),
    );
    expect(await planned.inMonth(space.householdId, "2026-11")).toEqual([]);
    expect(
      (await planned.inMonth(space.householdId, "2026-12")).map((p) => [p.accountId, p.amount.toJSON()]),
    ).toEqual([[visa, eur("100")]]);
    expect(await planned.inMonth(space.householdId, "2028-04")).toHaveLength(1);
    expect(await planned.inMonth(space.householdId, "2028-05")).toEqual([]);
    // The product moves no money: the journal has no new entry.
    expect(await n("ledger.entries WHERE household_id = $1", space.householdId)).toBe(journal);
    expect((await debts(space))[0]!.plan).toMatchObject({ months: 17, addToPlannedExpenses: true });
  });

  it("BUD-19@PoC AC2: the plan of a closed credit account is no planned expense any more (#325 item 1)", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const other = await loan(space, "Other", "3000.00", "12", "200.00");
    for (const id of [visa, other])
      expect(
        (
          await call(space, "PUT", `/v1/debts/${id}/plan`, {
            extraMonthly: "100.00",
            addToPlannedExpenses: true,
          })
        ).statusCode,
      ).toBe(200);
    const planned = createDebtPlannedExpenses(
      db.databases.for("debt-payoff"),
      createCreditAccounts(db.databases.for("accounts")),
    );
    expect(await planned.inMonth(space.householdId, "2026-12")).toHaveLength(2);
    const closed = await call(space, "POST", `/v1/accounts/${visa}/close`, {
      closedOn: TODAY,
      settlement: { kind: "adjustment" },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    expect((await planned.inMonth(space.householdId, "2026-12")).map((p) => p.accountId)).toEqual([other]);
  });

  it("BUD-19@PoC AC4: 5 000 € at 24 % and 90 € — no date, «За цих умов борг не зменшується»; such a plan is not saved", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "90.00");
    expect((await debts(space))[0]).toMatchObject({
      base: { status: "not-decreasing", months: null, payoffMonth: null, totalInterest: null, schedule: [] },
      progress: { remainingMonths: null },
    });
    const res = await call(space, "PUT", `/v1/debts/${visa}/plan`, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("DEBT_NOT_DECREASING");
    expect(await n("debt_payoff.plans WHERE household_id = $1", space.householdId)).toBe(0);
  });

  it("BUD-19@PoC EC6: a calculation over 1 200 months stops — «Розрахунок перевищує 100 років»", async () => {
    const space = await newSpace();
    const slow = await loan(space, "Іпотека", "5000.00", "1.2", "5.01");
    expect((await debts(space))[0]).toMatchObject({ base: { status: "over-limit", months: null } });
    expect((await call(space, "PUT", `/v1/debts/${slow}/plan`, {})).json().code).toBe("DEBT_OVER_LIMIT");
  });

  it("BUD-19@PoC AC5, EC2, FLW-44@PoC FR 1: a card without «Зменшувати на … / міс.» asks for it, has no rate, takes no part in «Стратегія» until given", async () => {
    const space = await newSpace();
    // The account may carry a rate (FIN-01), but a card has none in the plan (owner decision 2026-11-27).
    const visa = await card(space, "Visa", "5000.00", "24");
    const bare = await card(space, "Mastercard", "1500.00");
    const [v, m] = await debts(space);
    for (const d of [v, m])
      expect(d).toMatchObject({
        kind: "credit-card",
        termsMissing: true,
        base: null,
        annualRate: null,
        monthlyPayment: null,
        cardMonthlyAmount: null,
      });
    // Only the amount is asked for: no rate.
    const missing = await call(space, "POST", `/v1/debts/${bare}/scenario`, {});
    expect(missing.statusCode).toBe(400);
    expect(missing.json().errors).toEqual([{ in: "body", path: "monthlyPayment", issue: "required" }]);
    const rated = await call(space, "POST", `/v1/debts/${bare}/scenario`, {
      annualRate: "18",
      monthlyPayment: "100.00",
    });
    expect(rated.statusCode).toBe(400);
    expect(rated.json().errors).toEqual([{ in: "body", path: "annualRate", issue: "not_applicable" }]);
    const strategy = await call(space, "POST", "/v1/debts/strategy", { total: eur("340.00") });
    expect(strategy.statusCode, strategy.body).toBe(200);
    expect(strategy.json()).toMatchObject({
      included: [],
      excluded: [
        { accountId: visa, reason: "terms-missing" },
        { accountId: bare, reason: "terms-missing" },
      ],
    });
    // Entered in the scenario, the card is calculated with no interest — and nothing is kept (FR 2).
    const entered = await call(space, "POST", `/v1/debts/${visa}/scenario`, { monthlyPayment: "250.00" });
    expect(entered.json().base).toMatchObject({ months: 20, totalInterest: eur("0") });
    expect((await debts(space))[0]).toMatchObject({ termsMissing: true, cardMonthlyAmount: null });
  });

  it("BUD-19@PoC AC6, FR 2: a plan at 20 % instead of 24 % keeps 24 % in the liability; the plan keeps 20 % and its result; audited", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const res = await call(space, "PUT", `/v1/debts/${visa}/plan`, { annualRate: "20" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ annualRate: "20", balance: eur("5000"), monthlyPayment: eur("250") });
    const [d] = await debts(space);
    expect(d).toMatchObject({ annualRate: "24", base: { months: 26 }, plan: { annualRate: "20" } });
    const account = await call(space, "GET", `/v1/accounts/${visa}`);
    expect(account.json().loan.annualRate).toBe("24");
    expect(await planAudit(space.householdId, "create")).toBe(1);
    const { rows } = await db.owner.query<{ field: string; after: string }>(
      `SELECT c->>'field' AS field, c->>'after' AS after FROM audit.entries e, jsonb_array_elements(e.changes) c
        WHERE e.household_id = $1 AND e.entity_type = 'debt-payoff.plan'`,
      [space.householdId],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        { field: "annualRate", after: "20" },
        { field: "months", after: String(res.json().months) },
        { field: "totalInterest", after: res.json().totalInterest.amount },
      ]),
    );
    // Saved again with another value: an update; deleted: a delete — «Плану немає».
    expect((await call(space, "PUT", `/v1/debts/${visa}/plan`, { annualRate: "22" })).json().version).toBe(2);
    expect(await planAudit(space.householdId, "update")).toBe(1);
    expect((await call(space, "DELETE", `/v1/debts/${visa}/plan`)).json()).toEqual({ deleted: true });
    expect(await planAudit(space.householdId, "delete")).toBe(1);
    expect((await debts(space))[0]).toMatchObject({
      plan: null,
      progress: { plan: { status: "none", amount: null } },
    });
    expect((await call(space, "DELETE", `/v1/debts/${visa}/plan`)).statusCode).toBe(404);
  });

  it("BUD-19@PoC EC5: a one-off payment larger than the balance left is capped to it, with the month named", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const res = await call(space, "POST", `/v1/debts/${visa}/scenario`, {
      oneOffs: [{ month: "2027-01", amount: "9000.00" }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().scenario).toMatchObject({
      months: 2,
      payoffMonth: "2027-01",
      cappedOneOffs: ["2027-01"],
    });
    // A one-off in the current month or before, a zero or a malformed one is refused.
    const bad = await call(space, "POST", `/v1/debts/${visa}/scenario`, {
      oneOffs: [
        { month: "2026-11", amount: "10.00" },
        { month: "2027-02", amount: "0" },
      ],
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().errors.map((e: { path: string }) => e.path)).toEqual([
      "oneOffs.0.month",
      "oneOffs.1.amount",
    ]);
  });

  it("BUD-19@PoC FR 3: a 0 % loan — no interest, the last payment smaller", async () => {
    const space = await newSpace();
    await loan(space, "Розстрочка", "1000.00", "0", "300.00");
    const [d] = await debts(space);
    expect(d).toMatchObject({ base: { months: 4, totalInterest: eur("0") } });
    expect((d!.base as { schedule: unknown[] }).schedule.at(-2)).toEqual({
      month: "2027-02",
      balance: eur("100"),
    });
  });
});

describe("BUD-19@PoC: «Борги → Стратегія»", () => {
  it("BUD-19@PoC AC3: Avalanche 24 months / 1 581,51 €; Snowball 25 months / 1 728,57 €, Mastercard Loan closed earlier; both at once, no mark", async () => {
    const space = await newSpace();
    // Rated loans (BUD-19 AC3 after #733: «Visa Loan», «Mastercard Loan»); the minimums overridden on the screen (FR 2).
    const visa = await loan(space, "Visa Loan", "5000.00", "24", "150.00");
    const mc = await loan(space, "Mastercard Loan", "1500.00", "18", "60.00");
    const res = await call(space, "POST", "/v1/debts/strategy", {
      total: eur("340.00"),
      debts: [
        { accountId: visa, minimumPayment: "100.00" },
        { accountId: mc, minimumPayment: "40.00" },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    const { avalanche, snowball, included, excluded } = res.json();
    expect(avalanche).toMatchObject({ status: "paid", months: 24, totalInterest: eur("1581.51") });
    expect(snowball).toMatchObject({ status: "paid", months: 25, totalInterest: eur("1728.57") });
    const closed = (s: { debts: { accountId: string; months: number }[] }) =>
      s.debts.find((d) => d.accountId === mc)!.months;
    expect(closed(snowball)).toBeLessThan(closed(avalanche));
    expect([included, excluded]).toEqual([[visa, mc], []]);
    // Neutral: no field marks one as recommended.
    expect(JSON.stringify(res.json())).not.toMatch(/recommend/i);
  });

  it("BUD-19@PoC FR 6: a total below the minimums is refused; a debt in another currency takes no part", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "100.00");
    const res = await call(space, "POST", "/v1/debts/strategy", { total: eur("90.00") });
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([{ in: "body", path: "total", issue: "below_minimums" }]);
    const gbp = await call(space, "POST", "/v1/debts/strategy", {
      total: { amount: "500.00", currency: "GBP" },
    });
    expect(gbp.json()).toMatchObject({ included: [], excluded: [{ accountId: visa, reason: "currency" }] });
  });
});

describe("BUD-19@PoC: a debt in another currency", () => {
  const gbpLoan = (space: Space, name: string, debt: string, payment: string) =>
    account(space, {
      kind: "loan",
      name,
      balance: { amount: debt, currency: "GBP" },
      balanceDate: "2026-11-01",
      annualRate: "12",
      monthlyPayment: payment,
    });

  it("BUD-19@PoC EC4: a GBP debt is calculated in GBP; the sums of the page are in the reporting currency at today's rate", async () => {
    // Official rates: 1 GBP = 54 UAH, 1 EUR = 45 UAH on today's date, so 1 GBP = 1.2 EUR.
    for (const [c, r] of [
      ["GBP", "54.00"],
      ["EUR", "45.00"],
    ] as const)
      await db.owner.query(
        `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now()) ON CONFLICT DO NOTHING`,
        [TODAY, c, r],
      );
    const space = await newSpace();
    const uk = await gbpLoan(space, "UK Loan", "1000.00", "100.00");
    await loan(space, "Visa Loan", "450.00", "24", "50.00");

    const res = await call(space, "GET", "/v1/debts");
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    const gbp = body.debts.find((d: DebtJson) => d.accountId === uk);
    // The debt keeps its own currency, month by month: 1000 GBP at 1 % a month, 100 a month → 11 months.
    expect(gbp).toMatchObject({
      balance: { amount: "1000", currency: "GBP" },
      monthlyPayment: { amount: "100", currency: "GBP" },
      base: { status: "paid", months: 11, totalInterest: { currency: "GBP" } },
    });
    // 1000 GBP = 1200 EUR; 450 EUR; payments 120 + 50.
    expect(body.inReporting).toMatchObject({
      currency: "EUR",
      debt: { amount: "1650", currency: "EUR" },
      monthlyPayments: { amount: "170", currency: "EUR" },
      approximate: false,
      unavailableCount: 0,
    });

    // The scenario too stays in the debt's currency and writes nothing.
    const scenario = await call(space, "POST", `/v1/debts/${uk}/scenario`, { extraMonthly: "100.00" });
    expect(scenario.statusCode, scenario.body).toBe(200);
    expect(scenario.json().scenario.totalInterest.currency).toBe("GBP");
    expect(scenario.json().saving.interest.currency).toBe("GBP");
  });

  it("BUD-19@PoC EC4: a currency without a rate is left out of the sums with a count, never counted as 0", async () => {
    const space = await newSpace();
    await account(space, {
      kind: "loan",
      name: "Swiss Loan",
      balance: { amount: "800.00", currency: "CHF" },
      balanceDate: "2026-11-01",
      annualRate: "12",
      monthlyPayment: "100.00",
    });
    const { inReporting } = (await call(space, "GET", "/v1/debts")).json();
    expect(inReporting).toMatchObject({
      currency: "EUR",
      debt: null,
      monthlyPayments: null,
      unavailableCount: 1,
    });
  });
});

describe("FLW-44@PoC: a credit card in the payoff plan with the user's «Зменшувати на … / міс.» (owner decision 2026-11-27)", () => {
  it("FLW-44@PoC AC9, FR 1: a card of 800 € with 200 € a month — paid off in 4 months, no interest; the amount is the card's plan setting, the account untouched", async () => {
    const space = await newSpace();
    const visa = await card(space, "Visa", "800.00", "24");
    const saved = await call(space, "PUT", `/v1/debts/${visa}/plan`, { monthlyPayment: "200.00" });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ annualRate: "0", monthlyPayment: eur("200"), months: 4 });
    const [d] = await debts(space);
    expect(d).toMatchObject({
      kind: "credit-card",
      annualRate: null,
      monthlyPayment: null,
      cardMonthlyAmount: eur("200"),
      termsMissing: false,
      base: { status: "paid", months: 4, payoffMonth: "2027-03", totalInterest: eur("0") },
    });
    // The account's own data is not changed (FR 3): its rate stays, it gets no payment.
    const account = (await call(space, "GET", `/v1/accounts/${visa}`)).json();
    expect(account).toMatchObject({
      kind: "credit-card",
      loan: null,
      creditCard: { annualRate: "24", creditLimit: null, debt: eur("800"), available: null },
      currencies: [{ currency: "EUR", balance: eur("-800") }],
      adjustments: [],
    });
    expect(await planAudit(space.householdId, "create")).toBe(1);
    // A rate for a card is refused on save too.
    const rated = await call(space, "PUT", `/v1/debts/${visa}/plan`, { annualRate: "24" });
    expect(rated.statusCode).toBe(400);
    expect(rated.json().errors).toEqual([{ in: "body", path: "annualRate", issue: "not_applicable" }]);
    // Deleting the plan clears the amount: no date again, no part in «Стратегія».
    expect((await call(space, "DELETE", `/v1/debts/${visa}/plan`)).statusCode).toBe(200);
    expect((await debts(space))[0]).toMatchObject({
      termsMissing: true,
      base: null,
      cardMonthlyAmount: null,
    });
  });

  it("FLW-44@PoC «Тлумачення ведучого»: an amount larger than what is left — the last month is the rest (850 € at 200 € — 5 months, the last 50 €)", async () => {
    const space = await newSpace();
    const visa = await card(space, "Visa", "850.00");
    await call(space, "PUT", `/v1/debts/${visa}/plan`, { monthlyPayment: "200.00" });
    const [d] = await debts(space);
    const base = d!.base as { months: number; schedule: { balance: unknown }[] };
    expect(base.months).toBe(5);
    expect(base.schedule.at(-2)!.balance).toEqual(eur("50"));
    const big = await call(space, "POST", `/v1/debts/${visa}/scenario`, { monthlyPayment: "1000.00" });
    expect(big.json().base).toMatchObject({ months: 1, totalInterest: eur("0") });
  });

  it("FLW-44@PoC AC8: a loan and a card without the amount — only the loan is in Avalanche and Snowball", async () => {
    const space = await newSpace();
    const credit = await loan(space, "Кредит", "5000.00", "18", "150.00");
    const visa = await card(space, "Visa", "800.00");
    const res = await call(space, "POST", "/v1/debts/strategy", { total: eur("400.00") });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      included: [credit],
      excluded: [{ accountId: visa, reason: "terms-missing" }],
    });
    for (const k of ["avalanche", "snowball"])
      expect(res.json()[k].debts.map((x: { accountId: string }) => x.accountId)).toEqual([credit]);
  });

  it("FLW-44@PoC AC9, FR 4: the card's 200 € is in «Усього на борги / міс.»; Avalanche puts the rest on the rated loan first, Snowball on the card (smaller); too little — refused as below the payments", async () => {
    const space = await newSpace();
    const credit = await loan(space, "Кредит", "5000.00", "18", "150.00");
    const visa = await card(space, "Visa", "800.00");
    await call(space, "PUT", `/v1/debts/${visa}/plan`, { monthlyPayment: "200.00" });
    const res = await call(space, "POST", "/v1/debts/strategy", { total: eur("550.00") });
    expect(res.statusCode, res.body).toBe(200);
    const { avalanche, snowball, included } = res.json();
    expect(included).toEqual([credit, visa]);
    const closed = (s: { debts: { accountId: string; months: number }[] }, id: string) =>
      s.debts.find((x) => x.accountId === id)!.months;
    // Avalanche: the card only gets its own 200 € until the loan is paid — 800 ÷ 200 = 4 months.
    expect(closed(avalanche, visa)).toBe(4);
    // Snowball: the rest 200 € goes to the card first — 800 ÷ 400 = 2 months.
    expect(closed(snowball, visa)).toBe(2);
    expect(closed(avalanche, credit)).toBeLessThanOrEqual(closed(snowball, credit));
    // «Усього на борги / міс.» below the loan's 150 € and the card's 200 € — the warning (400 below_minimums).
    const low = await call(space, "POST", "/v1/debts/strategy", { total: eur("300.00") });
    expect(low.statusCode).toBe(400);
    expect(low.json().errors).toEqual([{ in: "body", path: "total", issue: "below_minimums" }]);
    // A rate for a card on «Стратегія» is refused; another minimum for it is the scenario's own (FR 2).
    const rated = await call(space, "POST", "/v1/debts/strategy", {
      total: eur("550.00"),
      debts: [{ accountId: visa, annualRate: "24" }],
    });
    expect(rated.json().errors).toEqual([
      { in: "body", path: "debts.0.annualRate", issue: "not_applicable" },
    ]);
    const other = await call(space, "POST", "/v1/debts/strategy", {
      total: eur("550.00"),
      debts: [{ accountId: visa, minimumPayment: "400.00" }],
    });
    expect(closed(other.json().avalanche, visa)).toBe(2);
  });
});

describe("BUD-19@PoC: «Борги → Прогрес»", () => {
  it("BUD-19@PoC AC8: «Погашено N %» and «Залишилось N міс.» from the debt and its regular payments", async () => {
    const space = await newSpace();
    const car = await loan(space, "Автокредит", "5000.00", "9.9", "310.00", "2026-10-01");
    const updated = await call(space, "POST", `/v1/accounts/${car}/balance`, { balance: eur("4100.00") });
    expect(updated.statusCode, updated.body).toBe(200);
    const [d] = await debts(space);
    expect(d).toMatchObject({ balance: eur("4100"), progress: { paidPercent: 18, remainingMonths: 15 } });
  });

  it("BUD-19@PoC FR 7: the «План» column — ahead of the saved plan by what was paid over it this month", async () => {
    const space = await newSpace();
    now = at("2026-10-17");
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00", "2026-10-01");
    expect((await call(space, "PUT", `/v1/debts/${visa}/plan`, {})).statusCode).toBe(200);
    // The month it was saved in: «За планом».
    expect((await debts(space))[0]).toMatchObject({
      progress: { plan: { status: "on-track", amount: eur("0") } },
    });
    now = at(TODAY);
    // The plan pays off 150 € in November (100 € of interest); 300 € went.
    await call(space, "POST", `/v1/accounts/${visa}/balance`, { balance: eur("4700.00") });
    expect((await debts(space))[0]).toMatchObject({
      progress: { plan: { status: "ahead", amount: eur("150") } },
    });
    await call(space, "POST", `/v1/accounts/${visa}/balance`, { balance: eur("4900.00") });
    expect((await debts(space))[0]).toMatchObject({
      progress: { plan: { status: "behind", amount: eur("50") } },
    });
  });
});

describe("BUD-19@PoC access and concurrency", () => {
  it("BUD-19@PoC AC7: saving a plan for another space's debt — not found, nothing of that space disclosed", async () => {
    const owner = await newSpace();
    const stranger = await newSpace();
    const visa = await loan(owner, "Visa", "5000.00", "24", "250.00");
    for (const [method, url, body] of [
      ["PUT", `/v1/debts/${visa}/plan`, { extraMonthly: "100.00" }],
      ["POST", `/v1/debts/${visa}/scenario`, {}],
      ["DELETE", `/v1/debts/${visa}/plan`, undefined],
    ] as const) {
      const res = await call(stranger, method, url, body);
      expect(res.statusCode, url).toBe(404);
      expect(leakText(res.body)).not.toContain("5000");
    }
    expect(await debts(stranger)).toEqual([]);
    expect(
      await n("debt_payoff.plans WHERE household_id IN ($1, $2)", owner.householdId, stranger.householdId),
    ).toBe(0);
  });

  it("BUD-19@PoC «Права доступу»: a scoped member sees no debts; a viewer cannot save a plan", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    expect(
      (await call(space, "GET", "/v1/debts", undefined, { role: "viewer", scoped: true })).statusCode,
    ).toBe(404);
    expect(
      (await call(space, "PUT", `/v1/debts/${visa}/plan`, {}, { role: "viewer", scoped: true })).statusCode,
    ).toBe(403);
    expect(await n("debt_payoff.plans WHERE household_id = $1", space.householdId)).toBe(0);
  });

  it("BUD-19@PoC FR 5: two saves of one debt's plan at once — one plan, two versions, one create and one update audited", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const [a, b] = await Promise.all([
      call(space, "PUT", `/v1/debts/${visa}/plan`, { extraMonthly: "100.00" }),
      call(space, "PUT", `/v1/debts/${visa}/plan`, { extraMonthly: "50.00" }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect([a.json().version, b.json().version].sort()).toEqual([1, 2]);
    expect(a.json().id).toBe(b.json().id);
    expect(await n("debt_payoff.plans WHERE household_id = $1", space.householdId)).toBe(1);
    expect(await planAudit(space.householdId, "create")).toBe(1);
    expect(await planAudit(space.householdId, "update")).toBe(1);
    const last = a.json().version === 2 ? a.json() : b.json();
    expect((await debts(space))[0]!.plan).toMatchObject({ version: 2, extraMonthly: last.extraMonthly });
  });
});

describe("BUD-19@PoC «Збережені плани погашення обов'язково пишуться в журнал аудиту»: the debt-payoff queue (ARC-04, ADR-0015)", () => {
  it("ARC-04@PoC FR 4: a debt-payoff audit job in state dead goes back to the queue with the daily recovery", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const original = audit.record.bind(audit);
    vi.spyOn(audit, "record").mockImplementation(async (householdId, entry) => {
      if (entry.entity.type === "debt-payoff.plan") throw new Error("injected");
      return original(householdId, entry);
    });
    expect((await call(space, "PUT", `/v1/debts/${visa}/plan`, {})).statusCode).toBe(200);
    expect(await planAudit(space.householdId, "create")).toBe(0);
    expect(telemetry.memory.logRecords().some((r) => r.body === "debt_payoff.hand_off_deferred")).toBe(true);
    vi.restoreAllMocks();
    await db.owner.query(`UPDATE debt_payoff.jobs SET state = 'dead', attempts = 8 WHERE household_id = $1`, [
      space.householdId,
    ]);
    // The worker does not take a dead job.
    await runWorker(space.householdId);
    expect(await planAudit(space.householdId, "create")).toBe(0);
    const tasks = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: clock.now,
    });
    const names = tasks.map((t) => t.name);
    expect(names.indexOf("debt-payoff.hand-off-recovery")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("debt-payoff.hand-off-recovery")).toBeLessThan(
      names.indexOf("queue.retention-cleanup"),
    );
    await tasks.find((t) => t.name === "debt-payoff.hand-off-recovery")!.run();
    expect(telemetry.memory.logRecords().some((r) => r.body === "debt_payoff.hand_off_requeued")).toBe(true);
    await runWorker(space.householdId);
    expect(await n("debt_payoff.jobs WHERE household_id = $1 AND state = 'done'", space.householdId)).toBe(1);
    expect(await planAudit(space.householdId, "create")).toBe(1);
    // Again: the entry is keyed, nothing is written twice.
    await tasks.find((t) => t.name === "debt-payoff.hand-off-recovery")!.run();
    await runWorker(space.householdId);
    expect(await planAudit(space.householdId, "create")).toBe(1);
  });

  it("NFR-12@PoC FR 3: the space's erasure takes its plans and queue rows", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    await call(space, "PUT", `/v1/debts/${visa}/plan`, {});
    const erased = await createDebtPayoffErasure(db.databases.for("debt-payoff")).eraseHousehold(
      space.householdId,
    );
    expect(erased).toEqual({ plans: 1, jobs: 1 });
    expect(await n("debt_payoff.jobs WHERE household_id = $1", space.householdId)).toBe(0);
  });
});

describe("BUD-19@PoC security review: two saves at once", () => {
  it("BUD-19@PoC FR 5: two first saves of one debt's plan that really overlap — one create, one update, versions 1 and 2", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    // Hold every write to the plans table, so both requests reach the database before either commits.
    const blocker = new pg.Client({ connectionString: db.url });
    await blocker.connect();
    const blockerPid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
    try {
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE debt_payoff.plans IN SHARE MODE");
      const both = Promise.all([
        call(space, "PUT", `/v1/debts/${visa}/plan`, { extraMonthly: "100.00" }),
        call(space, "PUT", `/v1/debts/${visa}/plan`, { extraMonthly: "50.00" }),
      ]);
      for (let i = 0; i < 200; i++) {
        const { rows } = await db.owner.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type IN ('Lock', 'LWLock') AND pid <> $1`,
          [blockerPid],
        );
        if (rows[0]!.n >= 2) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await blocker.query("COMMIT");
      const [a, b] = await both;
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect([a.json().version, b.json().version].sort()).toEqual([1, 2]);
      expect(a.json().id).toBe(b.json().id);
    } finally {
      await blocker.end();
    }
    expect(await planAudit(space.householdId, "create")).toBe(1);
    expect(await planAudit(space.householdId, "update")).toBe(1);
  });
});

/**
 * Security review of PR #321 (BUD-19 a): the space's boundary on every debt route, a scoped member on every route,
 * input bounds, erasure of one space only.
 */
const stripSupport = (body: string) => body.replace(/"supportId":"[0-9a-f]+"/, '"supportId":"-"');

/**
 * The parsed body without the random `supportId` (hex, which may hold any digits by chance: #557), as text, for a
 * «does not contain» leak check. A real leak (an amount, a name, an id in any other field) is still in it.
 */
const leakText = (body: string): string => {
  const parsed = JSON.parse(body) as Record<string, unknown>;
  delete parsed.supportId;
  return JSON.stringify(parsed);
};

describe("BUD-19@PoC security review: the space's boundary and the scope", () => {
  it("BUD-19@PoC «Права доступу»: the leak check ignores a random supportId (#557) and still fails on a real leak", () => {
    const chance = '{"code":"NOT_FOUND","supportId":"b0aa96e35cf687db5000e7f6ea3e05b9"}';
    expect(leakText(chance)).not.toContain("5000");
    const leak =
      '{"code":"NOT_FOUND","detail":"Visa 5000.00","supportId":"b0aa96e35cf687db5000e7f6ea3e05b9"}';
    expect(leakText(leak)).toContain("5000");
  });

  it("BUD-19@PoC AC7: another space's DELETE of a debt that has a plan — 404, the plan and its audit untouched", async () => {
    const owner = await newSpace();
    const stranger = await newSpace();
    const visa = await loan(owner, "Visa", "5000.00", "24", "250.00");
    expect((await call(owner, "PUT", `/v1/debts/${visa}/plan`, { extraMonthly: "100.00" })).statusCode).toBe(
      200,
    );
    const unknown = await call(stranger, "DELETE", `/v1/debts/${randomUUID()}/plan`);
    const res = await call(stranger, "DELETE", `/v1/debts/${visa}/plan`);
    expect(res.statusCode).toBe(404);
    expect(stripSupport(res.body)).toBe(stripSupport(unknown.body));
    const put = await call(stranger, "PUT", `/v1/debts/${visa}/plan`, { extraMonthly: "1.00" });
    expect(put.statusCode).toBe(404);
    expect(await n("debt_payoff.plans WHERE household_id = $1", owner.householdId)).toBe(1);
    expect(await n("debt_payoff.plans WHERE household_id = $1", stranger.householdId)).toBe(0);
    expect(await planAudit(owner.householdId, "delete")).toBe(0);
    expect((await debts(owner))[0]!.plan).toMatchObject({ version: 1, extraMonthly: eur("100") });
  });

  it("BUD-19@PoC AC7: «Стратегія» naming another space's debt answers as for an unknown id and computes nothing of it", async () => {
    const owner = await newSpace();
    const stranger = await newSpace();
    const visa = await loan(owner, "Visa", "5000.00", "24", "250.00");
    await loan(stranger, "Own", "1000.00", "10", "100.00");
    const body = (id: string) => ({
      total: eur("500.00"),
      debts: [{ accountId: id, minimumPayment: "10.00" }],
    });
    const foreign = await call(stranger, "POST", "/v1/debts/strategy", body(visa));
    const unknown = await call(stranger, "POST", "/v1/debts/strategy", body(randomUUID()));
    expect(foreign.statusCode).toBe(400);
    expect(stripSupport(foreign.body)).toBe(stripSupport(unknown.body));
    const ok = await call(stranger, "POST", "/v1/debts/strategy", { total: eur("500.00") });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.body).not.toContain(visa);
  });

  it("BUD-19@PoC «Права доступу»: a scoped member gets 404 on scenario and strategy, 403 on save and delete, whatever the role", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    expect((await call(space, "PUT", `/v1/debts/${visa}/plan`, {})).statusCode).toBe(200);
    for (const role of ["editor", "viewer", "advisor"]) {
      const as = { role, scoped: true };
      const scenario = await call(space, "POST", `/v1/debts/${visa}/scenario`, {}, as);
      expect(scenario.statusCode, role).toBe(404);
      expect(leakText(scenario.body)).not.toContain("5000");
      const strategy = await call(space, "POST", "/v1/debts/strategy", { total: eur("500.00") }, as);
      expect(strategy.statusCode, role).toBe(404);
      expect(strategy.body).not.toContain(visa);
      expect((await call(space, "GET", "/v1/debts", undefined, as)).statusCode, role).toBe(404);
      expect(
        (await call(space, "PUT", `/v1/debts/${visa}/plan`, { extraMonthly: "1.00" }, as)).statusCode,
        role,
      ).toBe(403);
      expect((await call(space, "DELETE", `/v1/debts/${visa}/plan`, undefined, as)).statusCode, role).toBe(
        403,
      );
    }
    // An unscoped viewer reads but never writes.
    expect((await call(space, "POST", `/v1/debts/${visa}/scenario`, {}, { role: "viewer" })).statusCode).toBe(
      200,
    );
    expect(
      (await call(space, "DELETE", `/v1/debts/${visa}/plan`, undefined, { role: "viewer" })).statusCode,
    ).toBe(403);
    expect(await n("debt_payoff.plans WHERE household_id = $1", space.householdId)).toBe(1);
    expect(await planAudit(space.householdId, "update")).toBe(0);
    expect(await planAudit(space.householdId, "delete")).toBe(0);
  });
});

describe("BUD-19@PoC security review: input bounds", () => {
  it("BUD-19@PoC EC6: the largest amounts and rate stay a 4xx or a result, never a 500; nothing is written", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const big = "99999999999999999999";
    const bodies = [
      { balance: big, annualRate: "100", monthlyPayment: big },
      { balance: big, annualRate: "100", monthlyPayment: "1.00", extraMonthly: big },
      { balance: big, annualRate: "0", monthlyPayment: "0.01" },
      { balance: `${big}.99`, annualRate: "100", monthlyPayment: `${big}.99` },
    ];
    for (const body of bodies) {
      for (const [method, url] of [
        ["POST", `/v1/debts/${visa}/scenario`],
        ["PUT", `/v1/debts/${visa}/plan`],
      ] as const) {
        const started = Date.now();
        const res = await call(space, method, url, body);
        expect(res.statusCode, `${method} ${JSON.stringify(body)}: ${res.body}`).toBeLessThan(500);
        expect(Date.now() - started).toBeLessThan(2000);
      }
    }
    const strategy = await call(space, "POST", "/v1/debts/strategy", {
      total: eur(big),
      debts: [{ accountId: visa, minimumPayment: big, annualRate: "100" }],
    });
    expect(strategy.statusCode, strategy.body).toBeLessThan(500);
  });

  it("BUD-19@PoC EC5: more than 24 one-offs, a past month or a malformed amount is a 400; a 49-character decimal is refused by the schema", async () => {
    const space = await newSpace();
    const visa = await loan(space, "Visa", "5000.00", "24", "250.00");
    const many = Array.from({ length: 25 }, (_, i) => ({
      month: `2027-${String((i % 12) + 1).padStart(2, "0")}`,
      amount: "1.00",
    }));
    for (const body of [
      { oneOffs: many },
      { oneOffs: [{ month: "2026-11", amount: "1.00" }] },
      { oneOffs: [{ month: "2027-01", amount: "1e3" }] },
      { balance: "1".repeat(49) },
      { annualRate: "100.01" },
      { monthlyPayment: "-1" },
    ]) {
      const res = await call(space, "POST", `/v1/debts/${visa}/scenario`, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    // 1 200 months × 24 one-offs at most: quick.
    const started = Date.now();
    const slow = await call(space, "POST", `/v1/debts/${visa}/scenario`, {
      annualRate: "0",
      monthlyPayment: "0.01",
      oneOffs: many.slice(0, 24).map((_o, i) => ({ month: `${2027 + i}-01`, amount: "0.01" })),
    });
    expect(slow.statusCode).toBe(200);
    expect(slow.json().scenario.status).toBe("over-limit");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("BUD-19@PoC security review: erasure", () => {
  it("NFR-12@PoC FR 3: erasing one space takes its plans and jobs only; another space's stay", async () => {
    const erased = await newSpace();
    const kept = await newSpace();
    for (const s of [erased, kept]) {
      const visa = await loan(s, "Visa", "5000.00", "24", "250.00");
      expect((await call(s, "PUT", `/v1/debts/${visa}/plan`, {})).statusCode).toBe(200);
    }
    await createDebtPayoffErasure(db.databases.for("debt-payoff")).eraseHousehold(erased.householdId);
    expect(await n("debt_payoff.plans WHERE household_id = $1", erased.householdId)).toBe(0);
    expect(await n("debt_payoff.plans WHERE household_id = $1", kept.householdId)).toBe(1);
    expect(await n("debt_payoff.jobs WHERE household_id = $1", kept.householdId)).toBe(1);
  });
});

describe("BUD-19@PoC EC4: the inputs of the sums in the reporting currency", () => {
  it("BUD-19@PoC EC4: a credit card's payment in «Платежі на місяць» is its «Зменшувати на … / міс.» amount; a GBP loan's is converted", async () => {
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, 'GBP', '54.00', 'NBU', now()), ($1, 'EUR', '45.00', 'NBU', now()) ON CONFLICT DO NOTHING`,
      [TODAY],
    );
    const space = await newSpace();
    const visa = await card(space, "Visa", "800.00", "24");
    expect(
      (await call(space, "PUT", `/v1/debts/${visa}/plan`, { monthlyPayment: "200.00" })).statusCode,
    ).toBe(200);
    await account(space, {
      kind: "loan",
      name: "UK Loan",
      balance: { amount: "1000.00", currency: "GBP" },
      balanceDate: "2026-11-01",
      annualRate: "12",
      monthlyPayment: "100.00",
    });
    const { inReporting } = (await call(space, "GET", "/v1/debts")).json();
    // 800 € + 1000 GBP × 1.2; payments 200 € + 100 GBP × 1.2.
    expect(inReporting).toEqual({
      currency: "EUR",
      debt: eur("2000"),
      monthlyPayments: eur("320"),
      approximate: false,
      unavailableCount: 0,
    });
  });

  it("BUD-19@PoC EC4: a paid-off debt adds nothing to «Загальний борг»; its payment without a rate is left out with a count and «приблизно»", async () => {
    const space = await newSpace();
    await account(space, {
      kind: "loan",
      name: "Swiss Loan",
      balance: { amount: "0.00", currency: "CHF" },
      balanceDate: "2026-11-01",
      annualRate: "5",
      monthlyPayment: "10.00",
    });
    const { inReporting } = (await call(space, "GET", "/v1/debts")).json();
    expect(inReporting).toEqual({
      currency: "EUR",
      debt: eur("0"),
      monthlyPayments: null,
      approximate: true,
      unavailableCount: 1,
    });
  });
});

describe("BUD-19@PoC EC4: rounding of the sums in the reporting currency", () => {
  it("BUD-19@PoC EC4: an uneven rate — the sum is converted unrounded and kept as a decimal string, never rounded per item", async () => {
    // A date of its own, later than TODAY's rates: the latest rate is read (GBP 54.37 / EUR 45.12 UAH).
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, 'GBP', '54.37', 'NBU', now()), ($1, 'EUR', '45.12', 'NBU', now()) ON CONFLICT (rate_date, currency) DO UPDATE SET rate = EXCLUDED.rate`,
      [TODAY],
    );
    const space = await newSpace();
    for (const name of ["UK Loan A", "UK Loan B"])
      await account(space, {
        kind: "loan",
        name,
        balance: { amount: "100.01", currency: "GBP" },
        balanceDate: "2026-11-01",
        annualRate: "12",
        monthlyPayment: "10.00",
      });
    const { inReporting } = (await call(space, "GET", "/v1/debts")).json();
    // 2 × 100.01 GBP × 54.37 / 45.12; each item alone is 120.5129... EUR, so a per-item rounding to the cent would give 241.02.
    const exact = new Decimal("200.02").times("54.37").div("45.12");
    expect(inReporting.debt.currency).toBe("EUR");
    expect(new Decimal(inReporting.debt.amount).minus(exact).abs().lt("0.0000001")).toBe(true);
    expect(inReporting.debt.amount).not.toBe("241.02");
  });
});
