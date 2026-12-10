import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import {
  createAccountList,
  createAccountsServices,
  createCreditAccounts,
} from "../src/modules/accounts/index.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createBudgetAccounts, createBudgetServices } from "../src/modules/budget/index.ts";
import { createCashflowServices } from "../src/modules/cashflow/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createTransactionCategories } from "../src/modules/categorization/index.ts";
import { createDebtPayoffServices } from "../src/modules/debt-payoff/index.ts";
import { createFxRates, createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createGoalFlows, createGoalSpends } from "../src/modules/goals/index.ts";
import { createSpaceKeys, createSpaceTodays, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createBudgetTransactions,
  createCashflowMovements,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferProposalSides } from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ARC-03@PoC FR 7, П-27 (#1014, wave 4 plan row 8): budget, accounts, cashflow and debt-payoff take «сьогодні» from
 * `today(space)` (module household) — the space's own time zone, not Kyiv's. Each moment is near midnight at the end of
 * a month, where the space's date and the Kyiv date fall in different months, so each assertion fails with the old
 * Kyiv «today» (`kyivToday`):
 * - 2026-12-01 07:30 UTC: America/Los_Angeles — still 2026-11-30 23:30; Kyiv — already 2026-12-01 09:30;
 * - 2026-11-30 21:30 UTC: Pacific/Kiritimati — already 2026-12-01 11:30; Kyiv — still 2026-11-30 23:30.
 * Synthetic names and amounts only.
 */
const WEB = "http://localhost:5173";
const LA_MOMENT = Date.parse("2026-12-01T07:30:00Z");
const KIRITIMATI_MOMENT = Date.parse("2026-11-30T21:30:00Z");
let now = LA_MOMENT;
const clock = { now: () => now };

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

const newAccount = (space: Space, balanceDate: string) =>
  call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний поточний",
    balance: eur("1000.00"),
    balanceDate,
  });

async function wizardToday(space: Space): Promise<string> {
  const res = await call(space, "GET", "/v1/budget/wizard");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().today as string;
}

const cashflow = (space: Space, period: string) =>
  call(space, "GET", `/v1/cashflow?type=month&period=${period}`);

/** «Борги»: the first month of a loan's base schedule — the month after the current one. */
async function firstScheduleMonth(space: Space): Promise<string> {
  const created = await call(space, "POST", "/v1/accounts", {
    kind: "loan",
    name: "Синтетичний кредит",
    balance: eur("5000.00"),
    balanceDate: "2026-11-01",
    annualRate: "24",
    monthlyPayment: "250.00",
  });
  expect(created.statusCode, created.body).toBe(201);
  await runWorker(space.householdId);
  const res = await call(space, "GET", "/v1/debts");
  expect(res.statusCode, res.body).toBe(200);
  const [debt] = res.json().debts as { base: { schedule: { month: string }[] } }[];
  return debt!.base.schedule[0]!.month;
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const liabilities = createLiabilities(db.databases.for("liabilities"), audit);
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  // The one `today(space)` of the four modules, as src/main.ts wires it.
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
          liabilities,
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx,
          audit,
          clock,
          newId: randomUUID,
          spaceToday,
        }),
        budget: createBudgetServices({
          planEnabled: async () => true,
          categories: directory,
          accounts: createAccountList(db.databases.for("accounts")),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          fx,
          audit,
          clock,
          newId: randomUUID,
          spaceToday,
        }),
        cashflow: createCashflowServices({
          categories: directory,
          budgetAccounts: createBudgetAccounts(
            db.databases.for("budget"),
            createAccountList(db.databases.for("accounts")),
          ),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          transfers: createTransferProposalSides({
            candidates: createTransferCandidates(db.databases.for("transactions")),
            rates: (requests) => rates.rates(requests),
          }),
          fx,
          movements: createCashflowMovements(db.databases.for("transactions")),
          goals: {
            ...createGoalFlows(db.databases.for("goals")),
            ...createGoalSpends(db.databases.for("goals")),
          },
          credit: createCreditAccounts(db.databases.for("accounts")),
          liabilities,
          ledger,
          clock,
          spaceToday,
        }),
        debtPayoff: createDebtPayoffServices({
          accounts: createCreditAccounts(db.databases.for("accounts")),
          liabilities,
          ledger,
          fx,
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

describe("ARC-03@PoC FR 7: budget takes «сьогодні» from today(space)", () => {
  it("ARC-03@PoC FR 7: America/Los_Angeles, 2026-11-30 23:30 local (Kyiv already 2026-12-01) — the wizard's today is 2026-11-30", async () => {
    now = LA_MOMENT;
    expect(await wizardToday(await newSpace("America/Los_Angeles"))).toBe("2026-11-30");
  });

  it("ARC-03@PoC FR 7: Pacific/Kiritimati, already 2026-12-01 11:30 local (Kyiv still 2026-11-30) — the wizard's today is 2026-12-01", async () => {
    now = KIRITIMATI_MOMENT;
    expect(await wizardToday(await newSpace("Pacific/Kiritimati"))).toBe("2026-12-01");
  });

  it("ARC-03@PoC FR 7: two spaces at one moment keep their own «сьогодні» — Los Angeles 2026-11-30, Kiritimati 2026-12-01", async () => {
    now = Date.parse("2026-12-01T01:00:00Z");
    const la = await newSpace("America/Los_Angeles");
    const kiritimati = await newSpace("Pacific/Kiritimati");
    expect(await wizardToday(la)).toBe("2026-11-30");
    expect(await wizardToday(kiritimati)).toBe("2026-12-01");
  });
});

describe("ARC-03@PoC FR 7: accounts take «сьогодні» from today(space)", () => {
  it("ARC-03@PoC FR 7 (FIN-01@PoC FR 7): America/Los_Angeles, 2026-11-30 local — a balance on 2026-12-01 is saved (one-day margin), on 2026-12-02 is in the future", async () => {
    now = LA_MOMENT;
    const space = await newSpace("America/Los_Angeles");
    const future = await newAccount(space, "2026-12-02");
    expect(future.statusCode, future.body).toBe(400);
    expect(future.json().errors).toContainEqual(
      expect.objectContaining({ path: "balanceDate", issue: "date_in_future" }),
    );
    expect((await newAccount(space, "2026-12-01")).statusCode).toBe(201);
  });

  it("ARC-03@PoC FR 7 (FIN-01@PoC FR 7): Pacific/Kiritimati, already 2026-12-01 local — a balance on 2026-12-02 is saved, on 2026-12-03 is in the future", async () => {
    now = KIRITIMATI_MOMENT;
    const space = await newSpace("Pacific/Kiritimati");
    const margin = await newAccount(space, "2026-12-02");
    expect(margin.statusCode, margin.body).toBe(201);
    expect((await newAccount(space, "2026-12-03")).statusCode).toBe(400);
  });
});

describe("ARC-03@PoC FR 7: cashflow takes «сьогодні» from today(space)", () => {
  it("ARC-03@PoC FR 7 (BUD-08@PoC FR 1): America/Los_Angeles, 2026-11-30 local — November is the current month, December not started yet", async () => {
    now = LA_MOMENT;
    const space = await newSpace("America/Los_Angeles");
    const december = await cashflow(space, "2026-12");
    expect(december.statusCode, december.body).toBe(400);
    expect(december.json().errors).toEqual([{ in: "query", path: "period", issue: "invalid" }]);
    expect((await cashflow(space, "2026-11")).statusCode).toBe(200);
  });

  it("ARC-03@PoC FR 7 (BUD-08@PoC FR 1): Pacific/Kiritimati, already 2026-12-01 local — December is the current month", async () => {
    now = KIRITIMATI_MOMENT;
    const space = await newSpace("Pacific/Kiritimati");
    const december = await cashflow(space, "2026-12");
    expect(december.statusCode, december.body).toBe(200);
    expect((await cashflow(space, "2027-01")).statusCode).toBe(400);
  });
});

describe("ARC-03@PoC FR 7: debt-payoff takes «сьогодні» from today(space)", () => {
  it("ARC-03@PoC FR 7 (BUD-19@PoC FR 1): America/Los_Angeles, 2026-11-30 local — a loan's schedule starts in 2026-12", async () => {
    now = LA_MOMENT;
    expect(await firstScheduleMonth(await newSpace("America/Los_Angeles"))).toBe("2026-12");
  });

  it("ARC-03@PoC FR 7 (BUD-19@PoC FR 1): Pacific/Kiritimati, already 2026-12-01 local — a loan's schedule starts in 2027-01", async () => {
    now = KIRITIMATI_MOMENT;
    expect(await firstScheduleMonth(await newSpace("Pacific/Kiritimati"))).toBe("2027-01");
  });
});

describe("ARC-03@PoC FR 7 (#1101): the rates' reporting takes «сьогодні» from the caller's space, not from Kyiv", () => {
  const seedRates = async () => {
    for (const d of ["2026-11-30", "2026-12-01"])
      for (const [currency, rate] of [
        ["USD", "40"],
        ["EUR", "46"],
      ] as const)
        await db.owner.query(
          `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())
           ON CONFLICT DO NOTHING`,
          [d, currency, rate],
        );
  };
  const rateDateOfMoneyTogether = async (space: Space): Promise<string | undefined> => {
    await seedRates();
    const created = await call(space, "POST", "/v1/accounts", {
      kind: "current",
      name: "Синтетичний доларовий",
      balance: { amount: "100.00", currency: "USD" },
      balanceDate: "2026-11-01",
    });
    expect(created.statusCode, created.body).toBe(201);
    const res = await call(space, "GET", "/v1/accounts/summary");
    expect(res.statusCode, res.body).toBe(200);
    return res.json().moneyTogether.rate?.date as string | undefined;
  };

  it("ARC-03@PoC FR 7 (#1101): America/Los_Angeles, 2026-11-30 local (Kyiv already 2026-12-01) — «Гроші разом» is at the rate of 2026-11-30", async () => {
    now = LA_MOMENT;
    expect(await rateDateOfMoneyTogether(await newSpace("America/Los_Angeles"))).toBe("2026-11-30");
  });

  it("ARC-03@PoC FR 7 (#1101): Pacific/Kiritimati, already 2026-12-01 local (Kyiv still 2026-11-30) — «Гроші разом» is at the rate of 2026-12-01", async () => {
    now = KIRITIMATI_MOMENT;
    expect(await rateDateOfMoneyTogether(await newSpace("Pacific/Kiritimati"))).toBe("2026-12-01");
  });
});
