import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { HouseholdQueryRunner } from "../src/platform/db/module-db.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { reportsSnapshotSources, workerQueues } from "../src/wiring.ts";
import {
  createAccountDirectory,
  createAccountList,
  createAccountsServices,
  createCreditAccounts,
} from "../src/modules/accounts/index.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createBudgetAccounts } from "../src/modules/budget/index.ts";
import { createLoanInterest, type CashflowPorts } from "../src/modules/cashflow/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { publishCategoriesChanged } from "../src/modules/categorization/adapters/db/publish.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalFlows, createGoalSpends } from "../src/modules/goals/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { runPass, snapshotCalculators } from "../src/modules/reports/application/index.ts";
import { databaseSnapshotStore } from "../src/modules/reports/adapters/index.ts";
import {
  createBudgetTransactions,
  createCashflowMovements,
  createTransactionLookup,
  createTransactionPairing,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { holdTx } from "../src/modules/transfer-matching/adapters/db/hold-store.ts";
import { refundTx } from "../src/modules/transfer-matching/adapters/db/refund-store.ts";
import {
  createRefundPairLookup,
  createTransferMatchingServices,
  createTransferProposalSides,
} from "../src/modules/transfer-matching/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakNumber, leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ARC-10@accounts FR 2 on PostgreSQL: the read of the net-worth snapshots, who may read them, and that a change of the
 * accrued loan interest without a journal entry (#2212) marks them stale. Every name and amount is synthetic; the clock
 * is the test's.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-19";
const clock = { now: () => Date.parse(`${TODAY}T10:00:00Z`) };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
let loanInterest: ReturnType<typeof createLoanInterest>;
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
  method: "GET" | "POST" | "PUT" | "PATCH",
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

async function ok(space: Space, method: "GET" | "POST" | "PUT" | "PATCH", url: string, body?: unknown) {
  const res = await call(space, method, url, body);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json();
}

/** The worker's passes until nothing is due: hand-offs, events and event marks. */
async function work(space: Space): Promise<void> {
  const worker = createWorker({
    ...workerQueues(db.databases, undefined, undefined, undefined, undefined, undefined, loanInterest),
    households: async () => [space.householdId],
  });
  try {
    for (let i = 0; i < 50; i += 1) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

/** The refresh job's pass (the queue delays it by one pass; here at once, on the test's clock). */
async function recompute(space: Space): Promise<void> {
  const sources = reportsSnapshotSources(db.databases, clock.now, loanInterest);
  await db.databases
    .for("reports")
    .inHousehold(space.householdId, (q) =>
      runPass(databaseSnapshotStore(q), space.householdId, snapshotCalculators(sources), () => new Date()),
    );
}

const stale = async (space: Space): Promise<boolean[]> =>
  (
    await db.owner.query(
      "SELECT stale_since FROM reports.snapshot_states WHERE household_id = $1 ORDER BY kind",
      [space.householdId],
    )
  ).rows.map((r) => r.stale_since !== null);

async function account(space: Space, kind: string, amount: string): Promise<string> {
  const body = await ok(space, "POST", "/v1/accounts", {
    kind,
    name: `Синтетичний ${kind}`,
    balance: { amount, currency: "EUR" },
    balanceDate: "2026-01-01",
    ...(kind === "loan" ? { annualRate: "6", monthlyPayment: "800.00" } : {}),
  });
  await work(space);
  return body.id as string;
}

async function tx(space: Space, accountId: string, amount: string): Promise<string> {
  const body = await ok(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date: "2026-11-05",
    counterparty: "Синтетичний контрагент",
  });
  await work(space);
  return body.id as string;
}

async function category(space: Space, name: string): Promise<string> {
  const view = await ok(space, "GET", "/v1/categories");
  const found = (view.groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

const summaryNetWorth = async (space: Space) => (await ok(space, "GET", "/v1/accounts/summary")).netWorth;
const snapshot = async (space: Space) => ok(space, "GET", "/v1/net-worth");

/** The snapshot equals the live summary's net worth. */
async function expectSnapshotEqualsSummary(space: Space): Promise<string> {
  const read = await snapshot(space);
  expect(read).toMatchObject({ available: true, stale: false });
  const live = await summaryNetWorth(space);
  expect(read.value.netWorth).toEqual(live);
  return live.total.amount as string;
}

/** A loan of 12 000 at 6 % and a payment of 650 on it, imported as a bank writes it. */
async function loanWithPayment(space: Space) {
  const current = await account(space, "current", "50000.00");
  const credit = await account(space, "loan", "12000.00");
  const payment = await tx(space, credit, "650.00");
  await db.owner.query(
    `UPDATE transactions.transactions SET source = 'imported' WHERE household_id = $1 AND id = $2`,
    [space.householdId, payment],
  );
  return { current, credit, payment };
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  const ports: CashflowPorts = {
    categories: directory,
    budgetAccounts: createBudgetAccounts(
      db.databases.for("budget"),
      createAccountList(db.databases.for("accounts")),
    ),
    transactions: createBudgetTransactions(db.databases.for("transactions")),
    categorization: createTransactionCategories(db.databases.for("categorization")),
    transfers: createTransferProposalSides({
      paired: createRefundPairLookup(db.databases.for("transfer-matching")).pairedIds,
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
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    ledger,
  };
  loanInterest = createLoanInterest(ports);
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled: async (_h: string, flag: string) => !flagsOff.has(flag) },
        authenticate: testAuthenticate,
        allowedOrigins: new Set([WEB]),
        reports: { today: async () => TODAY },
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx,
          audit,
          clock,
          newId: randomUUID,
          loanInterest,
        }),
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({ rates: officialDatedRates(rates), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          categories: directory,
          flags: fakeFlags(),
          rates: (requests) => rates.rates(requests),
        }),
        categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
        categorization: createCategorizationServices({ transactions: lookup, categories: directory, audit }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => rates.rates(requests),
        }),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ARC-10@accounts FR 2: the read of the net-worth snapshots", () => {
  it("ARC-10@accounts FR 2: net worth and its month-ends are read from the snapshots; a space never computed is queued", async () => {
    const space = await newSpace();
    await account(space, "current", "100.00");
    await db.owner.query("DELETE FROM reports.snapshot_states WHERE household_id = $1", [space.householdId]);
    await db.owner.query("DELETE FROM reports.jobs WHERE household_id = $1", [space.householdId]);

    expect(await snapshot(space)).toEqual({ available: false, stale: true, computedAt: null, value: null });
    const { rows } = await db.owner.query(
      "SELECT name FROM reports.jobs WHERE household_id = $1 AND state = 'queued'",
      [space.householdId],
    );
    expect(rows).toEqual([{ name: "reports.refresh-snapshots" }]);
    await recompute(space);

    // The queue read marked only the kind asked for; the history's first read queues its own.
    expect((await ok(space, "GET", "/v1/net-worth/history")).points).toEqual([]);
    await recompute(space);
    await expectSnapshotEqualsSummary(space);
    const history = await ok(space, "GET", "/v1/net-worth/history");
    expect(history).toMatchObject({ available: true, stale: false });
    expect(history.points).toHaveLength(12);
    expect(history.points.at(-1)).toMatchObject({
      date: TODAY,
      netWorth: { total: { amount: "100", currency: "EUR" } },
    });
  });

  it("ARC-10@accounts FR 2: every role of the space reads it; a scoped member gets 404 and no amount; another space reads only its own", async () => {
    const space = await newSpace();
    await account(space, "current", "4417.00");
    await recompute(space);
    for (const url of ["/v1/net-worth", "/v1/net-worth/history"]) {
      for (const role of ["owner", "admin", "editor", "viewer"]) {
        const res = await call(space, "GET", url, undefined, { role });
        expect(res.statusCode, `${role} ${url}`).toBe(200);
        expect(res.body).toContain("4417");
      }
      const scoped = await call(space, "GET", url, undefined, { role: "viewer", scoped: true });
      expect(scoped.statusCode).toBe(404);
      expect(leakText(scoped.body)).not.toMatch(leakNumber("4417"));
      const other = await call(await newSpace(), "GET", url);
      expect(other.statusCode).toBe(200);
      expect(leakText(other.body)).not.toMatch(leakNumber("4417"));
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    }
  });

  it("ARC-10@accounts FR 2: with the flag of the snapshots off the routes answer 404", async () => {
    const space = await newSpace();
    flagsOff.add("accounts.snapshots");
    try {
      expect((await call(space, "GET", "/v1/net-worth")).statusCode).toBe(404);
      expect((await call(space, "GET", "/v1/net-worth/history")).statusCode).toBe(404);
    } finally {
      flagsOff.clear();
    }
  });
});

describe("ARC-10@accounts FR 2, #2212: a change of the accrued loan interest without a journal entry", () => {
  it("ARC-10@accounts FR 2 (#2212): a re-categorised credit payment — the snapshot equals /v1/accounts/summary", async () => {
    const space = await newSpace();
    const { payment } = await loanWithPayment(space);
    await recompute(space);
    const before = await expectSnapshotEqualsSummary(space);

    const categoryId = await category(space, "Відсотки за кредитами");
    await ok(space, "PUT", `/v1/transactions/${payment}/category`, { categoryId });
    await work(space);
    expect(await stale(space)).toEqual([true, true]);
    await recompute(space);
    expect(await expectSnapshotEqualsSummary(space)).not.toBe(before);
  });

  it("ARC-10@accounts FR 2 (#2212): «Не пара» of a proposed transfer to the loan — the snapshot equals /v1/accounts/summary", async () => {
    const space = await newSpace();
    const { current, payment } = await loanWithPayment(space);
    const outflow = await tx(space, current, "-650.00");
    await recompute(space);
    const before = await expectSnapshotEqualsSummary(space);

    await ok(space, "POST", `/v1/transactions/${outflow}/not-transfer`, { counterpartId: payment });
    await work(space);
    expect(await stale(space)).toEqual([true, true]);
    await recompute(space);
    expect(await expectSnapshotEqualsSummary(space)).not.toBe(before);
  });

  it("ARC-10@accounts FR 2 (#2212): «Не пара» undone, the transfer proposed again — the snapshot equals /v1/accounts/summary", async () => {
    const space = await newSpace();
    const { current, payment } = await loanWithPayment(space);
    const outflow = await tx(space, current, "-650.00");
    await ok(space, "POST", `/v1/transactions/${outflow}/not-transfer`, { counterpartId: payment });
    await work(space);
    await recompute(space);
    const before = await expectSnapshotEqualsSummary(space);

    // «Відмінити» of the bulk «Не пара» (IMP-03 FR 33): it writes no transaction and no journal entry.
    const audit = createAuditLog(db.databases.for("audit"));
    const pairing = createTransactionPairing(db.databases.for("transactions"), {
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger: createLedger(db.databases.for("ledger")),
      audit,
      newId: randomUUID,
      rates: async (requests) => requests.map(() => null),
      inRefundPair: async () => new Set<string>(),
    });
    expect(await pairing.undismiss(space.householdId, outflow, payment)).toBe(true);
    await work(space);
    expect(await stale(space)).toEqual([true, true]);
    await recompute(space);
    expect(await expectSnapshotEqualsSummary(space)).not.toBe(before);
  });

  it("ARC-10@accounts FR 2 (#2212): only the annual rate of a loan changed — the snapshot equals /v1/accounts/summary", async () => {
    const space = await newSpace();
    await account(space, "current", "50000.00");
    const credit = await account(space, "loan", "12000.00");
    // The new rate applies from today, so the payment is today's.
    await ok(space, "POST", "/v1/transactions", {
      accountId: credit,
      amount: { amount: "650.00", currency: "EUR" },
      date: TODAY,
      counterparty: "Синтетичний контрагент",
    });
    await work(space);
    await recompute(space);
    const before = await expectSnapshotEqualsSummary(space);

    await ok(space, "PATCH", `/v1/accounts/${credit}/details`, { annualRate: "18" });
    await work(space);
    expect(await stale(space)).toEqual([true, true]);
    await recompute(space);
    expect(await expectSnapshotEqualsSummary(space)).not.toBe(before);
  });

  it("ARC-10@accounts FR 2 (#2212): a payment «Очікує» on a loan entered, then deleted — the snapshot equals /v1/accounts/summary", async () => {
    const space = await newSpace();
    const credit = await account(space, "loan", "12000.00");
    await recompute(space);
    const before = await expectSnapshotEqualsSummary(space);

    const pending = await ok(space, "POST", "/v1/transactions", {
      accountId: credit,
      amount: { amount: "650.00", currency: "EUR" },
      date: "2026-11-05",
      counterparty: "Синтетичний контрагент",
      status: "pending",
    });
    await work(space);
    expect(await stale(space)).toEqual([true, true]);
    await recompute(space);
    await expectSnapshotEqualsSummary(space);

    const removed = await app.inject({
      method: "DELETE",
      url: `/v1/transactions/${pending.id as string}`,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      },
    });
    expect(removed.statusCode, removed.body).toBeLessThan(300);
    await work(space);
    expect(await stale(space)).toEqual([true, true]);
    await recompute(space);
    expect(await expectSnapshotEqualsSummary(space)).toBe(before);
  });

  it("ARC-10@accounts FR 2 (#2212): a payment «Очікує» moved from a loan to another account, its status kept — the snapshot equals /v1/accounts/summary", async () => {
    const space = await newSpace();
    const current = await account(space, "current", "50000.00");
    const credit = await account(space, "loan", "12000.00");
    const pending = await ok(space, "POST", "/v1/transactions", {
      accountId: credit,
      amount: { amount: "650.00", currency: "EUR" },
      date: "2026-11-05",
      counterparty: "Синтетичний контрагент",
      status: "pending",
    });
    await work(space);
    await recompute(space);
    const before = await expectSnapshotEqualsSummary(space);

    await ok(space, "PATCH", `/v1/transactions/${pending.id as string}`, { accountId: current });
    await work(space);
    expect(await stale(space)).toEqual([true, true]);
    await recompute(space);
    expect(await expectSnapshotEqualsSummary(space)).not.toBe(before);
  });

  it("ARC-10@accounts FR 2 (#2212): many category changes of one transaction leave one event, the next transaction its own", async () => {
    const { householdId } = await newSpace();
    const categories = db.databases.for("categorization");
    const count = async () =>
      (
        await db.owner.query(
          "SELECT count(*)::int AS n FROM categorization.outbox_events WHERE household_id = $1",
          [householdId],
        )
      ).rows[0].n as number;
    const twice = () =>
      categories.inHousehold(householdId, async (q) => {
        await publishCategoriesChanged(q);
        await publishCategoriesChanged(q);
      });
    await twice();
    expect(await count()).toBe(1);
    await twice();
    expect(await count()).toBe(2);
  });

  it.each([
    [
      "refund",
      (q: HouseholdQueryRunner, h: string, a: string, b: string): Promise<unknown> =>
        refundTx(q).insert(h, a, b),
      (q: HouseholdQueryRunner, h: string, a: string): Promise<unknown> => refundTx(q).take(h, a),
    ],
    [
      "hold",
      (q: HouseholdQueryRunner, h: string, a: string, b: string): Promise<unknown> =>
        holdTx(q).insert(h, a, b),
      (q: HouseholdQueryRunner, h: string, a: string): Promise<unknown> => holdTx(q).take(h, a),
    ],
  ])(
    "ARC-10@accounts FR 2 (#2212): a %s pair takes a side of a proposed transfer to the loan, then is undone — the snapshot equals /v1/accounts/summary",
    async (_kind, pair, unpair) => {
      const space = await newSpace();
      const h = space.householdId;
      const { current } = await loanWithPayment(space);
      const outflow = await tx(space, current, "-650.00");
      const counterpart = await tx(space, current, "650.00");
      const pairs = db.databases.for("transfer-matching");
      await recompute(space);
      const before = await expectSnapshotEqualsSummary(space);

      await pairs.inHousehold(h, (q) => pair(q, h, outflow, counterpart));
      await work(space);
      expect(await stale(space)).toEqual([true, true]);
      await recompute(space);
      expect(await expectSnapshotEqualsSummary(space)).not.toBe(before);

      await pairs.inHousehold(h, (q) => unpair(q, h, outflow));
      await work(space);
      expect(await stale(space)).toEqual([true, true]);
      await recompute(space);
      expect(await expectSnapshotEqualsSummary(space)).toBe(before);
    },
  );

  it("ARC-10@accounts FR 2 (#2212): a refund or hold pair confirmed or undone marks the snapshots; a rolled-back one does not", async () => {
    const space = await newSpace();
    const h = space.householdId;
    await account(space, "current", "1.00");
    const pairs = db.databases.for("transfer-matching");
    const [a, b, c, d] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const changes = [
      () => pairs.inHousehold(h, (q) => holdTx(q).insert(h, a, b)),
      () => pairs.inHousehold(h, (q) => holdTx(q).take(h, a)),
      () => pairs.inHousehold(h, (q) => refundTx(q).insert(h, c, d)),
      () => pairs.inHousehold(h, (q) => refundTx(q).take(h, c)),
    ];
    for (const change of changes) {
      await recompute(space);
      await db.owner.query("UPDATE reports.snapshot_states SET stale_since = NULL WHERE household_id = $1", [
        h,
      ]);
      await db.owner.query("DELETE FROM reports.jobs WHERE household_id = $1", [h]);
      await change();
      await work(space);
      expect((await stale(space)).every(Boolean)).toBe(true);
    }
    const count = async () =>
      (
        await db.owner.query(
          "SELECT count(*)::int AS n FROM transfer_matching.outbox_events WHERE household_id = $1",
          [h],
        )
      ).rows[0].n as number;
    const before = await count();
    await expect(
      pairs.inHousehold(h, async (q) => {
        await holdTx(q).insert(h, a, b);
        throw new Error("synthetic");
      }),
    ).rejects.toThrow("synthetic");
    expect(await count()).toBe(before);
  });
});
