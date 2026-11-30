import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalsServices, createGoalSpends } from "../src/modules/goals/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createTransactionLookup, createTransactionsServices } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-06@PoC FR 9: an expense paid from a savings goal («Витратити з цілі», BUD-05@PoC FR 8) is shown with the mark «з цілі» —
 * `fromGoal` of the transactions API — through the real API on a real PostgreSQL. Every name and amount is synthetic.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
const clock = { now: () => NOW };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
/** Runs once after the next read of a transaction's journal events by goals — a change by another request meanwhile. */
let afterLiveEntries: (() => Promise<unknown>) | undefined;
/** Makes the N-th read of a transaction's journal events by goals throw (the first one is the spend's own read). */
let failLiveEntriesOn: number | undefined;
let liveEntriesCalls = 0;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) {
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
    // Until nothing is left: a ledger event becomes a goals job on one pass, the spend's audit hand-off on a later one.
    for (let i = 0; i < 50; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

async function account(space: Space, amount: string, kind = "savings"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind,
    name: `Синтетичний ${kind}`,
    balance: eur(amount),
    balanceDate: "2026-10-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

/** A transaction entered by hand (FIN-03): negative — an expense. */
async function transaction(space: Space, accountId: string, amount: string, date = "2026-10-12") {
  const res = await call(space, "POST", "/v1/transactions", { accountId, amount: eur(amount), date });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

interface GoalJson {
  readonly id: string;
  readonly collected: { amount: string };
  readonly spends: { id: string; transactionId: string; amount: { amount: string } }[];
  readonly [field: string]: unknown;
}

async function goal(space: Space, body: Record<string, unknown>): Promise<GoalJson> {
  const res = await call(space, "POST", "/v1/goals", {
    template: "travel",
    name: "Відпустка",
    target: eur("4000.00"),
    targetDate: "2027-07-01",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

const spend = (space: Space, goalId: string, items: [string, string][]) =>
  call(space, "POST", `/v1/goals/${goalId}/spends`, {
    transactions: items.map(([transactionId, accountId]) => ({ transactionId, accountId })),
  });

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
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
          accounts,
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
          goalSpends: createGoalSpends(db.databases.for("goals")),
        }),
        goals: createGoalsServices({
          accounts,
          ledger: {
            ...ledger,
            liveEntries: async (...args: Parameters<typeof ledger.liveEntries>) => {
              if (failLiveEntriesOn !== undefined && ++liveEntriesCalls === failLiveEntriesOn)
                throw new Error("the journal is not reachable");
              const live = await ledger.liveEntries(...args);
              const hook = afterLiveEntries;
              afterLiveEntries = undefined;
              await hook?.();
              return live;
            },
          },
          transactions: createTransactionLookup(db.databases.for("transactions")),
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
  afterLiveEntries = undefined;
  failLiveEntriesOn = undefined;
  liveEntriesCalls = 0;
});

/** AC2's space: «Відпустка» with 4 000 € in an envelope on savings, the hotel 1 800 € and the flights 1 100 € paid from it. */
async function vacation() {
  const space = await newSpace();
  const savings = await account(space, "6000.00");
  const g = await goal(space, { part: { kind: "envelope", accountId: savings, startAmount: "4000.00" } });
  const hotel = await transaction(space, savings, "-1800.00", "2026-10-10");
  const flights = await transaction(space, savings, "-1100.00", "2026-10-12");
  return { space, savings, g, hotel, flights };
}

describe("BUD-06@PoC FR 9: «з цілі»", () => {
  it("BUD-06@PoC FR 9: an expense spent from a goal shows `fromGoal` in the list and the card; others, income and a cancelled spend do not", async () => {
    const { space, savings, g, hotel, flights } = await vacation();
    const salary = await transaction(space, savings, "200.00");
    const marks = async () => {
      const list = (await call(space, "GET", "/v1/transactions")).json().items as {
        id: string;
        fromGoal: boolean;
      }[];
      return Object.fromEntries(list.map((t) => [t.id, t.fromGoal]));
    };
    expect(await marks()).toEqual({ [hotel]: false, [flights]: false, [salary]: false });
    const res = await spend(space, g.id, [[hotel, savings]]);
    expect(res.statusCode, res.body).toBe(201);
    expect(await marks()).toEqual({ [hotel]: true, [flights]: false, [salary]: false });
    expect((await call(space, "GET", `/v1/transactions/${hotel}`)).json().fromGoal).toBe(true);
    expect((await call(space, "GET", `/v1/transactions/${flights}`)).json().fromGoal).toBe(false);
    const spendId = (res.json() as GoalJson).spends[0]!.id;
    expect((await call(space, "DELETE", `/v1/goals/${g.id}/spends/${spendId}`)).statusCode).toBe(200);
    expect((await marks())[hotel]).toBe(false);
  });
});

describe("BUD-06@PoC FR 9 (security review #824): the goals read is bound to the asking space", () => {
  it("BUD-06@PoC FR 9: another space asking about this space's spent transaction id gets no mark", async () => {
    const { space, savings, g, hotel } = await vacation();
    expect((await spend(space, g.id, [[hotel, savings]])).statusCode).toBe(201);
    const other = await newSpace();
    const goalSpends = createGoalSpends(db.databases.for("goals"));
    expect([...(await goalSpends.spent(space.householdId, [hotel])).keys()]).toEqual([hotel]);
    expect((await goalSpends.spent(other.householdId, [hotel])).size).toBe(0);
    // the card of that id from the other space is 404, not a mark
    expect((await call(other, "GET", `/v1/transactions/${hotel}`)).statusCode).toBe(404);
  });
});
