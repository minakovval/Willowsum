import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { createAccountsServices, createCreditAccounts } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createDebtPayoffServices } from "../src/modules/debt-payoff/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-19@PoC FR 9, EC3 and FIN-01@PoC FR 3 (owner decision 2026-11-29): the field «Ставка змінна» of a loan through the
 * real API on a real PostgreSQL — set when the account is created, read, changed in «Реквізити»; the payoff calculation
 * carries the note «Ставка змінна; розрахунок за поточною» only while it is on. Every name and amount is synthetic.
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
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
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

const NOTE = "variable-rate";
const calc = (id: string, d: DebtJson[]) => d.find((x) => x.accountId === id)!;

describe("BUD-19@PoC FR 9, EC3: «Ставка змінна» of a loan", () => {
  it("FIN-01@PoC FR 3: a loan is created with «Ставка змінна» on and the account shows it; off by default", async () => {
    const space = await newSpace();
    const on = await account(space, {
      kind: "loan",
      name: "Visa Loan",
      balance: eur("5000.00"),
      balanceDate: "2026-11-01",
      annualRate: "24",
      monthlyPayment: "250.00",
      rateVariable: true,
    });
    const off = await loan(space, "Plain Loan", "3000.00", "12", "150.00");
    expect((await call(space, "GET", `/v1/accounts/${on}`)).json().loan).toMatchObject({
      rateVariable: true,
      annualRate: "24",
    });
    expect((await call(space, "GET", `/v1/accounts/${off}`)).json().loan).toMatchObject({
      rateVariable: false,
    });
    const list = (await call(space, "GET", "/v1/accounts")).json();
    const items = (list.items ?? list.accounts ?? []) as {
      id: string;
      loan: { rateVariable: boolean } | null;
    }[];
    expect(items.find((i) => i.id === on)?.loan?.rateVariable).toBe(true);
  });

  it("FIN-01@PoC FR 3: «Ставка змінна» on a credit card is refused (400), the account is not created", async () => {
    const space = await newSpace();
    const res = await call(space, "POST", "/v1/accounts", {
      kind: "credit-card",
      name: "Card",
      balance: eur("100.00"),
      balanceDate: "2026-11-01",
      rateVariable: true,
    });
    expect(res.statusCode, res.body).toBe(400);
  });

  it("BUD-19@PoC FR 9: with the field on, the payoff calculation uses the current rate and carries the note", async () => {
    const space = await newSpace();
    const visa = await account(space, {
      kind: "loan",
      name: "Visa Loan",
      balance: eur("5000.00"),
      balanceDate: "2026-11-01",
      annualRate: "24",
      monthlyPayment: "250.00",
      rateVariable: true,
    });
    const d = calc(visa, await debts(space));
    expect(d).toMatchObject({
      note: NOTE,
      annualRate: "24",
      base: { status: "paid", months: 26, totalInterest: eur("1449.37") },
    });
    const scenario = await call(space, "POST", `/v1/debts/${visa}/scenario`, { extraMonthly: "100.00" });
    expect(scenario.statusCode, scenario.body).toBe(200);
    expect(scenario.json().note).toBe(NOTE);
  });

  it("BUD-19@PoC EC3: with the field off there is no note; a card never has one", async () => {
    const space = await newSpace();
    const plain = await loan(space, "Plain Loan", "5000.00", "24", "250.00");
    const cc = await card(space, "Card", "400.00");
    const all = await debts(space);
    expect(calc(plain, all).note).toBeNull();
    expect(calc(cc, all).note).toBeNull();
  });

  it("BUD-19@PoC EC3: «Реквізити» switch the field; the rate in «Ставка, % річних*» stays and the note follows the field", async () => {
    const space = await newSpace();
    const id = await loan(space, "Plain Loan", "5000.00", "24", "250.00");
    const res = await call(space, "PATCH", `/v1/accounts/${id}/details`, { rateVariable: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().loan).toMatchObject({ rateVariable: true, annualRate: "24" });
    expect(calc(id, await debts(space)).note).toBe(NOTE);
    await runWorker(space.householdId);
    expect(
      await n(
        "audit.entries WHERE household_id = $1 AND changes::text LIKE '%rateVariable%'",
        space.householdId,
      ),
    ).toBeGreaterThan(0);
    const off = await call(space, "PATCH", `/v1/accounts/${id}/details`, { rateVariable: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(calc(id, await debts(space)).note).toBeNull();
  });

  it("BUD-19@PoC FR 9: another space does not see or change the field", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const id = await loan(a, "Plain Loan", "5000.00", "24", "250.00");
    expect((await call(b, "PATCH", `/v1/accounts/${id}/details`, { rateVariable: true })).statusCode).toBe(
      404,
    );
  });
});

describe("BUD-19@PoC FR 9: security properties of «Ставка змінна» (security review)", () => {
  it("BUD-19@PoC FR 9: a viewer, an advisor and every scoped member cannot switch the field; another space gets 404 and the field stays off", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const id = await loan(space, "Plain Loan", "5000.00", "24", "250.00");
    const principals = [
      { role: "viewer", scoped: false },
      { role: "advisor", scoped: false },
      { role: "owner", scoped: true },
      { role: "editor", scoped: true },
    ];
    for (const principal of principals) {
      const res = await call(space, "PATCH", `/v1/accounts/${id}/details`, { rateVariable: true }, principal);
      expect([principal, res.statusCode >= 403 && res.statusCode <= 404]).toEqual([principal, true]);
      expect(res.body).not.toMatch(/rateVariable|5000/);
    }
    const other = await call(stranger, "PATCH", `/v1/accounts/${id}/details`, { rateVariable: true });
    expect(other.statusCode).toBe(404);
    expect(other.body).not.toMatch(/rateVariable|5000/);
    expect((await call(space, "GET", `/v1/accounts/${id}`)).json().loan.rateVariable).toBe(false);
    expect(calc(id, await debts(space)).note).toBeNull();
  });

  it("BUD-19@PoC FR 9: the field is a boolean only; a string, a number or null is refused and nothing changes", async () => {
    const space = await newSpace();
    const id = await loan(space, "Plain Loan", "5000.00", "24", "250.00");
    for (const value of ["true", 1, null]) {
      const res = await call(space, "PATCH", `/v1/accounts/${id}/details`, { rateVariable: value });
      expect([value, res.statusCode]).toEqual([value, 400]);
    }
    const created = await call(space, "POST", "/v1/accounts", {
      kind: "loan",
      name: "Str Loan",
      balance: eur("100.00"),
      balanceDate: "2026-11-01",
      annualRate: "5",
      monthlyPayment: "10.00",
      rateVariable: "true",
    });
    expect(created.statusCode).toBe(400);
    expect((await call(space, "GET", `/v1/accounts/${id}`)).json().loan.rateVariable).toBe(false);
  });

  it("BUD-19@PoC EC3: a card cannot get the field through «Реквізити», even false", async () => {
    const space = await newSpace();
    const cc = await card(space, "Card", "400.00");
    for (const value of [true, false]) {
      const res = await call(space, "PATCH", `/v1/accounts/${cc}/details`, { rateVariable: value });
      expect([value, res.statusCode]).toEqual([value, 400]);
    }
    expect(calc(cc, await debts(space)).note).toBeNull();
  });

  it("BUD-19@PoC FR 9: the field changes only the note, never an amount of the payoff (on vs off, same terms)", async () => {
    const space = await newSpace();
    const id = await loan(space, "Plain Loan", "5000.00", "24", "250.00");
    const strip = (d: DebtJson) => ({ ...d, note: undefined });
    const before = strip(calc(id, await debts(space)));
    const sBefore = (
      await call(space, "POST", `/v1/debts/${id}/scenario`, { extraMonthly: "100.00" })
    ).json();
    expect(
      (await call(space, "PATCH", `/v1/accounts/${id}/details`, { rateVariable: true })).statusCode,
    ).toBe(200);
    const after = calc(id, await debts(space));
    expect(after.note).toBe(NOTE);
    expect(strip(after)).toEqual(before);
    const sAfter = (await call(space, "POST", `/v1/debts/${id}/scenario`, { extraMonthly: "100.00" })).json();
    expect({ ...sAfter, note: undefined }).toEqual({ ...sBefore, note: undefined });
  });

  it("BUD-19@PoC EC3: a loan with the field on that becomes a card and then a loan again has the field off", async () => {
    const space = await newSpace();
    const id = await account(space, {
      kind: "loan",
      name: "Visa Loan",
      balance: eur("5000.00"),
      balanceDate: "2026-11-01",
      annualRate: "24",
      monthlyPayment: "250.00",
      rateVariable: true,
    });
    expect((await call(space, "PATCH", `/v1/accounts/${id}`, { kind: "credit-card" })).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(calc(id, await debts(space)).note).toBeNull();
    const { rows } = await db.owner.query<{ rate_variable: boolean }>(
      "SELECT rate_variable FROM liabilities.liabilities WHERE household_id = $1 AND account_id = $2",
      [space.householdId, id],
    );
    expect(rows[0]!.rate_variable).toBe(false);
    expect((await call(space, "PATCH", `/v1/accounts/${id}`, { kind: "loan" })).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect((await call(space, "GET", `/v1/accounts/${id}`)).json().loan.rateVariable).toBe(false);
  });
});
