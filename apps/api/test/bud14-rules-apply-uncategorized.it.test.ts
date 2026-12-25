import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { schedulerDailyTasks, workerQueues } from "../src/wiring.ts";
import { leakText } from "./leak-text.ts";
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
  createCategorizationCategoryUsage,
  createCategorizationServices,
} from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createTransactionCategoryUsage,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionRuleTags,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";

/**
 * BUD-14@poc FR 18 (wave 2 row 244): «Застосувати правила до транзакцій без категорії» — all the enabled rules by
 * priority (first match per attribute, as for new transactions) over the transactions that have no category; a manual
 * category stays; up to 500 at once, the rest in the background with progress; «Відмінити» for 7 days restores only what
 * the run changed and nobody changed since; one run at a time, a retry changes nothing more, the space's scope, the
 * permissions, the audit entry, a dead background part. Every name and amount is synthetic; the clock is injected.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
/** A scoped member: no write permission (403); «Транзакції» closed by the visibility policy (reads 404). */
const SCOPED = { role: "editor", scoped: true };
testTelemetryForFile();

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let now = NOW;
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Principal {
  role?: string;
  scoped?: boolean;
}

interface RuleBody {
  id: string;
  position: number;
  categoryId: string;
  tags: string[];
}

interface RunBody {
  id: string;
  status: "running" | "completed" | "undoing" | "undone";
  background: boolean;
  count: number;
  processed: number;
  changed: number;
  skipped: { manual: number; unchanged: number; unavailable: number };
  truncated: boolean;
  undo: { available: boolean; until: string | null; restored: number; notRestored: number };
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
  principal: Principal = {},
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

async function category(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function createAccount(space: Space, name = "Синтетичний рахунок"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name,
    balance: { amount: "50000.00", currency: "EUR" },
    balanceDate: "2025-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function purchase(
  space: Space,
  accountId: string,
  counterparty: string,
  amount = "-59.99",
  date = "2026-10-15",
): Promise<string> {
  const t = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty,
  });
  expect(t.statusCode, t.body).toBe(201);
  return t.json().id as string;
}

async function categoryOf(space: Space, transactionId: string) {
  const res = await call(space, "GET", `/v1/transactions/${transactionId}/category`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    categoryId: string | null;
    source: string;
    rule?: { id: string; position: number };
    appliedRules?: { id: string; position: number }[];
  };
}

async function tagsOf(space: Space, transactionId: string): Promise<string[]> {
  const res = await call(space, "GET", `/v1/transactions/${transactionId}`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().tags as { name: string }[]).map((t) => t.name);
}

const merchantIs = (value: string, operator = "contains") => ({ field: "merchant", operator, value });

async function createRule(space: Space, body: Record<string, unknown>): Promise<RuleBody> {
  const res = await call(space, "POST", "/v1/category-rules", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as RuleBody;
}

async function run(space: Space, runId: string): Promise<RunBody> {
  const res = await call(space, "GET", `/v1/category-rule-bulk-runs/${runId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as RunBody;
}

/**
 * Passes of the worker as main.ts wires it until the space's events are dispatched and its jobs have ended (a run of
 * 1 200 records leaves one audit job per changed transaction: more at a time than the worker's default).
 */
async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 200; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL)
            + (SELECT count(*) FROM categories.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0].n) === 0) return;
    const worker = createWorker({
      ...workerQueues(db.databases, { isEnabled }),
      households: async () => [householdId],
      concurrency: 50,
    });
    try {
      await worker.tick();
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
}

/** `n` copies of transaction `id` straight in the transactions schema (one a day back): a run of over 500. */
async function copies(householdId: string, id: string, n: number): Promise<void> {
  await db.owner.query(
    `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                            counterparty, description, status, source, version)
     SELECT household_id, gen_random_uuid(), account_id, subaccount_id, amount, currency, occurred_on - g,
            counterparty, description, status, source, version
       FROM transactions.transactions, generate_series(1, $3::int) AS g
      WHERE household_id = $1 AND id = $2`,
    [householdId, id, n],
  );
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
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          walletUsage: [],
          pendingPostings: [],
        }),
        transactions: createTransactionsServices({
          accounts,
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
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [
            createTransactionCategoryUsage(db.databases.for("transactions")),
            createCategorizationCategoryUsage(db.databases.for("categorization"), lookup),
          ],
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
          clock: { now: () => now },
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

beforeEach(() => {
  off.clear();
  now = NOW;
  vi.restoreAllMocks();
});

async function applyAll(space: Space, principal: Principal = {}) {
  return call(space, "POST", "/v1/category-rules/apply-uncategorized", {}, principal);
}

async function applyAllOk(space: Space): Promise<RunBody> {
  const res = await applyAll(space);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as RunBody;
}

describe("BUD-14@poc FR 18: «Застосувати правила до транзакцій без категорії»", () => {
  it("BUD-14@poc FR 18 / AC18: А без категорії «Сільпо», Б без категорії «Shell», В «Дім» вручну «Сільпо» — після дії А отримує «Продукти», Б і В не змінюються, підсумок: одна змінена", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const a = await purchase(space, account, "Synth Silpo", "-10.00", "2026-10-13");
    const b = await purchase(space, account, "Synth Shell", "-20.00", "2026-10-14");
    const c = await purchase(space, account, "Synth Silpo", "-30.00", "2026-10-15");
    expect(
      (await call(space, "PUT", `/v1/transactions/${c}/category`, { categoryId: home })).statusCode,
    ).toBe(200);
    // The rule is saved after the transactions: it did not touch them (FR 7).
    const rule = await createRule(space, { conditions: [merchantIs("Synth Silpo")], categoryId: groceries });
    await runWorker(space.householdId);
    expect((await categoryOf(space, a)).source).toBe("none");

    const report = await applyAllOk(space);
    expect(report).toMatchObject({
      status: "completed",
      background: false,
      count: 1,
      processed: 1,
      changed: 1,
      skipped: { manual: 0, unchanged: 0, unavailable: 0 },
    });
    expect(await categoryOf(space, a)).toMatchObject({
      categoryId: groceries,
      source: "rule",
      rule: { id: rule.id },
    });
    expect(await categoryOf(space, b)).toMatchObject({ categoryId: null, source: "none" });
    expect(await categoryOf(space, c)).toMatchObject({ categoryId: home, source: "manual" });
    expect(await run(space, report.id)).toMatchObject({ changed: 1 });
  });

  it("BUD-14@poc FR 18: each attribute from the first matching rule by priority — the category from the first that sets it, the tags from the first with tags — the same as for new transactions", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const t = await purchase(space, account, "COSTCO WHOLESALE 0042", "-80.00");
    const off1 = await purchase(space, account, "COSTCO WHOLESALE 0043", "-81.00");
    await createRule(space, { conditions: [merchantIs("Costco")], categoryId: groceries, tags: ["опт"] });
    await createRule(space, { conditions: [merchantIs("Costco")], categoryId: home, tags: ["інше"] });
    const disabled = await createRule(space, { conditions: [merchantIs("0043")], categoryId: home });
    expect(
      (await call(space, "PATCH", `/v1/category-rules/${disabled.id}`, { enabled: false })).statusCode,
    ).toBe(200);
    const report = await applyAllOk(space);
    expect(report).toMatchObject({ count: 2, changed: 2 });
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: groceries, source: "rule" });
    expect(await tagsOf(space, t)).toEqual(["опт"]);
    expect(await categoryOf(space, off1)).toMatchObject({ categoryId: groceries });
  });

  it("BUD-14@poc FR 18: «Опис» includes the bank text — a rule «Опис містить …» matches a transaction by the statement's text, as subjectOf gives it", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const t = await purchase(space, account, "SYNTH CARD 1234", "-5.00");
    await db.owner.query(
      `UPDATE transactions.transactions SET description = 'оплата Synth Bakery за хліб'
        WHERE household_id = $1 AND id = $2`,
      [space.householdId, t],
    );
    await createRule(space, {
      conditions: [{ field: "description", operator: "contains", value: "SYNTH CARD" }],
      categoryId: groceries,
    });
    const report = await applyAllOk(space);
    expect(report).toMatchObject({ count: 1, changed: 1 });
    expect((await categoryOf(space, t)).categoryId).toBe(groceries);
  });

  it("BUD-14@poc FR 18: with no enabled rule, or no transaction that a rule fits, the run is empty and completed", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    await purchase(space, account, "SYNTH NOTHING", "-5.00");
    expect(await applyAllOk(space)).toMatchObject({ status: "completed", count: 0, changed: 0 });
    await createRule(space, {
      conditions: [merchantIs("Synth Other")],
      categoryId: await category(space, "Продукти"),
    });
    expect(await applyAllOk(space)).toMatchObject({ status: "completed", count: 0, changed: 0 });
  });

  it("BUD-14@poc FR 18: a retry changes nothing more — the transactions already categorized by the first run are not in the second", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const ids = [
      await purchase(space, account, "Synth Deli 1", "-1.00", "2026-10-13"),
      await purchase(space, account, "Synth Deli 2", "-2.00", "2026-10-14"),
    ];
    await createRule(space, { conditions: [merchantIs("Synth Deli")], categoryId: groceries });
    expect(await applyAllOk(space)).toMatchObject({ count: 2, changed: 2 });
    const again = await applyAllOk(space);
    expect(again).toMatchObject({ status: "completed", count: 0, changed: 0 });
    const { rows } = await db.owner.query(
      `SELECT count(*) AS n FROM categorization.transaction_categories
        WHERE household_id = $1 AND category_id = $2 AND version = 1`,
      [space.householdId, groceries],
    );
    expect(Number(rows[0].n)).toBe(ids.length);
  });

  it("BUD-14@poc FR 18: a transaction that got a category by hand after the plan (here: before the part) is left as it is, counted as manual", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const seed = await purchase(space, account, "SYNTH LATE 1", "-1.00", "2026-10-16");
    await copies(space.householdId, seed, 599);
    await createRule(space, { conditions: [merchantIs("Synth Late")], categoryId: groceries });
    const report = await applyAllOk(space);
    expect(report).toMatchObject({ status: "running", processed: 500 });
    // One of the 100 not processed yet is categorized by hand while the run is in the background.
    const { rows } = await db.owner.query(
      `SELECT transaction_id FROM categorization.rule_run_items
        WHERE household_id = $1 AND run_id = $2 AND result = 'pending' ORDER BY ordinal LIMIT 1`,
      [space.householdId, report.id],
    );
    const late = rows[0].transaction_id as string;
    expect(
      (await call(space, "PUT", `/v1/transactions/${late}/category`, { categoryId: home })).statusCode,
    ).toBe(200);
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({
      status: "completed",
      processed: 600,
      changed: 599,
      skipped: { manual: 1 },
    });
    expect(await categoryOf(space, late)).toMatchObject({ categoryId: home, source: "manual" });
  });
});

describe("BUD-14@poc FR 18 / AC19: 1 200 transactions, the background and «Відмінити»", () => {
  it("BUD-14@poc FR 18 / AC19: 1 200 without a category — the first 500 at once, the rest in the background with progress; «Відмінити» within 7 days restores only the values the run changed and nobody changed since; on the 8th day — «Час для відміни минув»", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const seed = await purchase(space, account, "SYNTH STREAM 77", "-9.99", "2026-10-16");
    await copies(space.householdId, seed, 1199);
    await createRule(space, { conditions: [merchantIs("Synth Stream")], categoryId: groceries });
    const report = await applyAllOk(space);
    expect(report).toMatchObject({
      status: "running",
      background: true,
      count: 1200,
      processed: 500,
      changed: 500,
    });
    expect((await call(space, "POST", "/v1/category-rules/apply-uncategorized", {})).json().code).toBe(
      "RULE_RUN_RUNNING",
    );
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({
      status: "completed",
      processed: 1200,
      changed: 1200,
    });

    // One of them is changed by hand after the run: «Відмінити» keeps it.
    const { rows } = await db.owner.query(
      `SELECT transaction_id FROM categorization.rule_run_items WHERE household_id = $1 AND run_id = $2 AND ordinal = 7`,
      [space.householdId, report.id],
    );
    const kept = rows[0].transaction_id as string;
    expect(
      (await call(space, "PUT", `/v1/transactions/${kept}/category`, { categoryId: home })).statusCode,
    ).toBe(200);
    const undo = await call(space, "POST", `/v1/category-rule-bulk-runs/${report.id}/undo`, {});
    expect(undo.statusCode, undo.body).toBe(200);
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({
      status: "undone",
      undo: { restored: 1199, notRestored: 1 },
    });
    expect(await categoryOf(space, kept)).toMatchObject({ categoryId: home, source: "manual" });
    const left = await db.owner.query(
      `SELECT count(*) AS n FROM categorization.transaction_categories WHERE household_id = $1 AND category_id = $2`,
      [space.householdId, groceries],
    );
    expect(Number(left.rows[0].n)).toBe(0);
    // 1 200 operations through the run, the undo and the queue: 18–30 s in CI (#2525, #2530, #2540), on the edge of the 30 s.
  }, 60_000);

  it("BUD-14@poc FR 18 / AC19: on the 8th day after the run «Відмінити» is refused with «Час для відміни минув», on the 7th it still works; an undone run — «Запуск уже відмінено»", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    await createRule(space, {
      conditions: [merchantIs("Synth Cafe")],
      categoryId: await category(space, "Продукти"),
    });
    await purchase(space, account, "SYNTH CAFE", "-4.50", "2026-10-14");
    const old = await applyAllOk(space);
    now = NOW + 8 * DAY;
    expect((await run(space, old.id)).undo).toMatchObject({ available: false });
    const late = await call(space, "POST", `/v1/category-rule-bulk-runs/${old.id}/undo`, {});
    expect(late.statusCode, late.body).toBe(409);
    expect(late.json().code).toBe("RULE_RUN_UNDO_EXPIRED");

    now = NOW;
    await purchase(space, account, "SYNTH CAFE", "-4.60", "2026-10-15");
    const fresh = await applyAllOk(space);
    now = NOW + 7 * DAY;
    expect((await call(space, "POST", `/v1/category-rule-bulk-runs/${fresh.id}/undo`, {})).statusCode).toBe(
      200,
    );
    const again = await call(space, "POST", `/v1/category-rule-bulk-runs/${fresh.id}/undo`, {});
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json().code).toBe("RULE_RUN_UNDONE");
  });

  it("ARC-04@poc FR 4: BUD-14@poc FR 18 — the background part is dead: nothing more is processed until the daily recovery, then the run completes once, with one audit entry that holds counts only", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const seed = await purchase(space, account, "SYNTH BULK 5", "-1.00", "2026-10-16");
    await copies(space.householdId, seed, 599);
    await createRule(space, { conditions: [merchantIs("Synth Bulk")], categoryId: groceries });
    const report = await applyAllOk(space);
    await db.owner.query(
      `UPDATE categorization.jobs SET state = 'dead', attempts = 8
        WHERE household_id = $1 AND name = 'categorization.rule-run-part' AND state <> 'done'`,
      [space.householdId],
    );
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({ status: "running", processed: 500 });
    const tasks = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: () => NOW,
    });
    await tasks.find((task) => task.name === "categorization.recovery")!.run();
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({ status: "completed", processed: 600, changed: 600 });
    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.rule-run",
      id: report.id,
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorKind: "user", actorId: space.accountId });
    expect(entries[0]!.changes).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "scope", after: "uncategorized" })]),
    );
    expect(JSON.stringify(entries)).not.toMatch(/Synth Bulk/);
  });
});

describe("BUD-14@poc FR 18: «Права доступу», the space and concurrency", () => {
  it("BUD-14@poc FR 18: a viewer and a scoped member cannot run it (403), the flag off — no route; a run of another space is not found and its body names nothing of the first space", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const account = await createAccount(space);
    await purchase(space, account, "Synth Kiosk Secret", "-2.00");
    await createRule(space, {
      conditions: [merchantIs("Synth Kiosk")],
      categoryId: await category(space, "Продукти"),
    });
    expect((await applyAll(space, { role: "viewer" })).statusCode).toBe(403);
    expect((await applyAll(space, SCOPED)).statusCode).toBe(403);
    off.add("categorization.rules");
    expect((await applyAll(space)).statusCode).toBe(404);
    off.clear();
    // Nothing was written by the refused calls.
    expect((await run(space, (await applyAllOk(space)).id)).changed).toBe(1);

    // Another space: its rules and transactions are its own, the first space's data never reaches it.
    const mine = await call(other, "POST", "/v1/category-rules/apply-uncategorized", {});
    expect(mine.statusCode, mine.body).toBe(201);
    expect(mine.json()).toMatchObject({ count: 0, changed: 0 });
    expect(leakText(mine.body)).not.toContain("Kiosk");
    const first = await applyAllOk(space);
    expect((await call(other, "GET", `/v1/category-rule-bulk-runs/${first.id}`)).statusCode).toBe(404);
    expect((await call(other, "POST", `/v1/category-rule-bulk-runs/${first.id}/undo`, {})).statusCode).toBe(
      404,
    );
  });

  it("BUD-14@poc FR 18, ARC-07 FR 3: a run over the uncategorized is a resource of its own — no ruleId, 404 on the rule-run get and undo, absent from their list", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    await purchase(space, account, "SYNTH SEPARATE 1", "-1.00", "2026-10-16");
    await createRule(space, { conditions: [merchantIs("Synth Separate")], categoryId: groceries });
    const bulk = await applyAllOk(space);
    expect(bulk).not.toHaveProperty("ruleId");
    expect(bulk).not.toHaveProperty("uncategorized");
    expect(await run(space, bulk.id)).toMatchObject({ id: bulk.id, status: "completed", changed: 1 });

    expect((await call(space, "GET", `/v1/category-rule-runs/${bulk.id}`)).statusCode).toBe(404);
    expect((await call(space, "POST", `/v1/category-rule-runs/${bulk.id}/undo`, {})).statusCode).toBe(404);
    const listed = (await call(space, "GET", "/v1/category-rule-runs")).json().items as RunBody[];
    expect(listed.map((r) => r.id)).not.toContain(bulk.id);
    // The refused undo changed nothing; the run's own undo works.
    expect(await run(space, bulk.id)).toMatchObject({ status: "completed", undo: { available: true } });
    expect((await call(space, "POST", `/v1/category-rule-bulk-runs/${bulk.id}/undo`, {})).statusCode).toBe(
      200,
    );
    await runWorker(space.householdId);
    expect(await run(space, bulk.id)).toMatchObject({ status: "undone", undo: { restored: 1 } });

    // A run of one rule is the other way round: 404 on the bulk-run resource.
    const rule = (await call(space, "GET", "/v1/category-rules")).json().items[0] as { id: string };
    const single = await call(space, "POST", `/v1/category-rules/${rule.id}/apply`, {});
    expect(single.statusCode, single.body).toBe(201);
    const singleId = single.json().id as string;
    expect((await call(space, "GET", `/v1/category-rule-bulk-runs/${singleId}`)).statusCode).toBe(404);
    expect((await call(space, "POST", `/v1/category-rule-bulk-runs/${singleId}/undo`, {})).statusCode).toBe(
      404,
    );
    expect((await call(space, "GET", `/v1/category-rule-runs/${singleId}`)).statusCode).toBe(200);
  });

  it("BUD-14@poc FR 18: two simultaneous runs — one is made, the other is refused with RULE_RUN_RUNNING or finds nothing left; each transaction changes once", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const seed = await purchase(space, account, "SYNTH PAIR 9", "-1.00", "2026-10-16");
    await copies(space.householdId, seed, 599);
    await createRule(space, { conditions: [merchantIs("Synth Pair")], categoryId: groceries });
    const [x, y] = await Promise.all([applyAll(space), applyAll(space)]);
    expect([x.statusCode, y.statusCode].sort()).toEqual([201, 409]);
    await runWorker(space.householdId);
    const { rows } = await db.owner.query(
      `SELECT count(*) AS n, max(version) AS v FROM categorization.transaction_categories
        WHERE household_id = $1 AND category_id = $2`,
      [space.householdId, groceries],
    );
    expect(Number(rows[0].n)).toBe(600);
    expect(Number(rows[0].v)).toBe(1);
  });
});

it("BUD-14@poc FR 18: a transaction categorized by hand after the plan gets no tags of the rule either (the lead's detail 3)", async () => {
  const space = await newSpace();
  const account = await createAccount(space);
  const groceries = await category(space, "Продукти");
  const home = await category(space, "Дім");
  const seed = await purchase(space, account, "SYNTH LATETAG 1", "-1.00", "2026-10-16");
  await copies(space.householdId, seed, 599);
  await createRule(space, {
    conditions: [merchantIs("Synth Latetag")],
    categoryId: groceries,
    tags: ["пізній"],
  });
  const report = await applyAllOk(space);
  const { rows } = await db.owner.query(
    `SELECT transaction_id FROM categorization.rule_run_items
        WHERE household_id = $1 AND run_id = $2 AND result = 'pending' ORDER BY ordinal LIMIT 1`,
    [space.householdId, report.id],
  );
  const late = rows[0].transaction_id as string;
  expect(
    (await call(space, "PUT", `/v1/transactions/${late}/category`, { categoryId: home })).statusCode,
  ).toBe(200);
  await runWorker(space.householdId);
  expect(await run(space, report.id)).toMatchObject({
    status: "completed",
    changed: 599,
    skipped: { manual: 1 },
  });
  expect(await tagsOf(space, late)).toEqual([]);
  expect(await categoryOf(space, late)).toMatchObject({ categoryId: home, source: "manual" });
}, 240_000);

it("BUD-14@poc FR 18: a category of another source (bank) that appears after the plan is not overwritten and gets no tags", async () => {
  const space = await newSpace();
  const account = await createAccount(space);
  const groceries = await category(space, "Продукти");
  const home = await category(space, "Дім");
  const seed = await purchase(space, account, "SYNTH LATEBANK 1", "-1.00", "2026-10-16");
  await copies(space.householdId, seed, 599);
  await createRule(space, {
    conditions: [merchantIs("Synth Latebank")],
    categoryId: groceries,
    tags: ["пізній"],
  });
  const report = await applyAllOk(space);
  const { rows } = await db.owner.query(
    `SELECT transaction_id FROM categorization.rule_run_items
        WHERE household_id = $1 AND run_id = $2 AND result = 'pending' ORDER BY ordinal LIMIT 1`,
    [space.householdId, report.id],
  );
  const late = rows[0].transaction_id as string;
  await db.owner.query(
    `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'bank')
       ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = EXCLUDED.category_id, source = 'bank'`,
    [space.householdId, late, home],
  );
  await runWorker(space.householdId);
  expect(await run(space, report.id)).toMatchObject({
    status: "completed",
    changed: 599,
    skipped: { unchanged: 1 },
  });
  expect(await categoryOf(space, late)).toMatchObject({ categoryId: home, source: "bank" });
  expect(await tagsOf(space, late)).toEqual([]);
}, 240_000);
