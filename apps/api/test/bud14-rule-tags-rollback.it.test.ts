import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  lockAccounts,
} from "../src/modules/accounts/index.ts";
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
  createTransactionPendingPostings,
  createTransactionsServices,
  createTransactionWalletUsage,
  type TransactionRuleTags,
} from "../src/modules/transactions/index.ts";

/**
 * BUD-14@PoC FR 7, EC5 (wave 4 row 15, #504 item 1): a rule's tags are written in module transactions' own transaction
 * before the part of the run that adds them commits. A part that rolls back (here: it stops after some of its `addTags`
 * or `restoreTags` calls have committed — as a crash, a version conflict or the money lock's wait would) must not leave
 * tags «Відмінити» never removes: the intent of each record's tags is committed before they are added, and the part that
 * takes the record again records the run's tags by it — also when the record is no longer the rule's to change.
 * #504 item 2 (FIN-12@PoC FR 8): the run and its «Відмінити» wait for the money lock of the account (its closing).
 * Real API, real PostgreSQL, synthetic names and amounts, injected clock. Based on the security reviewer's probe of #492.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
const HEAD_START_MS = 400;
testTelemetryForFile();

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const isEnabled = async () => true;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface RunBody {
  id: string;
  status: "running" | "completed" | "undoing" | "undone";
  count: number;
  processed: number;
  changed: number;
  skipped: { manual: number; unchanged: number; unavailable: number };
  undo: { available: boolean; until: string | null; restored: number; notRestored: number };
}

/** The next calls of `addTags` / `restoreTags`: after `n` of them have committed, the part stops (throws). */
const stop = { add: null as number | null, restore: null as number | null };
/** Called before each `addTags` with the record's transaction (the intent check). */
let beforeAdd: ((householdId: string, transactionId: string) => Promise<void>) | null = null;
function stopping(port: TransactionRuleTags): TransactionRuleTags {
  return {
    ...port,
    async addTags(...args) {
      if (beforeAdd) await beforeAdd(args[0], args[1]);
      const result = await port.addTags(...args);
      if (stop.add !== null && --stop.add === 0) {
        stop.add = null;
        throw new Error("w4r15: the part stops after its tags");
      }
      return result;
    },
    async restoreTags(...args) {
      const result = await port.restoreTags(...args);
      if (stop.restore !== null && --stop.restore === 0) {
        stop.restore = null;
        throw new Error("w4r15: the undo stops after its tags");
      }
      return result;
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function createAccount(space: Space, balance = "500.00"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний рахунок",
    balance: { amount: balance, currency: "EUR" },
    balanceDate: "2025-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function purchase(
  space: Space,
  accountId: string,
  counterparty: string,
  date: string,
): Promise<string> {
  const t = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount: "-3.00", currency: "EUR" },
    date,
    counterparty,
  });
  expect(t.statusCode, t.body).toBe(201);
  return t.json().id as string;
}

async function tagsOf(space: Space, transactionId: string): Promise<string[]> {
  const res = await call(space, "GET", `/v1/transactions/${transactionId}`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().tags as { name: string }[]).map((t) => t.name);
}

async function setTags(space: Space, transactionId: string, tags: string[]): Promise<void> {
  const res = await call(space, "PATCH", `/v1/transactions/${transactionId}/attributes`, { tags });
  expect(res.statusCode, res.body).toBe(200);
}

async function createRule(space: Space, merchant: string, tags: string[]): Promise<string> {
  const res = await call(space, "POST", "/v1/category-rules", {
    conditions: [{ field: "merchant", operator: "contains", value: merchant }],
    categoryId: await category(space, "Продукти"),
    tags,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function runs(space: Space): Promise<RunBody[]> {
  const res = await call(space, "GET", "/v1/category-rule-runs");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as RunBody[];
}

async function undo(space: Space, runId: string) {
  return call(space, "POST", `/v1/category-rule-runs/${runId}/undo`, {});
}

/** Passes of the worker as main.ts wires it until the space's jobs and events are done. */
async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 50; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM accounts.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL)
            + (SELECT count(*) FROM categories.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0].n) === 0) return;
    // A failed part goes back in the queue with a delay: it is due now (the retry of a part that rolled back).
    await db.owner.query(
      `UPDATE categorization.jobs SET run_after = now() WHERE household_id = $1 AND state = 'queued'`,
      [householdId],
    );
    const worker = createWorker({
      ...workerQueues(db.databases, { isEnabled }),
      households: async () => [householdId],
      concurrency: 10,
    });
    try {
      await worker.tick();
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
}

/** Three synthetic purchases «SYNTH FRAGILE n» on a new account of a new space, hand-offs done. */
async function threePurchases() {
  const space = await newSpace();
  const account = await createAccount(space);
  const ids = [
    await purchase(space, account, "SYNTH FRAGILE 1", "2026-10-13"),
    await purchase(space, account, "SYNTH FRAGILE 2", "2026-10-14"),
    await purchase(space, account, "SYNTH FRAGILE 3", "2026-10-15"),
  ];
  await runWorker(space.householdId);
  return { space, account, ids };
}

/** «Застосувати до наявних» whose part stops after `after` records' tags committed; the worker ends the run. */
async function stoppedRun(space: Space, ruleId: string, after: number, meanwhile?: () => Promise<void>) {
  stop.add = after;
  const stopped = await call(space, "POST", `/v1/category-rules/${ruleId}/apply`, {});
  expect(stopped.statusCode).toBe(500);
  expect(stop.add).toBeNull();
  if (meanwhile) await meanwhile();
  await runWorker(space.householdId);
  const all = await runs(space);
  expect(all).toHaveLength(1);
  return all[0]!;
}

/**
 * `run` while another session holds the money lock of `accountIds` (another module's write, or a closing): whether it
 * was still waiting when the lock was let go, and its answer.
 */
async function whileLocked<T>(space: Space, accountIds: readonly string[], run: () => Promise<T>) {
  const holder = new pg.Client({ connectionString: db.url });
  await holder.connect();
  try {
    await holder.query("BEGIN");
    await lockAccounts(holder, space.householdId, accountIds);
    let done = false;
    const pending = run().finally(() => {
      done = true;
    });
    await sleep(HEAD_START_MS);
    const waited = !done;
    await holder.query("COMMIT");
    return { waited, res: await pending };
  } finally {
    await holder.end();
  }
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
          walletUsage: [createTransactionWalletUsage(db.databases.for("transactions"))],
          pendingPostings: [
            createTransactionPendingPostings(db.databases.for("transactions"), { accounts, ledger, audit }),
          ],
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
            tags: stopping(
              createTransactionRuleTags({
                db: db.databases.for("transactions"),
                accounts,
                newId: randomUUID,
                flags: { isEnabled },
              }),
            ),
          }),
          scanMax: 2000,
          clock: { now: () => NOW },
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
  stop.add = null;
  stop.restore = null;
  beforeAdd = null;
});

describe("BUD-14@PoC FR 7 (#504): the intent of a rule's tags is committed before they are added", () => {
  it("BUD-14@PoC FR 7 (#504): each record's intent — the tags it had — is committed before its addTags", async () => {
    const { space, ids } = await threePurchases();
    await setTags(space, ids[0]!, ["власне"]);
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const seen: { id: string; intent: string[] | null }[] = [];
    beforeAdd = async (householdId, transactionId) => {
      // Another session: only what has committed.
      const { rows } = await db.owner.query<{ tags_intent: string[] | null }>(
        `SELECT tags_intent FROM categorization.rule_run_items WHERE household_id = $1 AND transaction_id = $2`,
        [householdId, transactionId],
      );
      seen.push({ id: transactionId, intent: rows[0]?.tags_intent ?? null });
    };
    const res = await call(space, "POST", `/v1/category-rules/${rule}/apply`, {});
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ status: "completed", processed: 3, changed: 3 });
    expect(new Set(seen.map((s) => s.id))).toEqual(new Set(ids));
    for (const s of seen) expect(s.intent, s.id).toEqual(s.id === ids[0] ? ["власне"] : []);
  });

  it("BUD-14@PoC FR 7 (#504): a rule without tags writes no intents — 3 records in one part", async () => {
    const { space } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", []);
    const res = await call(space, "POST", `/v1/category-rules/${rule}/apply`, {});
    expect(res.json()).toMatchObject({ status: "completed", processed: 3, changed: 3 });
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM categorization.rule_run_items WHERE household_id = $1 AND tags_intent IS NOT NULL`,
      [space.householdId],
    );
    expect(rows[0]!.n).toBe(0);
  });
});

describe("BUD-14@PoC FR 7, EC5 (#504): a part that rolled back after its tags — «Відмінити» still takes them off", () => {
  it("BUD-14@PoC FR 7, EC5 (#504): a part that stopped after the tags were written and ran again — «Відмінити» takes the run's tags off", async () => {
    const { space, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const run = await stoppedRun(space, rule, 2);
    expect(run).toMatchObject({ status: "completed", processed: 3, changed: 3 });
    for (const id of ids) expect(await tagsOf(space, id)).toEqual(["крихке"]);
    const undone = await undo(space, run.id);
    expect(undone.statusCode, undone.body).toBe(200);
    await runWorker(space.householdId);
    for (const id of ids) expect(await tagsOf(space, id), id).toEqual([]);
    expect((await runs(space))[0]).toMatchObject({ status: "undone", undo: { restored: 3, notRestored: 0 } });
  });

  it("BUD-14@PoC FR 7, EC5 (#504): the record's own tags, and the rule's tag it had before the run, stay after «Відмінити»", async () => {
    const { space, ids } = await threePurchases();
    await setTags(space, ids[0]!, ["власне"]);
    await setTags(space, ids[1]!, ["Крихке"]);
    const rule = await createRule(space, "Synth Fragile", ["крихке", "друге"]);
    const run = await stoppedRun(space, rule, 3);
    // The space's tag «Крихке» is the rule's «крихке» (one key).
    expect(await tagsOf(space, ids[0]!)).toEqual(["власне", "Крихке", "друге"]);
    expect(await tagsOf(space, ids[1]!)).toEqual(["Крихке", "друге"]);
    expect((await undo(space, run.id)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await tagsOf(space, ids[0]!)).toEqual(["власне"]);
    expect(await tagsOf(space, ids[1]!)).toEqual(["Крихке"]);
    expect(await tagsOf(space, ids[2]!)).toEqual([]);
  });

  it("BUD-14@PoC FR 7, EC5 (#504): a transaction hidden after the part rolled back is «unavailable» — and «Відмінити» still takes the run's tags off it", async () => {
    const { space, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const added: string[] = [];
    beforeAdd = async (_householdId, transactionId) => {
      added.push(transactionId);
    };
    const run = await stoppedRun(space, rule, 1, async () => {
      beforeAdd = null;
      await db.owner.query(`UPDATE transactions.transactions SET hidden = true WHERE id = $1`, [added[0]]);
    });
    expect(run).toMatchObject({ status: "completed", processed: 3, skipped: { unavailable: 1 } });
    const { rows } = await db.owner.query<{ tags_changed: boolean }>(
      `SELECT tags_changed FROM categorization.rule_run_items WHERE transaction_id = $1`,
      [added[0]],
    );
    expect(rows[0]!.tags_changed).toBe(true);
    expect((await undo(space, run.id)).statusCode).toBe(200);
    await runWorker(space.householdId);
    await db.owner.query(`UPDATE transactions.transactions SET hidden = false WHERE id = $1`, [added[0]]);
    for (const id of ids) expect(await tagsOf(space, id), id).toEqual([]);
  });

  it("BUD-14@PoC FR 7, FR 15, EC5 (#504): the rule deleted after the part rolled back — the records left are not changed, the tags it left are undone", async () => {
    const { space, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const added: string[] = [];
    beforeAdd = async (_householdId, transactionId) => {
      added.push(transactionId);
    };
    const run = await stoppedRun(space, rule, 2, async () => {
      beforeAdd = null;
      expect((await call(space, "DELETE", `/v1/category-rules/${rule}`)).statusCode).toBe(200);
    });
    expect(run).toMatchObject({ status: "completed", processed: 3, skipped: { unavailable: 3 } });
    expect(added).toHaveLength(2);
    const untouched = ids.find((id) => !added.includes(id))!;
    expect(await tagsOf(space, untouched)).toEqual([]);
    expect((await undo(space, run.id)).statusCode).toBe(200);
    await runWorker(space.householdId);
    for (const id of ids) expect(await tagsOf(space, id), id).toEqual([]);
  });

  it("BUD-14@PoC FR 7, EC5 (#504): tags changed by hand after the part rolled back are kept by «Відмінити» (not restored)", async () => {
    const { space, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const run = await stoppedRun(space, rule, 1);
    await setTags(space, ids[0]!, ["крихке", "вручну"]);
    expect((await undo(space, run.id)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await tagsOf(space, ids[0]!)).toEqual(["крихке", "вручну"]);
    expect((await runs(space))[0]).toMatchObject({ status: "undone", undo: { notRestored: 1 } });
  });

  it("BUD-14@PoC FR 7, FR 18, EC5 (#504): «Застосувати правила до транзакцій без категорії» — a part that rolled back, then a category set by hand: «Відмінити» takes the tags off", async () => {
    const { space, ids } = await threePurchases();
    await createRule(space, "Synth Fragile", ["крихке"]);
    stop.add = 1;
    const stopped = await call(space, "POST", "/v1/category-rules/apply-uncategorized", {});
    expect(stopped.statusCode).toBe(500);
    const mine = await call(space, "PUT", `/v1/transactions/${ids[0]}/category`, {
      categoryId: await category(space, "Підписки"),
    });
    expect(mine.statusCode, mine.body).toBe(200);
    await runWorker(space.householdId);
    const { rows } = await db.owner.query<{ id: string }>(
      `SELECT id FROM categorization.rule_runs WHERE household_id = $1 AND uncategorized`,
      [space.householdId],
    );
    expect(rows).toHaveLength(1);
    const undone = await call(space, "POST", `/v1/category-rule-bulk-runs/${rows[0]!.id}/undo`, {});
    expect(undone.statusCode, undone.body).toBe(200);
    await runWorker(space.householdId);
    for (const id of ids) expect(await tagsOf(space, id), id).toEqual([]);
  });

  it("BUD-14@PoC FR 7, EC5 (#504): «Відмінити» whose part stopped after the tags were given back and ran again — all restored", async () => {
    const { space, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const applied = await call(space, "POST", `/v1/category-rules/${rule}/apply`, {});
    expect(applied.json()).toMatchObject({ status: "completed", changed: 3 });
    stop.restore = 2;
    const stopped = await undo(space, applied.json().id as string);
    expect(stopped.statusCode).toBe(500);
    await runWorker(space.householdId);
    for (const id of ids) expect(await tagsOf(space, id), id).toEqual([]);
    expect((await runs(space))[0]).toMatchObject({ status: "undone", undo: { restored: 3, notRestored: 0 } });
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM categorization.transaction_categories
        WHERE household_id = $1 AND tag_rule_id IS NOT NULL`,
      [space.householdId],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("BUD-14@PoC FR 7 (#504): the run's tag removed by hand before «Відмінити» — that record is «не відновлено», the others restored", async () => {
    const { space, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const applied = await call(space, "POST", `/v1/category-rules/${rule}/apply`, {});
    expect(applied.json()).toMatchObject({ status: "completed", changed: 3 });
    await setTags(space, ids[0]!, []);
    expect((await undo(space, applied.json().id as string)).statusCode).toBe(200);
    await runWorker(space.householdId);
    for (const id of ids) expect(await tagsOf(space, id), id).toEqual([]);
    expect((await runs(space))[0]).toMatchObject({ status: "undone", undo: { restored: 2, notRestored: 1 } });
  });

  it("BUD-14@PoC FR 7, EC5 (#504): a run of 520 records with tags — 500 at once, the rest in the background, all undone", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const seed = await purchase(space, account, "SYNTH MANY 1", "2026-10-16");
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              counterparty, description, status, source, version)
       SELECT household_id, gen_random_uuid(), account_id, subaccount_id, amount, currency, occurred_on - g,
              counterparty, description, status, source, version
         FROM transactions.transactions, generate_series(1, 519) AS g
        WHERE household_id = $1 AND id = $2`,
      [space.householdId, seed],
    );
    const rule = await createRule(space, "Synth Many", ["багато"]);
    const res = await call(space, "POST", `/v1/category-rules/${rule}/apply`, {});
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ status: "running", processed: 500 });
    await runWorker(space.householdId);
    expect((await runs(space))[0]).toMatchObject({ status: "completed", processed: 520, changed: 520 });
    expect((await undo(space, res.json().id as string)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect((await runs(space))[0]).toMatchObject({
      status: "undone",
      undo: { restored: 520, notRestored: 0 },
    });
  }, 120_000);
});

describe("FIN-12@PoC FR 8 (#504 item 2): a rule's tags take the account's money lock — its run and «Відмінити» wait for a closing", () => {
  it("FIN-12@PoC FR 8 (#504): «Застосувати до N наявних» with tags waits while another module holds the account's lock", async () => {
    const { space, account, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const { waited, res } = await whileLocked(space, [account], () =>
      call(space, "POST", `/v1/category-rules/${rule}/apply`, {}),
    );
    expect(res.statusCode, res.body).toBe(201);
    expect(waited).toBe(true);
    for (const id of ids) expect(await tagsOf(space, id)).toEqual(["крихке"]);
  });

  it("FIN-12@PoC FR 8 (#504): «Відмінити» of the run waits while another module holds the account's lock", async () => {
    const { space, account, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const applied = await call(space, "POST", `/v1/category-rules/${rule}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(201);
    const { waited, res } = await whileLocked(space, [account], () =>
      undo(space, applied.json().id as string),
    );
    expect(res.statusCode, res.body).toBe(200);
    expect(waited).toBe(true);
    await runWorker(space.householdId);
    for (const id of ids) expect(await tagsOf(space, id)).toEqual([]);
  });

  it("FIN-12@PoC FR 8 (#504): a run whose account closes while it waits for the lock — no tag is written on the closed account", async () => {
    const { space, account, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const holder = new pg.Client({ connectionString: db.url });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await lockAccounts(holder, space.householdId, [account]);
      const pending = call(space, "POST", `/v1/category-rules/${rule}/apply`, {});
      await sleep(HEAD_START_MS);
      // The closing commits while the run waits: as the accounts module writes it under the same lock.
      await holder.query(
        `UPDATE accounts.accounts SET status = 'closed', closed_on = DATE '2026-10-17' WHERE household_id = $1 AND id = $2`,
        [space.householdId, account],
      );
      await holder.query("COMMIT");
      const res = await pending;
      expect(res.statusCode, res.body).toBe(201);
    } finally {
      await holder.end();
    }
    await runWorker(space.householdId);
    for (const id of ids) expect(await tagsOf(space, id), id).toEqual([]);
  });

  it("FIN-12@PoC FR 8 (#504): «Відмінити» after the account was closed — the tags stay (read only), counted not restored", async () => {
    const { space, account, ids } = await threePurchases();
    const rule = await createRule(space, "Synth Fragile", ["крихке"]);
    const applied = await call(space, "POST", `/v1/category-rules/${rule}/apply`, {});
    expect(applied.json()).toMatchObject({ changed: 3 });
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = DATE '2026-10-17' WHERE household_id = $1 AND id = $2`,
      [space.householdId, account],
    );
    expect((await undo(space, applied.json().id as string)).statusCode).toBe(200);
    await runWorker(space.householdId);
    for (const id of ids) expect(await tagsOf(space, id)).toEqual(["крихке"]);
    expect((await runs(space))[0]).toMatchObject({ status: "undone", undo: { notRestored: 3 } });
  });
});
