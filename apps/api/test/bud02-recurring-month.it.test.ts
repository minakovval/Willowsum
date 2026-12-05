import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  createCreditAccounts,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createMerchantDirectory, createMerchantsServices } from "../src/modules/merchants/index.ts";
import {
  createRecurringCategoryUsage,
  createRecurringLoans,
  createRecurringServices,
} from "../src/modules/recurring/index.ts";
import {
  createAccountInflows,
  createTransactionHistory,
  createTransactionLookup,
  createTransactionsServices,
  createTransactionTexts,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-02@PoC FR 9 (#1046 item 1; wave 4 row 12): `GET /v1/recurring/months/{month}` — the card «Регулярні платежі» of
 * «Бюджет» lists «усі платежі періоду зі статусом»: every charge of one calendar month with its status, through the real
 * API on a real PostgreSQL. A month that starts before the 430 days of history is not known — `items: null`, never an
 * empty list (#682 item 2). Another space, a viewer, a scoped member and the flag off. Every name and amount is
 * synthetic; the clock is fixed (18 November 2026, Kyiv; the history starts on 15 September 2025).
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-18";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const clock = { now: () => NOW };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const flagsOff = new Set<string>();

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
  method: "GET" | "POST" | "PUT",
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

async function account(space: Space, body: Record<string, unknown>): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", body);
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

const current = (space: Space) =>
  account(space, {
    kind: "current",
    name: "Синтетичний поточний",
    balance: eur("5000.00"),
    balanceDate: "2026-01-01",
  });

const loan = (space: Space, name = "Синтетичний кредит") =>
  account(space, {
    kind: "loan",
    name,
    balance: eur("9000.00"),
    balanceDate: "2026-01-01",
    annualRate: "12",
    monthlyPayment: "250.00",
  });

/** A regular payment added by hand («Додати вручну») on `createdOn`. */
async function payment(
  space: Space,
  body: Record<string, unknown>,
  createdOn = "2026-11-01",
): Promise<string> {
  const res = await call(space, "POST", "/v1/recurring/payments", {
    type: "expense",
    frequency: "month",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  await db.owner.query(`UPDATE recurring.payments SET created_on = $3 WHERE household_id = $1 AND id = $2`, [
    space.householdId,
    id,
    createdOn,
  ]);
  return id;
}

async function transaction(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  counterparty = "Синтетичний продавець",
): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: eur(amount),
    date,
    counterparty,
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

interface CalendarItem {
  kind: string;
  paymentId: string | null;
  accountId: string | null;
  name: string;
  type: string;
  subscription: boolean;
  dueOn: string;
  expectedAmount: { amount: string; currency: string };
  status: string;
  overdueDays: number | null;
  transactionId: string | null;
  paidOn: string | null;
  counted: boolean;
  interest: { amount: string; currency: string } | null;
}

interface Month {
  month: string;
  from: string;
  to: string;
  items: CalendarItem[] | null;
}

async function month(space: Space, value: string, principal: { role?: string; scoped?: boolean } = {}) {
  const res = await call(space, "GET", `/v1/recurring/months/${value}`, undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Month;
}

const brief = (i: CalendarItem) => [i.dueOn, i.name, i.expectedAmount.amount, i.status];

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const liabilities = createLiabilities(db.databases.for("liabilities"), audit);
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const recurring = createRecurringServices({
    history: createTransactionHistory(db.databases.for("transactions")),
    transactionCategories: createTransactionCategories(db.databases.for("categorization")),
    fx,
    merchants: createMerchantDirectory(db.databases.for("merchants")),
    accounts: createAccountDirectory(db.databases.for("accounts")),
    categories: directory,
    loans: createRecurringLoans({
      credit: createCreditAccounts(db.databases.for("accounts")),
      liabilities,
      inflows: createAccountInflows(db.databases.for("transactions")),
      ledger,
    }),
    audit,
    clock,
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled: async (_h: string, flag: string) => !flagsOff.has(flag) },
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
          categories: directory,
          flags: fakeFlags(),
        }),
        merchants: createMerchantsServices({
          transactions: createTransactionTexts(db.databases.for("transactions")),
          audit,
        }),
        categories: createCategoriesServices({
          audit,
          clock,
          newId: randomUUID,
          usage: [createRecurringCategoryUsage(db.databases.for("recurring"))],
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
        }),
        recurring,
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
  flagsOff.clear();
});

/** A category of the space's tree by its name. */
async function category(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function household(space: Space) {
  const acc = await current(space);
  // A payment without a merchant is paid by a transaction of its category (FR 8).
  const housing = await category(space, "Продукти");
  const rent = await payment(space, {
    name: "Синтетична оренда",
    amount: eur("700.00"),
    anchorDate: "2026-11-05",
    categoryId: housing,
  });
  const paid = await transaction(space, acc, "-700.00", "2026-11-05", "Синтетичний орендодавець");
  const categorised = await call(space, "PUT", `/v1/transactions/${paid}/category`, { categoryId: housing });
  expect(categorised.statusCode, categorised.body).toBe(200);
  await payment(space, {
    name: "Синтетичне кіно",
    amount: eur("11.99"),
    anchorDate: "2026-10-30",
    subscription: true,
  });
  await payment(space, { name: "Синтетичний спортзал", amount: eur("40.00"), anchorDate: "2026-11-25" });
  await payment(space, {
    name: "Синтетична страховка",
    amount: eur("96.00"),
    frequency: "year",
    anchorDate: "2027-03-01",
  });
  await payment(space, {
    name: "Синтетична зарплата",
    type: "income",
    amount: eur("2000.00"),
    anchorDate: "2026-11-10",
  });
  return { acc, rent, paid };
}

describe("BUD-02@PoC FR 9: the month's regular payments with their status (GET /v1/recurring/months/{month})", () => {
  it("BUD-02@PoC FR 9: every charge of the current month by date, each with its status, amount and the transaction that paid it", async () => {
    const space = await newSpace();
    const { rent, paid } = await household(space);
    const m = await month(space, "2026-11");
    expect([m.month, m.from, m.to]).toEqual(["2026-11", "2026-11-01", "2026-11-30"]);
    expect(m.items!.map(brief)).toEqual([
      ["2026-11-05", "Синтетична оренда", "700", "paid"],
      ["2026-11-10", "Синтетична зарплата", "2000", "overdue"],
      ["2026-11-25", "Синтетичний спортзал", "40", "expected"],
      ["2026-11-30", "Синтетичне кіно", "11.99", "expected"],
    ]);
    expect(m.items![0]).toMatchObject({
      kind: "payment",
      paymentId: rent,
      transactionId: paid,
      paidOn: "2026-11-05",
      expectedAmount: { currency: "EUR" },
      counted: true,
    });
    expect(m.items![1]).toMatchObject({ type: "income", overdueDays: 8, transactionId: null, paidOn: null });
    // The same charges as the calendar of the month: one source for the list and the card.
    const cal = await call(space, "GET", "/v1/recurring/calendar?from=2026-11-01&days=30");
    expect(cal.json().items).toEqual(m.items);
  });

  it("BUD-02@PoC FR 9: a later month is «Очікується»; a payment «Можливо, скасований» is listed with `counted: false`; a «Кредит» account's monthly payment is in the list", async () => {
    const space = await newSpace();
    await household(space);
    await payment(
      space,
      { name: "Синтетичний басейн", amount: eur("35.00"), anchorDate: "2026-09-05" },
      "2026-09-01",
    );
    const december = await month(space, "2026-12");
    expect(december.items!.filter((i) => i.kind === "payment").map(brief)).toEqual([
      ["2026-12-05", "Синтетична оренда", "700", "expected"],
      ["2026-12-05", "Синтетичний басейн", "35", "expected"],
      ["2026-12-10", "Синтетична зарплата", "2000", "expected"],
      ["2026-12-25", "Синтетичний спортзал", "40", "expected"],
      ["2026-12-30", "Синтетичне кіно", "11.99", "expected"],
    ]);
    expect(december.items!.find((i) => i.name === "Синтетичний басейн")!.counted).toBe(false);
    const credit = await loan(space);
    const withLoan = await month(space, "2026-12");
    expect(withLoan.items!.filter((i) => i.kind === "loan").map((i) => [i.accountId, i.paymentId])).toEqual([
      [credit, null],
    ]);
    // A month with no charge at all is an empty list — known, not «не відомо».
    const empty = await newSpace();
    expect((await month(empty, "2026-11")).items).toEqual([]);
  });

  it("BUD-02@PoC FR 9: a month that starts before the 430 days of history is not known — `items: null`, not an empty list (#682)", async () => {
    const space = await newSpace();
    await payment(
      space,
      { name: "Синтетична стара оренда", amount: eur("500.00"), anchorDate: "2025-08-05" },
      "2025-08-01",
    );
    // The history starts on 15 September 2025: September 2025 starts before it, October 2025 within it.
    expect(await month(space, "2025-09")).toEqual({
      month: "2025-09",
      from: "2025-09-01",
      to: "2025-09-30",
      items: null,
    });
    expect((await month(space, "2024-01")).items).toBeNull();
    // A far-past month keeps its own year in `to` (Date.UTC reads 0-99 as 1900-1999); boundary years and leap Februaries.
    for (const [m, to] of [
      ["0000-02", "0000-02-29"],
      ["0050-02", "0050-02-28"],
      ["0099-02", "0099-02-28"],
      ["0100-02", "0100-02-28"],
      ["0004-02", "0004-02-29"],
      ["0099-12", "0099-12-31"],
      ["2024-02", "2024-02-29"],
    ] as const)
      expect(await month(space, m), m).toEqual({ month: m, from: `${m}-01`, to, items: null });
    const october = await month(space, "2025-10");
    expect(Array.isArray(october.items)).toBe(true);
    expect(october.items!.map((i) => [i.dueOn, i.name])).toEqual([["2025-10-05", "Синтетична стара оренда"]]);
  });

  it("BUD-02@PoC FR 9: a malformed month, or one that starts more than 366 days after today, is 400", async () => {
    const space = await newSpace();
    for (const [value, issue] of [
      ["2026-13", "invalid"],
      ["2026-1", "invalid"],
      ["202611", "invalid"],
      ["2027-12", "out_of_range"],
    ] as const) {
      const res = await call(space, "GET", `/v1/recurring/months/${value}`);
      expect(res.statusCode, value).toBe(400);
      expect(res.json().errors, value).toEqual([{ in: "path", path: "month", issue }]);
    }
    // 18 November 2027 is the 366th day: its month starts before it.
    expect((await month(space, "2027-11")).items).toEqual([]);
  });
});

describe("BUD-02@PoC FR 9: the month's list is the space's own (BUD-07@PoC AC9)", () => {
  it("BUD-02@PoC FR 9: another space sees none of this space's charges or sums; a viewer reads the list; a scoped member and the flag off — not found", async () => {
    const owner = await newSpace();
    await household(owner);
    await loan(owner, "Синтетичний чужий кредит");
    const stranger = await newSpace();
    const res = await call(stranger, "GET", "/v1/recurring/months/2026-11");
    expect(res.statusCode).toBe(200);
    const text = leakText(res.body);
    for (const leaked of ["Синтетична оренда", "Синтетичний чужий кредит", "700", "11.99", "2000"])
      expect(text).not.toContain(leaked);
    expect(res.json().items).toEqual([]);
    // The older month of another space is «не відомо» for everyone alike: nothing about this space either.
    expect((await month(stranger, "2025-01")).items).toBeNull();

    // A viewer of the whole space has `household.data.read` — the same list as the owner's.
    const own = await month(owner, "2026-11");
    expect(await month(owner, "2026-11", { role: "viewer" })).toEqual(own);
    for (const role of ["viewer", "editor"]) {
      const scoped = await call(owner, "GET", "/v1/recurring/months/2026-11", undefined, {
        role,
        scoped: true,
      });
      expect([scoped.statusCode, scoped.json().code], role).toEqual([404, "NOT_FOUND"]);
      expect(leakText(scoped.body)).not.toContain("Синтетична оренда");
    }

    flagsOff.add("recurring.payments");
    const off = await call(owner, "GET", "/v1/recurring/months/2026-11");
    expect(off.statusCode).toBe(404);
    expect(leakText(off.body)).not.toContain("Синтетична оренда");
  });

  it("BUD-02@PoC FR 9: without a session nothing of the month is returned; a hostile month is 400 on the path, with no internals", async () => {
    const owner = await newSpace();
    await household(owner);
    const anonymous = await app.inject({
      method: "GET",
      url: "/v1/recurring/months/2026-11",
      headers: { origin: WEB },
    });
    expect(anonymous.statusCode).toBe(401);
    expect(leakText(anonymous.body)).not.toContain("Синтетична оренда");
    for (const value of [
      "2026-11'--",
      "2026-11%0A",
      "2026-11%00",
      "..%2F2026-11",
      "2026-11-01",
      "x".repeat(64),
    ]) {
      const res = await call(owner, "GET", `/v1/recurring/months/${value}`);
      expect(res.statusCode, value).toBe(400);
      expect(res.json().errors[0], value).toMatchObject({ in: "path", path: "month" });
      const text = leakText(res.body);
      for (const internal of ["Синтетична оренда", "select ", "recurring.", "at ", "node_modules", "stack"])
        expect(text.toLowerCase(), value).not.toContain(internal.toLowerCase());
    }
  });
});
