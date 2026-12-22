import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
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
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountList,
  createAccountsServices,
  type AccountDirectory,
} from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createBudgetServices } from "../src/modules/budget/index.ts";
import {
  createDuplicateCandidates,
  createImportedTransactions,
  createBudgetTransactions,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
  type ImportedRowInput,
} from "../src/modules/transactions/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
} from "../src/modules/duplicate-matching/index.ts";

/**
 * BUD-13@import FR 11, FR 12, EC 4 and FLW-19@import FR 9, FR 10, EC 1, through the real API, the real import write and
 * worker on a real PostgreSQL: what a bank's later statement does to a transaction (another amount under a split, a
 * cancellation) and what hiding and «Очікує» do to the balance, the budget and the comparison report. Every name and
 * amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let directory: AccountDirectory;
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

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    for (let i = 0; i < 20; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

async function createAccount(space: Space, amount: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Синтетичний EUR ${randomUUID().slice(0, 6)}`,
    balance: { amount, currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

type RowExtra = Partial<
  Pick<
    ImportedRowInput,
    "bankStatus" | "replaces" | "reverts" | "ifUnlinked" | "description" | "counterparty"
  >
>;

/** One write of the import's apply step (module transactions' `createImportedTransactions`) of one synthetic row. */
function writeRow(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  extra: RowExtra = {},
  ids: { batchId: string; attemptId: string; fileId: string } = newIds(),
) {
  return createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
  }).write(
    space.householdId,
    {
      batchId: ids.batchId,
      attemptId: ids.attemptId,
      actorId: space.accountId,
      accountIds: [accountId],
      fileIds: [ids.fileId],
    },
    async (context) => {
      await context.create([
        {
          fileId: ids.fileId,
          row: 1,
          accountId,
          amount: Money.of(amount, "EUR"),
          date,
          description: "SYNTH HOTEL",
          counterparty: "SYNTH HOTEL",
          balanceAfter: null,
          ...extra,
        },
      ]);
      return { imported: 1 };
    },
  );
}

const newIds = () => ({ batchId: randomUUID(), attemptId: randomUUID(), fileId: randomUUID() });

async function rowsOf(householdId: string) {
  const { rows } = await db.owner.query<{
    id: string;
    amount: string;
    status: string;
    hidden: boolean;
    review: string | null;
    merged_into: string | null;
    split_needs_review: boolean;
  }>(
    `SELECT id, trim_scale(amount)::text AS amount, status, hidden, review, merged_into, split_needs_review
       FROM transactions.transactions WHERE household_id = $1 ORDER BY created_at, id`,
    [householdId],
  );
  return rows;
}

async function imported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  extra: RowExtra = {},
): Promise<string> {
  const ids = newIds();
  await writeRow(space, accountId, amount, date, extra, ids);
  await runWorker(space.householdId);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2`,
    [space.householdId, ids.fileId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

const balance = async (space: Space, accountId: string) =>
  (await call(space, "GET", `/v1/accounts/${accountId}`)).json().currencies[0].balance.amount as string;

/** The live journal entries of the space from the transactions module, by the transaction they are of. */
async function liveEntriesOf(householdId: string): Promise<string[]> {
  const { rows } = await db.owner.query<{ source_id: string }>(
    `SELECT e.source_id FROM ledger.entries e
      WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id
                          AND r.reverses_entry_id = e.id)
      ORDER BY e.recorded_at`,
    [householdId],
  );
  return rows.map((r) => r.source_id);
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  directory = createAccountDirectory(db.databases.for("accounts"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const categories = createCategoryDirectory({
    db: db.databases.for("categories"),
    audit,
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
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: directory,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories,
          flags: fakeFlags(),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        duplicateMatching: createDuplicateMatchingServices({
          candidates: createDuplicateCandidates(db.databases.for("transactions")),
        }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => fx.rates(requests),
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
        }),
        budget: createBudgetServices({
          planEnabled: async () => true,
          categories,
          accounts: createAccountList(db.databases.for("accounts")),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories,
          audit,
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

async function spentOf(space: Space) {
  const view = (await call(space, "GET", "/v1/budget/periods/2026-10")).json() as {
    outsidePlan: { total: { amount: string } | null };
  };
  const compare = (await call(space, "GET", "/v1/budget/compare?type=month&period=2026-10")).json() as {
    expenses: { overall: { current: { amount: string }; transactions: { current: number } } };
  };
  return {
    outside: Number(view.outsidePlan.total?.amount ?? 0),
    compare: Number(compare.expenses.overall.current.amount),
    count: compare.expenses.overall.transactions.current,
  };
}

async function setup() {
  const space = await newSpace();
  const account = await createAccount(space, "100.00");
  const budget = await call(space, "POST", "/v1/budget", { firstPeriod: "2026-10" });
  expect(budget.statusCode, budget.body).toBe(201);
  return { space, account };
}

async function expenseCategories(space: Space): Promise<[string, string]> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const groups = res.json().groups as { kind: string; categories: { id: string }[] }[];
  const items = groups.filter((g) => g.kind === "expense").flatMap((g) => g.categories);
  return [items[0]!.id, items[1]!.id];
}

/** A «в обробці» row of −30,00 the person split 10 + 20 and confirmed. */
async function splitProcessing() {
  const { space, account } = await setup();
  const held = await imported(space, account, "-30.00", "2026-10-10", { bankStatus: "processing" });
  const [a, b] = await expenseCategories(space);
  const split = await call(space, "POST", `/v1/transactions/${held}/split`, {
    mode: "categories",
    parts: [
      { categoryId: a, amount: "-10.00" },
      { categoryId: b, amount: "-20.00" },
    ],
  });
  expect(split.statusCode, split.body).toBe(200);
  const confirmed = await call(space, "POST", `/v1/transactions/${held}/review/confirm`, {
    version: split.json().version,
  });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  await runWorker(space.householdId);
  return { space, account, held };
}

const completes = (held: string, amount = "-30.00") => ({
  replaces: { transactionId: held, amount: Money.of(amount, "EUR") },
  ifUnlinked: "skip" as const,
});

const queueIds = async (space: Space) =>
  (await call(space, "GET", "/v1/transactions?filter=review.eq:queued"))
    .json()
    .items.map((i: { id: string }) => i.id) as string[];

describe("BUD-13@import FR 12: a later statement changes the amount of a split transaction", () => {
  it("BUD-13@import FR 12, EC 4: the split stays, marked «потребує перегляду», and the transaction is back in «До розбору» though it was confirmed; one operation in the balance, budget and report", async () => {
    const { space, account, held } = await splitProcessing();
    expect(await balance(space, account)).toBe("70");
    expect(await spentOf(space)).toEqual({ outside: 30, compare: 30, count: 2 });

    const ids = newIds();
    const [first, second] = await Promise.all([
      writeRow(space, account, "-30.10", "2026-10-11", completes(held), ids),
      writeRow(space, account, "-30.10", "2026-10-11", completes(held), ids),
    ]);
    expect([first.first, second.first].sort()).toEqual([false, true]);
    await runWorker(space.householdId);
    expect((await writeRow(space, account, "-30.10", "2026-10-11", completes(held), ids)).first).toBe(false);
    await runWorker(space.householdId);

    const shown = (await rowsOf(space.householdId)).filter((r) => !r.hidden);
    expect(shown.map((r) => [r.amount, r.review, r.split_needs_review])).toEqual([["-30.1", "queued", true]]);
    expect(await queueIds(space)).toEqual([shown[0]!.id]);
    const view = (await call(space, "GET", `/v1/transactions/${shown[0]!.id}`)).json();
    expect(view.split.needsReview).toBe(true);
    expect(view.split.parts.map((p: { amount: { amount: string } }) => p.amount.amount)).toEqual([
      "-10",
      "-20",
    ]);
    expect(await balance(space, account)).toBe("69.9");
    expect(await liveEntriesOf(space.householdId)).toEqual([shown[0]!.id]);
    // BUD-01 FR 6: until the person saves the split again, the budget and the report count its parts as saved.
    expect(await spentOf(space)).toEqual({ outside: 30, compare: 30, count: 2 });
  });

  it("BUD-13@import FR 12: the same amount leaves the split and the confirmation as they were", async () => {
    const { space, account, held } = await splitProcessing();
    await writeRow(space, account, "-30.00", "2026-10-11", completes(held));
    await runWorker(space.householdId);
    const shown = (await rowsOf(space.householdId)).filter((r) => !r.hidden);
    expect(shown.map((r) => [r.amount, r.review, r.split_needs_review])).toEqual([
      ["-30", "confirmed", false],
    ]);
    expect(await queueIds(space)).toEqual([]);
    expect(await balance(space, account)).toBe("70");
  });
});

describe("FLW-19@import: what the bank cancels, what is hidden, what waits", () => {
  it("FLW-19@import EC 1, FR 9: a transaction the bank cancelled is hidden and reversed by the system — out of the balance, the budget and the report, with its audit entries; asked twice and at once, reversed once", async () => {
    const { space, account } = await setup();
    const held = await imported(space, account, "-30.00", "2026-10-10", { bankStatus: "processing" });
    expect(await balance(space, account)).toBe("70");
    expect(await spentOf(space)).toEqual({ outside: 30, compare: 30, count: 1 });

    const cancels = {
      reverts: { transactionId: held, amount: Money.of("-30.00", "EUR") },
      ifUnlinked: "skip" as const,
    };
    const one = newIds();
    const writes = await Promise.all([
      writeRow(space, account, "-30.00", "2026-10-10", cancels, one),
      writeRow(space, account, "-30.00", "2026-10-10", cancels),
    ]);
    expect(writes.map((w) => w.first)).toEqual([true, true]);
    await runWorker(space.householdId);
    await writeRow(space, account, "-30.00", "2026-10-10", cancels, one);
    await runWorker(space.householdId);

    const rows = await rowsOf(space.householdId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.hidden)).toEqual([true, true]);
    expect(await balance(space, account)).toBe("100");
    expect(await liveEntriesOf(space.householdId)).toEqual([]);
    expect(await spentOf(space)).toEqual({ outside: 0, compare: 0, count: 0 });
    expect((await call(space, "GET", "/v1/transactions")).json().items).toEqual([]);
    const log = await audit.entriesFor(space.householdId, { type: "transactions.transaction", id: held });
    expect(log.flatMap((e) => e.changes.map((c) => c.field))).toEqual(
      expect.arrayContaining(["hidden", "mergedInto"]),
    );
  });

  it("FLW-19@import FR 9: an imported technical record is hidden, not deleted — out of the budget and the report, still in the balance, audited once however often and at once it is asked", async () => {
    const { space, account } = await setup();
    const id = await imported(space, account, "-30.00", "2026-10-10");
    expect(await spentOf(space)).toEqual({ outside: 30, compare: 30, count: 1 });
    const hidden = await Promise.all([
      call(space, "POST", `/v1/transactions/${id}/hide`),
      call(space, "DELETE", `/v1/transactions/${id}`),
    ]);
    for (const res of hidden) expect(res.statusCode, res.body).toBeLessThan(300);
    expect((await call(space, "POST", `/v1/transactions/${id}/hide`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect((await rowsOf(space.householdId)).map((r) => [r.id, r.hidden])).toEqual([[id, true]]);
    expect(await spentOf(space)).toEqual({ outside: 0, compare: 0, count: 0 });
    expect(await balance(space, account)).toBe("70");
    expect(await liveEntriesOf(space.householdId)).toEqual([id]);
    const log = await audit.entriesFor(space.householdId, { type: "transactions.transaction", id });
    expect(log.filter((e) => e.changes.some((c) => c.field === "hidden"))).toHaveLength(1);
  });

  it("FLW-19@import FR 10: an «Очікує» transaction changes the balance only once posted, and only once", async () => {
    const { space, account } = await setup();
    const created = await call(space, "POST", "/v1/transactions", {
      accountId: account,
      amount: { amount: "-30.00", currency: "EUR" },
      date: "2026-10-10",
      status: "pending",
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id as string;
    await runWorker(space.householdId);
    expect(await balance(space, account)).toBe("100");
    expect(await liveEntriesOf(space.householdId)).toEqual([]);

    const post = () => call(space, "PATCH", `/v1/transactions/${id}`, { status: "posted" });
    for (const res of await Promise.all([post(), post()])) expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect(await balance(space, account)).toBe("70");
    expect(await liveEntriesOf(space.householdId)).toEqual([id]);
  });
});

describe("BUD-13@import FR 11: another space's transaction answers as an unknown one", () => {
  it("BUD-13@import FR 11: every attribute route answers a user of another space exactly as for an unknown id, and nothing changes", async () => {
    const { space, account } = await setup();
    const id = await imported(space, account, "-30.00", "2026-10-10");
    const stranger = await setup();
    const [a, b] = await expenseCategories(stranger.space);
    const routes = [
      ["GET", "", undefined],
      ["GET", "/history", undefined],
      ["GET", "/provenance", undefined],
      ["PATCH", "", { counterparty: "чуже" }],
      ["PATCH", "/attributes", { note: "чуже", tags: ["чуже"] }],
      ["PUT", "/one-off", { oneOff: true }],
      [
        "POST",
        "/split",
        {
          mode: "categories",
          parts: [
            { categoryId: a, amount: "-10.00" },
            { categoryId: b, amount: "-20.00" },
          ],
        },
      ],
      ["DELETE", "/split", undefined],
      ["POST", "/hide", undefined],
      ["POST", "/show", undefined],
      ["POST", "/review/confirm", { version: 1 }],
      ["DELETE", "", undefined],
    ] as const;
    const answer = async (target: string, [method, path, body]: (typeof routes)[number]) => {
      const res = await call(stranger.space, method, `/v1/transactions/${target}${path}`, body);
      const problem = res.json() as Record<string, unknown>;
      for (const field of ["requestId", "traceId", "instance"]) delete problem[field];
      return { status: res.statusCode, problem };
    };
    const before = await rowsOf(space.householdId);
    for (const route of routes) {
      const foreign = await answer(id, route);
      expect(foreign.status, `${route[0]} ${route[1]} ${JSON.stringify(foreign.problem)}`).toBe(404);
      expect(foreign, `${route[0]} ${route[1]}`).toEqual(await answer(randomUUID(), route));
    }
    const sum = async (ids: string[]) =>
      (await call(stranger.space, "POST", "/v1/transactions/selection-summary", { ids })).json();
    expect(await sum([id])).toEqual(await sum([randomUUID()]));
    expect(await sum([id])).toMatchObject({ count: 0 });
    expect(await rowsOf(space.householdId)).toEqual(before);

    // A scoped member: «Транзакції» are closed, so an existing transaction answers as an unknown one.
    for (const route of routes) {
      const [method, path, body] = route;
      const scoped = async (target: string) => {
        const res = await call(space, method, `/v1/transactions/${target}${path}`, body, {
          role: "editor",
          scoped: true,
        });
        return { status: res.statusCode, code: (res.json() as { code?: string }).code };
      };
      const known = await scoped(id);
      expect([403, 404], `${method} ${path}`).toContain(known.status);
      expect(known, `${method} ${path}`).toEqual(await scoped(randomUUID()));
    }
    expect(await rowsOf(space.householdId)).toEqual(before);
  });
});
