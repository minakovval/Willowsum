import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { schedulerDailyTasks, workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { AUDIT_MASK, createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationCategoryUsage,
  createCategorizationErasure,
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
 * BUD-14@poc b2) (wave 2 row 23 — the rest of the server part): «Видалити» a rule (FR 15, AC17); the tags action and
 * each attribute from the first rule that sets it, «Застосовано правила: №…» (FR 5, FR 8, FR 9, AC3); «Застосувати до N
 * наявних транзакцій» as one operation — up to 500 at once, the rest in the background with progress, «Пропущено: ручні
 * зміни», «Відмінити» for 7 days that restores only what was not changed since (FR 7, AC2, AC4–AC6, AC15, EC1, EC5);
 * concurrent runs and undos, another space, a viewer and a scoped member, the audit entries, a dead background part and
 * its daily recovery (ARC-04, #249), and the space's erasure. Every name and amount is synthetic; the clock is injected.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
/** A scoped member: no write permission (403); «Транзакції» closed by the visibility policy (reads 404). */
const SCOPED = { role: "editor", scoped: true };
const telemetry = testTelemetryForFile();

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
  ruleId: string;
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

/** `n` purchases of one counterparty, one a month back from 2026-10-15, through the API. */
async function purchases(
  space: Space,
  accountId: string,
  counterparty: string,
  n: number,
  amount = "-59.99",
) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2026, 9 - i, 15)).toISOString().slice(0, 10);
    ids.push(await purchase(space, accountId, counterparty, amount, d));
  }
  return ids;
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
const amountOver = (amount: string) => ({
  field: "amount",
  operator: "greater",
  value: { amount, currency: "EUR" },
});

async function createRule(space: Space, body: Record<string, unknown>): Promise<RuleBody> {
  const res = await call(space, "POST", "/v1/category-rules", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as RuleBody;
}

async function apply(space: Space, ruleId: string): Promise<RunBody> {
  const res = await call(space, "POST", `/v1/category-rules/${ruleId}/apply`, {});
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as RunBody;
}

async function run(space: Space, runId: string): Promise<RunBody> {
  const res = await call(space, "GET", `/v1/category-rule-runs/${runId}`);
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
        rateLimits: "off", // the suite sends more than 600 requests a minute from one address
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

describe("BUD-14@poc FR 15: «Видалити» a rule", () => {
  it("BUD-14@poc AC17: rule №2 «Мерчант містить Netflix → Підписки» categorized 14 transactions — «Видалити» takes it off the list and new transactions, the 14 keep «Підписки» without «за правилом №2», the audit log has the delete", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const subscriptions = await category(space, "Підписки");
    const first = await createRule(space, {
      conditions: [merchantIs("Synth Market")],
      categoryId: groceries,
    });
    const netflix = await createRule(space, {
      conditions: [merchantIs("Netflix")],
      categoryId: subscriptions,
      tags: ["стрімінг"],
    });
    const third = await createRule(space, {
      conditions: [merchantIs("Synth Bakery")],
      categoryId: groceries,
    });
    const past = await purchases(space, account, "NETFLIX.COM 866-579-7172", 14, "-12.99");
    await runWorker(space.householdId);
    expect(await categoryOf(space, past[0]!)).toMatchObject({
      categoryId: subscriptions,
      source: "rule",
      rule: { id: netflix.id, position: 2 },
      appliedRules: [{ id: netflix.id, position: 2 }],
    });

    const res = await call(space, "DELETE", `/v1/category-rules/${netflix.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ deleted: true });
    const listed = (await call(space, "GET", "/v1/category-rules")).json().items as RuleBody[];
    expect(listed.map((r) => [r.id, r.position])).toEqual([
      [first.id, 1],
      [third.id, 2],
    ]);
    for (const id of past) {
      const c = await categoryOf(space, id);
      expect(c).toMatchObject({ categoryId: subscriptions, source: "rule" });
      expect(c.rule).toBeUndefined();
      expect(c.appliedRules).toBeUndefined();
      expect(await tagsOf(space, id)).toEqual(["стрімінг"]);
    }
    const fresh = await purchase(space, account, "NETFLIX.COM 866-579-7172", "-12.99", "2026-10-16");
    await runWorker(space.householdId);
    expect((await categoryOf(space, fresh)).source).toBe("none");
    expect(await tagsOf(space, fresh)).toEqual([]);

    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.rule",
      id: netflix.id,
    });
    expect(entries.map((e) => e.action)).toEqual(["create", "delete"]);
    expect(entries[1]).toMatchObject({ actorKind: "user", actorId: space.accountId });
    expect(entries[1]!.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "conditions", before: AUDIT_MASK, after: null }),
        expect.objectContaining({ field: "categoryId", before: subscriptions, after: null }),
      ]),
    );
    expect(JSON.stringify(entries)).not.toMatch(/Netflix|стрімінг/);
    // Twice — not found.
    expect((await call(space, "DELETE", `/v1/category-rules/${netflix.id}`)).statusCode).toBe(404);
  });

  it("BUD-14@poc FR 15, «Права доступу»: a rule of another space is not found; a viewer and a scoped member cannot delete, a scoped member sees nothing; the flag off — no route", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth")],
      categoryId: await category(space, "Продукти"),
    });
    expect((await call(other, "DELETE", `/v1/category-rules/${rule.id}`)).statusCode).toBe(404);
    expect(
      (await call(space, "DELETE", `/v1/category-rules/${rule.id}`, undefined, { role: "viewer" }))
        .statusCode,
    ).toBe(403);
    expect((await call(space, "DELETE", `/v1/category-rules/${rule.id}`, undefined, SCOPED)).statusCode).toBe(
      403,
    );
    expect((await call(space, "GET", "/v1/category-rules", undefined, SCOPED)).statusCode).toBe(404);
    off.add("categorization.rules");
    expect((await call(space, "DELETE", `/v1/category-rules/${rule.id}`)).statusCode).toBe(404);
    off.clear();
    expect((await call(space, "GET", "/v1/category-rules")).json().items).toHaveLength(1);
  });
});

describe("BUD-14@poc FR 5: the tags action", () => {
  it("BUD-14@poc FR 5: «Додатково» → «Теги» are saved with the rule, changed by «Змінити правило»; invalid tags — 400, nothing saved", async () => {
    const space = await newSpace();
    const groceries = await category(space, "Продукти");
    const rule = await createRule(space, {
      conditions: [merchantIs("Adobe")],
      categoryId: groceries,
      tags: [" софт ", "Софт", "робота"],
    });
    expect(rule.tags).toEqual(["софт", "робота"]);
    const patched = await call(space, "PATCH", `/v1/category-rules/${rule.id}`, { tags: ["дім"] });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json().tags).toEqual(["дім"]);
    for (const tags of [
      ["x".repeat(61)],
      ["two\nlines"],
      [""],
      Array.from({ length: 21 }, (_, i) => `t${i}`),
    ]) {
      const res = await call(space, "POST", "/v1/category-rules", {
        conditions: [merchantIs("Synth")],
        categoryId: groceries,
        tags,
      });
      expect(res.statusCode, res.body).toBe(400);
    }
    expect((await call(space, "GET", "/v1/category-rules")).json().items).toHaveLength(1);
    const entries = await audit.entriesFor(space.householdId, { type: "categorization.rule", id: rule.id });
    expect(entries[1]!.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "tags", before: AUDIT_MASK, after: AUDIT_MASK }),
      ]),
    );
    expect(JSON.stringify(entries)).not.toMatch(/софт|дім/);
  });

  it("BUD-14@poc AC3: №1 «Мерчант містить Costco → Продукти», №2 «Рахунок = Amex · сума більше за 200 € → тег «великі», Дім»; «Costco» −312,00 € from Amex gets «Продукти» (№1) and the tag «великі» (№2), «Застосовано правила: №1, №2»", async () => {
    const space = await newSpace();
    const current = await createAccount(space, "Синтетичний поточний");
    const amex = await createAccount(space, "Синтетичний Amex");
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const r1 = await createRule(space, { conditions: [merchantIs("Costco")], categoryId: groceries });
    const r2 = await createRule(space, {
      conditions: [{ field: "account", operator: "equals", value: amex }, amountOver("200")],
      categoryId: home,
      tags: ["великі"],
    });
    const t = await purchase(space, amex, "COSTCO WHOLESALE 0042", "-312.00", "2026-10-16");
    const small = await purchase(space, current, "COSTCO WHOLESALE 0042", "-312.00", "2026-10-16");
    await runWorker(space.householdId);
    expect(await categoryOf(space, t)).toMatchObject({
      categoryId: groceries,
      source: "rule",
      rule: { id: r1.id, position: 1 },
      appliedRules: [
        { id: r1.id, position: 1 },
        { id: r2.id, position: 2 },
      ],
    });
    expect(await tagsOf(space, t)).toEqual(["великі"]);
    expect(await categoryOf(space, small)).toMatchObject({ appliedRules: [{ id: r1.id, position: 1 }] });
    expect(await tagsOf(space, small)).toEqual([]);
    // The system added the tag: the transaction's audit entry is the system's, its tag names masked.
    const entries = await audit.entriesFor(space.householdId, { type: "transactions.transaction", id: t });
    const tagged = entries.find((e) => e.changes.some((c) => c.field === "tags"));
    expect(tagged).toMatchObject({ actorKind: "system" });
    // Running the job again adds nothing.
    await db.owner.query(
      `UPDATE categorization.jobs SET state = 'queued', run_after = now() WHERE household_id = $1
          AND name = 'categorization.transaction-created'`,
      [space.householdId],
    );
    await runWorker(space.householdId);
    expect(await tagsOf(space, t)).toEqual(["великі"]);
  });

  it("FIN-03@poc AC8: a category changed by hand on «Сільпо» and a rule «Мерчант містить Сільпо → ця категорія» — a new «Сільпо Київ» gets the category with the source «правило» (the «Зберегти як правило» flag wording itself is not checked here)", async () => {
    const space = await newSpace();
    const account = await createAccount(space, "Синтетичний поточний");
    const groceries = await category(space, "Продукти");
    const first = await purchase(space, account, "Сільпо", "-20.00", "2026-10-10");
    const set = await call(space, "PUT", `/v1/transactions/${first}/category`, { categoryId: groceries });
    expect(set.statusCode, set.body).toBeLessThan(300);
    expect(await categoryOf(space, first)).toMatchObject({ categoryId: groceries, source: "manual" });
    const rule = await createRule(space, { conditions: [merchantIs("Сільпо")], categoryId: groceries });
    const next = await purchase(space, account, "Сільпо Київ", "-35.00", "2026-10-16");
    await runWorker(space.householdId);
    expect(await categoryOf(space, next)).toMatchObject({
      categoryId: groceries,
      source: "rule",
      rule: { id: rule.id, position: 1 },
    });
  });

  it("BUD-14@poc FR 9: a category set by hand is not replaced, yet the rule's tags are added", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const rule = await createRule(space, {
      conditions: [merchantIs("Costco")],
      categoryId: groceries,
      tags: ["опт"],
    });
    const t = await purchase(space, account, "COSTCO WHOLESALE 0042", "-80.00");
    expect(
      (await call(space, "PUT", `/v1/transactions/${t}/category`, { categoryId: home })).statusCode,
    ).toBe(200);
    await runWorker(space.householdId);
    expect(await categoryOf(space, t)).toMatchObject({
      categoryId: home,
      source: "manual",
      appliedRules: [{ id: rule.id, position: 1 }],
    });
    expect(await tagsOf(space, t)).toEqual(["опт"]);
  });
});

describe("BUD-14@poc FR 7: «Застосувати до N наявних транзакцій, що підходять» as one operation", () => {
  it("BUD-14@poc FR 7, BUD-21@poc FR 9: a rule «Опис містить <слово>» (as a suggestion from the history file reads «Опис») counts the imported transactions whose bank's text — not the counterparty column — has the word, and applies to them", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const ids = await purchases(space, account, "Synthetic Shop", 3);
    // As an import writes a statement with a counterparty column and a text column: the text goes to `bank_description`.
    await db.owner.query(
      `UPDATE transactions.transactions
          SET source = 'imported', description = 'Оплата карткою SYNTH-MARKER 77', bank_description = 'Оплата карткою SYNTH-MARKER 77'
        WHERE household_id = $1 AND id = ANY($2::uuid[])`,
      [space.householdId, ids],
    );
    const conditions = [{ field: "description", operator: "contains", value: "synth-marker" }];
    const shown = await call(space, "POST", "/v1/category-rules/matches", { conditions });
    expect(shown.json()).toMatchObject({ count: 3 });
    const rule = await createRule(space, { conditions, categoryId: groceries });
    expect(await apply(space, rule.id)).toMatchObject({ count: 3, changed: 3 });
    // The counterparty alone still matches as before.
    const own = await call(space, "POST", "/v1/category-rules/matches", {
      conditions: [{ field: "description", operator: "contains", value: "synthetic shop" }],
    });
    expect(own.json()).toMatchObject({ count: 3 });
  });

  it("BUD-14@poc AC2: 14 «Adobe» by 59,99 € — «Показати» lists 14 on 839,86 €, then «Зберегти правило» with the box applies «Підписки» and the tag «софт» to the 14 at once, «Відмінити» for 7 days", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const subscriptions = await category(space, "Підписки");
    const past = await purchases(space, account, "ADOBE *CREATIVE CLOUD", 12);
    past.push(...(await purchases(space, account, "ADOBE *ACROBAT PRO", 2)));
    const conditions = [merchantIs("Adobe"), amountOver("50")];
    const shown = await call(space, "POST", "/v1/category-rules/matches", { conditions });
    expect(shown.json()).toMatchObject({ count: 14, totals: [{ amount: "-839.86", currency: "EUR" }] });
    const rule = await createRule(space, { conditions, categoryId: subscriptions, tags: ["софт"] });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({
      ruleId: rule.id,
      status: "completed",
      background: false,
      count: 14,
      processed: 14,
      changed: 14,
      skipped: { manual: 0, unchanged: 0, unavailable: 0 },
      truncated: false,
      undo: { available: true, until: new Date(NOW + 7 * DAY).toISOString(), restored: 0, notRestored: 0 },
    });
    for (const id of past) {
      expect(await categoryOf(space, id)).toMatchObject({
        categoryId: subscriptions,
        source: "rule",
        rule: { id: rule.id, position: 1 },
      });
      expect(await tagsOf(space, id)).toEqual(["софт"]);
    }
    expect(await run(space, report.id)).toEqual(report);
    await runWorker(space.householdId);
    // One entry per transaction's category (the user's), one per transaction's tags, one for the run.
    const one = await audit.entriesFor(space.householdId, {
      type: "categorization.transaction-category",
      id: past[0]!,
    });
    expect(one).toEqual([
      expect.objectContaining({ actorKind: "user", actorId: space.accountId, action: "update" }),
    ]);
    const runEntries = await audit.entriesFor(space.householdId, {
      type: "categorization.rule-run",
      id: report.id,
    });
    expect(runEntries).toHaveLength(1);
    expect(runEntries[0]!.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "ruleId", after: rule.id }),
        expect.objectContaining({ field: "changed", after: "14" }),
      ]),
    );
    // The categories as module budget reads them: the past months count the 14 under «Підписки».
    const { rows } = await db.owner.query(
      `SELECT count(*) AS n FROM categorization.transaction_categories WHERE household_id = $1 AND category_id = $2`,
      [space.householdId, subscriptions],
    );
    expect(Number(rows[0].n)).toBe(14);
  });

  it("BUD-14@poc AC15, BUD-01@poc EC2: «Мерчант дорівнює Shell» and «Сума більше за 40 €» → «Пальне», «Застосувати до 9» — the 9 get «Пальне» and can be undone; without the box they do not change", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const fuel = await category(space, "Пальне");
    const shell = await purchases(space, account, "SHELL", 9, "-45.10");
    const cheap = await purchase(space, account, "SHELL", "-12.00", "2026-10-01");
    const conditions = [merchantIs("Shell", "equals"), amountOver("40")];
    const rule = await createRule(space, { conditions, categoryId: fuel });
    for (const id of shell) expect((await categoryOf(space, id)).source).toBe("none");
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({ count: 9, changed: 9, status: "completed" });
    for (const id of shell) expect(await categoryOf(space, id)).toMatchObject({ categoryId: fuel });
    expect((await categoryOf(space, cheap)).source).toBe("none");
    const undone = await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {});
    expect(undone.statusCode, undone.body).toBe(200);
    expect(undone.json()).toMatchObject({
      status: "undone",
      undo: { available: false, restored: 9, notRestored: 0 },
    });
    for (const id of shell)
      expect(await categoryOf(space, id)).toMatchObject({ categoryId: null, source: "none" });
  });

  it("BUD-01@poc EC4: a rule made from a transaction's details, applied to the past, leaves a transfer's sides and a split transaction as they were", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const savings = await createAccount(space, "Синтетичні заощадження");
    const fuel = await category(space, "Пальне");
    const groceries = await category(space, "Продукти");
    const plain = await purchase(space, account, "SHELL", "-45.10", "2026-10-01");
    const split = await purchase(space, account, "SHELL", "-60.00", "2026-10-02");
    const parts = await call(space, "POST", `/v1/transactions/${split}/split`, {
      mode: "categories",
      parts: [
        { categoryId: groceries, amount: "-40.00" },
        { categoryId: groceries, amount: "-20.00" },
      ],
    });
    expect(parts.statusCode, parts.body).toBe(200);
    const out = await purchase(space, account, "SHELL", "-300.00", "2026-10-03");
    const into = await purchase(space, savings, "SHELL", "300.00", "2026-10-03");
    // The pairing itself is FIN-03's; here only its state matters: both sides carry one transfer id.
    await db.owner.query(
      `UPDATE transactions.transactions SET transfer_id = $3 WHERE household_id = $1 AND id = ANY($2)`,
      [space.householdId, [out, into], randomUUID()],
    );
    const sides = [out, into];
    const rule = await createRule(space, { conditions: [merchantIs("Shell", "contains")], categoryId: fuel });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({ count: 1, changed: 1, status: "completed" });
    expect(await categoryOf(space, plain)).toMatchObject({ categoryId: fuel, source: "rule" });
    for (const id of [split, ...sides])
      expect(await categoryOf(space, id), id).toMatchObject({ categoryId: null, source: "none" });
  });

  it("BUD-14@poc AC4: «Продукти» «за правилом №1» changed by hand to «Дім»; the next day rule №1 is changed and applied — the manual category stays, «Пропущено: ручні зміни (1)»", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const rule = await createRule(space, { conditions: [merchantIs("Synth Market")], categoryId: groceries });
    const ids = [
      await purchase(space, account, "SYNTH MARKET 01", "-20.00", "2026-10-14"),
      await purchase(space, account, "SYNTH MARKET 02", "-21.00", "2026-10-15"),
      await purchase(space, account, "SYNTH MARKET 03", "-22.00", "2026-10-16"),
    ];
    await runWorker(space.householdId);
    expect(await categoryOf(space, ids[0]!)).toMatchObject({ source: "rule", rule: { position: 1 } });
    expect(
      (await call(space, "PUT", `/v1/transactions/${ids[0]}/category`, { categoryId: home })).statusCode,
    ).toBe(200);
    now = NOW + DAY;
    await call(space, "PATCH", `/v1/category-rules/${rule.id}`, { tags: ["щодня"] });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({
      count: 3,
      changed: 3,
      skipped: { manual: 1, unchanged: 0, unavailable: 0 },
    });
    expect(await categoryOf(space, ids[0]!)).toMatchObject({ categoryId: home, source: "manual" });
    // FR 9: the other action of the rule (tags) still applies to the transaction changed by hand.
    expect(await tagsOf(space, ids[0]!)).toEqual(["щодня"]);
    expect(await categoryOf(space, ids[1]!)).toMatchObject({ categoryId: groceries, source: "rule" });
  });

  it("BUD-14@poc AC5, EC1: a rule that would change 1 200 past transactions — the first 500 at once, the rest in the background with «Оброблено X з N»; «Відмінити» runs in the background too", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const subscriptions = await category(space, "Підписки");
    const seed = await purchase(space, account, "SYNTH STREAM 77", "-9.99", "2026-10-16");
    await copies(space.householdId, seed, 1199);
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Stream")],
      categoryId: subscriptions,
    });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({
      status: "running",
      background: true,
      count: 1200,
      processed: 500,
      changed: 500,
    });
    expect((await run(space, report.id)).processed).toBe(500);
    // Another run in the space waits for this one.
    const second = await call(space, "POST", `/v1/category-rules/${rule.id}/apply`, {});
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json().code).toBe("RULE_RUN_RUNNING");
    expect((await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {})).json().code).toBe(
      "RULE_RUN_RUNNING",
    );
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({
      status: "completed",
      processed: 1200,
      changed: 1200,
    });
    const { rows } = await db.owner.query(
      `SELECT count(*) AS n FROM categorization.transaction_categories
        WHERE household_id = $1 AND category_id = $2 AND rule_id = $3`,
      [space.householdId, subscriptions, rule.id],
    );
    expect(Number(rows[0].n)).toBe(1200);

    const undo = await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {});
    expect(undo.statusCode, undo.body).toBe(200);
    expect(undo.json()).toMatchObject({ status: "undoing", undo: { restored: 500 } });
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({
      status: "undone",
      undo: { restored: 1200, notRestored: 0 },
    });
    const left = await db.owner.query(
      `SELECT count(*) AS n FROM categorization.transaction_categories WHERE household_id = $1 AND category_id = $2`,
      [space.householdId, subscriptions],
    );
    expect(Number(left.rows[0].n)).toBe(0);
  });

  it("BUD-14@poc AC6: the run ended 8 days ago — «Відмінити» is refused with «Час для відміни минув»; an undone run — «Запуск уже відмінено»", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Cafe")],
      categoryId: await category(space, "Продукти"),
    });
    await purchase(space, account, "SYNTH CAFE", "-4.50");
    const old = await apply(space, rule.id);
    now = NOW + 8 * DAY;
    expect((await run(space, old.id)).undo).toMatchObject({ available: false });
    const late = await call(space, "POST", `/v1/category-rule-runs/${old.id}/undo`, {});
    expect(late.statusCode, late.body).toBe(409);
    expect(late.json().code).toBe("RULE_RUN_UNDO_EXPIRED");

    const fresh = await apply(space, rule.id);
    expect((await call(space, "POST", `/v1/category-rule-runs/${fresh.id}/undo`, {})).statusCode).toBe(200);
    const again = await call(space, "POST", `/v1/category-rule-runs/${fresh.id}/undo`, {});
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json().code).toBe("RULE_RUN_UNDONE");
  });

  it("BUD-14@poc EC5: a transaction changed after the run — «Відмінити» keeps that change and reports it as not restored; the others get their values back", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const home = await category(space, "Дім");
    const ids = [
      await purchase(space, account, "SYNTH DELI 1", "-10.00", "2026-10-13"),
      await purchase(space, account, "SYNTH DELI 2", "-11.00", "2026-10-14"),
      await purchase(space, account, "SYNTH DELI 3", "-12.00", "2026-10-15"),
    ];
    // The third had a tag of its own before the run.
    await call(space, "PATCH", `/v1/transactions/${ids[2]}/attributes`, { tags: ["свій"] });
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Deli")],
      categoryId: groceries,
      tags: ["делі"],
    });
    const report = await apply(space, rule.id);
    expect(report.changed).toBe(3);
    // After the run: the first's category changed by hand, the second's tags changed by hand.
    await call(space, "PUT", `/v1/transactions/${ids[0]}/category`, { categoryId: home });
    await call(space, "PATCH", `/v1/transactions/${ids[1]}/attributes`, { tags: ["делі", "моє"] });
    const undone = await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {});
    expect(undone.statusCode, undone.body).toBe(200);
    expect(undone.json()).toMatchObject({ status: "undone", undo: { restored: 1, notRestored: 2 } });
    expect(await categoryOf(space, ids[0]!)).toMatchObject({ categoryId: home, source: "manual" });
    expect(await tagsOf(space, ids[0]!)).toEqual([]);
    expect(await categoryOf(space, ids[1]!)).toMatchObject({ categoryId: null, source: "none" });
    expect(await tagsOf(space, ids[1]!)).toEqual(["делі", "моє"]);
    expect(await categoryOf(space, ids[2]!)).toMatchObject({ categoryId: null, source: "none" });
    expect(await tagsOf(space, ids[2]!)).toEqual(["свій"]);
    await runWorker(space.householdId);
    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.rule-run",
      id: report.id,
    });
    expect(entries.map((e) => e.action)).toEqual(["create", "update"]);
  });

  it("BUD-14@poc FR 10: a rule that needs attention is not applied to the existing transactions", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const res = await call(space, "GET", "/v1/categories");
    const group = (res.json().groups as { id: string; name: string }[]).find((g) => g.name === "Харчування")!;
    const coffee = (await call(space, "POST", "/v1/categories", { groupId: group.id, name: "Кава" })).json()
      .id as string;
    const rule = await createRule(space, { conditions: [merchantIs("Synth Coffee")], categoryId: coffee });
    await purchase(space, account, "SYNTH COFFEE", "-3.20");
    expect((await call(space, "DELETE", `/v1/categories/${coffee}`)).statusCode).toBeLessThan(300);
    const refused = await call(space, "POST", `/v1/category-rules/${rule.id}/apply`, {});
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe("RULE_NEEDS_ATTENTION");
  });
});

describe("Concurrency: two simultaneous runs and undos of one space", () => {
  it("BUD-14@poc FR 7: two «Застосувати» at once change each transaction once; two «Відмінити» at once restore once", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const ids = await purchases(space, account, "SYNTH GROCER", 6, "-15.00");
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Grocer")],
      categoryId: groceries,
      tags: ["їжа"],
    });
    const both = await Promise.all([
      call(space, "POST", `/v1/category-rules/${rule.id}/apply`, {}),
      call(space, "POST", `/v1/category-rules/${rule.id}/apply`, {}),
    ]);
    const ok = both.filter((r) => r.statusCode === 201).map((r) => r.json() as RunBody);
    for (const r of both) expect([201, 409], r.body).toContain(r.statusCode);
    expect(ok.length).toBeGreaterThan(0);
    expect(ok.reduce((n, r) => n + r.changed, 0)).toBe(6);
    for (const id of ids) {
      expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries });
      expect(await tagsOf(space, id)).toEqual(["їжа"]);
    }
    const changedRun = ok.find((r) => r.changed === 6)!;
    const undos = await Promise.all([
      call(space, "POST", `/v1/category-rule-runs/${changedRun.id}/undo`, {}),
      call(space, "POST", `/v1/category-rule-runs/${changedRun.id}/undo`, {}),
    ]);
    expect(undos.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(undos.find((r) => r.statusCode === 200)!.json().undo.restored).toBe(6);
    for (const id of ids) {
      expect(await categoryOf(space, id)).toMatchObject({ categoryId: null, source: "none" });
      expect(await tagsOf(space, id)).toEqual([]);
    }
    await runWorker(space.householdId);
    for (const id of ids)
      expect(
        await audit.entriesFor(space.householdId, { type: "categorization.transaction-category", id }),
      ).toHaveLength(2);
  });
});

describe("BUD-14@poc «Права доступу» of the runs", () => {
  it("BUD-14@poc «Права доступу»: a run of another space is not found; a viewer reads but cannot apply or undo; a scoped member cannot apply and sees nothing; the flag off — no route", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const account = await createAccount(space);
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Kiosk")],
      categoryId: await category(space, "Продукти"),
    });
    await purchase(space, account, "SYNTH KIOSK", "-2.00");
    expect((await call(other, "POST", `/v1/category-rules/${rule.id}/apply`, {})).statusCode).toBe(404);
    expect(
      (await call(space, "POST", `/v1/category-rules/${rule.id}/apply`, {}, { role: "viewer" })).statusCode,
    ).toBe(403);
    expect((await call(space, "POST", `/v1/category-rules/${rule.id}/apply`, {}, SCOPED)).statusCode).toBe(
      403,
    );
    const report = await apply(space, rule.id);
    expect((await call(other, "GET", `/v1/category-rule-runs/${report.id}`)).statusCode).toBe(404);
    expect((await call(other, "POST", `/v1/category-rule-runs/${report.id}/undo`, {})).statusCode).toBe(404);
    expect(
      (await call(space, "GET", `/v1/category-rule-runs/${report.id}`, undefined, { role: "viewer" }))
        .statusCode,
    ).toBe(200);
    expect(
      (await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {}, { role: "viewer" }))
        .statusCode,
    ).toBe(403);
    expect(
      (await call(space, "GET", `/v1/category-rule-runs/${report.id}`, undefined, SCOPED)).statusCode,
    ).toBe(404);
    expect((await call(space, "GET", "/v1/category-rule-runs", undefined, SCOPED)).statusCode).toBe(404);
    off.add("categorization.rules");
    expect((await call(space, "GET", `/v1/category-rule-runs/${report.id}`)).statusCode).toBe(404);
    expect((await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {})).statusCode).toBe(404);
  });
});

describe("ARC-04@poc FR 2–4: a background part that dies and the daily recovery (#249)", () => {
  it("ARC-04@poc FR 4: the background part of a run is dead — nothing more is processed until the daily recovery puts it back, then the run completes once", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const seed = await purchase(space, account, "SYNTH BULK 5", "-1.00", "2026-10-16");
    await copies(space.householdId, seed, 599);
    const rule = await createRule(space, { conditions: [merchantIs("Synth Bulk")], categoryId: groceries });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({ status: "running", processed: 500 });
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
    expect(
      telemetry.memory
        .logRecords()
        .filter((r) => r.body === "categorization.jobs_requeued")
        .map((r) => r.severityText),
    ).toContain("WARN");
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({ status: "completed", processed: 600, changed: 600 });
    expect(
      await audit.entriesFor(space.householdId, { type: "categorization.rule-run", id: report.id }),
    ).toHaveLength(1);
  });

  it("NFR-12@poc FR 3: the space's erasure takes the runs and their records", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Erase")],
      categoryId: await category(space, "Продукти"),
    });
    await purchase(space, account, "SYNTH ERASE", "-1.00");
    await apply(space, rule.id);
    await createCategorizationErasure(db.databases.for("categorization")).eraseHousehold(space.householdId);
    for (const table of ["rule_runs", "rule_run_items"]) {
      const left = await db.owner.query(
        `SELECT count(*) AS n FROM categorization.${table} WHERE household_id = $1`,
        [space.householdId],
      );
      expect(Number(left.rows[0].n), table).toBe(0);
    }
  });
});

async function tagNamesOfSpace(space: Space): Promise<string[]> {
  const res = await call(space, "GET", "/v1/transaction-tags");
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().items as { name: string }[]).map((t) => t.name);
}

/** A custom category «name» in the group of «Продукти». */
async function customCategory(space: Space, name: string): Promise<string> {
  const groceries = await category(space, "Продукти");
  const tree = await call(space, "GET", "/v1/categories");
  const groupId = (tree.json().groups as { id: string; categories: { id: string }[] }[]).find((g) =>
    g.categories.some((c) => c.id === groceries),
  )!.id;
  const made = await call(space, "POST", "/v1/categories", { groupId, name });
  expect(made.statusCode, made.body).toBe(201);
  return made.json().id as string;
}

describe("Review of #492: «Відмінити» and the background parts give only a category in use (BUD-01 FR 9, FR 12)", () => {
  it("BUD-14@poc FR 7, BUD-01@poc FR 12: «Відмінити» does not put a transaction back into a category deleted since the run", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const custom = await customCategory(space, "Синтетична кава");
    const ids = [
      await purchase(space, account, "SYNTH CAFE 1", "-3.00", "2026-10-14"),
      await purchase(space, account, "SYNTH CAFE 2", "-4.00", "2026-10-15"),
    ];
    const first = await createRule(space, { conditions: [merchantIs("Synth Cafe")], categoryId: custom });
    expect(await apply(space, first.id)).toMatchObject({ status: "completed", changed: 2 });
    const second = await createRule(space, { conditions: [merchantIs("Synth Caf")], categoryId: groceries });
    const report = await apply(space, second.id);
    expect(report).toMatchObject({ status: "completed", changed: 2 });
    // The custom category is empty now: the rule that named it and the category itself are deleted.
    expect((await call(space, "DELETE", `/v1/category-rules/${first.id}`)).statusCode).toBe(200);
    const gone = await call(space, "DELETE", `/v1/categories/${custom}`);
    expect(gone.statusCode, gone.body).toBe(200);
    const undone = await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {});
    expect(undone.statusCode, undone.body).toBe(200);
    expect(undone.json()).toMatchObject({ status: "undone", undo: { restored: 0, notRestored: 2 } });
    for (const id of ids) expect((await categoryOf(space, id)).categoryId, id).toBe(groceries);
  });

  it("BUD-14@poc FR 7, BUD-01@poc FR 9: the rule's category merged away while the run is in the background — the records left take nothing", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const custom = await customCategory(space, "Синтетичний ринок");
    const seed = await purchase(space, account, "SYNTH MARKET", "-1.00", "2026-10-16");
    await copies(space.householdId, seed, 599);
    const rule = await createRule(space, { conditions: [merchantIs("Synth Market")], categoryId: custom });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({ status: "running", processed: 500 });
    const merged = await call(space, "POST", `/v1/categories/${custom}/merge`, { targetId: groceries });
    expect(merged.statusCode, merged.body).toBe(200);
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({
      status: "completed",
      changed: 500,
      skipped: { unavailable: 100 },
    });
    const left = await db.owner.query(
      `SELECT count(*) AS n FROM categorization.transaction_categories WHERE household_id = $1 AND category_id = $2`,
      [space.householdId, custom],
    );
    expect(Number(left.rows[0].n)).toBe(0);
  });
});

describe("Review of #492: the background part checks each record again", () => {
  it("BUD-14@poc FR 15: the rule deleted while its run is in the background — the records left are not changed, the run ends", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const seed = await purchase(space, account, "SYNTH LATE 1", "-1.00", "2026-10-16");
    await copies(space.householdId, seed, 599);
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Late")],
      categoryId: await category(space, "Продукти"),
    });
    expect(await apply(space, rule.id)).toMatchObject({ status: "running", processed: 500 });
    expect((await call(space, "DELETE", `/v1/category-rules/${rule.id}`)).statusCode).toBe(200);
    await runWorker(space.householdId);
    const runs = (await call(space, "GET", "/v1/category-rule-runs")).json().items as RunBody[];
    expect(runs[0]).toMatchObject({ status: "completed", changed: 500, skipped: { unavailable: 100 } });
  });

  it("BUD-14@poc FR 7, FR 8: a transaction hidden while the run is in the background takes no category from it", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const seed = await purchase(space, account, "SYNTH LATE 2", "-1.00", "2026-10-16");
    await copies(space.householdId, seed, 599);
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Late")],
      categoryId: await category(space, "Продукти"),
    });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({ status: "running", processed: 500 });
    const { rows } = await db.owner.query(
      `SELECT transaction_id FROM categorization.rule_run_items WHERE run_id = $1 AND result = 'pending' LIMIT 1`,
      [report.id],
    );
    const hidden = rows[0].transaction_id as string;
    await db.owner.query(`UPDATE transactions.transactions SET hidden = true WHERE id = $1`, [hidden]);
    await runWorker(space.householdId);
    expect(await run(space, report.id)).toMatchObject({
      status: "completed",
      changed: 599,
      skipped: { unavailable: 1 },
    });
    const left = await db.owner.query(
      `SELECT count(*) AS n FROM categorization.transaction_categories WHERE transaction_id = $1`,
      [hidden],
    );
    expect(Number(left.rows[0].n)).toBe(0);
  });
});

describe("Review of #492: a rule's tags create a tag only for a change that is made", () => {
  it("BUD-14@poc FR 7, EC5: «Відмінити» does not create again a tag the user deleted since the run", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const id = await purchase(space, account, "SYNTH TAGGED", "-6.00");
    const own = await call(space, "PATCH", `/v1/transactions/${id}/attributes`, { tags: ["моє-синтетичне"] });
    expect(own.statusCode, own.body).toBe(200);
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Tagged")],
      categoryId: await category(space, "Продукти"),
      tags: ["софт"],
    });
    const report = await apply(space, rule.id);
    expect(await tagsOf(space, id)).toEqual(["моє-синтетичне", "софт"]);
    const tags = (await call(space, "GET", "/v1/transaction-tags")).json().items as {
      id: string;
      name: string;
    }[];
    const mine = tags.find((t) => t.name === "моє-синтетичне")!;
    const removed = await call(space, "DELETE", `/v1/transaction-tags/${mine.id}`);
    expect(removed.statusCode, removed.body).toBe(200);
    const undone = await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {});
    expect(undone.statusCode, undone.body).toBe(200);
    expect(undone.json()).toMatchObject({ status: "undone", undo: { notRestored: 1 } });
    expect(await tagNamesOfSpace(space)).not.toContain("моє-синтетичне");
    expect(await tagsOf(space, id)).toEqual(["софт"]);
  });

  it("BUD-14@poc FR 5: a transaction that already has 20 tags keeps them, and the rule's new tag is not created", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const id = await purchase(space, account, "SYNTH FULL", "-6.00");
    const twenty = Array.from({ length: 20 }, (_, i) => `синт-${i + 1}`);
    const own = await call(space, "PATCH", `/v1/transactions/${id}/attributes`, { tags: twenty });
    expect(own.statusCode, own.body).toBe(200);
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Full")],
      categoryId: await category(space, "Продукти"),
      tags: ["зайвий-синтетичний"],
    });
    expect(await apply(space, rule.id)).toMatchObject({ status: "completed", changed: 1 });
    expect(await tagsOf(space, id)).toEqual(twenty);
    expect(await tagNamesOfSpace(space)).not.toContain("зайвий-синтетичний");
  });

  it("BUD-14@poc FR 5: a transaction in a closed account takes no rule tag, and the tag is not created", async () => {
    const space = await newSpace();
    const made = await call(space, "POST", "/v1/accounts", {
      kind: "current",
      name: "Синтетичний закритий",
      balance: { amount: "6.00", currency: "EUR" },
      balanceDate: "2025-01-01",
    });
    const account = made.json().id as string;
    const id = await purchase(space, account, "SYNTH SHUT", "-6.00");
    const rule = await createRule(space, {
      conditions: [merchantIs("Synth Shut")],
      categoryId: await category(space, "Продукти"),
      tags: ["закритий-синтетичний"],
    });
    const closed = await call(space, "POST", `/v1/accounts/${account}/close`, { closedOn: "2026-10-17" });
    expect(closed.statusCode, closed.body).toBe(200);
    await apply(space, rule.id);
    expect(await tagsOf(space, id)).toEqual([]);
    expect(await tagNamesOfSpace(space)).not.toContain("закритий-синтетичний");
  });

  /** As the import of a table with a category column writes it (G6 part 2): the category with the source «з файлу». */
  async function setSource(
    space: Space,
    id: string,
    categoryId: string,
    source: "file" | "dictionary" | "manual",
  ) {
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (household_id, transaction_id)
       DO UPDATE SET category_id = $3, source = $4, version = transaction_categories.version + 1`,
      [space.householdId, id, categoryId, source],
    );
  }

  it("BUD-14@main-flows FR 7, AC9, FLW-17@main-flows FR 4: a transaction with the category «з файлу» keeps it when the rule is applied to the existing ones, yet the rule's tag is added", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const subscriptions = await category(space, "Підписки");
    const cinema = await category(space, "Пальне");
    const t = await purchase(space, account, "Netflix", "-44.90", "2026-10-10");
    await runWorker(space.householdId);
    await setSource(space, t, subscriptions, "file");
    const rule = await createRule(space, {
      conditions: [merchantIs("Netflix")],
      categoryId: cinema,
      tags: ["стрімінг"],
    });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({ count: 1, skipped: { manual: 0, file: 1, unchanged: 0 } });
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: subscriptions, source: "file" });
    expect(await tagsOf(space, t)).toEqual(["стрімінг"]);
  });

  it("BUD-14@main-flows FR 8, AC10, BUD-01@main-flows AC6: 14 Rozetka — 9 «з файлу», 1 «вручну», 4 «за словником»: the rule changes 4, the result counts «Пропущено: ручні зміни (1)» and «Пропущено: з файлу (9)»", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await category(space, "Дім");
    const tech = await category(space, "Продукти");
    const ids = await purchases(space, account, "Rozetka", 14, "-10.00");
    await runWorker(space.householdId);
    for (const [i, id] of ids.entries())
      await setSource(space, id, home, i < 9 ? "file" : i === 9 ? "manual" : "dictionary");
    const rule = await createRule(space, { conditions: [merchantIs("Rozetka")], categoryId: tech });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({ count: 14, changed: 4, skipped: { manual: 1, file: 9, unchanged: 0 } });
    expect(await categoryOf(space, ids[0]!)).toMatchObject({ categoryId: home, source: "file" });
    expect(await categoryOf(space, ids[13]!)).toMatchObject({ categoryId: tech, source: "rule" });
  });

  it("BUD-14@main-flows FR 7, BUD-01@main-flows FR 2: a new transaction that already has the category «з файлу» is not given the rule's category", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await category(space, "Дім");
    const tech = await category(space, "Продукти");
    await createRule(space, { conditions: [merchantIs("Rozetka")], categoryId: tech });
    const t = await purchase(space, account, "Rozetka", "-10.00", "2026-10-10");
    await setSource(space, t, home, "file");
    await runWorker(space.householdId);
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: home, source: "file" });
  });

  it("BUD-01@main-flows AC2: a user changes the category «з файлу» in the details — the source is «вручну»", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const gifts = await category(space, "Пальне");
    const t = await purchase(space, account, "Сільпо", "-20.00", "2026-10-10");
    await runWorker(space.householdId);
    await setSource(space, t, groceries, "file");
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: groceries, source: "file" });
    const set = await call(space, "PUT", `/v1/transactions/${t}/category`, { categoryId: gifts });
    expect(set.statusCode, set.body).toBe(200);
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: gifts, source: "manual" });
  });
});

describe("BUD-01@main-flows AC6 (server part; the toggle in the transaction details is plan row 5): the rule applied to the past changes the past on the server", () => {
  it("BUD-01@main-flows AC6 (server part): 14 more Rozetka — 9 «з файлу» «Дім › Побут» and 5 «за словником»; a category set on one with the box changes 5, the 9 stay, and «Відмінити» gives the 5 back", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await customCategory(space, "Побут");
    const tech = await customCategory(space, "Техніка");
    const ids = await purchases(space, account, "ROZETKA", 15);
    const [first, ...others] = ids as [string, ...string[]];
    const fromFile = others.slice(0, 9);
    const fromDictionary = others.slice(9);
    for (const [list, source] of [
      [fromFile, "file"],
      [fromDictionary, "dictionary"],
    ] as const)
      await db.owner.query(
        `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
         SELECT $1, t, $3, $4 FROM unnest($2::uuid[]) AS t
         ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = EXCLUDED.category_id, source = EXCLUDED.source`,
        [space.householdId, list, home, source],
      );
    expect(
      (await call(space, "PUT", `/v1/transactions/${first}/category`, { categoryId: tech })).statusCode,
    ).toBe(200);
    const rule = await createRule(space, {
      conditions: [merchantIs("Rozetka", "contains")],
      categoryId: tech,
    });
    const report = await apply(space, rule.id);
    expect(report).toMatchObject({ status: "completed", changed: 5, skipped: { manual: 1 } });
    for (const id of fromDictionary)
      expect(await categoryOf(space, id), id).toMatchObject({ categoryId: tech, source: "rule" });
    for (const id of fromFile)
      expect(await categoryOf(space, id), id).toMatchObject({ categoryId: home, source: "file" });
    expect(await categoryOf(space, first)).toMatchObject({ categoryId: tech, source: "manual" });
    const undone = await call(space, "POST", `/v1/category-rule-runs/${report.id}/undo`, {});
    expect(undone.statusCode, undone.body).toBe(200);
    for (const id of fromDictionary)
      expect(await categoryOf(space, id), id).toMatchObject({ categoryId: home, source: "dictionary" });
  });
});

describe("BUD-01@main-flows FR 3 (review of #1905): the N of «Змінити й у N уже розібраних» is what the run changes", () => {
  it("BUD-01@main-flows AC6: 14 more Rozetka — 9 «з файлу», 5 «за словником» — and one set «вручну»: the matches say count 15, applicable 5, and the run changes exactly those 5", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await customCategory(space, "Побут");
    const tech = await customCategory(space, "Техніка");
    const ids = await purchases(space, account, "ROZETKA", 15);
    const [first, ...others] = ids as [string, ...string[]];
    for (const [list, source] of [
      [others.slice(0, 9), "file"],
      [others.slice(9), "dictionary"],
    ] as const)
      await db.owner.query(
        `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
         SELECT $1, t, $3, $4 FROM unnest($2::uuid[]) AS t
         ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = EXCLUDED.category_id, source = EXCLUDED.source`,
        [space.householdId, list, home, source],
      );
    expect(
      (await call(space, "PUT", `/v1/transactions/${first}/category`, { categoryId: tech })).statusCode,
    ).toBe(200);
    const conditions = [merchantIs("Rozetka", "contains")];
    const shown = await call(space, "POST", "/v1/category-rules/matches", { conditions });
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json()).toMatchObject({ count: 15, applicable: 5 });
    const rule = await createRule(space, { conditions, categoryId: tech });
    expect(await apply(space, rule.id)).toMatchObject({ status: "completed", changed: 5 });
  });
});

describe("BUD-01@main-flows FR 3: what the N already sorted transactions of «Змінити категорію» are", () => {
  interface Shown {
    count: number;
    applicable: number;
    applicableCategories?: { categoryId: string | null; count: number }[];
    items: {
      transactionId: string;
      categoryId?: string | null;
      bankDescription?: string | null;
    }[];
    truncated: boolean;
  }
  const conditions = [merchantIs("Zelena Lavka")];
  const matches = async (space: Space, otherThan?: string, principal: Principal = {}) =>
    call(
      space,
      "POST",
      `/v1/category-rules/matches${otherThan ? `?otherThan=${otherThan}` : ""}`,
      { conditions },
      principal,
    );
  const shown = async (space: Space, otherThan?: string) => {
    const res = await matches(space, otherThan);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Shown;
  };
  /** `n` purchases on consecutive days back from 2026-10-15, newest first. */
  async function daily(space: Space, account: string, n: number) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++)
      ids.push(
        await purchase(
          space,
          account,
          "Zelena Lavka",
          "-12.30",
          new Date(Date.UTC(2026, 9, 15 - i)).toISOString().slice(0, 10),
        ),
      );
    return ids;
  }
  const sourced = (space: Space, ids: string[], categoryId: string, source: string) =>
    db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       SELECT $1, t, $3, $4 FROM unnest($2::uuid[]) AS t
       ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = EXCLUDED.category_id, source = EXCLUDED.source`,
      [space.householdId, ids, categoryId, source],
    );
  const total = (s: Shown) => s.applicableCategories!.reduce((sum, c) => sum + c.count, 0);

  it("BUD-01@main-flows FR 3: the breakdown by the current category covers every applicable match, «Без категорії» included, «вручну» and «з файлу» excluded; `otherThan` leaves this transaction out and lists only applicable ones", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await customCategory(space, "Побут");
    const tech = await customCategory(space, "Техніка");
    const ids = await daily(space, account, 10);
    await sourced(space, ids.slice(0, 2), tech, "file");
    await sourced(space, ids.slice(2, 3), tech, "manual");
    await sourced(space, ids.slice(3, 7), home, "dictionary");
    await sourced(space, ids.slice(7, 8), tech, "bank");

    // Without `otherThan` the answer stays «Показати»: every match, no breakdown and no categories.
    const all = await shown(space);
    expect(all).toMatchObject({ count: 10, applicable: 7 });
    expect(all.applicableCategories).toBeUndefined();
    expect(all.items.map((i) => i.transactionId)).toEqual(ids);
    expect(all.items[0]).not.toHaveProperty("categoryId");

    const self = ids[3]!;
    const others = await shown(space, self);
    expect(others).toMatchObject({ count: 10, applicable: 7 });
    expect(total(others)).toBe(6);
    expect(others.applicableCategories).toEqual([
      { categoryId: home, count: 3 },
      { categoryId: null, count: 2 },
      { categoryId: tech, count: 1 },
    ]);
    expect(others.items.map((i) => i.transactionId)).toEqual(ids.slice(4));
    expect(others.items.map((i) => i.categoryId)).toEqual([home, home, home, tech, null, null]);
    expect(others.items[0]!.bankDescription).toBeNull();

    // A transaction the run skips is in neither, so leaving it out changes nothing.
    const whole = await shown(space, ids[0]);
    expect(total(whole)).toBe(7);
    expect(whole.items.map((i) => i.transactionId)).toEqual(ids.slice(3));
  });

  it("BUD-01@main-flows FR 3: more than 100 matches — the breakdown counts them all, the list has the newest 100 applicable even when the newest 100 matches are protected", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await customCategory(space, "Побут");
    const ids = await daily(space, account, 205);
    await sourced(space, ids.slice(0, 100), home, "file");

    const others = await shown(space, ids[204]);
    expect(others).toMatchObject({ count: 205, applicable: 105 });
    expect(others.applicableCategories).toEqual([{ categoryId: null, count: 104 }]);
    expect(others.items.map((i) => i.transactionId)).toEqual(ids.slice(100, 200));
    expect((await shown(space)).items.map((i) => i.transactionId)).toEqual(ids.slice(0, 100));
  });

  it("BUD-01@main-flows FR 3 «Права доступу»: a scoped member gets neither counts nor list; another space's transactions are absent", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const mine = await daily(space, await createAccount(space), 2);
    const theirs = await daily(other, await createAccount(other), 3);

    expect((await matches(space, mine[0], SCOPED)).statusCode).toBe(404);

    const result = await shown(space, theirs[0]);
    expect(result).toMatchObject({ count: 2, applicable: 2 });
    expect(result.applicableCategories).toEqual([{ categoryId: null, count: 2 }]);
    expect(result.items.map((i) => i.transactionId)).toEqual(mine);
  });
});

describe("BUD-01@main-flows FR 3 (security review of #2422): `otherThan` is no oracle and shows only what the run changes", () => {
  const conditions = [merchantIs("Synth Kiosk")];
  const ask = (space: Space, query: string, principal: Principal = {}) =>
    call(space, "POST", `/v1/category-rules/matches${query}`, { conditions }, principal);

  it("BUD-01@main-flows FR 3: an id of another space, an unknown id and an own transaction that does not match give the same answer", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const account = await createAccount(space);
    await purchases(space, account, "Synth Kiosk", 3);
    const [unrelated] = await purchases(space, account, "Synth Bakery", 1);
    const [foreign] = await purchases(other, await createAccount(other), "Synth Kiosk", 1);
    const answers = [];
    for (const id of [foreign, unrelated, randomUUID()]) {
      const res = await ask(space, `?otherThan=${id}`);
      expect(res.statusCode, res.body).toBe(200);
      answers.push(res.json());
    }
    expect(answers[0]).toMatchObject({ count: 3, applicableCategories: [{ categoryId: null, count: 3 }] });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  it("BUD-01@main-flows FR 3: a malformed, repeated or unknown query is 400 without the value; a scoped viewer gets 404, a viewer the list", async () => {
    const space = await newSpace();
    await purchases(space, await createAccount(space), "Synth Kiosk", 1);
    const id = randomUUID();
    for (const query of [
      "?otherThan=synth-marker",
      `?otherThan=${id}&otherThan=${id}`,
      `?otherThan=`,
      `?other=${id}`,
    ]) {
      const res = await ask(space, query);
      expect(res.statusCode, query).toBe(400);
      expect(leakText(res.body)).not.toContain("synth-marker");
      expect(leakText(res.body)).not.toContain(id);
    }
    const scoped = await ask(space, `?otherThan=${id}`, { role: "viewer", scoped: true });
    expect(scoped.statusCode).toBe(404);
    expect(leakText(scoped.body)).not.toContain("applicable");
    expect((await ask(space, `?otherThan=${id}`, { role: "viewer" })).statusCode).toBe(200);
  });

  it("BUD-01@main-flows FR 3: transfers, split, merged and hidden rows are in neither the breakdown nor the list; the run changes exactly the listed ones; the bank's text only with `otherThan`", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const home = await customCategory(space, "Побут");
    const tech = await customCategory(space, "Техніка");
    const ids = await purchases(space, account, "Synth Kiosk", 9);
    const [self, transfer, split, merged, hidden, file, ...open] = ids as [
      string,
      string,
      string,
      string,
      string,
      string,
      ...string[],
    ];
    const set = (id: string, sql: string, ...more: unknown[]) =>
      db.owner.query(`UPDATE transactions.transactions SET ${sql} WHERE household_id = $1 AND id = $2`, [
        space.householdId,
        id,
        ...more,
      ]);
    await set(transfer, "transfer_id = gen_random_uuid()");
    await set(split, "split_mode = 'months'");
    await set(merged, "merged_into = $3", self);
    await set(hidden, "hidden = true");
    for (const id of ids) await set(id, "source = 'imported', bank_description = 'SYNTH-TEXT'");
    for (const [id, source] of [
      [file, "file"],
      [open[0], "dictionary"],
    ])
      await db.owner.query(
        `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = EXCLUDED.category_id, source = EXCLUDED.source`,
        [space.householdId, id, home, source],
      );
    const plain = await ask(space, "");
    expect(plain.statusCode, plain.body).toBe(200);
    expect(leakText(plain.body)).not.toContain("SYNTH-TEXT");
    expect(leakText(plain.body)).not.toContain("categoryId");

    const res = await ask(space, `?otherThan=${self}`);
    expect(res.statusCode, res.body).toBe(200);
    const shown = res.json() as {
      applicableCategories: { categoryId: string | null; count: number }[];
      items: { transactionId: string; bankDescription: string | null }[];
    };
    expect(shown.items.map((i) => i.transactionId)).toEqual(open);
    expect(shown.items.every((i) => i.bankDescription === "SYNTH-TEXT")).toBe(true);
    expect(shown.applicableCategories).toEqual([
      { categoryId: null, count: 2 },
      { categoryId: home, count: 1 },
    ]);

    // As the dialog saves: the transaction by hand, the rule, the run.
    expect(
      (await call(space, "PUT", `/v1/transactions/${self}/category`, { categoryId: tech })).statusCode,
    ).toBe(200);
    const rule = await createRule(space, { conditions, categoryId: tech });
    expect(await apply(space, rule.id)).toMatchObject({ status: "completed", changed: open.length });
    for (const id of open)
      expect(await categoryOf(space, id)).toMatchObject({ categoryId: tech, source: "rule" });
    expect(await categoryOf(space, file)).toMatchObject({ categoryId: home, source: "file" });
  });

  it("BUD-01@main-flows FR 3: `otherThan` in upper case leaves out the same transaction", async () => {
    const space = await newSpace();
    const [self] = await purchases(space, await createAccount(space), "Synth Kiosk", 3);
    const lower = await ask(space, `?otherThan=${self}`);
    const upper = await ask(space, `?otherThan=${self!.toUpperCase()}`);
    expect(upper.statusCode, upper.body).toBe(200);
    expect(upper.json()).toEqual(lower.json());
    expect(upper.json()).toMatchObject({ applicableCategories: [{ categoryId: null, count: 2 }] });
  });
});
