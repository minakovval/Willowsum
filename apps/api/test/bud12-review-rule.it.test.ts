import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import {
  createMerchantDirectory,
  createMerchantsServices,
  createReviewGroupDirectory,
} from "../src/modules/merchants/index.ts";
import {
  createReviewConfirmations,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionTexts,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";

/**
 * BUD-12@poc FR 14, FR 6, AC8, AC12 (server part 2), through the real API on a real PostgreSQL: «Запам'ятати:
 * <мерчант> → <категорія>» in «До розбору» makes the rule, sets the category and confirms every queued transaction of
 * the group in one request (the count in the answer), and its «Скасувати» (24 hours, once) puts them back together.
 * Every name and amount is synthetic; the session is the test's principal header; the clock is a variable.
 *
 * The queue is filled only by the import of statement files (FR 8; not built yet): `queue()` stands for it.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-17T10:00:00Z");
const REVIEW = "transactions.review";
const RULES = "categorization.rules";
const GROUPS = "/v1/transaction-review/merchant-groups";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let clockNow = NOW;
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Group {
  id: string;
  merchant: { id: string; name: string; initials: string; intermediary: boolean };
  count: number;
  totals: { amount: string; currency: string }[];
  oldest: string;
  suggestedCategoryId: string | null;
  mixedCategories: boolean;
  counterparty: string | null;
}

interface GroupsPage {
  items: Group[];
  page: number;
  pageSize: number;
  count: number;
  ungrouped: { count: number; totals: { amount: string; currency: string }[] };
  transactionCount: number;
  truncated: boolean;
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

async function groups(space: Space, query = ""): Promise<GroupsPage> {
  const res = await call(space, "GET", `${GROUPS}${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as GroupsPage;
}

async function counter(space: Space): Promise<number> {
  const res = await call(space, "GET", "/v1/transaction-review");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().count as number;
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

async function setCategory(space: Space, id: string, name: string): Promise<void> {
  const res = await call(space, "PUT", `/v1/transactions/${id}/category`, {
    categoryId: await category(space, name),
  });
  expect(res.statusCode, res.body).toBe(200);
}

const categoryOf = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}/category`)).json().categoryId as string | null;
const reviewOf = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json().review as string | null;

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const base = fakeFlags();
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
            merchants: createMerchantDirectory(db.databases.for("merchants")),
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
});

const REMEMBER = (groupId: string) => `${GROUPS}/${groupId}/remember`;
const RUN = (runId: string) => `/v1/transaction-review/rule-runs/${runId}`;

interface Run {
  id: string;
  status: "completed" | "undone";
  rule: { id: string; created: boolean; removed: boolean | null };
  categoryId: string;
  confirmed: number;
  categorized: number;
  restored: number | null;
  notRestored: number | null;
  undo: { available: boolean; until: string };
}

async function remember(space: Space, groupId: string, categoryId: string, principal = {}) {
  return call(space, "POST", REMEMBER(groupId), { categoryId }, principal);
}

async function groupOf(space: Space, name: string): Promise<Group> {
  const group = (await groups(space)).items.find((g) => g.merchant.name === name);
  expect(group, name).toBeDefined();
  return group!;
}

async function versionOf(space: Space, id: string): Promise<number> {
  return (await call(space, "GET", `/v1/transactions/${id}`)).json().version as number;
}

async function rules(space: Space): Promise<{ id: string; categoryId: string }[]> {
  return (await call(space, "GET", "/v1/category-rules")).json().items;
}

describe("BUD-12@poc FR 14, AC8 (server part 2): «Запам'ятати» confirms the group and makes the rule", () => {
  it("BUD-12@poc AC8: 18 of 103 from «Сільпо» — «Запам'ятати: Silpo → Продукти» confirms 18, makes the rule, answers with 18 and the progress is «лишилось 85»", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const silpo: string[] = [];
    for (let i = 0; i < 18; i++) silpo.push(await add(space, account, `-${10 + i}.00`, `SILPO ${1000 + i}`));
    const others: string[] = [];
    for (let i = 0; i < 85; i++) others.push(await add(space, account, "-1.00", `Синтетичний ${i % 5}`));
    await queue(space, [...silpo, ...others]);
    await runWorker(space.householdId);
    expect((await groups(space)).transactionCount).toBe(103);
    const group = await groupOf(space, "Silpo");

    const res = await remember(space, group.id, groceries);
    expect(res.statusCode, res.body).toBe(201);
    const run = res.json() as Run;
    expect(run).toMatchObject({
      status: "completed",
      rule: { created: true, removed: null },
      categoryId: groceries,
      confirmed: 18,
      categorized: 18,
      restored: null,
      undo: { available: true, until: new Date(NOW + 24 * 3600 * 1000).toISOString() },
    });
    for (const id of silpo) {
      expect(await reviewOf(space, id)).toBe("confirmed");
      expect(await categoryOf(space, id)).toBe(groceries);
    }
    expect(await counter(space)).toBe(85);
    expect((await groups(space)).items.some((g) => g.merchant.name === "Silpo")).toBe(false);
    // The rule is «Мерчант дорівнює Silpo» → «Продукти», and works on a new transaction of the merchant.
    const listed = (await call(space, "GET", "/v1/category-rules")).json().items as {
      id: string;
      categoryId: string;
      conditions: unknown[];
    }[];
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: run.rule.id,
      categoryId: groceries,
      conditions: [{ field: "merchant", operator: "equals", value: "Silpo" }],
    });
    const fresh = await add(space, account, "-4.00", "SILPO 2001");
    await runWorker(space.householdId);
    expect(await categoryOf(space, fresh)).toBe(groceries);
  });

  it("BUD-12@poc FR 14: the transactions already reviewed, the other merchants' and the other currencies' amounts stay untouched; the sums per currency do not change", async () => {
    const space = await newSpace();
    const eur = await createAccount(space);
    const usd = await createAccount(space, "USD");
    const queued = [
      await add(space, eur, "-0.10", "POS SILPO 1234"),
      await add(space, eur, "-0.20", "SILPO 0042 KYIV"),
      await add(space, usd, "-5.55", "POS SILPO 1234", { currency: "USD" }),
    ];
    const reviewed = await add(space, eur, "-9.00", "POS SILPO 1234");
    const shell = await add(space, eur, "-50.00", "SHELL 077");
    await queue(space, [...queued, shell]);
    await setCategory(space, reviewed, "Кафе і ресторани");
    const reviewedVersion = await versionOf(space, reviewed);
    const shellVersion = await versionOf(space, shell);
    const group = await groupOf(space, "Silpo");
    expect(group.totals).toEqual([
      { amount: "-0.3", currency: "EUR" },
      { amount: "-5.55", currency: "USD" },
    ]);

    const res = await remember(space, group.id, await category(space, "Продукти"));
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ confirmed: 3, categorized: 3 });
    expect(await reviewOf(space, reviewed)).not.toBe("queued");
    expect(await categoryOf(space, reviewed)).toBe(await category(space, "Кафе і ресторани"));
    expect(await versionOf(space, reviewed)).toBe(reviewedVersion);
    expect(await reviewOf(space, shell)).toBe("queued");
    expect(await versionOf(space, shell)).toBe(shellVersion);
    // Amounts are not touched: each in its own currency, in minor units.
    const usdTx = (await call(space, "GET", `/v1/transactions/${queued[2]}`)).json();
    expect(usdTx.amount).toEqual({ amount: "-5.55", currency: "USD" });
    expect(await counter(space)).toBe(1);
  });

  it("BUD-12@poc FR 14: a category set by hand is kept (the transaction is still confirmed); the rule of the space is reused, not made twice", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const a = await add(space, account, "-1.00", "SHELL 077");
    const b = await add(space, account, "-2.00", "SHELL 078");
    await queue(space, [a, b]);
    await setCategory(space, a, "Кафе і ресторани");
    const fuel = await category(space, "Пальне");
    const group = await groupOf(space, "Shell");
    const first = (await remember(space, group.id, fuel)).json() as Run;
    expect(first).toMatchObject({ confirmed: 2, categorized: 1, rule: { created: true } });
    expect(await categoryOf(space, a)).toBe(await category(space, "Кафе і ресторани"));
    expect(await categoryOf(space, b)).toBe(fuel);
    // The same again with new queued transactions: the same rule.
    const c = await add(space, account, "-3.00", "SHELL 079");
    await queue(space, [c]);
    const second = (await remember(space, (await groupOf(space, "Shell")).id, fuel)).json() as Run;
    expect(second).toMatchObject({ confirmed: 1, rule: { id: first.rule.id, created: false } });
    expect(await rules(space)).toHaveLength(1);
  });

  it("BUD-12@poc FR 14: two simultaneous «Запам'ятати» of one group — the transactions are confirmed once, one rule is made, the counts add up", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await add(space, account, `-${i + 1}.00`, `SILPO ${1000 + i}`));
    await queue(space, ids);
    const group = await groupOf(space, "Silpo");
    const groceries = await category(space, "Продукти");
    const results = await Promise.all([
      remember(space, group.id, groceries),
      remember(space, group.id, groceries),
      remember(space, group.id, groceries),
    ]);
    for (const res of results) expect(res.statusCode, res.body).toBe(201);
    const runs = results.map((r) => r.json() as Run);
    expect(runs.reduce((n, r) => n + r.confirmed, 0)).toBe(6);
    expect(runs.filter((r) => r.rule.created)).toHaveLength(1);
    expect(await rules(space)).toHaveLength(1);
    for (const id of ids) expect(await reviewOf(space, id)).toBe("confirmed");
    expect(await counter(space)).toBe(0);
  });

  it("BUD-12@poc FR 14: the rule is not made when the category is not the space's (400) and nothing is confirmed", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const account = await createAccount(space);
    const id = await add(space, account, "-1.00", "SHELL 077");
    await queue(space, [id]);
    const group = await groupOf(space, "Shell");
    for (const categoryId of [randomUUID(), await category(other, "Пальне")]) {
      const res = await remember(space, group.id, categoryId);
      expect(res.statusCode, res.body).toBe(400);
    }
    expect(await reviewOf(space, id)).toBe("queued");
    expect(await rules(space)).toHaveLength(0);
  });

  it("BUD-12@poc FR 14: the audit entries of the rule and of the run are written", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const ids = [
      await add(space, account, "-1.00", "SHELL 077"),
      await add(space, account, "-2.00", "SHELL 078"),
    ];
    await queue(space, ids);
    const run = (
      await remember(space, (await groupOf(space, "Shell")).id, await category(space, "Пальне"))
    ).json() as Run;
    await runWorker(space.householdId);
    expect(
      (await audit.entriesFor(space.householdId, { type: "categorization.rule", id: run.rule.id })).length,
    ).toBe(1);
    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.rule-run",
      id: run.id,
    });
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries[0])).toContain('"count"');
  });
});

describe("BUD-12@poc FR 6, FR 14, AC12 (server part 2): «Скасувати» of «Запам'ятати»", () => {
  async function made(space: Space, n = 4) {
    const account = await createAccount(space);
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push(await add(space, account, `-${i + 1}.00`, `SILPO ${1000 + i}`));
    await queue(space, ids);
    const manual = await add(space, account, "-7.00", "SILPO 1077");
    await queue(space, [manual]);
    await setCategory(space, manual, "Кафе і ресторани");
    const group = await groupOf(space, "Silpo");
    const run = (await remember(space, group.id, await category(space, "Продукти"))).json() as Run;
    return { account, ids: [...ids, manual], manual, group, run };
  }

  it("BUD-12@poc AC12: after the run `undo.available` is true with the end of the 24 hours; after the 24 hours it is false and «Скасувати» is 409", async () => {
    const space = await newSpace();
    const { run } = await made(space);
    const got = await call(space, "GET", RUN(run.id));
    expect(got.statusCode, got.body).toBe(200);
    expect(got.json()).toMatchObject({ id: run.id, undo: { available: true, until: run.undo.until } });
    clockNow = NOW + 24 * 3600 * 1000;
    expect((await call(space, "GET", RUN(run.id))).json().undo.available).toBe(true);
    clockNow = NOW + 24 * 3600 * 1000 + 1;
    expect((await call(space, "GET", RUN(run.id))).json().undo.available).toBe(false);
    const late = await call(space, "POST", `${RUN(run.id)}/undo`, {});
    expect(late.statusCode, late.body).toBe(409);
    expect(late.json().code).toBe("RULE_RUN_UNDO_EXPIRED");
  });

  it("BUD-12@poc FR 6: «Скасувати» returns all transactions to the queue together, restores the categories exactly and removes the rule it made; a second «Скасувати» is 409", async () => {
    const space = await newSpace();
    const { ids, manual, run } = await made(space);
    const manualCategory = await category(space, "Кафе і ресторани");
    expect(run).toMatchObject({ confirmed: 5, categorized: 4 });
    expect(await counter(space)).toBe(0);

    const res = await call(space, "POST", `${RUN(run.id)}/undo`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      status: "undone",
      restored: 5,
      notRestored: 0,
      rule: { removed: true },
      undo: { available: false },
    });
    for (const id of ids) expect(await reviewOf(space, id)).toBe("queued");
    for (const id of ids.filter((i) => i !== manual)) expect(await categoryOf(space, id)).toBeNull();
    expect(await categoryOf(space, manual)).toBe(manualCategory);
    expect(await counter(space)).toBe(5);
    expect(await rules(space)).toHaveLength(0);

    const again = await call(space, "POST", `${RUN(run.id)}/undo`, {});
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json().code).toBe("RULE_RUN_UNDONE");
    expect(await counter(space)).toBe(5);
  });

  it("BUD-12@poc FR 6: a transaction changed after the confirmation is «не відновлено» — it stays confirmed with its change; the rest come back", async () => {
    const space = await newSpace();
    const { ids, run } = await made(space);
    const edited = ids[0]!;
    const patch = await call(space, "PATCH", `/v1/transactions/${edited}`, {
      amount: { amount: "-47.00", currency: "EUR" },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    await setCategory(space, ids[1]!, "Пальне");

    const res = await call(space, "POST", `${RUN(run.id)}/undo`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ restored: 4, notRestored: 1 });
    expect(await reviewOf(space, edited)).toBe("confirmed");
    for (const id of ids.slice(1)) expect(await reviewOf(space, id)).toBe("queued");
    // The category changed by hand since the run is not given back either.
    expect(await categoryOf(space, ids[1]!)).toBe(await category(space, "Пальне"));
    expect(await categoryOf(space, ids[2]!)).toBeNull();
  });

  it("BUD-12@poc FR 6: a rule changed after the run is not removed by «Скасувати»", async () => {
    const space = await newSpace();
    const { run } = await made(space);
    const edit = await call(space, "PATCH", `/v1/category-rules/${run.rule.id}`, { enabled: false });
    expect(edit.statusCode, edit.body).toBe(200);
    const res = await call(space, "POST", `${RUN(run.id)}/undo`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ rule: { removed: false } });
    expect(await rules(space)).toHaveLength(1);
  });

  it("BUD-12@poc FR 6: two simultaneous «Скасувати» — one wins, the other is 409, the transactions return once", async () => {
    const space = await newSpace();
    const { ids, run } = await made(space);
    const results = await Promise.all([
      call(space, "POST", `${RUN(run.id)}/undo`, {}),
      call(space, "POST", `${RUN(run.id)}/undo`, {}),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    for (const id of ids) expect(await reviewOf(space, id)).toBe("queued");
    expect(await counter(space)).toBe(ids.length);
  });

  it("BUD-12@poc FR 6: a run of «Запам'ятати» of an existing rule keeps the rule on «Скасувати»", async () => {
    const space = await newSpace();
    const { account, run } = await made(space);
    const more = await add(space, account, "-3.00", "SILPO 1099");
    await queue(space, [more]);
    const second = (
      await remember(space, (await groupOf(space, "Silpo")).id, await category(space, "Продукти"))
    ).json() as Run;
    expect(second.rule).toMatchObject({ id: run.rule.id, created: false });
    const res = await call(space, "POST", `${RUN(second.id)}/undo`, {});
    expect(res.json()).toMatchObject({ restored: 1, rule: { removed: false } });
    expect(await rules(space)).toHaveLength(1);
  });
});

describe("BUD-12@poc FR 14, FR 10 (server part 2): the new routes are the space's own", () => {
  it("BUD-12@poc FR 14: another space's group or run, an unknown id get 404, a scoped member 404 on the read and 403 on the writes; a viewer cannot change (403); a malformed id is 400", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const account = await createAccount(space);
    const id = await add(space, account, "-1.00", "SHELL 077");
    await queue(space, [id]);
    const group = await groupOf(space, "Shell");
    const fuel = await category(space, "Пальне");
    const scoped = { role: "editor", scoped: true };
    // Another space and an unknown group.
    expect((await remember(other, group.id, await category(other, "Пальне"))).statusCode).toBe(404);
    expect((await remember(space, randomUUID(), fuel)).statusCode).toBe(404);
    // A scoped member never has `household.data.write`: the write is refused before it reads anything.
    expect((await remember(space, group.id, fuel, scoped)).statusCode).toBe(403);
    expect((await remember(space, group.id, fuel, { role: "viewer" })).statusCode).toBe(403);
    expect((await call(space, "POST", REMEMBER("not-an-id"), { categoryId: fuel })).statusCode).toBe(400);
    expect(await reviewOf(space, id)).toBe("queued");

    const run = (await remember(space, group.id, fuel)).json() as Run;
    expect((await call(other, "GET", RUN(run.id))).statusCode).toBe(404);
    expect((await call(other, "POST", `${RUN(run.id)}/undo`, {})).statusCode).toBe(404);
    expect((await call(space, "GET", RUN(randomUUID()))).statusCode).toBe(404);
    expect((await call(space, "GET", RUN(run.id), undefined, scoped)).statusCode).toBe(404);
    expect((await call(space, "POST", `${RUN(run.id)}/undo`, {}, scoped)).statusCode).toBe(403);
    expect((await call(space, "POST", `${RUN(run.id)}/undo`, {}, { role: "viewer" })).statusCode).toBe(403);
    expect((await call(space, "GET", RUN(run.id), undefined, { role: "viewer" })).statusCode).toBe(200);
    // Nothing of the other space's requests changed the run.
    expect((await call(space, "GET", RUN(run.id))).json().status).toBe("completed");
    expect(await reviewOf(space, id)).toBe("confirmed");
  });

  it("BUD-12@poc FR 14: the routes are behind the release flags `transactions.review` and `categorization.rules`", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const id = await add(space, account, "-1.00", "SHELL 077");
    await queue(space, [id]);
    const group = await groupOf(space, "Shell");
    const fuel = await category(space, "Пальне");
    for (const flag of [REVIEW, RULES]) {
      off.add(flag);
      expect((await remember(space, group.id, fuel)).statusCode, flag).toBe(404);
      expect((await call(space, "GET", RUN(randomUUID()))).statusCode, flag).toBe(404);
      off.delete(flag);
    }
    expect(await reviewOf(space, id)).toBe("queued");
  });
});
// Append at the end of the file (after the last `describe`). Kills the mutant: in
// apps/api/src/modules/categorization/adapters/db/review-rules.ts, `applyRuleCategory`,
// `if (row.source === "manual" || row.source === "file") continue;` -> `if (row.source === "manual") continue;`.

describe("BUD-14@main-flows FR 7 (G6): «Запам'ятати» of a merchant group keeps a category «з файлу»", () => {
  it("BUD-14@main-flows FR 7: the rule «Запам'ятати» makes does not replace the category «з файлу»; the rest of the group gets the rule's category", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await add(space, account, `-${i + 1}.00`, `SILPO ${1000 + i}`));
    const fromFile = await add(space, account, "-7.00", "SILPO 1077");
    await queue(space, [...ids, fromFile]);
    const cafes = await category(space, "Кафе і ресторани");
    // As the import of a table with a category column writes it (G6 part 2).
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'file')
       ON CONFLICT (household_id, transaction_id)
       DO UPDATE SET category_id = $3, source = 'file', version = transaction_categories.version + 1`,
      [space.householdId, fromFile, cafes],
    );
    await runWorker(space.householdId);
    const groceries = await category(space, "Продукти");
    const group = await groupOf(space, "Silpo");
    const res = await remember(space, group.id, groceries);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ confirmed: 4, categorized: 3 });
    const kept = (await call(space, "GET", `/v1/transactions/${fromFile}/category`)).json();
    expect(kept).toMatchObject({ categoryId: cafes, source: "file" });
    for (const id of ids) expect(await categoryOf(space, id)).toBe(groceries);
  });
});
