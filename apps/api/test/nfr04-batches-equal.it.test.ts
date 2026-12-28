import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker, type JobStore } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createGoalsServices, createGoalSpends } from "../src/modules/goals/index.ts";
import {
  categorizationRulePorts,
  createCategorizationServices,
} from "../src/modules/categorization/index.ts";
import { rulesTx } from "../src/modules/categorization/adapters/db/rules.ts";
import { categoriesChanged } from "../src/modules/categorization/index.ts";
import { createRule } from "../src/modules/categorization/application/rules.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionRuleTags,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";

/**
 * NFR-04@accounts on a real PostgreSQL, through the real API and the worker's queues: the same actions in two spaces,
 * one handled job by job and one in batches, leave the same categories, tags, audit entries, published events, goal
 * spends and report marks. Synthetic names and amounts.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
testTelemetryForFile();

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const isEnabled = async () => true;
const clock = { now: () => NOW };

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

async function ok<T = { id: string }>(
  space: Space,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
): Promise<T> {
  const headers = {
    origin: WEB,
    ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
  };
  const res = await app.inject({ method, url, headers, ...(body ? { payload: body as object } : {}) });
  expect([200, 201, 204], `${method} ${url} ${res.body}`).toContain(res.statusCode);
  return (res.body === "" ? undefined : res.json()) as T;
}

async function category(space: Space, name: string): Promise<string> {
  const { groups } = await ok<{ groups: { categories: { id: string; name: string }[] }[] }>(
    space,
    "GET",
    "/v1/categories",
  );
  return groups.flatMap((g) => g.categories).find((c) => c.name === name)!.id;
}

/** The jobs each committed batch held, by job name. */
type Batches = [string, number][];

/**
 * The worker of main.ts until nothing is left. `batches` — as wired, noting what each committed batch held; null — the
 * same queues without the batch methods: every job alone, every event enqueued alone.
 */
async function runWorker(householdId: string, batches: Batches | null): Promise<void> {
  const wired = workerQueues(db.databases, { isEnabled });
  const queues = wired.queues.map((queue) => {
    const store: JobStore = { ...queue.store };
    if (batches === null) {
      delete store.completeMany;
      delete store.enqueueMany;
    } else {
      store.completeMany = async (job, owner, limit, work) => {
        let held = 0;
        await queue.store.completeMany!(job, owner, limit, (jobs, q) => {
          held = jobs.length;
          return work(jobs, q);
        });
        batches.push([job.name, held]);
      };
    }
    return { ...queue, store };
  });
  const worker = createWorker({
    queues,
    subscriptions: wired.subscriptions,
    households: async () => [householdId],
    concurrency: 1,
  });
  try {
    for (let i = 0; i < 1000; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) return;
    }
    throw new Error("the queue did not drain");
  } finally {
    await worker.stop();
  }
}

const eur = (amount: string) => ({ amount, currency: "EUR" });
const MERCHANTS = ["SYNTH SILPO", "SYNTH TAXI", "SYNTH SILPO", "SYNTH CAFE"];

/**
 * A rule, a savings account with a goal, twelve purchases entered while no worker runs (so their jobs pile up), two of
 * them spent from the goal and then deleted. Returns everything that must not depend on batching.
 */
async function scenario(batches: Batches | null, ruleTags: string[]) {
  const space = await newSpace();
  const account = await ok(space, "POST", "/v1/accounts", {
    kind: "savings",
    name: "Синтетичний рахунок",
    balance: eur("6000.00"),
    balanceDate: "2026-10-01",
  });
  await ok(space, "POST", "/v1/category-rules", {
    conditions: [{ field: "merchant", operator: "contains", value: "SILPO" }],
    categoryId: await category(space, "Продукти"),
    tags: ruleTags,
  });
  const goal = await ok(space, "POST", "/v1/goals", {
    template: "travel",
    name: "Відпустка",
    target: eur("4000.00"),
    targetDate: "2027-07-01",
    part: { kind: "envelope", accountId: account.id, startAmount: "4000.00" },
  });
  await runWorker(space.householdId, batches);
  const bought: string[] = [];
  for (let i = 0; i < 12; i++) {
    const t = await ok(space, "POST", "/v1/transactions", {
      accountId: account.id,
      amount: eur(`-${i + 1}.00`),
      date: "2026-10-12",
      counterparty: MERCHANTS[i % MERCHANTS.length],
    });
    bought.push(t.id);
  }
  await runWorker(space.householdId, batches);
  await ok(space, "POST", `/v1/goals/${goal.id}/spends`, {
    transactions: [bought[0]!, bought[1]!, bought[2]!].map((transactionId) => ({
      transactionId,
      accountId: account.id,
    })),
  });
  for (const id of [bought[0]!, bought[1]!]) await ok(space, "DELETE", `/v1/transactions/${id}`);
  await runWorker(space.householdId, batches);
  return snapshot(space, bought, [account.id, goal.id]);
}

/** Rows of a statement: `[counterparty, MCC, the bank's category]`. */
const STATEMENT = [
  ["SYNTH SILPO", null, null], // the rule
  ["SYNTH TAXI", "5411", null], // «як раніше», above the dictionary
  ["SYNTH SHOP", null, "Супермаркети"], // the bank's category
  ["SYNTH UNKNOWN", null, null], // nothing
  ["SYNTH MARKET", "5411", null], // the dictionary
  ["SYNTH SILPO", null, null],
] as const;

/**
 * A rule, one category set by hand (the merchant's «як раніше»), then imported rows whose jobs pile up while no worker
 * runs: these go through `applyImportCategories`, which a transaction entered by hand never does. `batches` notes only
 * what the handling of the imported rows held.
 */
async function importScenario(batches: Batches | null) {
  const space = await newSpace();
  const account = await ok(space, "POST", "/v1/accounts", {
    kind: "savings",
    name: "Синтетичний рахунок",
    balance: eur("6000.00"),
    balanceDate: "2026-10-01",
  });
  await ok(space, "POST", "/v1/category-rules", {
    conditions: [{ field: "merchant", operator: "contains", value: "SILPO" }],
    categoryId: await category(space, "Продукти"),
  });
  const entered = async (counterparty: string, amount: string) =>
    (
      await ok(space, "POST", "/v1/transactions", {
        accountId: account.id,
        amount: eur(amount),
        date: "2026-10-12",
        counterparty,
      })
    ).id;
  const byHand = await entered("SYNTH TAXI", "-1.00");
  await runWorker(space.householdId, batches === null ? null : []);
  await ok(space, "PUT", `/v1/transactions/${byHand}/category`, {
    categoryId: await category(space, "Подарунки"),
  });
  await runWorker(space.householdId, batches === null ? null : []);
  const bought = [byHand];
  for (const [i, [counterparty, mcc, bankCategory]] of STATEMENT.entries()) {
    const id = await entered(counterparty, `-${i + 2}.00`);
    // The row as an applied statement leaves it, before its job runs: what the categorization reads of an import.
    await db.owner.query(
      `UPDATE transactions.transactions SET source = 'imported', mcc = $3, bank_category = $4
        WHERE household_id = $1 AND id = $2`,
      [space.householdId, id, mcc, bankCategory],
    );
    bought.push(id);
  }
  await runWorker(space.householdId, batches);
  return snapshot(space, bought, [account.id]);
}

async function snapshot(space: Space, bought: readonly string[], created: readonly string[]) {
  const rows = async (sql: string) => (await db.owner.query(sql, [space.householdId])).rows;
  const { groups } = await ok<{ groups: { categories: { id: string; name: string }[] }[] }>(
    space,
    "GET",
    "/v1/categories",
  );
  const names = new Map(groups.flatMap((g) => g.categories).map((c) => [c.id, c.name]));
  const categories = await rows(
    `SELECT transaction_id, category_id, source FROM categorization.transaction_categories WHERE household_id = $1`,
  );
  const tags = [];
  for (const id of bought.slice(2)) {
    const t = await ok<{ tags: { name: string }[] }>(space, "GET", `/v1/transactions/${id}`);
    tags.push(t.tags.map((x) => x.name));
  }
  // Ids and times differ between spaces by nature: a known id is named by what it stands for, the others are blanked.
  const known = new Map<string, string>([
    ...names,
    ...bought.map((id, i) => [id, `transaction ${i}`] as const),
    ...created.map((id, i) => [id, `created ${i}`] as const),
    [space.householdId, "space"],
    [space.accountId, "user"],
  ]);
  const comparable = (row: object) =>
    JSON.stringify(row)
      .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => known.get(id) ?? "id")
      .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)?/g, "time");
  const entries = await rows(
    `SELECT entity_type, entity_id, action, actor_kind, actor_id, channel, changes
       FROM audit.entries WHERE household_id = $1`,
  );
  const { rows: outboxes } = await db.owner.query<{ schema: string }>(
    `SELECT table_schema AS schema FROM information_schema.tables WHERE table_name = 'outbox_events' ORDER BY 1`,
  );
  const events: string[] = [];
  for (const { schema } of outboxes)
    for (const event of await rows(
      `SELECT event_name, event_version, payload FROM "${schema}".outbox_events WHERE household_id = $1`,
    ))
      events.push(comparable(event));
  // «Categories changed» says nothing but that: one for each transaction that wrote, so a batch publishes one for all
  // its jobs. Every other event is compared one for one.
  const changed = events.filter((e) => e.includes(`"${categoriesChanged.name}"`));
  const others = events.filter((e) => !changed.includes(e));
  const goals = await ok<{ goals: { collected: { amount: string }; spends: unknown[] }[] }>(
    space,
    "GET",
    "/v1/goals",
  );
  return {
    categories: categories
      .map((r) => `${bought.indexOf(r.transaction_id)}:${names.get(r.category_id)}:${r.source}`)
      .sort(),
    tags,
    audit: entries.map(comparable).sort(),
    events: others.sort(),
    categoriesChanged: [...new Set(changed)],
    goals: goals.goals.map((g) => [g.collected.amount, g.spends.length]),
    marks: await rows(
      `SELECT kind, stale_since IS NULL AS current, computed_at IS NULL AS never FROM reports.snapshot_states
        WHERE household_id = $1 ORDER BY kind`,
    ),
  };
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const base = fakeFlags();
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled },
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          walletUsage: [],
          pendingPostings: [],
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
          categories: directory,
          flags: { isEnabled },
          goalSpends: createGoalSpends(db.databases.for("goals")),
        }),
        categories: createCategoriesServices({
          audit,
          clock,
          newId: randomUUID,
          usage: [],
        }),
        categorization: createCategorizationServices({
          transactions: lookup,
          categories: directory,
          audit,
          rules: categorizationRulePorts({
            accounts,
            merchants: createMerchantDirectory(db.databases.for("merchants")),
            inputs: createTransactionRuleInputs(db.databases.for("transactions")),
            tags: createTransactionRuleTags({
              db: db.databases.for("transactions"),
              accounts,
              newId: randomUUID,
              flags: { isEnabled },
            }),
          }),
          scanMax: 2000,
          clock,
        }),
        goals: createGoalsServices({
          accounts,
          ledger,
          transactions: lookup,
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

const held = (batches: Batches, name: string) =>
  Math.max(0, ...batches.filter(([n]) => n === name).map(([, k]) => k));

describe("NFR-04@accounts: batched and job-by-job handling give the same result", () => {
  it("NFR-04@accounts: the same categories, audit entries, goal changes and report marks", async () => {
    const single = await scenario(null, []);
    const batches: Batches = [];
    const inBatches = await scenario(batches, []);
    expect(inBatches).toEqual(single);
    // The scenario did what it compares, and the batched run did batch.
    expect(single.categories).toHaveLength(6);
    expect(single.goals).toEqual([[expect.any(String), 1]]);
    expect(held(batches, "categorization.transaction-created")).toBeGreaterThan(1);
    expect(held(batches, "categorization.audit")).toBeGreaterThan(1);
    expect(held(batches, "reports.entry-recorded")).toBeGreaterThan(1);
    expect(held(batches, "goals.entry-recorded")).toBeGreaterThan(1);
  });

  it("NFR-04@accounts: imported rows get the same categories, audit entries and events", async () => {
    const single = await importScenario(null);
    const batches: Batches = [];
    const inBatches = await importScenario(batches);
    expect(inBatches).toEqual(single);
    expect(single.categories).toEqual([
      "0:Подарунки:manual",
      "1:Продукти:rule",
      "2:Подарунки:merchant",
      "3:Продукти:bank",
      "5:Продукти:dictionary",
      "6:Продукти:rule",
    ]);
    expect(single.audit.length).toBeGreaterThan(single.categories.length);
    expect(single.events.length).toBeGreaterThan(0);
    expect(single.categoriesChanged).toHaveLength(1);
    expect(held(batches, "categorization.transaction-created")).toBeGreaterThan(1);
    expect(held(batches, "categorization.audit")).toBeGreaterThan(1);
  });

  it("NFR-04@accounts: a rule with tags writes through another module, so new transactions are not batched", async () => {
    const single = await scenario(null, ["крихке"]);
    const batches: Batches = [];
    const inBatches = await scenario(batches, ["крихке"]);
    expect(inBatches).toEqual(single);
    expect(single.tags.filter((t) => t.length > 0)).not.toHaveLength(0);
    expect(held(batches, "categorization.transaction-created")).toBeLessThanOrEqual(1);
    expect(held(batches, "reports.entry-recorded")).toBeGreaterThan(1);
  });
});

describe("NFR-04@accounts: when new transactions are not batched", () => {
  /** The answer of the wired handler of «a new transaction» for a batch of the space. */
  async function batchable(space: Space): Promise<boolean> {
    const handler = workerQueues(db.databases, { isEnabled })
      .queues.flatMap((q) => q.handlers)
      .find((h) => h.job.name === "categorization.transaction-created")!;
    const context = {
      id: randomUUID(),
      householdId: space.householdId,
      key: "k",
      payload: { transactionId: randomUUID() },
      attempt: 1,
      signal: new AbortController().signal,
    };
    return db.databases
      .for("categorization")
      .inHousehold(space.householdId, (q) => handler.batchable!([context, context], q));
  }

  const rule = (space: Space, categoryId: string) =>
    db.databases.for("categorization").inHousehold(space.householdId, (q) =>
      createRule(rulesTx(q), {
        householdId: space.householdId,
        actorAccountId: space.accountId,
        id: randomUUID(),
        fields: {
          conditions: [{ field: "merchant", operator: "contains", value: "SYNTH" }],
          accountIds: [],
          categoryId,
          enabled: true,
          tags: [],
        },
      }),
    );

  it("NFR-04@accounts: not while a queued row carries a category of the user's file", async () => {
    const space = await newSpace();
    await rule(space, randomUUID());
    expect(await batchable(space)).toBe(true);
    await db.owner.query(
      `INSERT INTO categorization.jobs (household_id, name, dedupe_key, payload, run_after)
       VALUES ($1, 'categorization.transaction-created', 'file-row', $2::jsonb, now() + interval '1 day')`,
      [space.householdId, JSON.stringify({ transactionId: randomUUID(), fileCategoryId: randomUUID() })],
    );
    expect(await batchable(space)).toBe(false);
    expect(await batchable(await newSpace())).toBe(true);
  });

  it("NFR-04@accounts: not while a rule «Переказ» flags transfers in module transactions", async () => {
    const space = await newSpace();
    const categories = createCategoryDirectory({
      db: db.databases.for("categories"),
      audit,
      newId: randomUUID,
    });
    await rule(space, (await categories.serviceCategory(space.householdId, "transfer"))!.id);
    expect(await batchable(space)).toBe(false);
  });
});
