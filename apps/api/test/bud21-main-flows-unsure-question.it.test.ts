import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { bulkActionsServicesFor, workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationServices,
  createSpaceLearningRows,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import {
  createMerchantDirectory,
  createMerchantsServices,
  createReviewGroupDirectory,
} from "../src/modules/merchants/index.ts";
import {
  createReviewConfirmations,
  createReviewQueueState,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionTexts,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";

/**
 * BUD-21@main-flows FR 13, FR 14 (G7 part 4, server), through the real API on a real PostgreSQL: the question under a
 * row of «До розбору» for a merchant whose unsure rule was not accepted, and its answer «Створити правило». Every name
 * and amount is synthetic; the learning set is made of transactions with the category source «з файлу».
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-17T10:00:00Z");
const REVIEW = "transactions.review";
const RULES = "categorization.rules";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let clockNow = NOW;
const off = new Set<string>();
/** What a request reads of the space's learning set: whole-set reads and the texts sent to the merchants' cleaning. */
const reads = { learning: 0, texts: 0 };
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);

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
      ...(method === "POST" && url.startsWith("/v1/bulk-actions") && !url.endsWith("/preview")
        ? { "idempotency-key": randomUUID() }
        : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

/** Runs the worker until the categorization jobs and the events of the space are done (as bud14-rules.it.test.ts). */
async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 50; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL)
            + (SELECT count(*) FROM categories.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL)
            + (SELECT count(*) FROM accounts.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0].n) === 0) return;
    const worker = createWorker({
      ...workerQueues(db.databases, { isEnabled }),
      households: async () => [householdId],
    });
    try {
      await worker.tick();
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
}

async function createAccount(space: Space, currency = "EUR"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Синтетичний рахунок ${currency}`,
    balance: { amount: "5000.00", currency },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function add(
  space: Space,
  accountId: string,
  amount: string,
  counterparty: string | null,
  extra: { date?: string; currency?: string } = {},
): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: extra.currency ?? "EUR" },
    date: extra.date ?? "2026-11-10",
    ...(counterparty === null ? {} : { counterparty }),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** Stands for the import of a statement file (FR 8): each of `ids` is a new imported transaction in the queue. */
async function queue(space: Space, ids: readonly string[]): Promise<void> {
  await db.owner.query(
    `UPDATE transactions.transactions SET review = 'queued' WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [space.householdId, ids],
  );
}

const categoryIds = new Map<string, Map<string, string>>();
async function category(space: Space, name: string): Promise<string> {
  let ids = categoryIds.get(space.householdId);
  if (!ids) {
    const res = await call(space, "GET", "/v1/categories");
    expect(res.statusCode, res.body).toBe(200);
    ids = new Map(
      (res.json().groups as { categories: { id: string; name: string }[] }[]).flatMap((g) =>
        g.categories.map((c) => [c.name, c.id] as const),
      ),
    );
    categoryIds.set(space.householdId, ids);
  }
  expect(ids.get(name), name).toBeDefined();
  return ids.get(name)!;
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const base = fakeFlags();
  const merchantDirectory = createMerchantDirectory(db.databases.for("merchants"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled },
        authenticate: testAuthenticate,
        // The file makes hundreds of requests from one address within a minute (the default class would answer 429).
        rateLimits: "off",
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx,
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW })),
            now: () => NOW,
          }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: directory,
          flags: { isEnabled },
          duplicates: createDuplicateCheck(),
          categoryOf: createTransactionCategories(db.databases.for("categorization")),
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
          rules: categorizationRulePorts({
            accounts: createAccountDirectory(db.databases.for("accounts")),
            merchants: {
              ...merchantDirectory,
              knownMerchants: (householdId, texts) => {
                reads.texts += texts.length;
                return merchantDirectory.knownMerchants(householdId, texts);
              },
            },
            inputs: createTransactionRuleInputs(db.databases.for("transactions")),
          }),
          clock: { now: () => clockNow },
          flags: { isEnabled },
          reviewRule: {
            groups: createReviewGroupDirectory(
              db.databases.for("merchants"),
              createTransactionTexts(db.databases.for("transactions")),
            ),
            confirmations: createReviewConfirmations(db.databases.for("transactions")),
            queue: createReviewQueueState(db.databases.for("transactions")),
            learning: (() => {
              const rows = createSpaceLearningRows({
                db: db.databases.for("categorization"),
                inputs: createTransactionRuleInputs(db.databases.for("transactions")),
              });
              return (householdId: string) => {
                reads.learning += 1;
                return rows(householdId);
              };
            })(),
          },
        }),
        merchants: createMerchantsServices({
          transactions: createTransactionTexts(db.databases.for("transactions")),
          audit,
          categories: createTransactionCategories(db.databases.for("categorization")),
        }),
        bulkActions: bulkActionsServicesFor(audit, db.databases, { now: () => NOW }, { isEnabled }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

beforeEach(() => {
  clockNow = NOW;
  off.clear();
  reads.learning = 0;
  reads.texts = 0;
});

const QUESTION = (id: string) => `/v1/transaction-review/transactions/${id}/rule-question`;
const ANSWER = (id: string) => `${QUESTION(id)}/create-rule`;

interface Question {
  transactionId: string;
  merchant: string;
  categoryId: string;
  agreeing: number;
  matched: number;
}

/** Past purchases of «Rozetka»: `counts` per category name, each with the source «з файлу»; the date moves on. */
async function history(
  space: Space,
  account: string,
  counts: readonly [string, number][],
  counterparty = "ROZETKA 2001",
): Promise<void> {
  // The categories alternate in time: a run of one category at the end would be a change of habit (FR 5).
  const total = counts.reduce((n, c) => n + c[1], 0);
  const turns = counts
    .flatMap(([name, n]) => Array.from({ length: n }, (_, k) => ({ name, at: ((k + 0.5) * total) / n })))
    .sort((x, y) => x.at - y.at || (x.name < y.name ? -1 : 1))
    .map((t) => t.name);
  for (const [day, name] of turns.entries()) {
    const id = await add(space, account, "-10.00", counterparty, {
      date: `2026-0${1 + Math.floor(day / 28)}-${String(1 + (day % 28)).padStart(2, "0")}`,
    });
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'file')`,
      [space.householdId, id, await category(space, name)],
    );
  }
}

async function queued(space: Space, account: string, counterparty = "ROZETKA 2001"): Promise<string> {
  const id = await add(space, account, "-2499.00", counterparty, { date: "2026-11-10" });
  await queue(space, [id]);
  return id;
}

/** An unsure merchant: 12 of 20 past purchases in «Продукти», 8 in «Кафе і ресторани»; a new one is queued. */
async function unsure(space: Space): Promise<{ account: string; id: string }> {
  const account = await createAccount(space);
  await history(space, account, [
    ["Продукти", 12],
    ["Кафе і ресторани", 8],
  ]);
  return { account, id: await queued(space, account) };
}

const ruleList = async (space: Space) =>
  (await call(space, "GET", "/v1/category-rules")).json().items as {
    id: string;
    categoryId: string;
    conditions: { field: string; operator: string; value: string }[];
  }[];

describe("BUD-21@main-flows FR 13: the question under a row of «До розбору»", () => {
  it("BUD-21@main-flows FR 13: a new transaction of an unsure merchant gets the most frequent category as the proposal with «в 12 з 20»; purchases not «з файлу» do not count", async () => {
    const space = await newSpace();
    const { account, id } = await unsure(space);
    const manual = await add(space, account, "-10.00", "ROZETKA 2001", { date: "2026-11-01" });
    await call(space, "PUT", `/v1/transactions/${manual}/category`, {
      categoryId: await category(space, "Пальне"),
    });
    const res = await call(space, "GET", QUESTION(id));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json() as Question).toEqual({
      transactionId: id,
      merchant: "Rozetka",
      categoryId: await category(space, "Продукти"),
      agreeing: 12,
      matched: 20,
    });
  });

  it("BUD-21@main-flows FR 13: no question for a confident merchant, a merchant under 40 %, a transaction outside the queue or one of another space", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const account = await createAccount(space);
    await history(space, account, [["Продукти", 20]], "SILPO 1099");
    expect((await call(space, "GET", QUESTION(await queued(space, account, "SILPO 1099")))).statusCode).toBe(
      404,
    );
    await history(space, account, [
      ["Продукти", 7],
      ["Кафе і ресторани", 7],
      ["Пальне", 7],
    ]);
    expect((await call(space, "GET", QUESTION(await queued(space, account)))).statusCode).toBe(404);
    const mine = await unsure(space);
    // Not in the queue any more: no question.
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [
      mine.id,
    ]);
    expect((await call(space, "GET", QUESTION(mine.id))).statusCode).toBe(404);
    expect((await call(other, "GET", QUESTION(mine.id))).statusCode).toBe(404);
  });

  it("BUD-21@main-flows FR 13: a merchant that has a rule already has no question", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    const made = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "equals", value: "Rozetka" }],
      categoryId: await category(space, "Дім"),
    });
    expect(made.statusCode, made.body).toBe(201);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(404);
  });

  it("BUD-21@main-flows FR 13: the question is only in «До розбору» — the transaction itself and the counter carry none", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    expect(JSON.stringify((await call(space, "GET", `/v1/transactions/${id}`)).json())).not.toMatch(
      /question/i,
    );
    expect(JSON.stringify((await call(space, "GET", "/v1/transaction-review")).json())).not.toMatch(
      /question|decision/i,
    );
  });
});

describe("BUD-21@main-flows FR 13: the cost of the question", () => {
  /** Adds `n` more purchases of other merchants to the learning set in one statement (real PostgreSQL, 5 000 rows). */
  async function grow(space: Space, from: string, n: number): Promise<void> {
    const groceries = await category(space, "Продукти");
    await db.owner.query(
      `WITH t AS (SELECT * FROM transactions.transactions WHERE household_id = $1 AND id = $2),
            ins AS (
              INSERT INTO transactions.transactions
                (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, source, status)
              SELECT $1, gen_random_uuid(), t.account_id, t.subaccount_id, -5, 'EUR',
                     date '2025-01-01' + (g % 300), 'SHOP ' || (g % 60) || ' KYIV', 'manual', 'posted'
                FROM t, generate_series(1, $3::int) g
              RETURNING id)
       INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       SELECT $1, id, $4, 'file' FROM ins`,
      [space.householdId, from, n, groceries],
    );
  }

  it("BUD-21@main-flows FR 13: the question of a space with 5 000 learning rows reads the set once, then the next requests read none and clean only the transaction's own texts", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    await grow(space, id, 5000);
    const first = await call(space, "GET", QUESTION(id));
    expect(first.statusCode, first.body).toBe(200);
    expect(reads.learning).toBe(1);
    expect(reads.texts).toBeGreaterThan(5000);
    reads.learning = 0;
    reads.texts = 0;
    for (let i = 0; i < 3; i++) {
      const again = await call(space, "GET", QUESTION(id));
      expect(again.json()).toEqual(first.json());
    }
    expect(reads.learning).toBe(0);
    // Only the transaction's own two texts (counterparty, description) go to the cleaning, per request.
    expect(reads.texts).toBeLessThanOrEqual(3 * 2);
  });

  it("BUD-21@main-flows FR 13, SEC: a space whose learning set is over the row limit is never kept — every request reads it again, a set at the limit is kept", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    await grow(space, id, 10_000 - 20);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    expect(reads.learning).toBe(1);
    await grow(space, id, 1);
    for (let i = 0; i < 2; i++) expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    expect(reads.learning).toBe(3);
  });

  it("BUD-21@main-flows FR 13, SEC: a set that grows over the row limit drops the space's kept set — the same change token afterwards reads it again", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    await grow(space, id, 10_000 - 20);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    await grow(space, id, 1);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    expect(reads.learning).toBe(2);
    // The added row goes again: the count and the last change are back to the kept set's token.
    await db.owner.query(
      `DELETE FROM categorization.transaction_categories
        WHERE household_id = $1 AND source = 'file'
          AND updated_at = (SELECT max(updated_at) FROM categorization.transaction_categories
                             WHERE household_id = $1 AND source = 'file')`,
      [space.householdId],
    );
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    expect(reads.learning).toBe(3);
  });

  it("BUD-21@main-flows FR 13: a new «з файлу» category of the space, or the end of the 30 seconds, reads the set again; the answer always reads it", async () => {
    const space = await newSpace();
    const { account, id } = await unsure(space);
    expect((await call(space, "GET", QUESTION(id))).json().matched).toBe(20);
    expect(reads.learning).toBe(1);
    // Another purchase «з файлу»: the next question counts it at once.
    const more = await add(space, account, "-10.00", "ROZETKA 2001", { date: "2026-02-01" });
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'file')`,
      [space.householdId, more, await category(space, "Продукти")],
    );
    const counted = await call(space, "GET", QUESTION(id));
    expect([counted.json().agreeing, counted.json().matched]).toEqual([13, 21]);
    expect(reads.learning).toBe(2);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    expect(reads.learning).toBe(2);
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
    try {
      expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    } finally {
      later.mockRestore();
    }
    expect(reads.learning).toBe(3);
    expect((await call(space, "POST", ANSWER(id), {})).statusCode).toBe(200);
    expect(reads.learning).toBe(4);
  });

  it("BUD-21@main-flows FR 13, SEC: the memory is per space — another space with the same history reads its own set, and cannot ask about the first space's transaction", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const mine = await unsure(space);
    expect((await call(space, "GET", QUESTION(mine.id))).json().matched).toBe(20);
    const theirs = await unsure(other);
    await db.owner.query(
      `DELETE FROM categorization.transaction_categories WHERE household_id = $1 AND transaction_id IN (
         SELECT id FROM transactions.transactions WHERE household_id = $1 ORDER BY id LIMIT 5)`,
      [other.householdId],
    );
    const reply = await call(other, "GET", QUESTION(theirs.id));
    expect(reply.json().matched).toBeLessThan(20);
    expect((await call(other, "GET", QUESTION(mine.id))).statusCode).toBe(404);
    expect(
      (await call(other, "GET", QUESTION(mine.id), undefined, { role: "viewer", scoped: true })).statusCode,
    ).toBe(404);
  });

  it("BUD-21@main-flows FR 13, SEC: the memory is keyed by the space — two spaces with the same change token of their «з файлу» categories each get their own question", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const mine = await unsure(space);
    const theirs = await unsure(other);
    // The same count and the same last change in both spaces: the token alone cannot tell them apart.
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET updated_at = timestamptz '2026-01-01 00:00:00+00'
        WHERE household_id = ANY($1::uuid[]) AND source = 'file'`,
      [[space.householdId, other.householdId]],
    );
    const first = await call(space, "GET", QUESTION(mine.id));
    expect(first.statusCode, first.body).toBe(200);
    const reply = await call(other, "GET", QUESTION(theirs.id));
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.json()).toEqual({
      transactionId: theirs.id,
      merchant: "Rozetka",
      categoryId: await category(other, "Продукти"),
      agreeing: 12,
      matched: 20,
    });
    expect(reads.learning).toBe(2);
  });

  it("BUD-21@main-flows FR 13, SEC: the answer never uses the memory — a change the change token does not see still reaches «Створити правило» at once", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    // Every past purchase now «Продукти», with the same count and the same last change: the memory still holds 12 of 20.
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET category_id = $2, updated_at = updated_at
        WHERE household_id = $1 AND source = 'file'`,
      [space.householdId, await category(space, "Продукти")],
    );
    const answer = await call(space, "POST", ANSWER(id), {});
    expect(answer.statusCode, answer.body).toBe(404);
    expect(await ruleList(space)).toEqual([]);
  });
});

describe("BUD-21@main-flows FR 13: the checks before the question", () => {
  it("BUD-21@main-flows FR 13: a disabled rule of the merchant does not answer the question; the answer makes an enabled one", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    const groceries = await category(space, "Продукти");
    const made = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "equals", value: "Rozetka" }],
      categoryId: groceries,
    });
    expect(made.statusCode, made.body).toBe(201);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(404);
    const off_ = await call(space, "PATCH", `/v1/category-rules/${made.json().id}`, { enabled: false });
    expect(off_.statusCode, off_.body).toBe(200);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(200);
    const answer = await call(space, "POST", ANSWER(id), {});
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json().created).toBe(true);
    expect(answer.json().ruleId).not.toBe(made.json().id);
  });

  it("BUD-21@main-flows FR 13: a side of a transfer has no question and no answer", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    await db.owner.query(
      `UPDATE transactions.transactions SET transfer_id = gen_random_uuid() WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(404);
    expect((await call(space, "POST", ANSWER(id), {})).statusCode).toBe(404);
    expect(await ruleList(space)).toEqual([]);
  });

  it("BUD-21@main-flows FR 14: a split transaction has no question and no answer", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    await db.owner.query(
      `UPDATE transactions.transactions SET split_mode = 'categories' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(404);
    expect((await call(space, "POST", ANSWER(id), {})).statusCode).toBe(404);
    expect(await ruleList(space)).toEqual([]);
  });

  it("BUD-21@main-flows FR 13, SEC: a hidden transaction, confirmed or not, has no question and no answer", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true, review = 'confirmed' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(404);
    expect((await call(space, "POST", ANSWER(id), {})).statusCode).toBe(404);
    expect(await ruleList(space)).toEqual([]);
  });
});

describe("BUD-21@main-flows FR 14: no hint waits for a decision", () => {
  it("BUD-21@main-flows FR 14: an unsure merchant leaves no rule and nothing stored while the question is open", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    const first = await call(space, "GET", QUESTION(id));
    const second = await call(space, "GET", QUESTION(id));
    expect(second.json()).toEqual(first.json());
    expect(await ruleList(space)).toEqual([]);
  });
});

describe("BUD-21@main-flows FR 13: «Створити правило»", () => {
  it("BUD-21@main-flows FR 13: makes «Мерчант дорівнює Rozetka» → «Продукти» once; a second answer finds it", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    const groceries = await category(space, "Продукти");
    const first = await call(space, "POST", ANSWER(id), {});
    expect(first.statusCode, first.body).toBe(200);
    const made = (await ruleList(space)).filter((r) => r.categoryId === groceries);
    expect(made).toHaveLength(1);
    expect(made[0]!.conditions).toEqual([{ field: "merchant", operator: "equals", value: "Rozetka" }]);
    expect(first.json()).toEqual({ ruleId: made[0]!.id, created: true });
    const again = await call(space, "POST", ANSWER(id), {});
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toEqual({ ruleId: made[0]!.id, created: false });
    expect(await ruleList(space)).toHaveLength(1);
    // The question is answered: it is not asked again.
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(404);
  });

  it("BUD-21@main-flows FR 13, AC18: the answer works for a transaction just confirmed (out of the queue); another space's or one with no question still gets 404", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const { account, id } = await unsure(space);
    // «Підтвердити» was pressed after the question was read: the transaction left «До розбору».
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [id]);
    expect((await call(space, "GET", QUESTION(id))).statusCode).toBe(404);
    expect((await call(other, "POST", ANSWER(id), {})).statusCode).toBe(404);
    expect(await ruleList(space)).toEqual([]);
    const answer = await call(space, "POST", ANSWER(id), {});
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json().created).toBe(true);
    expect(await ruleList(space)).toHaveLength(1);
    // A confident merchant has no question, confirmed or not.
    const calm = await queued(space, account, "SILPO 1099");
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [calm]);
    expect((await call(space, "POST", ANSWER(calm), {})).statusCode).toBe(404);
    expect(await ruleList(space)).toHaveLength(1);
  });

  it("BUD-21@main-flows FR 13, AC18: the person chose another category in the row — the question asks about it with «в 8 з 20», and «Створити правило» after «Підтвердити» makes the rule for it", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    const cafes = await category(space, "Кафе і ресторани");
    const res = await call(space, "GET", `${QUESTION(id)}?categoryId=${cafes}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json() as Question).toEqual({
      transactionId: id,
      merchant: "Rozetka",
      categoryId: cafes,
      agreeing: 8,
      matched: 20,
    });
    // The most frequent category chosen explicitly is the same question as none chosen.
    const groceries = await category(space, "Продукти");
    const same = await call(space, "GET", `${QUESTION(id)}?categoryId=${groceries}`);
    expect(same.json()).toEqual((await call(space, "GET", QUESTION(id))).json());
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [id]);
    const answer = await call(space, "POST", ANSWER(id), { categoryId: cafes });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json().created).toBe(true);
    const rules = await ruleList(space);
    expect(rules.map((r) => [r.categoryId, r.conditions])).toEqual([
      [cafes, [{ field: "merchant", operator: "equals", value: "Rozetka" }]],
    ]);
  });

  it("BUD-21@main-flows FR 13, AC18: a chosen category the merchant never had, another space's or an unknown one has no question and no rule; a malformed one — 400", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const { id } = await unsure(space);
    const fuel = await category(space, "Пальне");
    const foreign = await category(other, "Кафе і ресторани");
    for (const categoryId of [fuel, foreign, randomUUID()]) {
      expect(
        (await call(space, "GET", `${QUESTION(id)}?categoryId=${categoryId}`)).statusCode,
        categoryId,
      ).toBe(404);
      expect((await call(space, "POST", ANSWER(id), { categoryId })).statusCode, categoryId).toBe(404);
    }
    expect((await call(space, "GET", `${QUESTION(id)}?categoryId=not-an-id`)).statusCode).toBe(400);
    expect((await call(space, "POST", ANSWER(id), { categoryId: "not-an-id" })).statusCode).toBe(400);
    expect((await call(space, "POST", ANSWER(id), { categoryId: fuel, other: 1 })).statusCode).toBe(400);
    expect(await ruleList(space)).toEqual([]);
  });

  it("BUD-21@main-flows FR 13: two answers at the same time make one rule, and a rule made at the same time by hand does not block them", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    const [a, b, hand] = await Promise.all([
      call(space, "POST", ANSWER(id), {}),
      call(space, "POST", ANSWER(id), {}),
      call(space, "POST", "/v1/category-rules", {
        conditions: [{ field: "merchant", operator: "equals", value: "Other" }],
        categoryId: await category(space, "Дім"),
      }),
    ]);
    expect([a.statusCode, b.statusCode, hand.statusCode], `${a.body} ${b.body} ${hand.body}`).toEqual([
      200, 200, 201,
    ]);
    expect([a.json().created, b.json().created].sort()).toEqual([false, true]);
    expect(a.json().ruleId).toBe(b.json().ruleId);
    expect(await ruleList(space)).toHaveLength(2);
  });

  it("BUD-21@main-flows FR 13, SEC: the answer reads the space's rules only under the rules lock — two answers queued behind a held lock make one rule", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    // Another change of the space's rules holds the lock: both answers derive their question and then wait for it.
    await db.owner.query("BEGIN");
    type Reply = Awaited<ReturnType<typeof call>>;
    let answers: Promise<[Reply, Reply]>;
    try {
      await db.owner.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('categorization.rules:' || $1, 0))`,
        [space.householdId],
      );
      answers = Promise.all([call(space, "POST", ANSWER(id), {}), call(space, "POST", ANSWER(id), {})]);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await db.owner.query("COMMIT");
    } catch (error) {
      await db.owner.query("ROLLBACK");
      throw error;
    }
    const [a, b] = await answers;
    expect([a.statusCode, b.statusCode], `${a.body} ${b.body}`).toEqual([200, 200]);
    expect([a.json().created, b.json().created].sort()).toEqual([false, true]);
    expect(a.json().ruleId).toBe(b.json().ruleId);
    expect(await ruleList(space)).toHaveLength(1);
  });

  it("BUD-21@main-flows FR 13: the answer needs the write permission; no question — 404; another space's transaction — 404; a malformed id — 400", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const { id } = await unsure(space);
    const scoped = { role: "editor", scoped: true };
    expect((await call(space, "POST", ANSWER(id), {}, { role: "viewer" })).statusCode).toBe(403);
    expect((await call(space, "POST", ANSWER(id), {}, scoped)).statusCode).toBe(403);
    expect((await call(other, "POST", ANSWER(id), {})).statusCode).toBe(404);
    expect((await call(space, "POST", ANSWER(randomUUID()), {})).statusCode).toBe(404);
    expect((await call(space, "POST", ANSWER("not-an-id"), {})).statusCode).toBe(400);
    expect(await ruleList(space)).toEqual([]);
  });

  it("BUD-21@main-flows FR 13: the question is read by a viewer, not by a scoped member; the routes are behind the release flags", async () => {
    const space = await newSpace();
    const { id } = await unsure(space);
    expect((await call(space, "GET", QUESTION(id), undefined, { role: "viewer" })).statusCode).toBe(200);
    expect(
      (await call(space, "GET", QUESTION(id), undefined, { role: "editor", scoped: true })).statusCode,
    ).toBe(404);
    for (const flag of [REVIEW, RULES]) {
      off.add(flag);
      expect((await call(space, "GET", QUESTION(id))).statusCode, flag).toBe(404);
      expect((await call(space, "POST", ANSWER(id), {})).statusCode, flag).toBe(404);
      off.delete(flag);
    }
    expect(await ruleList(space)).toEqual([]);
  });
});
