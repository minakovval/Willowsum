import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ruleMergeDb from "../src/modules/categorization/adapters/db/rule-merge.ts";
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
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";

/**
 * BUD-14@main-flows FR 2–FR 6 (row G8 part 2, the server side): merging category rules through the real API on a real
 * PostgreSQL — the groups to offer (FR 2, FR 4), the check on the creation of a rule (FR 3), «×» (FR 5), «Об'єднати» with
 * «Відмінити» (FR 4, FR 6), the permissions, another space, concurrent merges and the audit. Every name is synthetic.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
const FLAG = "categorization.rules";
/** The test app matches a rule against the newest 1 000 transactions of a space (20 000 in main.ts). */
const SCAN_MAX = 1000;

// The cap of the transactions remembered for «Відмінити» (REPOINTED_MAX, 5 000), lowered for one test at the port.
const cap = vi.hoisted(() => ({ value: Number.POSITIVE_INFINITY }));
vi.mock("../src/modules/categorization/adapters/db/rule-merge.ts", async (importActual) => {
  const actual = await importActual<typeof ruleMergeDb>();
  return {
    ...actual,
    mergeTx: (q: Parameters<typeof actual.mergeTx>[0]) => {
      const tx = actual.mergeTx(q);
      return {
        ...tx,
        repoint: (h: string, f: string, t: string | null, limit: number) =>
          tx.repoint(h, f, t, Math.min(limit, cap.value)),
      };
    },
  };
});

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

interface Principal {
  role?: string;
  scoped?: boolean;
}

interface RuleBody {
  id: string;
  position: number;
  conditions: unknown[];
  accountIds: string[];
  categoryId: string;
  enabled: boolean;
  needsAttention: string | null;
  appliedCount: number;
  duplicateOf?: string | null;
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

async function addCategory(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  const group = (res.json().groups as { id: string; name: string }[]).find((g) => g.name === "Харчування")!;
  const created = await call(space, "POST", "/v1/categories", { groupId: group.id, name });
  expect(created.statusCode, created.body).toBe(201);
  return created.json().id as string;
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
  };
}

async function createRule(space: Space, body: Record<string, unknown>): Promise<RuleBody> {
  const res = await call(space, "POST", "/v1/category-rules", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as RuleBody;
}

async function auditCount(space: Space, type: string, id: string): Promise<number> {
  return (await audit.entriesFor(space.householdId, { type, id })).length;
}

async function listRules(space: Space): Promise<RuleBody[]> {
  const res = await call(space, "GET", "/v1/category-rules");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as RuleBody[];
}

/** Passes of the worker as main.ts wires it until the space's events are dispatched and its jobs have ended. */
async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 20; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL)
            + (SELECT count(*) FROM categories.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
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

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const ledger = createLedger(db.databases.for("ledger"));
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
            accounts: createAccountDirectory(db.databases.for("accounts")),
            merchants: createMerchantDirectory(db.databases.for("merchants")),
            inputs: createTransactionRuleInputs(db.databases.for("transactions")),
          }),
          scanMax: SCAN_MAX,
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
  vi.restoreAllMocks();
});

interface Group {
  id: string;
  kind: string;
  ruleIds: string[];
  keepRuleId: string | null;
  resultConditions: { field: string; operator: string; value: string; values?: string[] }[];
  categoryId: string | null;
  transactionCount: number;
}

const merchantEq = (value: string) => ({ field: "merchant", operator: "equals", value });
const oneOf = (values: string[]) => ({ field: "merchant", operator: "oneOf", values });
const BASE = "/v1/category-rules";

async function groups(space: Space) {
  const res = await call(space, "GET", `${BASE}/merge-groups`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { count: number; items: Group[]; truncated: boolean };
}

/** The rules as a person sees them: order and what each decides by (ids aside). */
const shape = (rules: RuleBody[]) =>
  rules.map((r) => ({
    id: r.id,
    position: r.position,
    conditions: r.conditions,
    accountIds: r.accountIds,
    categoryId: r.categoryId,
    enabled: r.enabled,
    tags: (r as unknown as { tags: string[] }).tags,
  }));

describe("BUD-14@main-flows FR 2, FR 4, AC2: the rules that can be merged, and «Об'єднати»", () => {
  it("BUD-14@main-flows AC2: «Мерчант дорівнює Сільпо / АТБ / Novus → Продукти» — «Можна об'єднати: 1 група»; after «Об'єднати» one rule «Мерчант — одне з 3 → Продукти» stays in the first place and no transaction changes its category", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const c = await createRule(space, { conditions: [merchantEq("Novus")], categoryId: food });
    const t = [await purchase(space, account, "Сільпо"), await purchase(space, account, "АТБ")];
    await runWorker(space.householdId);
    const before = await Promise.all(t.map((id) => categoryOf(space, id)));
    expect(before.map((x) => x.categoryId)).toEqual([food, food]);

    const found = await groups(space);
    expect(found.count).toBe(1);
    expect(found.items[0]).toMatchObject({
      kind: "mergeable",
      ruleIds: [a.id, b.id, c.id],
      keepRuleId: a.id,
      categoryId: food,
    });
    expect(found.items[0]!.resultConditions[0]).toMatchObject({
      field: "merchant",
      operator: "oneOf",
      values: ["Сільпо", "АТБ", "Novus"],
    });
    // FR 4: how many transactions the rules touch.
    expect(found.items[0]!.transactionCount).toBe(2);

    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id, c.id] });
    expect(merged.statusCode, merged.body).toBe(200);
    expect(merged.json()).toMatchObject({ mergedCount: 3, rule: { id: a.id, position: 1 } });
    const rules = await listRules(space);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ id: a.id, categoryId: food });
    expect(rules[0]!.conditions[0]).toMatchObject({ operator: "oneOf", values: ["Сільпо", "АТБ", "Novus"] });
    // «Можна об'єднати» is gone, and the categories are the same.
    expect((await groups(space)).count).toBe(0);
    const pick = (r: Awaited<ReturnType<typeof categoryOf>>) => ({
      categoryId: r.categoryId,
      source: r.source,
    });
    expect((await Promise.all(t.map((id) => categoryOf(space, id)))).map(pick)).toEqual(before.map(pick));
    // The transactions the removed rules categorized now say «за правилом №1».
    expect((await categoryOf(space, t[1]!)).rule).toMatchObject({ id: a.id, position: 1 });
    // The rule of a new transaction of a merged value still works.
    const fresh = await purchase(space, account, "Novus");
    await runWorker(space.householdId);
    expect((await categoryOf(space, fresh)).categoryId).toBe(food);
  });

  it("BUD-14@main-flows FR 2: the merged rule takes the place of the highest; a rule between them that cannot match the lower one stays where it is", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const x = await createRule(space, { conditions: [merchantEq("Кафе Лідо")], categoryId: cafe });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const found = await groups(space);
    expect(found.items[0]).toMatchObject({ kind: "mergeable", ruleIds: [a.id, b.id] });
    expect((await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] })).statusCode).toBe(200);
    expect((await listRules(space)).map((r) => [r.id, r.position])).toEqual([
      [a.id, 1],
      [x.id, 2],
    ]);
  });

  it("BUD-14@main-flows FR 2, owner 2026-12-12 Q2: a disabled rule, other tags, another «Лише для рахунків», another category, or a rule between that could match the lower one with another category are not offered", async () => {
    const space = await newSpace();
    const acc1 = await createAccount(space, "Перший");
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const head = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const off1 = await createRule(space, {
      conditions: [merchantEq("АТБ")],
      categoryId: food,
      enabled: false,
    });
    await createRule(space, { conditions: [merchantEq("Novus")], categoryId: food, tags: ["їжа"] });
    await createRule(space, { conditions: [merchantEq("Fora")], categoryId: food, accountIds: [acc1] });
    await createRule(space, { conditions: [merchantEq("Varus")], categoryId: cafe });
    expect((await groups(space)).count).toBe(0);
    // Enabling the rule makes it mergeable; a rule between that may match it with another category blocks the merge.
    await call(space, "PATCH", `${BASE}/${off1.id}`, { enabled: true });
    expect((await groups(space)).items[0]).toMatchObject({ kind: "mergeable" });
    const blocker = await createRule(space, {
      conditions: [{ field: "description", operator: "contains", value: "атб" }],
      categoryId: cafe,
    });
    await call(space, "POST", `${BASE}/${blocker.id}/move`, { position: 2 });
    expect((await groups(space)).count).toBe(0);
    expect(head.position).toBe(1);
  });

  it("BUD-14@main-flows AC8: «Опис містить UBER → Транспорт» and «Опис містить BOLT → Транспорт» are not offered", async () => {
    const space = await newSpace();
    const transport = await category(space, "Транспорт");
    const contains = (value: string) => ({ field: "description", operator: "contains", value });
    await createRule(space, { conditions: [contains("UBER")], categoryId: transport });
    await createRule(space, { conditions: [contains("BOLT")], categoryId: transport });
    expect(await groups(space)).toMatchObject({ count: 0, items: [] });
  });

  it("BUD-14@main-flows AC4: two rules «Мерчант дорівнює Сільпо → Продукти» are a duplicate; «Об'єднати» keeps the highest", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    expect(b.duplicateOf).toBe(a.id);
    const found = await groups(space);
    expect(found.items[0]).toMatchObject({ kind: "duplicate", ruleIds: [a.id, b.id], keepRuleId: a.id });
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(merged.statusCode, merged.body).toBe(200);
    expect((await listRules(space)).map((r) => r.id)).toEqual([a.id]);
  });

  it("BUD-14@main-flows AC5: «Сільпо → Продукти» and «Сільпо → Кафе» are a conflict; «Об'єднати» needs the rule to keep, the other is deleted", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: cafe });
    const found = await groups(space);
    expect(found.items[0]).toMatchObject({
      kind: "conflict",
      ruleIds: [a.id, b.id],
      keepRuleId: null,
      categoryId: null,
    });
    const none = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(none.statusCode).toBe(400);
    const outside = await call(space, "POST", `${BASE}/merge`, {
      ruleIds: [a.id, b.id],
      keepRuleId: randomUUID(),
    });
    expect(outside.statusCode).toBe(400);
    expect((await listRules(space)).map((r) => r.id)).toEqual([a.id, b.id]);
    const kept = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id], keepRuleId: b.id });
    expect(kept.statusCode, kept.body).toBe(200);
    const rules = await listRules(space);
    expect(rules.map((r) => [r.id, r.categoryId, r.position])).toEqual([[b.id, cafe, 1]]);
  });

  it("BUD-14@main-flows FR 4: a rule «Переказ» and a category rule with the same conditions are no conflict — nothing is offered, and «Об'єднати» cannot delete the working rule (lead decision #1621)", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    // A rule «Переказ» exists only from a history acceptance (the editor refuses the service category): set it straight.
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    await db.owner.query(
      `UPDATE categorization.rules SET category_id = (SELECT id FROM categories.categories
         WHERE household_id = $1 AND system_key = 'transfer') WHERE household_id = $1 AND id = $2`,
      [space.householdId, a.id],
    );
    expect((await groups(space)).count).toBe(0);
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id], keepRuleId: a.id });
    expect(merged.statusCode).toBe(409);
    const kept = await listRules(space);
    expect(kept.map((r) => r.id)).toEqual([a.id, b.id]);
    // #1633: the working rule «Переказ» is still the service category «Переказ», and the other rule keeps its own.
    const { rows } = await db.owner.query<{ id: string }>(
      `SELECT id FROM categories.categories WHERE household_id = $1 AND system_key = 'transfer'`,
      [space.householdId],
    );
    expect(kept.map((r) => r.categoryId)).toEqual([rows[0]!.id, food]);
  });

  it("BUD-14@main-flows FR 4: a group that is not (or no longer) offered is refused with nothing written — 409 (404 for a rule that is not in the space)", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const c = await createRule(space, { conditions: [merchantEq("Novus")], categoryId: food });
    const partial = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(partial.statusCode).toBe(409);
    expect(partial.json().code).toBe("RULE_MERGE_CHANGED");
    expect((await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, randomUUID()] })).statusCode).toBe(
      404,
    );
    await call(space, "PATCH", `${BASE}/${c.id}`, { enabled: false });
    expect((await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id, c.id] })).statusCode).toBe(
      409,
    );
    expect(await listRules(space)).toHaveLength(3);
  });
});

describe("BUD-14@main-flows FR 3, AC3: the check on the creation of a rule", () => {
  it("BUD-14@main-flows AC3: «Мерчант дорівнює Варус → Продукти» is offered to go into «Мерчант — одне з 3 → Продукти»; after «Додати до правила» there are no more rules and the condition has 4 values", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const existing = await createRule(space, {
      conditions: [oneOf(["Сільпо", "АТБ", "Novus"])],
      categoryId: food,
    });
    const fresh = { conditions: [merchantEq("Варус")], categoryId: food };
    const offer = await call(space, "POST", `${BASE}/merge-offer`, fresh);
    expect(offer.statusCode, offer.body).toBe(200);
    expect(offer.json().offer).toEqual({
      ruleId: existing.id,
      field: "merchant",
      addedValues: ["Варус"],
      values: ["Сільпо", "АТБ", "Novus", "Варус"],
    });
    // The offer saves nothing.
    expect(await listRules(space)).toHaveLength(1);
    const added = await call(space, "POST", `${BASE}/${existing.id}/add-values`, fresh);
    expect(added.statusCode, added.body).toBe(200);
    const rules = await listRules(space);
    expect(rules).toHaveLength(1);
    expect(rules[0]!.conditions[0]).toMatchObject({
      operator: "oneOf",
      values: ["Сільпо", "АТБ", "Novus", "Варус"],
    });
    // The separate rule stays the second action: «Нове правило» still creates it.
    expect((await call(space, "POST", BASE, fresh)).statusCode).toBe(201);
  });

  it("BUD-14@main-flows FR 3, owner 2026-12-12 Q3 option а: identical conditions give no offer — the warning about a duplicate stays; another category or another second condition give none either", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const existing = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const same = { conditions: [merchantEq("сільпо")], categoryId: food };
    expect((await call(space, "POST", `${BASE}/merge-offer`, same)).json().offer).toBeNull();
    const created = await call(space, "POST", BASE, same);
    expect(created.json().duplicateOf).toBe(existing.id);
    for (const other of [
      { conditions: [merchantEq("АТБ")], categoryId: cafe },
      {
        conditions: [merchantEq("АТБ"), { field: "description", operator: "contains", value: "x" }],
        categoryId: food,
      },
    ])
      expect((await call(space, "POST", `${BASE}/merge-offer`, other)).json().offer).toBeNull();
  });

  it("BUD-14@main-flows FR 3: «Додати до правила» for a rule the new one cannot join — 409, nothing written; a rule of another space — 404; a body outside the space's categories — 400", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const existing = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const body = { conditions: [merchantEq("АТБ")], categoryId: cafe };
    const stale = await call(space, "POST", `${BASE}/${existing.id}/add-values`, body);
    expect(stale.statusCode).toBe(409);
    expect(
      (
        await call(other, "POST", `${BASE}/${existing.id}/add-values`, {
          conditions: [merchantEq("АТБ")],
          categoryId: await category(other, "Продукти"),
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await call(space, "POST", `${BASE}/merge-offer`, { ...body, categoryId: randomUUID() })).statusCode,
    ).toBe(400);
    expect((await listRules(space))[0]!.conditions[0]).toMatchObject({ operator: "equals", value: "Сільпо" });
  });
});

describe("BUD-14@main-flows FR 5, AC6: «×» — a closed group is not offered again until one of its rules changes", () => {
  it("BUD-14@main-flows AC6: a group closed with «×» is not offered while its rules do not change, even when they are moved; after a change of the category of one of them it is offered again if it can still be merged", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const c = await createRule(space, { conditions: [merchantEq("Novus")], categoryId: food });
    const ids = [a.id, b.id, c.id];
    const closed = await call(space, "POST", `${BASE}/merge-groups/dismiss`, { ruleIds: ids });
    expect(closed.statusCode, closed.body).toBe(200);
    expect((await groups(space)).count).toBe(0);
    // A move is no change of a rule.
    await call(space, "POST", `${BASE}/${c.id}/move`, { position: 1 });
    expect((await groups(space)).count).toBe(0);
    // The category of one changes: the rest (a, c) are offered again as a group of their own.
    await call(space, "PATCH", `${BASE}/${b.id}`, { categoryId: cafe });
    const again = await groups(space);
    expect(again.count).toBe(1);
    expect(again.items[0]!.ruleIds.sort()).toEqual([a.id, c.id].sort());
    // Back as they were when closed: the group is the one that was closed (the signature is what the rules are, not
    // what happened to them; Рішення ведучого 2026-12-12).
    await call(space, "PATCH", `${BASE}/${b.id}`, { categoryId: food });
    expect((await groups(space)).count).toBe(0);
  });

  it("BUD-14@main-flows FR 5: a group that is not offered cannot be closed — 404; closing twice is harmless", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    expect(
      (await call(space, "POST", `${BASE}/merge-groups/dismiss`, { ruleIds: [a.id, randomUUID()] }))
        .statusCode,
    ).toBe(404);
    const ids = [a.id, b.id];
    expect((await call(space, "POST", `${BASE}/merge-groups/dismiss`, { ruleIds: ids })).statusCode).toBe(
      200,
    );
    expect((await call(space, "POST", `${BASE}/merge-groups/dismiss`, { ruleIds: ids })).statusCode).toBe(
      200,
    );
    expect((await groups(space)).count).toBe(0);
  });
});

describe("BUD-14@main-flows FR 6, AC7: «Відмінити» restores the exact previous rules", () => {
  it("BUD-14@main-flows AC7: 3 rules merged, «Відмінити» — 3 separate rules in the previous order with the same «Увімкнено», «Лише для рахунків», tags and categories", async () => {
    const space = await newSpace();
    const acc = await createAccount(space, "Спільний");
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    await createRule(space, { conditions: [merchantEq("Кафе Лідо")], categoryId: cafe, enabled: false });
    const a = await createRule(space, {
      conditions: [merchantEq("Сільпо")],
      categoryId: food,
      accountIds: [acc],
      tags: ["їжа"],
    });
    await createRule(space, {
      conditions: [merchantEq("Кафе Рів'єра")],
      categoryId: cafe,
      accountIds: [acc],
    });
    const b = await createRule(space, {
      conditions: [merchantEq("АТБ")],
      categoryId: food,
      accountIds: [acc],
      tags: ["їжа"],
    });
    await createRule(space, { conditions: [merchantEq("Інше")], categoryId: cafe });
    const c = await createRule(space, {
      conditions: [merchantEq("Novus")],
      categoryId: food,
      accountIds: [acc],
      tags: ["їжа"],
    });
    const before = shape(await listRules(space));
    const found = await groups(space);
    expect(found.items[0]).toMatchObject({ kind: "mergeable", ruleIds: [a.id, b.id, c.id] });
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id, c.id] });
    expect(merged.statusCode, merged.body).toBe(200);
    expect(await listRules(space)).toHaveLength(4);
    const undone = await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
    expect(undone.statusCode, undone.body).toBe(200);
    expect(shape(undone.json().items)).toEqual(before);
    expect(shape(await listRules(space))).toEqual(before);
    // The rules are offered again, and the merge cannot be undone twice.
    expect((await groups(space)).count).toBe(1);
    expect((await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`)).statusCode).toBe(404);
  });

  it("BUD-14@main-flows FR 6: «Відмінити» of a conflict or a duplicate brings the deleted rule back in its place", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    await createRule(space, { conditions: [merchantEq("Інше")], categoryId: cafe });
    const b = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: cafe });
    const before = shape(await listRules(space));
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id], keepRuleId: a.id });
    expect(merged.statusCode, merged.body).toBe(200);
    expect(await listRules(space)).toHaveLength(2);
    expect((await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`)).statusCode).toBe(200);
    expect(shape(await listRules(space))).toEqual(before);
  });

  it("BUD-14@main-flows FR 6: after a later change of the rules «Відмінити» is refused — 409, nothing is written; a merge of another space is not found", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    const url = `${BASE}/merges/${merged.json().mergeId}/undo`;
    expect((await call(other, "POST", url)).statusCode).toBe(404);
    await call(space, "PATCH", `${BASE}/${a.id}`, { enabled: false });
    const refused = await call(space, "POST", url);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe("RULE_MERGE_CHANGED");
    expect(await listRules(space)).toHaveLength(1);
  });

  it("BUD-14@main-flows FR 6: a merge and its «Відмінити» write audit entries of the rules, without the conditions", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const entries = async (id: string) =>
      audit.entriesFor(space.householdId, { type: "categorization.rule", id });
    const sizes = [
      await auditCount(space, "categorization.rule", a.id),
      await auditCount(space, "categorization.rule", b.id),
    ];
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(await auditCount(space, "categorization.rule", a.id)).toBe(sizes[0]! + 1);
    const del = (await entries(b.id)).find((e) => e.action === "delete");
    expect(del).toBeDefined();
    expect(JSON.stringify(await entries(a.id))).not.toContain("АТБ");
    await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
    expect(await auditCount(space, "categorization.rule", b.id)).toBe(sizes[1]! + 2);
  });

  it("BUD-14@main-flows FR 4: two simultaneous «Об'єднати» of one group — one wins, the other finds its rules gone (404); one rule stays", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const results = await Promise.all([
      call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] }),
      call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect(await listRules(space)).toHaveLength(1);
  });
});

describe("BUD-14@main-flows FR 2–FR 6: permissions, spaces and the release flag", () => {
  it("BUD-14@main-flows FR 4: a viewer reads the groups and the offer but cannot close, merge, undo or add; another space finds nothing; a scoped member finds nothing", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const viewer = { role: "viewer" };
    const scoped = { role: "editor", scoped: true };
    const fresh = { conditions: [merchantEq("Novus")], categoryId: food };
    expect((await call(space, "GET", `${BASE}/merge-groups`, undefined, viewer)).statusCode).toBe(200);
    expect((await call(space, "POST", `${BASE}/merge-offer`, fresh, viewer)).statusCode).toBe(200);
    for (const [url, body] of [
      [`${BASE}/merge-groups/dismiss`, { ruleIds: [a.id, b.id] }],
      [`${BASE}/merge`, { ruleIds: [a.id, b.id] }],
      [`${BASE}/merges/${randomUUID()}/undo`, undefined],
      [`${BASE}/${a.id}/add-values`, fresh],
    ] as const) {
      expect((await call(space, "POST", url, body, viewer)).statusCode, url).toBe(403);
      expect((await call(space, "POST", url, body, scoped)).statusCode, url).toBe(403);
      expect((await call(other, "POST", url, body)).statusCode, url).toBeGreaterThanOrEqual(400);
    }
    expect((await call(space, "GET", `${BASE}/merge-groups`, undefined, scoped)).statusCode).toBe(404);
    expect((await call(space, "POST", `${BASE}/merge-offer`, fresh, scoped)).statusCode).toBe(404);
    expect((await groups(other)).count).toBe(0);
    expect((await call(other, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] })).statusCode).toBe(404);
    expect(
      (await call(other, "POST", `${BASE}/merge-groups/dismiss`, { ruleIds: [a.id, b.id] })).statusCode,
    ).toBe(404);
    expect(await listRules(space)).toHaveLength(2);
  });

  it("BUD-14@main-flows FR 4: with the release flag off the routes are not there; an invalid body is 400", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    expect((await call(space, "POST", `${BASE}/merge`, { ruleIds: [randomUUID()] })).statusCode).toBe(400);
    expect(
      (await call(space, "POST", `${BASE}/merge`, { ruleIds: [randomUUID(), randomUUID()], extra: 1 }))
        .statusCode,
    ).toBe(400);
    off.add(FLAG);
    expect((await call(space, "GET", `${BASE}/merge-groups`)).statusCode).toBe(404);
    expect(
      (await call(space, "POST", `${BASE}/merge-offer`, { conditions: [merchantEq("A")], categoryId: food }))
        .statusCode,
    ).toBe(404);
  });
});

describe("BUD-14@main-flows FR 6: «Відмінити» under concurrent and later changes (security review)", () => {
  it("BUD-14@main-flows FR 6: a rule created, deleted or moved outside the merged group after the merge does not stop «Відмінити» — the rules come back, the unrelated change stays (#1633)", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const c = await createRule(space, { conditions: [merchantEq("Фора")], categoryId: cafe });
    const d = await createRule(space, { conditions: [merchantEq("Ашан")], categoryId: cafe });
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(merged.statusCode, merged.body).toBe(200);
    // After the merge: another rule is deleted, a new one is created, and one is moved to the top.
    expect((await call(space, "DELETE", `${BASE}/${c.id}`)).statusCode).toBeLessThan(300);
    const e = await createRule(space, { conditions: [merchantEq("Метро")], categoryId: cafe });
    const moved = await call(space, "POST", `${BASE}/${e.id}/move`, { position: 1 });
    expect(moved.statusCode, moved.body).toBeLessThan(300);
    const undone = await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
    expect(undone.statusCode, undone.body).toBe(200);
    // «Метро» stays on top (the unrelated move), «АТБ» is back right after «Сільпо», «Ашан» is where it was.
    expect((await listRules(space)).map((r) => r.id)).toEqual([e.id, a.id, b.id, d.id]);
  });

  it("BUD-14@main-flows FR 6: a change of the merged rule, or of the order of the rules between the merged ones, still makes «Відмінити» 409 with nothing written (#1633)", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const x = await createRule(space, { conditions: [merchantEq("Фора")], categoryId: cafe });
    const y = await createRule(space, { conditions: [merchantEq("Ашан")], categoryId: cafe });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(merged.statusCode, merged.body).toBe(200);
    expect((await listRules(space)).map((r) => r.id)).toEqual([a.id, x.id, y.id]);
    const url = `${BASE}/merges/${merged.json().mergeId}/undo`;
    // The two rules between the merged ones swap places: the order the merge relied on is gone.
    expect((await call(space, "POST", `${BASE}/${y.id}/move`, { position: 2 })).statusCode).toBeLessThan(300);
    const after = shape(await listRules(space));
    const refused = await call(space, "POST", url);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe("RULE_MERGE_CHANGED");
    expect(shape(await listRules(space))).toEqual(after);
  });

  it("BUD-14@main-flows FR 6: «Відмінити» gives back «за правилом №» of the removed rule to the transactions it was repointed from (#1633)", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const ta = await purchase(space, account, "Сільпо");
    const tb = await purchase(space, account, "АТБ");
    await runWorker(space.householdId);
    expect(await categoryOf(space, ta)).toMatchObject({ categoryId: food, rule: { id: a.id } });
    expect(await categoryOf(space, tb)).toMatchObject({ categoryId: food, rule: { id: b.id } });
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(merged.statusCode, merged.body).toBe(200);
    expect(await categoryOf(space, tb)).toMatchObject({ categoryId: food, rule: { id: a.id } });
    const undone = await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
    expect(undone.statusCode, undone.body).toBe(200);
    expect(await categoryOf(space, ta)).toMatchObject({ categoryId: food, rule: { id: a.id } });
    expect(await categoryOf(space, tb)).toMatchObject({ categoryId: food, rule: { id: b.id } });
  });

  it("BUD-14@main-flows FR 6: «Відмінити» does not take a transaction back that changed its category after the merge (#1633)", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const tb = await purchase(space, account, "АТБ");
    await runWorker(space.householdId);
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(merged.statusCode, merged.body).toBe(200);
    // A change by hand after the merge: the transaction names no rule any more.
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET rule_id = NULL, source = 'manual'
        WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, tb],
    );
    const undone = await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
    expect(undone.statusCode, undone.body).toBe(200);
    expect((await categoryOf(space, tb)).rule).toBeUndefined();
  });

  it("BUD-14@main-flows FR 6: two simultaneous «Відмінити» of one merge — one restores the rules, the other finds the merge gone (404); the rules come back once", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    await createRule(space, { conditions: [merchantEq("Novus")], categoryId: food });
    const before = shape(await listRules(space));
    const merged = await call(space, "POST", `${BASE}/merge`, {
      ruleIds: before.map((r) => r.id),
    });
    expect(merged.statusCode, merged.body).toBe(200);
    const url = `${BASE}/merges/${merged.json().mergeId}/undo`;
    const results = await Promise.all([call(space, "POST", url), call(space, "POST", url)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect(
      shape(await listRules(space)).map(({ id, position, conditions, categoryId }) => ({
        id,
        position,
        conditions,
        categoryId,
      })),
    ).toEqual(
      before.map(({ id, position, conditions, categoryId }) => ({ id, position, conditions, categoryId })),
    );
    expect(a.id).toBe(before[0]!.id);
  });
});

describe("BUD-14@main-flows FR 2–FR 5: guards the merge relies on (security review)", () => {
  it("BUD-14@main-flows FR 4: a conflict merged into the rule of another category — the transactions of the deleted rule keep their category and name no rule", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const higher = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: cafe });
    const t = await purchase(space, account, "Сільпо");
    await runWorker(space.householdId);
    expect(await categoryOf(space, t)).toMatchObject({ categoryId: cafe, rule: { id: higher.id } });
    const lower = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const merged = await call(space, "POST", `${BASE}/merge`, {
      ruleIds: [higher.id, lower.id],
      keepRuleId: lower.id,
    });
    expect(merged.statusCode, merged.body).toBe(200);
    const after = await categoryOf(space, t);
    expect(after.categoryId).toBe(cafe);
    // «за правилом №» of a rule that gives another category would be false.
    expect(after.rule).toBeUndefined();
  });

  it("BUD-14@main-flows FR 2: rules that need attention (their category deleted) are never offered nor merged", async () => {
    const space = await newSpace();
    const coffee = await addCategory(space, "Кава синт.");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: coffee });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: coffee });
    expect((await groups(space)).count).toBe(1);
    expect((await call(space, "DELETE", `/v1/categories/${coffee}`)).statusCode).toBe(200);
    expect((await groups(space)).count).toBe(0);
    expect((await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] })).statusCode).toBe(409);
    expect(await listRules(space)).toHaveLength(2);
  });

  it("BUD-14@main-flows FR 5: a closed group is offered again when the conditions of one of its rules change", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    expect(
      (await call(space, "POST", `${BASE}/merge-groups/dismiss`, { ruleIds: [a.id, b.id] })).statusCode,
    ).toBe(200);
    expect((await groups(space)).count).toBe(0);
    const edited = await call(space, "PATCH", `${BASE}/${b.id}`, { conditions: [merchantEq("Фора")] });
    expect(edited.statusCode, edited.body).toBe(200);
    const again = await groups(space);
    expect(again.count).toBe(1);
    expect(again.items[0]!.ruleIds).toEqual([a.id, b.id]);
  });

  it("BUD-14@main-flows FR 3: «Додати до правила» names a rule other than the offered one — 409, that rule is unchanged", async () => {
    const space = await newSpace();
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const offered = await createRule(space, { conditions: [oneOf(["Сільпо", "АТБ"])], categoryId: food });
    const other = await createRule(space, { conditions: [merchantEq("Кава")], categoryId: cafe });
    const body = { conditions: [merchantEq("Варус")], categoryId: food };
    const offer = await call(space, "POST", `${BASE}/merge-offer`, body);
    expect(offer.json().offer).toMatchObject({ ruleId: offered.id });
    const wrong = await call(space, "POST", `${BASE}/${other.id}/add-values`, body);
    expect(wrong.statusCode, wrong.body).toBe(409);
    const rules = await listRules(space);
    expect(rules.find((r) => r.id === other.id)).toMatchObject({
      categoryId: cafe,
      conditions: [{ value: "Кава" }],
    });
    expect(rules.find((r) => r.id === offered.id)!.conditions[0]).toMatchObject({
      values: ["Сільпо", "АТБ"],
    });
  });
});
describe("BUD-14@main-flows FR 6: «Відмінити» guards after #1633 (security review #1848)", () => {
  it.each(["conditions", "category", "tags"])(
    "BUD-14@main-flows FR 6: an edit of the kept rule's %s after the merge makes «Відмінити» 409 and keeps the edit",
    async (field) => {
      const space = await newSpace();
      const food = await category(space, "Продукти");
      const cafe = await addCategory(space, "Кафе");
      const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
      const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
      const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
      expect(merged.statusCode, merged.body).toBe(200);
      const edited = await call(
        space,
        "PATCH",
        `${BASE}/${a.id}`,
        field === "conditions"
          ? { conditions: [merchantEq("Метро")] }
          : field === "category"
            ? { categoryId: cafe }
            : { tags: ["синтетичний"] },
      );
      expect(edited.statusCode, edited.body).toBeLessThan(300);
      const after = shape(await listRules(space));
      const refused = await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(shape(await listRules(space))).toEqual(after);
    },
  );

  it("BUD-14@main-flows FR 6: a conflict merge undone — a transaction of the deleted rule set by hand since keeps naming no rule", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const food = await category(space, "Продукти");
    const cafe = await addCategory(space, "Кафе");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: cafe });
    const t = await purchase(space, account, "Синтетичний мерчант");
    const u = await purchase(space, account, "Інший синтетичний");
    await runWorker(space.householdId);
    // Both were categorized by the lower rule «→ Кафе» (set straight: the higher rule would win in a run).
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source, rule_id)
       VALUES ($1, $2, $4, 'rule', $5), ($1, $3, $4, 'rule', $5)
       ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = $4, source = 'rule', rule_id = $5`,
      [space.householdId, t, u, cafe, b.id],
    );
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id], keepRuleId: a.id });
    expect(merged.statusCode, merged.body).toBe(200);
    // After the merge: t is confirmed by hand in the same category, u gets another category from a rule-less path.
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET source = 'manual' WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, t],
    );
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET category_id = $3 WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, u, food],
    );
    const undone = await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
    expect(undone.statusCode, undone.body).toBe(200);
    const { rows } = await db.owner.query<{ transaction_id: string; rule_id: string | null }>(
      `SELECT transaction_id, rule_id FROM categorization.transaction_categories
        WHERE household_id = $1 AND transaction_id = ANY($2::uuid[])`,
      [space.householdId, [t, u]],
    );
    expect(rows.map((r) => r.rule_id)).toEqual([null, null]);
  });
});
describe("BUD-14@main-flows FR 6: «Відмінити» leaves a pointer another rule set since (security review #1848)", () => {
  it("BUD-14@main-flows FR 6: a transaction named by another rule after the merge keeps that rule for its category and tags", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const food = await category(space, "Продукти");
    const a = await createRule(space, {
      conditions: [merchantEq("Сільпо")],
      categoryId: food,
      tags: ["їжа"],
    });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food, tags: ["їжа"] });
    const c = await createRule(space, {
      conditions: [{ field: "description", operator: "contains", value: "СИНТЕТИКА" }],
      categoryId: food,
    });
    const tb = await purchase(space, account, "АТБ");
    await runWorker(space.householdId);
    expect(await categoryOf(space, tb)).toMatchObject({ categoryId: food, rule: { id: b.id } });
    const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
    expect(merged.statusCode, merged.body).toBe(200);
    // After the merge another rule names the transaction (an «Застосувати» of rule c, set straight here).
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET rule_id = $3, tag_rule_id = $3
        WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, tb, c.id],
    );
    const undone = await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
    expect(undone.statusCode, undone.body).toBe(200);
    const { rows } = await db.owner.query<{ rule_id: string; tag_rule_id: string }>(
      `SELECT rule_id, tag_rule_id FROM categorization.transaction_categories WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, tb],
    );
    expect(rows[0]).toEqual({ rule_id: c.id, tag_rule_id: c.id });
  });
});

describe("BUD-14@main-flows FR 6: the limit of the transactions remembered for «Відмінити» (follow-up of #1848)", () => {
  it("BUD-14@main-flows FR 6: past the cap «Відмінити» restores exactly the cap, the rest keep the kept rule, nothing fails", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const food = await category(space, "Продукти");
    const a = await createRule(space, { conditions: [merchantEq("Сільпо")], categoryId: food });
    const b = await createRule(space, { conditions: [merchantEq("АТБ")], categoryId: food });
    const ids = [
      await purchase(space, account, "АТБ"),
      await purchase(space, account, "АТБ"),
      await purchase(space, account, "АТБ"),
    ];
    await runWorker(space.householdId);
    cap.value = 2;
    try {
      const merged = await call(space, "POST", `${BASE}/merge`, { ruleIds: [a.id, b.id] });
      expect(merged.statusCode, merged.body).toBe(200);
      for (const id of ids) expect(await categoryOf(space, id)).toMatchObject({ rule: { id: a.id } });
      const undone = await call(space, "POST", `${BASE}/merges/${merged.json().mergeId}/undo`);
      expect(undone.statusCode, undone.body).toBe(200);
    } finally {
      cap.value = Number.POSITIVE_INFINITY;
    }
    const named = await Promise.all(ids.map(async (id) => (await categoryOf(space, id)).rule?.id));
    expect(named.filter((r) => r === b.id)).toHaveLength(2);
    expect(named.filter((r) => r === a.id)).toHaveLength(1);
  });
});
