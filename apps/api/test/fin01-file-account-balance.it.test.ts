import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createAccountsServices } from "../src/modules/accounts/index.ts";

/**
 * FIN-01@main-flows FR 2, AC1 through the real API on PostgreSQL: the balance of an account created from a file. The
 * user gives the balance today; «Початковий залишок» is one event dated the account's earliest transaction, for
 * «залишок на сьогодні − сума транзакцій рахунку». Synthetic data only.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-12-12";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let ledger: Ledger;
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
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
  method: "GET" | "POST" = body === undefined ? "GET" : "POST",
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

interface Created {
  readonly id: string;
  readonly subaccountId: string;
  readonly ledgerAccountId: string;
}

/** The account the way the file flow creates it: `fromFile`, a zero balance in the file's currency. */
async function fileAccount(
  space: Space,
  over: { kind?: string; name?: string; currency?: string; fromFile?: boolean } = {},
): Promise<Created> {
  const res = await call(space, "/v1/accounts", {
    kind: over.kind ?? "current",
    name: over.name ?? "Моно чорна",
    balance: { amount: "0", currency: over.currency ?? "UAH" },
    balanceDate: "2023-01-03",
    ...(over.kind === "credit-card" ? { annualRate: "30.00" } : {}),
    ...(over.fromFile === false ? {} : { fromFile: true }),
  });
  expect(res.statusCode).toBe(201);
  const id = res.json().id as string;
  const { rows } = await db.owner.query(
    `SELECT id, ledger_account_id FROM accounts.subaccounts WHERE household_id = $1 AND account_id = $2`,
    [space.householdId, id],
  );
  const row = rows[0] as { id: string; ledger_account_id: string };
  return { id, subaccountId: row.id, ledgerAccountId: row.ledger_account_id };
}

async function transaction(
  space: Space,
  acc: Created,
  key: string,
  date: string,
  amount: string,
  currency = "UAH",
) {
  await ledger.post(space.householdId, {
    source: { module: "accounts", id: acc.subaccountId },
    idempotencyKey: `test.tx:${acc.subaccountId}:${key}`,
    operationDate: date,
    event: { type: "transaction", account: acc.ledgerAccountId, amount: Money.of(amount, currency) },
  });
}

async function liveOpenings(householdId: string) {
  const { rows } = await db.owner.query(
    `SELECT e.id, e.operation_date::text AS operation_date, p.amount::text AS amount
       FROM ledger.entries e JOIN ledger.postings p ON p.household_id = e.household_id AND p.entry_id = e.id
      WHERE e.household_id = $1 AND e.event_type = 'opening-balance' AND e.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id AND r.reverses_entry_id = e.id)`,
    [householdId],
  );
  return rows as { id: string; operation_date: string; amount: string }[];
}

const setBalance = (space: Space, id: string, amount: string, currency = "UAH", principal = {}) =>
  call(space, `/v1/accounts/${id}/opening-balance`, { balance: { amount, currency } }, principal);

/** 17 synthetic transactions from 2023-01-03 that sum to −35 519,85 ₴ (the 1 412 of AC1, scaled down). */
async function fillAc1(space: Space, acc: Created) {
  const amounts = [
    "-1000.00",
    "-2500.50",
    "-4000.00",
    "-300.35",
    "-5000.00",
    "-1200.00",
    "-700.00",
    "-4819.00",
  ];
  for (const [i, a] of amounts.entries())
    await transaction(space, acc, String(i), `2023-01-${String(3 + i).padStart(2, "0")}`, a);
  await transaction(space, acc, "inc", "2023-02-01", "10000.00");
  await transaction(space, acc, "x1", "2023-03-01", "-9000.00");
  await transaction(space, acc, "x2", "2023-04-01", "-6000.00");
  await transaction(space, acc, "x3", "2023-05-01", "-2000.00");
  await transaction(space, acc, "x4", "2023-06-01", "-1000.00");
  await transaction(space, acc, "x5", "2023-07-01", "-4000.00");
  await transaction(space, acc, "x6", "2023-08-01", "-1500.00");
  await transaction(space, acc, "x7", "2023-09-01", "13000.00");
  await transaction(space, acc, "x8", "2023-10-01", "-15500.00");
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  const services = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
    audit,
    clock: { now: () => NOW },
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: services,
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-01@main-flows FR 2, AC1: the balance of an account created from a file", () => {
  it("FIN-01@main-flows AC1: transactions of −35 519,85 ₴ from 3 Jan 2023 and a balance today of 12 480,15 ₴ give «Початковий залишок» 48 000,00 ₴ on 2023-01-03; the balance is 12 480,15 ₴", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    await fillAc1(space, acc);
    const before = (await call(space, `/v1/accounts/${acc.id}`)).json();
    expect(before.source).toBe("import");
    expect(before.currencies[0]).toMatchObject({
      currency: "UAH",
      balance: { amount: "-35519.85", currency: "UAH" },
      balanceSet: false,
    });
    const res = await setBalance(space, acc.id, "12480.15");
    expect(res.statusCode).toBe(200);
    expect(res.json().currencies[0]).toMatchObject({
      balance: { amount: "12480.15", currency: "UAH" },
      balanceSet: true,
    });
    expect(await liveOpenings(space.householdId)).toEqual([
      expect.objectContaining({ operation_date: "2023-01-03", amount: "48000.000000000000000000" }),
    ]);
  });

  it("FIN-01@main-flows FR 2: until the balance is given there is no event and the account offers «Вказати залишок» (balanceSet false); a manual account is always set", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    await transaction(space, acc, "1", "2024-05-02", "-10.00");
    expect(await liveOpenings(space.householdId)).toEqual([]);
    expect((await call(space, `/v1/accounts/${acc.id}`)).json().currencies[0].balanceSet).toBe(false);
    const manual = await fileAccount(space, { name: "Ручний", fromFile: false });
    const view = (await call(space, `/v1/accounts/${manual.id}`)).json();
    expect(view.source).toBe("manual");
    expect(view.currencies[0].balanceSet).toBe(true);
    // The rule of a manual account's opening balance is not changed: this route refuses it.
    const refused = await setBalance(space, manual.id, "5.00");
    expect(refused.statusCode).toBe(400);
  });

  it("FIN-01@main-flows FR 2: an account without transactions gets the event on today's date; the balance is the one given", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    expect((await setBalance(space, acc.id, "250.00")).json().currencies[0].balance).toEqual({
      amount: "250",
      currency: "UAH",
    });
    expect(await liveOpenings(space.householdId)).toEqual([
      expect.objectContaining({ operation_date: TODAY }),
    ]);
  });

  it("FIN-01@main-flows FR 2: giving the balance again corrects the same event — one in effect, the balance as the last one given", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    await transaction(space, acc, "1", "2024-05-02", "-100.00");
    await setBalance(space, acc.id, "400.00");
    await transaction(space, acc, "2", "2024-04-01", "-50.00");
    const res = await setBalance(space, acc.id, "300.25");
    expect(res.json().currencies[0].balance).toEqual({ amount: "300.25", currency: "UAH" });
    expect(await liveOpenings(space.householdId)).toEqual([
      expect.objectContaining({ operation_date: "2024-04-01", amount: "450.250000000000000000" }),
    ]);
  });

  it("FIN-01@main-flows FR 2: a credit card from a file — the debt is given as a positive amount and shown negative", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space, { kind: "credit-card", name: "Картка" });
    await transaction(space, acc, "1", "2025-02-03", "-100.00");
    const res = await setBalance(space, acc.id, "30.00");
    expect(res.statusCode).toBe(200);
    expect(res.json().currencies[0].balance).toEqual({ amount: "-30", currency: "UAH" });
  });

  it("FIN-01@main-flows FR 2: two simultaneous requests leave one event in effect and a consistent balance", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    await transaction(space, acc, "1", "2024-05-02", "-100.00");
    const both = await Promise.all([
      setBalance(space, acc.id, "700.00"),
      setBalance(space, acc.id, "900.00"),
    ]);
    for (const res of both) expect([200, 409]).toContain(res.statusCode);
    expect(both.some((r) => r.statusCode === 200)).toBe(true);
    const openings = await liveOpenings(space.householdId);
    expect(openings).toHaveLength(1);
    const balance = (await call(space, `/v1/accounts/${acc.id}`)).json().currencies[0].balance;
    expect(["700", "900"]).toContain(balance.amount);
  });

  it("FIN-01@main-flows FR 2: a wrong amount or currency is 400 and writes nothing", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    expect((await setBalance(space, acc.id, "1.234")).statusCode).toBe(400);
    expect((await setBalance(space, acc.id, "5.00", "EUR")).statusCode).toBe(400);
    expect(await liveOpenings(space.householdId)).toEqual([]);
  });

  it("FIN-01@main-flows FR 2: another space's account is 404, a scoped member or a viewer is 403 — nothing written", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const acc = await fileAccount(space);
    await transaction(space, acc, "1", "2024-05-02", "-100.00");
    const other = await setBalance(stranger, acc.id, "10.00");
    expect(other.statusCode).toBe(404);
    for (const principal of [
      { role: "viewer" },
      { role: "editor", scoped: true },
      { role: "viewer", scoped: true },
    ]) {
      const res = await setBalance(space, acc.id, "10.00", "UAH", principal);
      expect(res.statusCode).toBe(403);
    }
    expect(await liveOpenings(space.householdId)).toEqual([]);
  });
});

describe("FIN-01@main-flows FR 2 (security review #1620): the set balance is audited and dated by the transactions in effect", () => {
  it("FIN-01@main-flows FR 2, П-10 (security review): giving the balance writes one audit entry with the opening balance and its date before and after", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    await transaction(space, acc, "1", "2024-05-02", "-100.00");
    const audited = async () =>
      (
        await db.owner.query<{ changes: unknown }>(
          `SELECT changes FROM audit.entries
            WHERE household_id = $1 AND entity_type = 'accounts.account' AND entity_id = $2 AND action = 'update'`,
          [space.householdId, acc.id],
        )
      ).rows.map((r) => JSON.stringify(r.changes));
    expect(await audited()).toEqual([]);
    expect((await setBalance(space, acc.id, "400.00")).statusCode).toBe(200);
    const first = await audited();
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("currencies.UAH.openingBalance");
    expect(first[0]).toContain("500");
    expect(first[0]).toContain("2024-05-02");
    expect((await setBalance(space, acc.id, "450.00")).statusCode).toBe(200);
    const second = await audited();
    expect(second).toHaveLength(2);
    expect(second.some((c) => c.includes("550"))).toBe(true);
  });

  it("FIN-01@main-flows FR 2 (security review): the event is dated the earliest transaction in effect — a reversed one and the event itself do not count", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    const first = await ledger.post(space.householdId, {
      source: { module: "accounts", id: acc.subaccountId },
      idempotencyKey: `test.tx:${acc.subaccountId}:first`,
      operationDate: "2024-01-10",
      event: { type: "transaction", account: acc.ledgerAccountId, amount: Money.of("-50.00", "UAH") },
    });
    await transaction(space, acc, "2", "2024-03-01", "-100.00");
    expect((await setBalance(space, acc.id, "900.00")).statusCode).toBe(200);
    expect((await liveOpenings(space.householdId)).map((o) => o.operation_date)).toEqual(["2024-01-10"]);
    await ledger.reverse(space.householdId, first.id, `test.reverse:${first.id}`);
    expect((await setBalance(space, acc.id, "900.00")).statusCode).toBe(200);
    const openings = await liveOpenings(space.householdId);
    expect(openings.map((o) => [o.operation_date, o.amount.replace(/\.0*$/, "")])).toEqual([
      ["2024-03-01", "1000"],
    ]);
    const balance = (await call(space, `/v1/accounts/${acc.id}`)).json().currencies[0].balance;
    expect(balance.amount).toBe("900");
  });
});
describe("FIN-01@main-flows FR 2 (security confirmation #1620): the audit entry keeps the value before", () => {
  it("FIN-01@main-flows FR 2, П-10 (security confirmation): a corrected balance is audited with the previous opening balance and date as «before» and the new ones as «after»", async () => {
    const space = await newSpace();
    const acc = await fileAccount(space);
    await transaction(space, acc, "1", "2024-05-02", "-100.00");
    expect((await setBalance(space, acc.id, "400.00")).statusCode).toBe(200);
    // An earlier transaction moves the event's date: «before» must be the old value and date, not the new ones.
    await transaction(space, acc, "2", "2024-03-01", "-50.00");
    expect((await setBalance(space, acc.id, "450.00")).statusCode).toBe(200);
    const { rows } = await db.owner.query<{
      changes: { field: string; before: string | null; after: string | null }[];
    }>(
      `SELECT changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'accounts.account' AND entity_id = $2 AND action = 'update'
        ORDER BY occurred_at, id`,
      [space.householdId, acc.id],
    );
    const num = (v: string | null) => (v === null ? null : Number.parseFloat(v).toFixed(2));
    const pick = (i: number, name: string) => {
      const c = rows[i]!.changes.find((x) => x.field === `currencies.UAH.${name}`)!;
      return [c.before, c.after];
    };
    expect(rows).toHaveLength(2);
    expect(pick(0, "openingBalance").map(num)).toEqual([null, "500.00"]);
    expect(pick(0, "openingBalanceDate")).toEqual([null, "2024-05-02"]);
    expect(pick(1, "openingBalance").map(num)).toEqual(["500.00", "600.00"]);
    expect(pick(1, "openingBalanceDate")).toEqual(["2024-05-02", "2024-03-01"]);
  });
});
