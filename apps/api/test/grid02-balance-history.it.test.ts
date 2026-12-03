import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import {
  createTransactionMergeTransactions,
  createTransactionPendingPostings,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";

/**
 * GRID-02@PoC FR 16 (server part): `GET /v1/accounts/{id}/balance-history` — the account card's balance chart for
 * «1М · 3М · 1Р · Усе» — on a real PostgreSQL through the real API, with the real accounts, transactions and ledger
 * modules as main.ts wires them. The line comes from the card's own journal reads: its last point is the card's
 * balance, a deleted row and a merged-away duplicate are not in it, a transfer and «Оновити залишок» move it as they
 * move the balance. Read like the card: a scoped member, another space's or an unknown account get the same 404.
 * Synthetic data only; the API's clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-12-03";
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

function call(
  space: Space,
  method: "POST" | "GET" | "DELETE",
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

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({
    ...workerQueues(db.databases),
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 8; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

async function account(space: Space, opening: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний поточний",
    balance: { amount: opening, currency: "EUR" },
    balanceDate: "2026-01-01",
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function transaction(space: Space, accountId: string, amount: string, date: string): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: "Синтетичний магазин",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

interface Point {
  readonly date: string;
  readonly balance: { readonly amount: string; readonly currency: string };
}
interface History {
  readonly range: string;
  readonly step: { readonly unit: string; readonly size: number };
  readonly from: string;
  readonly to: string;
  readonly currencies: readonly {
    readonly currency: string;
    readonly change: { readonly amount: string; readonly currency: string };
    readonly points: readonly Point[];
  }[];
}

const history = (space: Space, id: string, query = "", principal: { role?: string; scoped?: boolean } = {}) =>
  call(space, "GET", `/v1/accounts/${id}/balance-history${query}`, undefined, principal);

async function okHistory(space: Space, id: string, query = ""): Promise<History> {
  const res = await history(space, id, query);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as History;
}

const on = (h: History, currency: string, date: string) =>
  h.currencies.find((c) => c.currency === currency)!.points.find((p) => p.date === date)!.balance;

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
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
          pendingPostings: [
            createTransactionPendingPostings(db.databases.for("transactions"), { accounts, ledger, audit }),
          ],
          mergeTransactions: [
            createTransactionMergeTransactions(db.databases.for("transactions"), { accounts, ledger, audit }),
          ],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          rates: (requests) => fx.rates(requests),
          audit,
          clock: { now: () => NOW },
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

describe("GRID-02@PoC FR 16: balance history of the account card", () => {
  it("GRID-02@PoC FR 16: the last point is the card's balance; deleted rows and merged-away duplicates are out, a transfer and «Оновити залишок» count as in the balance", async () => {
    const space = await newSpace();
    const id = await account(space, "1000.00", {
      extraCurrencies: [{ amount: "75.00", currency: "USD", date: "2026-10-01" }],
    });
    const other = await account(space, "10.00");
    await transaction(space, id, "-100.00", "2026-10-10");
    const deleted = await transaction(space, id, "-50.00", "2026-10-20");
    const removed = await call(space, "DELETE", `/v1/transactions/${deleted}`);
    expect(removed.statusCode, removed.body).toBe(200);
    const kept = await transaction(space, id, "-30.00", "2026-11-05");
    const duplicate = await transaction(space, id, "-30.00", "2026-11-05");
    const merged = await call(space, "POST", `/v1/transactions/${kept}/merge`, { duplicateId: duplicate });
    expect(merged.statusCode, merged.body).toBe(200);
    const transfer = await call(space, "POST", "/v1/transactions/transfers", {
      fromAccountId: id,
      toAccountId: other,
      amount: { amount: "200.00", currency: "EUR" },
      date: "2026-11-10",
      description: "Синтетичний переказ",
    });
    expect(transfer.statusCode, transfer.body).toBe(201);
    await runWorker(space.householdId);
    const updated = await call(space, "POST", `/v1/accounts/${id}/balance`, {
      balance: { amount: "650.55", currency: "EUR" },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    await runWorker(space.householdId);

    const h = await okHistory(space, id, "?range=3m");
    const card = (await call(space, "GET", `/v1/accounts/${id}`)).json() as {
      currencies: { currency: string; balance: { amount: string; currency: string } }[];
    };
    expect(h.currencies.map((c) => c.currency)).toEqual(card.currencies.map((c) => c.currency));
    for (const c of h.currencies) {
      const last = c.points.at(-1)!;
      expect(last.date).toBe(TODAY);
      expect(last.balance).toEqual(card.currencies.find((x) => x.currency === c.currency)!.balance);
      // Amounts are decimal strings in the account's currency, never JSON numbers.
      expect(
        c.points.every((p) => typeof p.balance.amount === "string" && p.balance.currency === c.currency),
      ).toBe(true);
    }
    expect(on(h, "EUR", "2026-10-09").amount).toBe("1000");
    expect(on(h, "EUR", "2026-10-10").amount).toBe("900");
    // The deleted −50.00 of 20 October never shows; the merged duplicate counts once.
    expect(on(h, "EUR", "2026-10-20").amount).toBe("900");
    expect(on(h, "EUR", "2026-11-05").amount).toBe("870");
    expect(on(h, "EUR", "2026-11-10").amount).toBe("670");
    expect(on(h, "EUR", "2026-12-02").amount).toBe("670");
    expect(on(h, "EUR", TODAY).amount).toBe("650.55");
    expect(h.currencies.find((c) => c.currency === "EUR")!.change).toEqual({
      amount: "-349.45",
      currency: "EUR",
    });
    expect(on(h, "USD", TODAY)).toEqual({ amount: "75", currency: "USD" });
    // The other side of the transfer moves its balance the same way.
    const otherHistory = await okHistory(space, other, "?range=1m");
    expect(on(otherHistory, "EUR", TODAY).amount).toBe("210");
  });

  it("GRID-02@PoC FR 16: «3М» is the default; each range has its fixed step and ends today", async () => {
    const space = await newSpace();
    const id = await account(space, "500.00", { balanceDate: "2025-06-01" });
    const byDefault = await okHistory(space, id);
    expect(byDefault).toMatchObject({
      range: "3m",
      step: { unit: "day", size: 1 },
      from: "2026-09-03",
      to: TODAY,
    });
    expect(byDefault.currencies[0]!.points).toHaveLength(92);
    const expected = {
      "1m": { unit: "day", from: "2026-11-03" },
      "1y": { unit: "week", from: "2025-12-03" },
      all: { unit: "month", from: "2025-06-01" },
    } as const;
    for (const [range, { unit, from }] of Object.entries(expected)) {
      const h = await okHistory(space, id, `?range=${range}`);
      expect(h, range).toMatchObject({ range, step: { unit }, from, to: TODAY });
      expect(h.currencies[0]!.points.at(-1), range).toEqual({
        date: TODAY,
        balance: { amount: "500", currency: "EUR" },
      });
    }
    const bad = await history(space, id, "?range=5y");
    expect(bad.statusCode).toBe(400);
  });

  describe("GRID-02@PoC FR 16: read like the card", () => {
    let owner: Space;
    let stranger: Space;
    let id: string;

    beforeAll(async () => {
      owner = await newSpace();
      stranger = await newSpace();
      id = await account(owner, "300.00");
    });

    const notFound = async (res: Awaited<ReturnType<typeof history>>) => {
      expect(res.statusCode, res.body).toBe(404);
      return res.json() as { code: string };
    };

    it("GRID-02@PoC FR 16: another space's account is the same 404 as an unknown id, without its balance", async () => {
      const foreign = await history(stranger, id);
      const unknown = await history(stranger, randomUUID());
      const card = await call(stranger, "GET", `/v1/accounts/${id}`);
      expect(await notFound(foreign)).toEqual(await notFound(unknown));
      expect(foreign.body).toBe(unknown.body);
      expect(foreign.body).toBe(card.body);
    });

    it("GRID-02@PoC FR 16: an unknown id is 404 for the space's own Owner too", async () => {
      expect((await notFound(await history(owner, randomUUID()))).code).toBe("NOT_FOUND");
    });

    it("GRID-02@PoC FR 16: a scoped member gets the card's 404 for an account of its own space, as for an unknown id", async () => {
      for (const role of ["editor", "viewer", "advisor"]) {
        const res = await history(owner, id, "", { role, scoped: true });
        const unknown = await history(owner, randomUUID(), "", { role, scoped: true });
        const card = await call(owner, "GET", `/v1/accounts/${id}`, undefined, { role, scoped: true });
        expect((await notFound(res)).code, role).toBe("NOT_FOUND");
        expect(res.body, role).toBe(unknown.body);
        expect(res.body, role).toBe(card.body);
      }
    });

    it("GRID-02@PoC FR 16: a closed account answers as its card does — read-only, its line down to zero", async () => {
      const closed = await account(owner, "40.00");
      const close = await call(owner, "POST", `/v1/accounts/${closed}/close`, {
        closedOn: "2026-11-30",
        settlement: { kind: "adjustment" },
      });
      expect(close.statusCode, close.body).toBe(200);
      await runWorker(owner.householdId);
      const card = await call(owner, "GET", `/v1/accounts/${closed}`);
      const h = await okHistory(owner, closed, "?range=1m");
      expect(card.statusCode).toBe(200);
      expect(on(h, "EUR", "2026-11-29").amount).toBe("40");
      expect(on(h, "EUR", TODAY)).toEqual(card.json().currencies[0].balance);
    });

    it("GRID-02@PoC FR 16: an account merged away answers exactly as its card does", async () => {
      const keptId = await account(owner, "20.00");
      const away = await account(owner, "20.00");
      const merged = await call(owner, "POST", `/v1/accounts/${keptId}/merge`, { mergeAccountId: away });
      expect(merged.statusCode, merged.body).toBe(200);
      await runWorker(owner.householdId);
      const card = await call(owner, "GET", `/v1/accounts/${away}`);
      const res = await history(owner, away, "?range=1m");
      expect(res.statusCode).toBe(card.statusCode);
      if (res.statusCode === 200)
        expect(on(res.json() as History, "EUR", TODAY)).toEqual(card.json().currencies[0].balance);
    });
  });
});
