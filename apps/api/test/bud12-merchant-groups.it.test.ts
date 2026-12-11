import { randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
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
  normalizeDescription,
} from "../src/modules/merchants/index.ts";
import {
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionTexts,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";

/**
 * BUD-12@PoC FR 14–16 (server part), through the real API on a real PostgreSQL: «До розбору» in the mode «Мерчанти» —
 * the queue grouped by merchant (count, exact sum per currency, suggested category), the ids of a group for the bulk
 * actions that confirm it or change its category, «Запам'ятати» as a rule, and a queue of a few thousand. Every name
 * and amount is synthetic; the session is the test's principal header; the clock is fixed.
 *
 * The queue is filled only by the import of statement files (FR 8; not built yet): `queue()` stands for it, as in
 * bud12-review.it.test.ts.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-17T10:00:00Z");
const FLAG = "merchants.review-groups";
const GROUPS = "/v1/transaction-review/merchant-groups";
const UNGROUPED = "/v1/transaction-review/ungrouped/transactions";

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

/** Every id of a group, page after page. */
async function groupIds(space: Space, groupId: string, limit?: number): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 100; pages++) {
    const params = new URLSearchParams({ limit: String(limit ?? 100) });
    if (cursor) params.set("cursor", cursor);
    const res = await call(space, "GET", `${GROUPS}/${groupId}/transactions?${params}`);
    expect(res.statusCode, res.body).toBe(200);
    const page = res.json() as { items: string[]; nextCursor: string | null };
    expect(page.items.length).toBeLessThanOrEqual(limit ?? 100);
    ids.push(...page.items);
    if (page.nextCursor === null) return ids;
    cursor = page.nextCursor;
  }
  throw new Error("too many pages");
}

/** Every id of the queued transactions without a merchant (the cards after the groups), page after page. */
async function ungroupedIds(space: Space, limit = 100): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 100; pages++) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    const res = await call(space, "GET", `${UNGROUPED}?${params}`);
    expect(res.statusCode, res.body).toBe(200);
    const page = res.json() as { items: string[]; nextCursor: string | null };
    ids.push(...page.items);
    if (page.nextCursor === null) return ids;
    cursor = page.nextCursor;
  }
  throw new Error("too many pages");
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

async function bulk(space: Space, action: string, ids: readonly string[], params?: unknown) {
  const res = await call(space, "POST", "/v1/bulk-actions", {
    action,
    selection: { kind: "ids", ids },
    ...(params === undefined ? {} : { params }),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { status: string; changed: number };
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
  off.clear();
});

describe("BUD-12@PoC FR 14 (server part): the mode «Мерчанти» — the queue grouped by merchant", () => {
  it("BUD-12@PoC FR 14: a row per merchant — name, count, the sum per currency (exact, mixed currencies) and the suggested category; descriptions of one merchant are one group", async () => {
    const space = await newSpace();
    const eur = await createAccount(space);
    const usd = await createAccount(space, "USD");
    const silpo = [
      await add(space, eur, "-0.10", "POS SILPO 1234", { date: "2026-11-03" }),
      await add(space, eur, "-0.20", "SILPO 0042 KYIV", { date: "2026-11-01" }),
      await add(space, usd, "-5.55", "POS SILPO 1234", { currency: "USD" }),
    ];
    const shell = [
      await add(space, eur, "-50.00", "SHELL 077"),
      await add(space, eur, "-12.30", "SHELL 078"),
    ];
    const manual = await add(space, eur, "-99.00", "POS SILPO 1234");
    await queue(space, [...silpo, ...shell]);
    for (const id of silpo.slice(0, 2)) await setCategory(space, id, "Продукти");
    await setCategory(space, silpo[2]!, "Кафе і ресторани");
    await setCategory(space, manual, "Кафе і ресторани");

    const page = await groups(space);
    expect(page).toMatchObject({
      page: 1,
      pageSize: 25,
      count: 2,
      ungrouped: { count: 0, totals: [] },
      transactionCount: 5,
      truncated: false,
    });
    expect(page.transactionCount).toBe(await counter(space));
    const [first, second] = page.items;
    expect(first).toMatchObject({
      merchant: { name: "Silpo", initials: "S", intermediary: false },
      count: 3,
      // 0.1 + 0.2 is exactly 0.3; each currency on its own, never converted.
      totals: [
        { amount: "-0.3", currency: "EUR" },
        { amount: "-5.55", currency: "USD" },
      ],
      oldest: "2026-11-01",
      suggestedCategoryId: await category(space, "Продукти"),
      mixedCategories: true,
      counterparty: "POS SILPO 1234",
    });
    expect(first!.id).toBe(first!.merchant.id);
    expect(second).toMatchObject({
      merchant: { name: "Shell" },
      count: 2,
      totals: [{ amount: "-62.3", currency: "EUR" }],
      suggestedCategoryId: null,
      mixedCategories: false,
    });
    // The manual transaction of the same merchant is not in the queue (FR 8) and so in no group.
    expect((await groupIds(space, first!.id)).sort()).toEqual([...silpo].sort());
  });

  it("BUD-12@PoC FR 14: a merge of merchants joins their groups; transactions without a merchant form no group (owner 2026-11-26): the page counts them apart and the web reads their ids and shows them one by one", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const a = await add(space, account, "-1.00", "STARBUCKS 0042");
    const b = await add(space, account, "-2.00", "Starbucks Coffee 0001");
    const none = await add(space, account, "-3.00", null);
    await queue(space, [a, b, none]);
    const before = await groups(space);
    expect(before.items.map((g) => g.count)).toEqual([1, 1]);
    expect(before.ungrouped).toEqual({ count: 1, totals: [{ amount: "-3", currency: "EUR" }] });
    const target = before.items.find((g) => g.merchant.name === "Starbucks")!;
    const source = before.items.find((g) => g.merchant.name === "Starbucks Coffee")!;
    const merged = await call(space, "POST", `/v1/merchants/${target.id}/merge`, {
      merchantId: source.id,
    });
    expect(merged.statusCode, merged.body).toBe(200);
    const after = await groups(space);
    expect(after.items.map((g) => [g.merchant.name, g.count])).toEqual([["Starbucks", 2]]);
    expect(after.ungrouped.count).toBe(1);
    expect(after.transactionCount).toBe(3);
    expect(await ungroupedIds(space)).toEqual([none]);
    expect((await groupIds(space, target.id)).sort()).toEqual([a, b].sort());
    // The merchant that joined another is no group of its own.
    expect((await call(space, "GET", `${GROUPS}/${source.id}/transactions`)).statusCode).toBe(404);
    expect((await call(space, "GET", `${GROUPS}/none/transactions`)).statusCode).toBe(404);
  });

  it("BUD-12@PoC FR 14: pages of 25 / 50 / 100 groups, the largest first; other page sizes are refused", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await add(space, account, "-1.00", "Велика група"));
    ids.push(await add(space, account, "-1.00", "Мала група"));
    await queue(space, ids);
    const page = await groups(space, "?pageSize=50");
    expect(page.items.map((g) => [g.merchant.name, g.count])).toEqual([
      ["Велика група", 3],
      ["Мала група", 1],
    ]);
    expect((await groups(space, "?page=2")).items).toEqual([]);
    expect((await call(space, "GET", `${GROUPS}?pageSize=1000`)).statusCode).toBe(400);
    expect((await call(space, "GET", `${UNGROUPED}?limit=101`)).statusCode).toBe(400);
  });

  it("BUD-12@PoC FR 10: one queue per space — another space sees no group and no id of it; a scoped member sees nothing", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const account = await createAccount(space);
    await queue(space, [await add(space, account, "-7.00", "Сільпо")]);
    const mine = (await groups(space)).items[0]!;
    expect(await groups(other)).toMatchObject({ count: 0, transactionCount: 0, items: [] });
    expect((await call(other, "GET", `${GROUPS}/${mine.id}/transactions`)).statusCode).toBe(404);
    expect(await ungroupedIds(other)).toEqual([]);
    const scoped = { role: "editor", scoped: true };
    expect((await call(space, "GET", GROUPS, undefined, scoped)).statusCode).toBe(404);
    expect(
      (await call(space, "GET", `${GROUPS}/${mine.id}/transactions`, undefined, scoped)).statusCode,
    ).toBe(404);
  });

  it("BUD-12@PoC FR 14: the mode «Мерчанти» is behind the release flag `merchants.review-groups`", async () => {
    const space = await newSpace();
    off.add(FLAG);
    expect((await call(space, "GET", GROUPS)).statusCode).toBe(404);
    expect((await call(space, "GET", UNGROUPED)).statusCode).toBe(404);
  });
});

describe("BUD-12@PoC AC8, AC10, FR 15, FR 16 (server part): a group confirmed, «Запам'ятати», «Змінити категорію»", () => {
  it("BUD-12@PoC AC8 (server part): 18 of 103 from «Сільпо» suggested «Продукти» — «Запам'ятати» makes a rule, «Підтвердити» on the group confirms 18, the progress «18 з 103 · лишилось 85»", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const groceries = await category(space, "Продукти");
    const silpo: string[] = [];
    for (let i = 0; i < 18; i++) silpo.push(await add(space, account, `-${10 + i}.00`, `SILPO ${1000 + i}`));
    for (const id of silpo) await setCategory(space, id, "Продукти");
    const others: string[] = [];
    for (let i = 0; i < 85; i++) others.push(await add(space, account, "-1.00", `Синтетичний ${i % 5}`));
    await queue(space, [...silpo, ...others]);
    // The jobs of the 103 new transactions are done before the rule exists (as the import would have them).
    await runWorker(space.householdId);
    const before = await groups(space);
    expect(before.transactionCount).toBe(103);
    const group = before.items.find((g) => g.merchant.name === "Silpo")!;
    expect(group).toMatchObject({ count: 18, suggestedCategoryId: groceries, mixedCategories: false });

    // «Запам'ятати: Silpo → Продукти» — a rule for the merchant's new transactions.
    const rule = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "equals", value: group.merchant.name }],
      categoryId: groceries,
    });
    expect(rule.statusCode, rule.body).toBe(201);
    // «Підтвердити» on the group: its ids, confirmed by the bulk action.
    const ids = await groupIds(space, group.id);
    expect(ids.sort()).toEqual([...silpo].sort());
    expect(await bulk(space, "transactions.confirm-category", ids)).toMatchObject({
      status: "completed",
      changed: 18,
    });
    for (const id of silpo) expect(await reviewOf(space, id)).toBe("confirmed");
    // FR 15: «18 з 103 · лишилось 85» — transactions, not groups.
    expect(await counter(space)).toBe(85);
    const after = await groups(space);
    expect(after.transactionCount).toBe(85);
    expect(after.items.some((g) => g.merchant.name === "Silpo")).toBe(false);
    // The rule applies to a new transaction of the merchant.
    const fresh = await add(space, account, "-4.00", "SILPO 2001");
    await runWorker(space.householdId);
    expect(await categoryOf(space, fresh)).toBe(groceries);
  });

  it("BUD-12@PoC FR 16 (server part): the pencil on a group — «Часто для <мерчанта>» from the group's description, the choice applied to the whole group and confirmed", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    // History: the merchant's earlier transactions, by hand, in «Пальне».
    const earlier = await add(space, account, "-40.00", "SHELL 112", { date: "2026-10-01" });
    await setCategory(space, earlier, "Пальне");
    const shell: string[] = [];
    for (let i = 0; i < 4; i++) shell.push(await add(space, account, `-${50 + i}.00`, `SHELL ${120 + i}`));
    await setCategory(space, shell[0]!, "Кафе і ресторани");
    await queue(space, shell);
    const group = (await groups(space)).items[0]!;
    expect(group).toMatchObject({ merchant: { name: "Shell" }, count: 4, mixedCategories: true });
    const hints = await call(
      space,
      "GET",
      `/v1/category-suggestions?counterparty=${encodeURIComponent(group.counterparty!)}`,
    );
    expect(hints.statusCode, hints.body).toBe(200);
    expect(hints.json().merchant).toBe("Shell");
    expect(JSON.stringify(hints.json().top)).toContain(await category(space, "Пальне"));
    const ids = await groupIds(space, group.id, 3);
    expect(ids).toHaveLength(4);
    await bulk(space, "transactions.set-category", ids, { categoryId: await category(space, "Пальне") });
    await bulk(space, "transactions.confirm-category", ids);
    for (const id of shell) {
      expect(await categoryOf(space, id)).toBe(await category(space, "Пальне"));
      expect(await reviewOf(space, id)).toBe("confirmed");
    }
    expect(await groups(space)).toMatchObject({ count: 0, transactionCount: 0 });
  });
});

describe("BUD-12@PoC FR 14: «Так розбирають і великі черги (тисячі транзакцій)»", () => {
  it("BUD-12@PoC FR 14: a queue of 3 000 with 1 300 descriptions — groups aggregated in SQL with exact sums, a bounded page, every id of a group paged by 100", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const seed = await add(space, account, "-1.00", "Seed");
    // 3 000 imported transactions: 1 200 «Silpo» under 500 descriptions (store numbers), 600 «Shell» under 200, and
    // 1 200 of 600 small merchants of two each. Amounts in cents with up to 2 decimals.
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, review)
       SELECT t.household_id, gen_random_uuid(), t.account_id, t.subaccount_id,
              -((g % 997) + 1)::numeric / 100, t.currency, DATE '2026-11-10' - (g % 60),
              CASE WHEN g <= 1200 THEN 'POS SILPO ' || lpad((g % 500)::text, 4, '0')
                   WHEN g <= 1800 THEN 'SHELL ' || lpad((g % 200)::text, 3, '0')
                   ELSE 'Кав''ярня ' || chr(1072 + (g % 600) % 30) || chr(1072 + (g % 600) / 30) END,
              'queued'
         FROM transactions.transactions t, generate_series(1, 3000) g
        WHERE t.household_id = $1 AND t.id = $2`,
      [space.householdId, seed],
    );
    const expected = async (like: string) =>
      (
        await db.owner.query<{ n: number; total: string }>(
          `SELECT count(*)::int AS n, sum(amount)::text AS total FROM transactions.transactions
            WHERE household_id = $1 AND review = 'queued' AND counterparty LIKE $2`,
          [space.householdId, like],
        )
      ).rows[0]!;
    expect(await counter(space)).toBe(3000);

    const started = performance.now();
    const res = await call(space, "GET", `${GROUPS}?pageSize=100`);
    const took = performance.now() - started;
    expect(res.statusCode, res.body).toBe(200);
    const page = res.json() as GroupsPage;
    // The page is bounded by its size, not by the queue.
    expect(res.body.length).toBeLessThan(64 * 1024);
    expect(page.items).toHaveLength(100);
    // The groups: one per merchant the descriptions normalize to (BUD-14 FR 1), counted here independently.
    const descriptions = await db.owner.query<{ counterparty: string }>(
      `SELECT DISTINCT counterparty FROM transactions.transactions WHERE household_id = $1 AND review = 'queued'`,
      [space.householdId],
    );
    const merchantCount = new Set(descriptions.rows.map((r) => normalizeDescription(r.counterparty)!.key))
      .size;
    expect(merchantCount).toBeGreaterThan(500);
    expect(page).toMatchObject({ count: merchantCount, transactionCount: 3000, truncated: false });
    const [silpo, shell] = page.items;
    const silpoSql = await expected("POS SILPO %");
    const shellSql = await expected("SHELL %");
    expect(silpo).toMatchObject({ merchant: { name: "Silpo" }, count: silpoSql.n });
    expect(new Decimal(silpo!.totals[0]!.amount).equals(new Decimal(silpoSql.total))).toBe(true);
    expect(shell).toMatchObject({ merchant: { name: "Shell" }, count: shellSql.n });
    expect(new Decimal(shell!.totals[0]!.amount).equals(new Decimal(shellSql.total))).toBe(true);
    expect(page.items.slice(2).every((g) => g.count >= 2 && g.count < shellSql.n)).toBe(true);
    // Generous: a few thousand must not take long (the slices are counted in SQL).
    expect(took).toBeLessThan(10_000);

    const ids = await groupIds(space, silpo!.id);
    expect(ids).toHaveLength(1200);
    expect(new Set(ids).size).toBe(1200);
    // The last page: every group is on one page of 100 or another.
    expect((await groups(space, "?page=6&pageSize=100")).items).toHaveLength(merchantCount - 500);
  }, 60_000);
});

describe("BUD-12@PoC FR 10 and «лише з записів у межах прав» (security review of #491)", () => {
  it("BUD-12@PoC FR 10: two spaces with the same merchant — each gets only its own count, sums and ids, also with the other space's cursor", async () => {
    const [a, b] = [await newSpace(), await newSpace()];
    const [accountA, accountB] = [await createAccount(a), await createAccount(b)];
    const idsA = [
      await add(a, accountA, "-1.11", "Сільпо"),
      await add(a, accountA, "-2.22", "Сільпо"),
      await add(a, accountA, "-3.01", null),
    ];
    const idsB = [await add(b, accountB, "-40.01", "Сільпо"), await add(b, accountB, "-9.09", null)];
    await queue(a, idsA);
    await queue(b, idsB);
    const [pageA, pageB] = [await groups(a), await groups(b)];
    expect(pageA).toMatchObject({ count: 1, transactionCount: 3, ungrouped: { count: 1 } });
    expect(pageB).toMatchObject({ count: 1, transactionCount: 2, ungrouped: { count: 1 } });
    const [groupA, groupB] = [pageA.items[0]!, pageB.items[0]!];
    expect(groupA).toMatchObject({ count: 2, totals: [{ amount: "-3.33", currency: "EUR" }] });
    expect(groupB).toMatchObject({ count: 1, totals: [{ amount: "-40.01", currency: "EUR" }] });
    expect(pageB.ungrouped.totals).toEqual([{ amount: "-9.09", currency: "EUR" }]);
    expect(groupB.id).not.toBe(groupA.id);
    expect((await groupIds(a, groupA.id)).sort()).toEqual(idsA.slice(0, 2).sort());
    expect(await groupIds(b, groupB.id)).toEqual([idsB[0]]);
    expect(await ungroupedIds(a)).toEqual([idsA[2]]);
    expect(await ungroupedIds(b)).toEqual([idsB[1]]);
    // A cursor is only a position: one cut in space A opens nothing of A in space B.
    const first = await call(a, "GET", `${GROUPS}/${groupA.id}/transactions?limit=1`);
    const cursor = (first.json() as { nextCursor: string }).nextCursor;
    for (const url of [`${GROUPS}/${groupB.id}/transactions`, UNGROUPED]) {
      const res = await call(b, "GET", `${url}?cursor=${encodeURIComponent(cursor)}`);
      for (const id of (res.json() as { items: string[] }).items) expect(idsB).toContain(id);
    }
    // The other space's group is no group here.
    expect((await call(b, "GET", `${GROUPS}/${groupA.id}/transactions`)).statusCode).toBe(404);
  });

  it("BUD-12@PoC FR 14: a hidden transaction and a confirmed one are in no group, sum or id list; a viewer reads the groups", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const [queued, hidden, confirmed] = [
      await add(space, account, "-10.01", "SHELL 077"),
      await add(space, account, "-20.02", "SHELL 077"),
      await add(space, account, "-30.03", "SHELL 077"),
    ];
    await queue(space, [queued, hidden, confirmed]);
    await db.owner.query(`UPDATE transactions.transactions SET hidden = true WHERE id = $1`, [hidden]);
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [
      confirmed,
    ]);
    const res = await call(space, "GET", GROUPS, undefined, { role: "viewer" });
    expect(res.statusCode, res.body).toBe(200);
    const page = res.json() as GroupsPage;
    expect(page).toMatchObject({ count: 1, transactionCount: 1 });
    expect(page.items[0]).toMatchObject({ count: 1, totals: [{ amount: "-10.01", currency: "EUR" }] });
    expect(await groupIds(space, page.items[0]!.id)).toEqual([queued]);
  });
});

async function stored(space: Space) {
  const { rows } = await db.owner.query<{
    id: string;
    merchant_key: string | null;
    merchant_source: string | null;
  }>(
    `SELECT id, merchant_key, merchant_source FROM transactions.transactions WHERE household_id = $1 ORDER BY id`,
    [space.householdId],
  );
  return new Map(rows.map((r) => [r.id, r] as const));
}

async function explanation(space: Space, groupId: string) {
  return call(space, "GET", `${GROUPS}/${groupId}/explanation`);
}

describe("BUD-12@PoC FR 14: the merchant is stored on the transaction (0023), backfilled for old rows", () => {
  it("BUD-12@PoC FR 14: a record entered by hand has its merchant filled in on the next read of the queue, and changing its counterparty clears it so the new one is stored", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const a = await add(space, account, "-1.00", "POS SILPO 1234");
    const none = await add(space, account, "-2.00", null);
    await queue(space, [a, none]);
    expect((await stored(space)).get(a)!.merchant_source).toBeNull();
    expect((await groups(space)).items.map((g) => g.merchant.name)).toEqual(["Silpo"]);
    const rows = await stored(space);
    expect(rows.get(a)).toMatchObject({
      merchant_key: normalizeDescription("POS SILPO 1234")!.key,
      merchant_source: "counterparty",
    });
    expect(rows.get(none)).toMatchObject({ merchant_key: null, merchant_source: "none" });
    const patched = await call(space, "PATCH", `/v1/transactions/${a}`, { counterparty: "SHELL 077" });
    expect(patched.statusCode, patched.body).toBe(200);
    expect((await stored(space)).get(a)!.merchant_source).toBeNull();
    expect((await groups(space)).items.map((g) => g.merchant.name)).toEqual(["Shell"]);
    expect((await stored(space)).get(a)!.merchant_key).toBe(normalizeDescription("SHELL 077")!.key);
  });

  it("BUD-12@PoC FR 14: rows written before 0023 (no stored merchant) get one on the first read of the queue — only their own space's, and a second read changes nothing (idempotent)", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const [account, otherAccount] = [await createAccount(space), await createAccount(other)];
    const old = [
      await add(space, account, "-1.00", "POS SILPO 1234"),
      await add(space, account, "-2.00", "SILPO 0042 KYIV"),
      await add(space, account, "-3.00", null),
    ];
    const foreign = await add(other, otherAccount, "-4.00", "POS SILPO 1234");
    await queue(space, old);
    await queue(other, [foreign]);
    // The state before the migration: nothing stored; the bank's text only in the original description.
    await db.owner.query(
      `UPDATE transactions.transactions SET merchant_key = NULL, merchant_source = NULL,
              bank_description = CASE WHEN counterparty IS NULL THEN 'PAYPAL *STEAMGAMES' ELSE bank_description END
        WHERE household_id = ANY($1::uuid[])`,
      [[space.householdId, other.householdId]],
    );
    const page = await groups(space);
    expect(page.items.map((g) => [g.merchant.name, g.count]).sort()).toEqual(
      [
        ["Steamgames", 1],
        ["Silpo", 2],
      ].sort(),
    );
    expect(page.ungrouped.count).toBe(0);
    const first = await stored(space);
    expect(first.get(old[0]!)).toMatchObject({ merchant_source: "counterparty" });
    expect(first.get(old[2]!)).toMatchObject({ merchant_source: "bank_description" });
    // The other space is untouched until it is read itself.
    expect((await stored(other)).get(foreign)).toMatchObject({ merchant_key: null, merchant_source: null });
    expect(await groups(space)).toEqual(page);
    expect(await stored(space)).toEqual(first);
    expect((await groups(other)).items.map((g) => g.count)).toEqual([1]);
    expect((await stored(other)).get(foreign)!.merchant_source).toBe("counterparty");
  });
});

describe("BUD-12@PoC FR 14: «Чому <мерчант>» and the count of «Запам'ятати»", () => {
  it("BUD-12@PoC FR 14: the explanation names the source (counterparty, bank description, rename, merge) and lists the distinct texts with counts and the highlighted match", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const silpo = [
      await add(space, account, "-1.00", "POS SILPO 1234"),
      await add(space, account, "-1.00", "POS SILPO 1234"),
      await add(space, account, "-1.00", "SILPO 0042 KYIV"),
    ];
    const paypal = await add(space, account, "-1.00", null);
    const shell = await add(space, account, "-1.00", "Shell");
    await queue(space, [...silpo, paypal, shell]);
    await db.owner.query(
      `UPDATE transactions.transactions SET merchant_key = NULL, merchant_source = NULL, bank_description = 'PAYPAL *STEAMGAMES' WHERE id = $1`,
      [paypal],
    );
    const items = (await groups(space)).items;
    const by = (name: string) => items.find((g) => g.merchant.name === name)!;
    const silpoGroup = by("Silpo");
    const res = await explanation(space, silpoGroup.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      nameSource: "counterparty",
      moreTexts: false,
      texts: [
        { text: "POS SILPO 1234", count: 2, match: { start: 4, end: 9 } },
        { text: "SILPO 0042 KYIV", count: 1, match: { start: 0, end: 5 } },
      ],
    });
    expect((await explanation(space, by("Steamgames").id)).json()).toMatchObject({
      nameSource: "bank_description",
      texts: [{ text: "PAYPAL *STEAMGAMES", count: 1 }],
    });
    // The user renames the merchant: its name is no longer what its texts give.
    const renamed = await call(space, "PATCH", `/v1/merchants/${by("Shell").id}`, { name: "Моя заправка" });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect((await explanation(space, by("Shell").id)).json()).toMatchObject({
      nameSource: "merchant_rename",
      texts: [{ text: "Shell", count: 1, match: { start: 0, end: 5 } }],
    });
    // Merging: the target's group has the transactions of both.
    const merged = await call(space, "POST", `/v1/merchants/${silpoGroup.id}/merge`, {
      merchantId: by("Steamgames").id,
    });
    expect(merged.statusCode, merged.body).toBe(200);
    const mergedExplanation = (await explanation(space, silpoGroup.id)).json();
    expect(mergedExplanation.nameSource).toBe("merchant_merge");
    expect(mergedExplanation.texts).toHaveLength(3);
    expect(mergedExplanation.texts.reduce((n: number, t: { count: number }) => n + t.count, 0)).toBe(4);
  });

  it("BUD-12@PoC FR 14: the rule preview counts the group's queued transactions only — reviewed and hidden ones never", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const ids = [
      await add(space, account, "-1.00", "SHELL 071"),
      await add(space, account, "-1.00", "SHELL 072"),
      await add(space, account, "-1.00", "SHELL 073"),
      await add(space, account, "-1.00", "SHELL 074"),
      await add(space, account, "-1.00", "SHELL 075"),
    ];
    await queue(space, ids);
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [ids[0]]);
    await db.owner.query(`UPDATE transactions.transactions SET hidden = true WHERE id = $1`, [ids[1]]);
    const group = (await groups(space)).items[0]!;
    const res = await call(space, "GET", `${GROUPS}/${group.id}/rule-preview`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ count: 3 });
    expect(group.count).toBe(3);
  });

  it("BUD-12@PoC FR 14: explanation and rule preview — an unknown id, another space's group, a merged merchant and a scoped member get 404; a malformed id 400", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const [account, otherAccount] = [await createAccount(space), await createAccount(other)];
    await queue(space, [
      await add(space, account, "-1.00", "Сільпо"),
      await add(space, account, "-1.00", "Шелл"),
    ]);
    await queue(other, [await add(other, otherAccount, "-1.00", "Сільпо")]);
    const [a, b] = (await groups(space)).items;
    const theirs = (await groups(other)).items[0]!;
    for (const path of ["explanation", "rule-preview"]) {
      expect((await call(space, "GET", `${GROUPS}/${randomUUID()}/${path}`)).statusCode).toBe(404);
      expect((await call(space, "GET", `${GROUPS}/${theirs.id}/${path}`)).statusCode).toBe(404);
      expect((await call(space, "GET", `${GROUPS}/not-an-id/${path}`)).statusCode).toBe(400);
      expect(
        (await call(space, "GET", `${GROUPS}/${a!.id}/${path}`, undefined, { role: "editor", scoped: true }))
          .statusCode,
      ).toBe(404);
    }
    // No merchant of the other space's is revealed by the answer's shape.
    expect((await call(space, "GET", `${GROUPS}/${a!.id}/rule-preview`)).statusCode).toBe(200);
    const merged = await call(space, "POST", `/v1/merchants/${a!.id}/merge`, { merchantId: b!.id });
    expect(merged.statusCode, merged.body).toBe(200);
    for (const path of ["explanation", "rule-preview"])
      expect((await call(space, "GET", `${GROUPS}/${b!.id}/${path}`)).statusCode).toBe(404);
    off.add(FLAG);
    expect((await call(space, "GET", `${GROUPS}/${a!.id}/explanation`)).statusCode).toBe(404);
  });
});

describe("BUD-12@PoC FR 15: the money still to review", () => {
  const rate = (date: string, currency: string, uah: string) =>
    db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now()) ON CONFLICT DO NOTHING`,
      [date, currency, uah],
    );
  const review = async (space: Space) =>
    (await call(space, "GET", "/v1/transaction-review")).json() as {
      count: number;
      unreviewed: {
        total: { amount: string; currency: string } | null;
        partial: boolean;
        noRateCount: number;
        currency: string;
      };
    };

  it("BUD-12@PoC FR 15: expenses and income are added by absolute value, in minor units, in the space currency at the rate of the transaction's date; a transaction with no rate is left out and counted", async () => {
    const space = await newSpace();
    const eur = await createAccount(space);
    const usd = await createAccount(space, "USD");
    const gbp = await createAccount(space, "GBP");
    await rate("2026-11-10", "EUR", "50");
    await rate("2026-11-10", "USD", "40");
    const ids = [
      await add(space, eur, "-6.40", "Starbucks"),
      await add(space, eur, "100.05", "Зарплата"),
      await add(space, usd, "-10.00", "Amazon", { currency: "USD" }),
      await add(space, gbp, "-3.00", "Boots", { currency: "GBP" }),
      // Not in the queue: a manual record and a reviewed one.
      await add(space, eur, "-999.00", "Ручний"),
      await add(space, eur, "-888.00", "Розібране"),
    ];
    await queue(space, ids.slice(0, 4).concat(ids[5]!));
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [ids[5]]);
    const state = await review(space);
    expect(state.count).toBe(4);
    // 6.40 + 100.05 + 10 USD · 40 / 50 = 8.00 → 114.45; the GBP one has no rate.
    expect(state.unreviewed).toMatchObject({
      currency: "EUR",
      total: { amount: "114.45", currency: "EUR" },
      partial: true,
      noRateCount: 1,
    });
    // «Відмінити»: confirming one lowers the sum by its absolute value.
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [ids[1]]);
    expect((await review(space)).unreviewed.total!.amount).toBe("14.4");
  });

  it("BUD-12@PoC FR 15: an empty queue is 0 on nothing; another space's queue and hidden records never add up; a scoped member gets 404", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const [account, otherAccount] = [await createAccount(space), await createAccount(other)];
    expect((await review(space)).unreviewed.total?.amount ?? "0").toMatch(/^0/);
    const mine = await add(space, account, "-1.10", "Мій");
    const hidden = await add(space, account, "-5.00", "Прихований");
    const theirs = await add(other, otherAccount, "-70.00", "Чужий");
    await queue(space, [mine, hidden]);
    await queue(other, [theirs]);
    await db.owner.query(`UPDATE transactions.transactions SET hidden = true WHERE id = $1`, [hidden]);
    expect((await review(space)).unreviewed.total!.amount).toBe("1.1");
    expect((await review(other)).unreviewed.total!.amount).toBe("70");
    expect(
      (await call(space, "GET", "/v1/transaction-review", undefined, { role: "editor", scoped: true }))
        .statusCode,
    ).toBe(404);
  });
});

describe("BUD-12@PoC FR 10, FR 14: security review of #1494", () => {
  it("BUD-12@PoC FR 10: the ungrouped ids are closed to a scoped member (404) and open to a viewer", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const none = await add(space, account, "-3.00", null);
    await queue(space, [none]);
    expect(
      (await call(space, "GET", UNGROUPED, undefined, { role: "editor", scoped: true })).statusCode,
    ).toBe(404);
    const viewer = await call(space, "GET", UNGROUPED, undefined, { role: "viewer" });
    expect(viewer.statusCode, viewer.body).toBe(200);
    expect((viewer.json() as { items: string[] }).items).toEqual([none]);
  });

  it("BUD-12@PoC FR 14: «Чому <мерчант>» lists only the texts of the group's queued shown transactions — never a hidden or an already reviewed one", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const [queued, hidden, confirmed] = [
      await add(space, account, "-1.00", "POS SILPO 1234"),
      await add(space, account, "-2.00", "SILPO 0042 KYIV"),
      await add(space, account, "-3.00", "SILPO 0099 KYIV"),
    ];
    await queue(space, [queued, hidden, confirmed]);
    const before = (await groups(space)).items;
    expect(before.map((g) => [g.merchant.name, g.count])).toEqual([["Silpo", 3]]);
    await db.owner.query(`UPDATE transactions.transactions SET hidden = true WHERE id = $1`, [hidden]);
    await db.owner.query(`UPDATE transactions.transactions SET review = 'confirmed' WHERE id = $1`, [
      confirmed,
    ]);
    const res = await explanation(space, before[0]!.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(
      (res.json() as { texts: { text: string; count: number }[] }).texts.map((t) => [t.text, t.count]),
    ).toEqual([["POS SILPO 1234", 1]]);
  });

  it("BUD-12@PoC FR 14: «Відмінити» puts the stored merchant back with the row; a copy kept before 0023 comes back undetermined and is filled on the next read", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const [a, b] = [
      await add(space, account, "-1.00", "POS SILPO 1234"),
      await add(space, account, "-2.00", "SHELL 077"),
    ];
    await queue(space, [a, b]);
    await groups(space);
    const before = (await stored(space)).get(a)!;
    expect(before.merchant_source).toBe("counterparty");
    expect((await call(space, "DELETE", `/v1/transactions/${a}`)).statusCode).toBe(200);
    const back = await call(space, "POST", `/v1/transactions/${a}/restore`);
    expect(back.statusCode, back.body).toBe(200);
    expect((await stored(space)).get(a)).toEqual(before);
    expect((await call(space, "DELETE", `/v1/transactions/${b}`)).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE transactions.deleted_transactions SET row_data = row_data - 'merchant_key' - 'merchant_source'
        WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, b],
    );
    const back2 = await call(space, "POST", `/v1/transactions/${b}/restore`);
    expect(back2.statusCode, back2.body).toBe(200);
    expect((await stored(space)).get(b)).toMatchObject({ merchant_key: null, merchant_source: null });
    await groups(space);
    expect((await stored(space)).get(b)).toMatchObject({
      merchant_key: normalizeDescription("SHELL 077")!.key,
      merchant_source: "counterparty",
    });
  });

  it("BUD-12@PoC FR 14: the screen's parallel first reads of a space with old rows all answer, and fill every row once", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const ids: string[] = [];
    for (let i = 0; i < 30; i++)
      ids.push(await add(space, account, "-1.00", i % 3 === 0 ? null : `SHOP ${"abcdefghij"[i % 10]}X ${i}`));
    await queue(space, ids);
    await db.owner.query(
      `UPDATE transactions.transactions SET merchant_key = NULL, merchant_source = NULL WHERE household_id = $1`,
      [space.householdId],
    );
    const answers = await Promise.all([
      call(space, "GET", GROUPS),
      call(space, "GET", UNGROUPED),
      call(space, "GET", GROUPS),
      call(space, "GET", "/v1/transaction-review"),
    ]);
    for (const r of answers) expect(r.statusCode, r.body).toBe(200);
    expect([...(await stored(space)).values()].filter((r) => r.merchant_source === null)).toEqual([]);
    expect((await groups(space)).transactionCount).toBe(30);
  });
});
