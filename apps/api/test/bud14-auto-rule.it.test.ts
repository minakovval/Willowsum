import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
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
} from "../src/modules/transactions/index.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * BUD-14@PoC FR 20 (owner, 2026-12-31: «не пропонувати правила, а просто створювати його»): the merchant's rule made by
 * itself after a change of a transaction's category, through the real API on a real PostgreSQL. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
const FLAG = "categorization.rules";
const SCAN_MAX = 1000;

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

const merchantIs = (value: string, operator = "equals") => ({ field: "merchant", operator, value });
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
  const base = fakeFlags();
  const parts = testParts(db, {
    now: () => NOW,
    audit,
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
        accounts: createAccountDirectory(db.databases.for("accounts")),
        merchants: createMerchantDirectory(db.databases.for("merchants")),
        inputs: createTransactionRuleInputs(db.databases.for("transactions")),
      }),
      scanMax: SCAN_MAX,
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
  vi.restoreAllMocks();
});

interface AutoRule {
  result: "created" | "updated" | "none" | "limit";
  ruleId: string | null;
  change: {
    version: number;
    merchant: string;
    categoryId: string;
    previousCategoryId: string | null;
    previousEnabled: boolean | null;
  } | null;
}

const MERCHANT = "Крамниця Три";

async function setCategory(
  space: Space,
  transactionId: string,
  categoryId: string | null,
  merchantRule?: "auto" | "always",
  principal: Principal = {},
) {
  return call(
    space,
    "PUT",
    `/v1/transactions/${transactionId}/category`,
    { categoryId, ...(merchantRule ? { merchantRule } : {}) },
    principal,
  );
}

async function changed(
  space: Space,
  transactionId: string,
  categoryId: string | null,
  merchantRule: "auto" | "always" = "auto",
): Promise<AutoRule> {
  const res = await setCategory(space, transactionId, categoryId, merchantRule);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().autoRule as AutoRule;
}

async function setup(counterparty = MERCHANT) {
  const space = await newSpace();
  const account = await createAccount(space);
  const groceries = await category(space, "Продукти");
  const home = await category(space, "Дім");
  const id = await purchase(space, account, counterparty);
  await runWorker(space.householdId);
  return { space, account, groceries, home, id };
}

const makeFromStored = (space: Space, transactionId: string, principal: Principal = {}) =>
  call(space, "POST", `/v1/transactions/${transactionId}/category-rule`, {}, principal);

describe("BUD-14@poc FR 20: the merchant's rule is made by itself after a change of the category", () => {
  it("BUD-14@poc AC27: «Продукти» for «Крамниця Три» makes «Мерчант дорівнює …»; the next transaction gets it «за правилом», the earlier ones stay", async () => {
    const { space, account, groceries, id } = await setup();
    const earlier = [];
    for (let i = 0; i < 3; i++) earlier.push(await purchase(space, account, MERCHANT));
    await runWorker(space.householdId);
    const before = await Promise.all(earlier.map((t) => categoryOf(space, t)));

    const rule = await changed(space, id, groceries);
    expect(rule.result).toBe("created");
    expect(rule.change).toMatchObject({
      version: 1,
      merchant: MERCHANT,
      categoryId: groceries,
      previousCategoryId: null,
    });
    expect(await listRules(space)).toMatchObject([
      {
        id: rule.ruleId,
        conditions: [merchantIs(MERCHANT)],
        accountIds: [],
        categoryId: groceries,
        enabled: true,
        tags: [],
      },
    ]);
    expect(await auditCount(space, "categorization.rule", rule.ruleId!)).toBe(1);
    expect(await auditCount(space, "categorization.transaction-category", id)).toBeGreaterThan(0);

    const next = await purchase(space, account, MERCHANT);
    await runWorker(space.householdId);
    expect(await categoryOf(space, next)).toMatchObject({ categoryId: groceries, source: "rule" });
    expect(await Promise.all(earlier.map((t) => categoryOf(space, t)))).toEqual(before);
  });

  it("BUD-14@poc FR 20: without «merchantRule» (an undo, a new transaction) the answer says nothing and no rule is made", async () => {
    const { space, groceries, id } = await setup();
    const res = await setCategory(space, id, groceries);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).not.toHaveProperty("autoRule");
    expect(await listRules(space)).toEqual([]);
  });

  it("BUD-14@poc EC8: the same category, «Без категорії», or no merchant — no rule", async () => {
    const { space, account, groceries, id } = await setup();
    expect((await setCategory(space, id, groceries)).statusCode).toBe(200);
    expect((await changed(space, id, groceries)).result).toBe("none");
    expect((await changed(space, id, null)).result).toBe("none");
    const nobody = await call(space, "POST", "/v1/transactions", {
      accountId: account,
      amount: { amount: "-5.00", currency: "EUR" },
      date: "2026-10-15",
    });
    expect(nobody.statusCode, nobody.body).toBe(201);
    expect((await changed(space, nobody.json().id as string, groceries)).result).toBe("none");
    expect(await listRules(space)).toEqual([]);
  });

  it.each(["equals", "contains"])(
    "BUD-14@poc AC28: an enabled rule «Мерчант %s» of the merchant takes the new category — no second rule",
    async (operator) => {
      const { space, groceries, home, id } = await setup();
      const made = await createRule(space, {
        conditions: [merchantIs(MERCHANT, operator)],
        categoryId: home,
      });
      const rule = await changed(space, id, groceries);
      expect(rule).toMatchObject({
        result: "updated",
        ruleId: made.id,
        change: { version: 2, previousCategoryId: home, previousEnabled: true },
      });
      expect(await listRules(space)).toMatchObject([{ id: made.id, categoryId: groceries }]);
      expect(await auditCount(space, "categorization.rule", made.id)).toBe(2);
    },
  );

  it("BUD-14@poc AC29: the user's own narrower rule decides the transaction — only the transaction changes", async () => {
    const { space, groceries, home, id } = await setup("Shell");
    const own = await createRule(space, {
      conditions: [
        merchantIs("Shell"),
        { field: "amount", operator: "greater", value: { amount: "40", currency: "EUR" } },
      ],
      categoryId: home,
    });
    expect((await changed(space, id, groceries)).result).toBe("none");
    expect(await listRules(space)).toMatchObject([{ id: own.id, categoryId: home }]);
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries, source: "manual" });
  });

  it("BUD-14@poc AC30: the merchant's rule switched off stays as it is and no other is made", async () => {
    const { space, groceries, home, id } = await setup();
    const made = await createRule(space, {
      conditions: [merchantIs(MERCHANT)],
      categoryId: home,
      enabled: false,
    });
    expect(await changed(space, id, groceries)).toMatchObject({ result: "none", ruleId: made.id });
    expect(await listRules(space)).toMatchObject([{ id: made.id, categoryId: home, enabled: false }]);
  });

  it("BUD-14@poc FR 20: «Застосувати до всіх» makes or updates the merchant's rule even with the same category, switched off or under another rule", async () => {
    const { space, groceries, home, id } = await setup();
    expect((await setCategory(space, id, groceries)).statusCode).toBe(200);
    const made = await createRule(space, {
      conditions: [merchantIs(MERCHANT)],
      categoryId: home,
      enabled: false,
    });
    expect(await changed(space, id, groceries, "always")).toMatchObject({
      result: "updated",
      ruleId: made.id,
      change: { previousCategoryId: home, previousEnabled: false },
    });
    // Nothing to change: the rule is named, so the apply run has it.
    expect(await changed(space, id, groceries, "always")).toMatchObject({ result: "none", ruleId: made.id });
    expect(await listRules(space)).toMatchObject([{ id: made.id, categoryId: groceries, enabled: true }]);
  });

  it("BUD-14@poc AC32: a category the dictionary gave is not a manual change — the endpoint makes no rule", async () => {
    const { space, groceries, id } = await setup();
    expect((await setCategory(space, id, groceries)).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET source = 'dictionary' WHERE transaction_id = $1`,
      [id],
    );
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries, source: "dictionary" });
    const res = await makeFromStored(space, id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().autoRule).toMatchObject({ result: "none", ruleId: null });
    expect(await listRules(space)).toEqual([]);
  });

  it("BUD-14@poc AC31: «Відмінити» deletes or restores the rule only at the version the message saw", async () => {
    const { space, groceries, home, id } = await setup();
    const rule = await changed(space, id, groceries);
    const edited = await call(space, "PATCH", `/v1/category-rules/${rule.ruleId}`, { categoryId: home });
    expect(edited.statusCode, edited.body).toBe(200);
    const stale = await call(space, "DELETE", `/v1/category-rules/${rule.ruleId}?ifVersion=1`);
    expect(stale.statusCode, stale.body).toBe(409);
    const stalePatch = await call(space, "PATCH", `/v1/category-rules/${rule.ruleId}`, {
      categoryId: groceries,
      ifVersion: 1,
    });
    expect(stalePatch.statusCode, stalePatch.body).toBe(409);
    expect(await listRules(space)).toMatchObject([{ categoryId: home }]);
    const undone = await call(space, "DELETE", `/v1/category-rules/${rule.ruleId}?ifVersion=2`);
    expect(undone.statusCode, undone.body).toBe(200);
    expect(await listRules(space)).toEqual([]);
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries });
  });

  it("BUD-14@poc AC33: at 500 rules the category is saved and no rule is made", async () => {
    const { space, groceries, home, id } = await setup();
    const first = await createRule(space, { conditions: [merchantIs("Synth 0")], categoryId: home });
    await db.owner.query(
      `INSERT INTO categorization.rules (household_id, id, position, conditions, account_ids, category_id, enabled,
                                         condition_key, tags)
       SELECT household_id, gen_random_uuid(), 1 + g,
              jsonb_set(conditions, '{0,value}', to_jsonb('Synth ' || g)), account_ids, category_id, enabled,
              condition_key || g, tags
         FROM categorization.rules, generate_series(1, 499) AS g
        WHERE household_id = $1 AND id = $2`,
      [space.householdId, first.id],
    );
    expect(await changed(space, id, groceries)).toEqual({ result: "limit", ruleId: null, change: null });
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries, source: "manual" });
    expect(await listRules(space)).toHaveLength(500);
  });

  it("BUD-14@poc EC7: two changes of one merchant at once make one rule", async () => {
    const { space, account, groceries, id } = await setup();
    const second = await purchase(space, account, MERCHANT);
    await runWorker(space.householdId);
    const results = await Promise.all([changed(space, id, groceries), changed(space, second, groceries)]);
    expect(results.map((r) => r.result).sort()).toEqual(["created", "none"]);
    expect(await listRules(space)).toHaveLength(1);
  });

  it("BUD-14@poc FR 20: with the flag `categorization.rules` off the category is saved and no rule is made", async () => {
    const { space, groceries, id } = await setup();
    off.add(FLAG);
    expect((await changed(space, id, groceries)).result).toBe("none");
    expect((await makeFromStored(space, id)).statusCode).toBe(404);
    off.clear();
    expect(await listRules(space)).toEqual([]);
  });

  it("BUD-14@poc AC32: the group of «До розбору» — the rule from the category set by hand on one transaction", async () => {
    const { space, groceries, id } = await setup();
    // Not set by hand yet: nothing to make a rule from.
    const before = await makeFromStored(space, id);
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json().autoRule.result).toBe("none");
    expect((await setCategory(space, id, groceries)).statusCode).toBe(200);
    const res = await makeFromStored(space, id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().autoRule).toMatchObject({ result: "created", change: { merchant: MERCHANT } });
    expect((await makeFromStored(space, id)).json().autoRule.result).toBe("none");
    expect(await listRules(space)).toHaveLength(1);
  });

  it("BUD-14@poc FR 20, SEC: a viewer and a scoped member make no rule; another space's rules are never seen or changed", async () => {
    const { space, groceries, home, id } = await setup();
    for (const principal of [{ role: "viewer" }, { role: "viewer", scoped: true }]) {
      expect((await setCategory(space, id, groceries, "auto", principal)).statusCode).toBe(403);
      expect((await makeFromStored(space, id, principal)).statusCode).toBe(403);
    }
    expect(await listRules(space)).toEqual([]);

    const other = await newSpace();
    const theirs = await createRule(other, {
      conditions: [merchantIs(MERCHANT)],
      categoryId: await category(other, "Дім"),
    });
    expect((await setCategory(other, id, await category(other, "Продукти"), "auto")).statusCode).toBe(404);
    expect((await makeFromStored(other, id)).statusCode).toBe(404);
    expect((await changed(space, id, home)).result).toBe("created");
    expect(await listRules(other)).toMatchObject([{ id: theirs.id }]);
  });

  it.each(["auto", "always"] as const)(
    "BUD-14@poc FR 20: a rule «Переказ» of the merchant is not rewritten (%s) — a category rule is added",
    async (mode) => {
      const { space, groceries, home, id } = await setup();
      const made = await createRule(space, { conditions: [merchantIs(MERCHANT)], categoryId: home });
      const directory = createCategoryDirectory({
        db: db.databases.for("categories"),
        audit,
        newId: randomUUID,
      });
      const transfer = (await directory.serviceCategory(space.householdId, "transfer"))!.id;
      // Only an accepted suggestion writes such a rule; the editor refuses the service category.
      await db.owner.query(
        `UPDATE categorization.rules SET category_id = $3 WHERE household_id = $1 AND id = $2`,
        [space.householdId, made.id, transfer],
      );
      expect((await changed(space, id, groceries, mode)).result).toBe("created");
      expect(await listRules(space)).toMatchObject([
        { id: made.id, categoryId: transfer },
        { categoryId: groceries },
      ]);
    },
  );

  it("BUD-14@poc AC31: «Відмінити» gives a changed rule its previous category", async () => {
    const { space, groceries, home, id } = await setup();
    const made = await createRule(space, { conditions: [merchantIs(MERCHANT)], categoryId: home });
    const rule = await changed(space, id, groceries);
    const undone = await call(space, "PATCH", `/v1/category-rules/${made.id}`, {
      categoryId: rule.change!.previousCategoryId,
      enabled: rule.change!.previousEnabled,
      ifVersion: rule.change!.version,
    });
    expect(undone.statusCode, undone.body).toBe(200);
    expect(await listRules(space)).toMatchObject([{ id: made.id, categoryId: home, enabled: true }]);
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries });
  });
});
