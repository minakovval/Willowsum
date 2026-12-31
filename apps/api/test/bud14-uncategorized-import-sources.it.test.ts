import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createAccountDirectory } from "../src/modules/accounts/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationCategoryUsage,
} from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createTransactionCategoryUsage,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionRuleTags,
} from "../src/modules/transactions/index.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * BUD-14@poc FR 18, AC22–AC26 (owner, 2026-12-31): «Поставити категорії транзакціям без категорії» gives the already
 * imported transactions a category from the sources of the import — the merchant's last manual category, the bank's
 * category, the dictionary — after the rules; a transaction entered by hand takes the rules only, and so does every one
 * with `categorization.import-categories` off. One space's choices never reach another. Synthetic data; clock injected.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
testTelemetryForFile();

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface RunBody {
  id: string;
  status: "running" | "completed" | "undoing" | "undone";
  background: boolean;
  count: number;
  processed: number;
  changed: number;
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
) {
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

const merchantIs = (value: string) => ({ field: "merchant", operator: "equals", value });

async function createRule(space: Space, body: Record<string, unknown>): Promise<{ id: string }> {
  const res = await call(space, "POST", "/v1/category-rules", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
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
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const base = fakeFlags();
  const parts = testParts(db, {
    now: () => NOW,
    audit,
    accountDirectory: accounts,
    transactionLookup: lookup,
    categoryDirectory: directory,
  });
  app = testServer(db, {
    flags: { ...base, isEnabled },
    accounts: parts.accounts(),
    transactions: parts.transactions({
      categories: directory,
      flags: { isEnabled },
    }),
    categories: parts.categories({
      usage: [
        createTransactionCategoryUsage(db.databases.for("transactions")),
        createCategorizationCategoryUsage(db.databases.for("categorization"), lookup),
      ],
    }),
    categorization: parts.categorization({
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
      clock: { now: () => NOW },
      flags: { isEnabled },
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
});

/** What a statement printed besides the counterparty. */
interface Printed {
  mcc?: string;
  bankCategory?: string;
}

/** A transaction as a statement's import saved it before its categories were on: no category, nothing in the queue. */
async function imported(
  space: Space,
  accountId: string,
  counterparty: string,
  printed: Printed = {},
): Promise<string> {
  const id = await purchase(space, accountId, counterparty);
  // Its «Нова транзакція» is handled while it is still one entered by hand: the worker sets no category later.
  await runWorker(space.householdId);
  await db.owner.query(
    `UPDATE transactions.transactions SET source = 'imported', mcc = $3, bank_category = $4
      WHERE household_id = $1 AND id = $2`,
    [space.householdId, id, printed.mcc ?? null, printed.bankCategory ?? null],
  );
  return id;
}

async function setByHand(space: Space, transactionId: string, categoryId: string): Promise<void> {
  const res = await call(space, "PUT", `/v1/transactions/${transactionId}/category`, { categoryId });
  expect(res.statusCode, res.body).toBe(200);
}

async function applyAll(space: Space): Promise<RunBody> {
  const res = await call(space, "POST", "/v1/category-rules/apply-uncategorized", {});
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as RunBody;
}

async function undo(space: Space, runId: string): Promise<RunBody> {
  const res = await call(space, "POST", `/v1/category-rule-bulk-runs/${runId}/undo`, {});
  expect(res.statusCode, res.body).toBe(200);
  await runWorker(space.householdId);
  return run(space, runId);
}

describe("BUD-14@poc FR 18: the sources of the import for transactions already imported", () => {
  it("BUD-14@poc FR 18 / AC22: a rule, «як раніше», «з банку», «за словником» by the MCC and by a keyword, each with its true source; nothing found — still without a category; the audit names the source", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const [home, groceries, cafes, pharmacy] = [
      await category(space, "Дім"),
      await category(space, "Продукти"),
      await category(space, "Кафе і ресторани"),
      await category(space, "Аптека"),
    ];
    const bank = { bankCategory: "Супермаркети" };
    await setByHand(space, await purchase(space, account, "Крамниця Два"), home);
    const a = await imported(space, account, "Крамниця Один", { mcc: "5411" });
    const b = await imported(space, account, "Крамниця Два", bank);
    const c = await imported(space, account, "Крамниця Три", { ...bank, mcc: "5812" });
    const d = await imported(space, account, "Аптека Чотири", { mcc: "5812" });
    const e = await imported(space, account, "Аптека П'ять");
    const f = await imported(space, account, "Крамниця Шість");
    const rule = await createRule(space, { conditions: [merchantIs("Крамниця Один")], categoryId: home });

    const report = await applyAll(space);
    expect(report).toMatchObject({ status: "completed", count: 5, processed: 5, changed: 5 });
    expect(await categoryOf(space, a)).toMatchObject({
      categoryId: home,
      source: "rule",
      rule: { id: rule.id },
    });
    expect(await categoryOf(space, b)).toMatchObject({ categoryId: home, source: "merchant" });
    expect(await categoryOf(space, c)).toMatchObject({ categoryId: groceries, source: "bank" });
    expect(await categoryOf(space, d)).toMatchObject({ categoryId: cafes, source: "dictionary" });
    expect(await categoryOf(space, e)).toMatchObject({ categoryId: pharmacy, source: "dictionary" });
    expect((await categoryOf(space, e)).rule).toBeUndefined();
    expect(await categoryOf(space, f)).toMatchObject({ categoryId: null, source: "none" });

    await runWorker(space.householdId);
    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.transaction-category",
      id: c,
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorKind: "user", actorId: space.accountId });
    expect(entries[0]!.changes).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "source", before: "none", after: "bank" })]),
    );
    expect(entries[0]!.changes.map((x: { field: string }) => x.field)).not.toContain("ruleId");
    // Nothing is left for a second run.
    expect(await applyAll(space)).toMatchObject({ status: "completed", count: 0, changed: 0 });
  });

  it("BUD-14@poc FR 18 / AC23: no enabled rule at all — the sources still work; a category already set stays", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const t = await imported(space, account, "Synth Shop", { mcc: "5411" });
    const kept = await imported(space, account, "Synth Other", { mcc: "5411" });
    await setByHand(space, kept, home);
    expect(await applyAll(space)).toMatchObject({ status: "completed", count: 1, changed: 1 });
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: groceries, source: "dictionary" });
    expect(await categoryOf(space, kept)).toMatchObject({ categoryId: home, source: "manual" });
  });

  it("BUD-14@poc FR 18 / AC24: a transaction entered by hand takes no category from the dictionary or an earlier choice", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    await setByHand(space, await purchase(space, account, "Аптека Чотири"), await category(space, "Дім"));
    const t = await purchase(space, account, "Аптека Чотири");
    expect(await applyAll(space)).toMatchObject({ status: "completed", count: 0, changed: 0 });
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: null, source: "none" });
  });

  it("BUD-14@poc FR 18 / AC25: the import's categories off — the rule sets its category, the dictionary none", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await category(space, "Дім");
    const a = await imported(space, account, "Synth Ruled", { mcc: "5411" });
    const b = await imported(space, account, "Synth Shop", { mcc: "5411" });
    await createRule(space, { conditions: [merchantIs("Synth Ruled")], categoryId: home });
    off.add("categorization.import-categories");
    expect(await applyAll(space)).toMatchObject({ status: "completed", count: 1, changed: 1 });
    expect(await categoryOf(space, a)).toMatchObject({ categoryId: home, source: "rule" });
    expect(await categoryOf(space, b)).toMatchObject({ categoryId: null, source: "none" });
  });

  it("BUD-14@poc FR 18 / AC26: «Відмінити» — «з банку» goes back to none, the one changed by hand since stays", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await category(space, "Дім");
    const a = await imported(space, account, "Synth Bank", { bankCategory: "Супермаркети" });
    const b = await imported(space, account, "Synth Shop", { mcc: "5812" });
    const report = await applyAll(space);
    expect(report).toMatchObject({ count: 2, changed: 2 });
    await setByHand(space, b, home);
    expect(await undo(space, report.id)).toMatchObject({
      status: "undone",
      undo: { restored: 1, notRestored: 1 },
    });
    expect(await categoryOf(space, a)).toMatchObject({ categoryId: null, source: "none" });
    expect(await categoryOf(space, b)).toMatchObject({ categoryId: home, source: "manual" });
  });

  it("BUD-14@poc FR 18 / AC19: 600 imported — 500 at once, the rest in the background with the same source; one set by hand meanwhile stays; «Відмінити» gives back the others", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const seed = await imported(space, account, "Synth Shop", { mcc: "5411" });
    await copies(space.householdId, seed, 599);
    await db.owner.query(`UPDATE transactions.transactions SET mcc = '5411' WHERE household_id = $1`, [
      space.householdId,
    ]);
    const report = await applyAll(space);
    expect(report).toMatchObject({ status: "running", background: true, count: 600, processed: 500 });
    const { rows } = await db.owner.query(
      `SELECT transaction_id FROM categorization.rule_run_items
        WHERE household_id = $1 AND run_id = $2 AND result = 'pending' ORDER BY ordinal LIMIT 1`,
      [space.householdId, report.id],
    );
    const late = rows[0].transaction_id as string;
    await setByHand(space, late, home);
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({ status: "completed", processed: 600, changed: 599 });
    const count = async () => {
      const found = await db.owner.query(
        `SELECT count(*) AS n FROM categorization.transaction_categories
          WHERE household_id = $1 AND category_id = $2 AND source = 'dictionary' AND rule_id IS NULL`,
        [space.householdId, groceries],
      );
      return Number(found.rows[0].n);
    };
    expect(await count()).toBe(599);
    expect(await undo(space, report.id)).toMatchObject({
      status: "undone",
      undo: { restored: 599, notRestored: 0 },
    });
    expect(await count()).toBe(0);
    expect(await categoryOf(space, late)).toMatchObject({ categoryId: home, source: "manual" });
  }, 60_000);

  it("BUD-14@poc FR 18, BUD-01@poc FR 9: a category deleted while the run is in the background is not given to the rest", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const seed = await imported(space, account, "Synth Shop", { mcc: "5411" });
    await copies(space.householdId, seed, 519);
    await db.owner.query(`UPDATE transactions.transactions SET mcc = '5411' WHERE household_id = $1`, [
      space.householdId,
    ]);
    const report = await applyAll(space);
    expect(report).toMatchObject({ count: 520, processed: 500 });
    await db.owner.query(
      `UPDATE categorization.rule_run_items SET category_id = gen_random_uuid()
        WHERE household_id = $1 AND run_id = $2 AND result = 'pending'`,
      [space.householdId, report.id],
    );
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({ status: "completed", processed: 520, changed: 500 });
  }, 60_000);

  it("BUD-14@poc FR 18: another space's manual choice for the same merchant and its transactions are never used", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const theirs = await createAccount(other);
    await setByHand(other, await purchase(other, theirs, "Synth Shared"), await category(other, "Дім"));
    const untouched = await imported(other, theirs, "Synth Shop", { mcc: "5411" });

    const account = await createAccount(space);
    const t = await imported(space, account, "Synth Shared");
    expect(await applyAll(space)).toMatchObject({ status: "completed", count: 0, changed: 0 });
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: null, source: "none" });
    expect(await categoryOf(other, untouched)).toMatchObject({ categoryId: null, source: "none" });
  });
});
