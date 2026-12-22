import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import {
  createAccountDirectory,
  createAccountList,
  createAccountsServices,
  createCreditAccounts,
  liveAdjustment,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createBudgetAccounts } from "../src/modules/budget/index.ts";
import { createLoanInterest, type CashflowPorts } from "../src/modules/cashflow/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createTransactionCategories } from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalFlows, createGoalSpends } from "../src/modules/goals/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities, type Liabilities } from "../src/modules/liabilities/index.ts";
import {
  createBudgetTransactions,
  createCashflowMovements,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferProposalSides } from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-04@accounts, business rule «no N+1; results never change for speed» (issue #2286, cause 3): `GET
 * /v1/accounts/summary` and `GET /v1/accounts` read balances, liabilities, loan terms and adjustments in batches. The
 * same data is answered by a second server whose batch reads are the per-record ones, and by the account's own page
 * (one account at a time): every number and flag must be equal. A real PostgreSQL; every name and amount is synthetic.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-19";
const clock = { now: () => Date.parse(`${TODAY}T10:00:00Z`) };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let liabilities: Liabilities;
let app: ReturnType<typeof buildServer>;
/** The same API over batch reads that are loops of the per-record reads. */
let single: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

type Server = ReturnType<typeof buildServer>;

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH",
  url: string,
  body?: unknown,
  server: Server = app,
) {
  return server.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(method === "POST" ? { "idempotency-key": randomUUID() } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function ok(space: Space, method: "GET" | "POST" | "PATCH", url: string, body?: unknown) {
  const res = await call(space, method, url, body);
  expect(res.statusCode, `${method} ${url} ${res.body}`).toBeLessThan(300);
  return res.json();
}

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    for (let i = 0; i < 50; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

async function create(space: Space, body: Record<string, unknown>): Promise<string> {
  const id = (await ok(space, "POST", "/v1/accounts", { balanceDate: "2026-01-01", ...body })).id as string;
  await runWorker(space.householdId);
  return id;
}

const money = (amount: string, currency = "EUR") => ({ amount, currency });

async function operation(space: Space, accountId: string, amount: string, date: string) {
  await ok(space, "POST", "/v1/transactions", {
    accountId,
    amount: money(amount),
    date,
    counterparty: "Синтетичний контрагент",
  });
}

/**
 * One set of accounts of every shape the two answers treat differently, `n` in the names. Returns the ids of the
 * accounts.
 */
async function variedAccounts(space: Space, n: number) {
  const current = await create(space, {
    kind: "current",
    name: `Поточний ${n}`,
    balance: money("1000.10"),
  });
  await ok(space, "POST", `/v1/accounts/${current}/wallets`, {
    balance: money("500.55", "USD"),
    balanceDate: "2026-02-01",
  });
  await ok(space, "POST", `/v1/accounts/${current}/wallets`, {
    balance: money("77.70", "PLN"),
    balanceDate: "2026-02-01",
  });
  await runWorker(space.householdId);
  await operation(space, current, "-10.05", "2026-03-04");
  const uah = await create(space, {
    kind: "cash",
    name: `Гривня ${n}`,
    balance: money("829680.00", "UAH"),
  });
  const hidden = await create(space, { kind: "savings", name: `Прихований ${n}`, balance: money("250.00") });
  await ok(space, "PATCH", `/v1/accounts/${hidden}/display`, { hidden: true, includeInNetWorth: true });
  const closed = await create(space, { kind: "current", name: `Закритий ${n}`, balance: money("40.00") });
  await ok(space, "POST", `/v1/accounts/${closed}/close`, {
    closedOn: TODAY,
    settlement: { kind: "adjustment" },
  });
  const card = await create(space, {
    kind: "credit-card",
    name: `Картка ${n}`,
    balance: money("120.30"),
    creditLimit: "5000.00",
  });
  for (const [statementDate, dueDate] of [
    ["2026-09-30", "2026-10-25"],
    ["2026-10-31", "2026-11-25"],
  ] as const)
    await liabilities.recordStatement(space.householdId, {
      actorAccountId: space.accountId,
      accountId: card,
      statement: {
        statementDate,
        dueDate,
        balance: Money.of("120.30", "EUR"),
        minimumPayment: Money.of("10.00", "EUR"),
      },
    });
  const loan = await create(space, {
    kind: "loan",
    name: `Кредит ${n}`,
    balance: money("10000.00"),
    monthlyPayment: "800.00",
    annualRate: "12",
  });
  await operation(space, loan, "800.00", "2026-02-10");
  await operation(space, loan, "800.00", "2026-03-10");
  const adjustedLoan = await create(space, {
    kind: "loan",
    name: `Кредит з оновленням ${n}`,
    balance: money("5000.00"),
    monthlyPayment: "300.00",
    annualRate: "7.5",
  });
  await operation(space, adjustedLoan, "300.00", "2026-04-10");
  await ok(space, "POST", `/v1/accounts/${adjustedLoan}/balance`, { balance: money("4500.00") });
  await operation(space, adjustedLoan, "300.00", TODAY);
  const unpaid = await create(space, {
    kind: "loan",
    name: `Без платежів ${n}`,
    balance: money("900.00"),
    monthlyPayment: "100.00",
    annualRate: "9",
  });
  await runWorker(space.householdId);
  return { current, uah, hidden, closed, card, loan, adjustedLoan, unpaid };
}

async function body(space: Space, url: string, server: Server = app) {
  const res = await call(space, "GET", url, undefined, server);
  expect(res.statusCode, `${url} ${res.body}`).toBe(200);
  return res.json();
}

/** A row of the list as the API answers it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the rows are compared as answered
type Row = Record<string, any> & { id: string };

async function pages(space: Space, query: string, server: Server = app): Promise<Row[]> {
  const items: Row[] = [];
  let cursor: string | null = null;
  do {
    const page: { items: Row[]; nextCursor: string | null } = await body(
      space,
      `/v1/accounts?limit=3${query}${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
      server,
    );
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

/** The statements sent to PostgreSQL while `work` runs, by any pool of this process. */
async function statements(work: () => Promise<unknown>): Promise<number> {
  const prototype = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = prototype.query;
  let count = 0;
  prototype.query = function (this: unknown, ...args: unknown[]) {
    // The check of a connection the pool has just opened is not a statement of the request.
    if (!String((args[0] as { text?: string }).text ?? args[0]).startsWith("SELECT session_user")) count++;
    return original.apply(this, args);
  };
  try {
    await work();
  } finally {
    prototype.query = original;
  }
  return count;
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  liabilities = createLiabilities(db.databases.for("liabilities"), audit);
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });

  const perRecordLedger: Ledger = {
    ...ledger,
    async balancesOn(householdId, requests) {
      const found: Money[] = [];
      for (const r of requests) found.push(await ledger.balanceAt(householdId, r.accountId, r.date));
      return found;
    },
    async latestLiveDates(householdId, sourceModule, sourceIds, eventType) {
      const dates = new Map<string, string>();
      for (const id of sourceIds) {
        const entry = (await ledger.liveEntries(householdId, { module: sourceModule, id }, eventType)).at(-1);
        if (entry) dates.set(id, entry.operationDate);
      }
      return dates;
    },
  };
  const perRecordLiabilities: Liabilities = {
    ...liabilities,
    async forAccounts(householdId, ids) {
      const found = new Map();
      for (const id of ids) {
        const one = await liabilities.forAccount(householdId, id);
        if (one) found.set(id, one);
      }
      return found;
    },
    async termsHistories(householdId, ids) {
      const found = new Map();
      for (const id of ids) {
        const one = await liabilities.termsHistory(householdId, id);
        if (one) found.set(id, one);
      }
      return found;
    },
  };

  const serve = (l: Ledger, lia: Liabilities) => {
    const ports: CashflowPorts = {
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
      liabilities: lia,
      ledger: l,
    };
    return buildServer({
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
            ledger: l,
            liabilities: lia,
            keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
            fx,
            audit,
            clock,
            newId: randomUUID,
            loanInterest: createLoanInterest(ports),
          }),
          transactions: createTransactionsServices({
            accounts,
            ledger,
            totals: createListTotals({ rates: officialDatedRates(rates), now: clock.now }),
            audit,
            clock,
            newId: randomUUID,
            categories: directory,
            flags: fakeFlags(),
            rates: (requests) => rates.rates(requests),
          }),
          allowedOrigins: new Set([WEB]),
        }),
    });
  };
  app = serve(ledger, liabilities);
  single = serve(perRecordLedger, perRecordLiabilities);
  await app.ready();
  await single.ready();
  // A fresh rate, a stale one (VAL-04 «приблизно») and none at all for PLN («Курс недоступний»).
  for (const [date, currency, rate] of [
    [TODAY, "EUR", "43.94491"],
    ["2026-11-10", "EUR", "43.5"],
    ["2026-11-10", "USD", "38.11"],
  ] as const)
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())`,
      [date, currency, rate],
    );
});

afterAll(async () => {
  await app?.close();
  await single?.close();
  await db?.close();
});

const LISTS = ["", "&includeClosed=true", "&group=cash", "&group=credit&includeClosed=true", "&hidden=only"];

describe("NFR-04@accounts: the list and the summary of accounts in batches, with the same numbers", () => {
  let space: Space;
  let ids: Awaited<ReturnType<typeof variedAccounts>>;

  beforeAll(async () => {
    space = await newSpace();
    ids = await variedAccounts(space, 1);
  });

  async function expectSame() {
    expect(await body(space, "/v1/accounts/summary")).toEqual(
      await body(space, "/v1/accounts/summary", single),
    );
    for (const query of LISTS) expect(await pages(space, query)).toEqual(await pages(space, query, single));
  }

  it("NFR-04@accounts FR 1: summary and list equal those of per-record reads (currencies, cards, loans with interest, hidden, closed, stale and missing rates)", async () => {
    const summary = await body(space, "/v1/accounts/summary");
    // The space does hold what the comparison is for.
    expect(summary.moneyTogether.staleRateCount).toBeGreaterThan(0);
    expect(summary.moneyTogether.unavailableCount).toBeGreaterThan(0);
    expect(summary.hidden.cash).toBe(1);
    const rows = await pages(space, "&includeClosed=true");
    expect(rows.map((r) => r.id).sort()).toEqual(Object.values(ids).sort());
    const loanDebt = rows.find((r) => r.id === ids.loan)!.loan.debt.amount;
    // The calculated interest is in the debt: more than 10 000 less the two payments.
    expect(Number(loanDebt)).toBeGreaterThan(8400);
    await expectSame();
  });

  it("NFR-04@accounts FR 1: every row of the list equals the account's own page, read one account at a time", async () => {
    for (const row of await pages(space, "&includeClosed=true")) {
      const one = await body(space, `/v1/accounts/${row.id}`);
      expect(row.currencies.map((c: { amount: unknown }) => c.amount)).toEqual(
        one.currencies.map((c: { balance: unknown }) => c.balance),
      );
      expect(row.loan?.debt).toEqual(one.loan?.debt);
      expect(row.loan?.annualRate).toEqual(one.loan?.annualRate);
      expect(row.creditCard?.debt).toEqual(one.creditCard?.debt);
      expect(row.creditCard?.available).toEqual(one.creditCard?.available);
    }
  });

  it("NFR-04@accounts FR 1: balances without a daily cache are the same as with it", async () => {
    const before = await body(space, "/v1/accounts/summary");
    // Half of the ledger accounts lose their cache: the batch read sums their postings, the others stay cached.
    const half = "household_id = $1 AND (hashtext(account_id::text) & 1) = 0";
    await db.owner.query(`DELETE FROM ledger.daily_balances WHERE ${half}`, [space.householdId]);
    const lost = await db.owner.query(
      `DELETE FROM ledger.balance_versions WHERE ${half} RETURNING account_id`,
      [space.householdId],
    );
    const kept = await db.owner.query(
      "SELECT account_id FROM ledger.balance_versions WHERE household_id = $1",
      [space.householdId],
    );
    expect(lost.rowCount).toBeGreaterThan(0);
    expect(kept.rowCount).toBeGreaterThan(0);
    const subaccounts = [...lost.rows, ...kept.rows].map((r) => r.account_id as string);
    for (const date of ["2026-01-01", "2026-03-04", TODAY]) {
      const batch = await ledger.balancesOn(
        space.householdId,
        subaccounts.map((accountId) => ({ accountId, date })),
      );
      for (const [i, accountId] of subaccounts.entries())
        expect(batch[i]!.toJSON()).toEqual(
          (await ledger.balanceAt(space.householdId, accountId, date)).toJSON(),
        );
    }
    // More balances than one statement takes (10 000): the answers stay in the order asked.
    const many = Array.from({ length: 10_001 }, (_, i) => ({
      accountId: subaccounts[i % subaccounts.length]!,
      date: i % 2 === 0 ? TODAY : "2026-01-01",
    }));
    const answers = await ledger.balancesOn(space.householdId, many);
    expect(answers).toHaveLength(many.length);
    for (const i of [0, 1, 9_999, 10_000])
      expect(answers[i]!.toJSON()).toEqual(
        (await ledger.balanceAt(space.householdId, many[i]!.accountId, many[i]!.date)).toJSON(),
      );
    expect(await body(space, "/v1/accounts/summary")).toEqual(before);
    await expectSame();
  });

  it("NFR-04@accounts FR 1: the dates of the adjustments equal those of the per-wallet read", async () => {
    const { rows } = await db.owner.query<{ id: string; currency: string; ledger_account_id: string }>(
      "SELECT id, currency, ledger_account_id FROM accounts.subaccounts WHERE household_id = $1",
      [space.householdId],
    );
    const dates = await ledger.latestLiveDates(
      space.householdId,
      "accounts",
      rows.map((r) => r.id),
      "balance-adjustment",
    );
    expect(dates.size).toBeGreaterThan(0);
    for (const r of rows) {
      const one = await liveAdjustment({ ledger }, space.householdId, {
        id: r.id,
        currency: r.currency,
        ledgerAccountId: r.ledger_account_id,
      });
      expect(dates.get(r.id)).toBe(one?.date);
    }
  });

  it("NFR-04@accounts FR 1: the number of SQL statements does not grow with the accounts", async () => {
    const counted = async () => ({
      summary: await statements(() => body(space, "/v1/accounts/summary")),
      page: await statements(() => body(space, "/v1/accounts?limit=25&includeClosed=true")),
    });
    const small = await counted();
    await variedAccounts(space, 2);
    await variedAccounts(space, 3);
    const big = await counted();
    expect(big).toEqual(small);
    await expectSame();
  });

  it("NFR-04@accounts FR 1: batch reads of more ids than one statement takes give the same answers", async () => {
    const { rows } = await db.owner.query<{ id: string }>(
      "SELECT id FROM accounts.subaccounts WHERE household_id = $1",
      [space.householdId],
    );
    // The known ids at both ends of a list longer than one statement (10 000 ids).
    const pad = (known: readonly string[]) => [
      ...Array.from({ length: 10_000 }, () => randomUUID()),
      ...known,
    ];
    const subaccounts = rows.map((r) => r.id);
    const one = await ledger.latestLiveDates(
      space.householdId,
      "accounts",
      subaccounts,
      "balance-adjustment",
    );
    const many = await ledger.latestLiveDates(
      space.householdId,
      "accounts",
      pad(subaccounts),
      "balance-adjustment",
    );
    expect(many).toEqual(one);
    const accountIds = Object.values(ids);
    expect(await liabilities.forAccounts(space.householdId, pad(accountIds))).toEqual(
      await liabilities.forAccounts(space.householdId, accountIds),
    );
    expect(await liabilities.termsHistories(space.householdId, pad(accountIds))).toEqual(
      await liabilities.termsHistories(space.householdId, accountIds),
    );
  });

  it("NFR-04@accounts FR 1: the batch reads keep to the caller's space", async () => {
    const other = await newSpace();
    const { rows } = await db.owner.query<{ id: string; ledger_account_id: string }>(
      "SELECT id, ledger_account_id FROM accounts.subaccounts WHERE household_id = $1",
      [space.householdId],
    );
    const accountIds = Object.values(ids);
    await expect(
      ledger.balancesOn(other.householdId, [{ accountId: rows[0]!.ledger_account_id, date: TODAY }]),
    ).rejects.toMatchObject({ code: "UNKNOWN_ACCOUNT" });
    const dates = await ledger.latestLiveDates(
      other.householdId,
      "accounts",
      rows.map((r) => r.id),
      "balance-adjustment",
    );
    expect(dates.size).toBe(0);
    expect((await liabilities.forAccounts(other.householdId, accountIds)).size).toBe(0);
    expect((await liabilities.termsHistories(other.householdId, accountIds)).size).toBe(0);
    expect((await liabilities.forAccounts(space.householdId, accountIds)).size).toBeGreaterThan(0);
    expect((await body(other, "/v1/accounts")).items).toEqual([]);
  });
});
