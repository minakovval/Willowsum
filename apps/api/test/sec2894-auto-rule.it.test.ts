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
  createTransactionRuleTags,
} from "../src/modules/transactions/index.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * BUD-14@PoC FR 20 (owner, 2026-12-31: «не пропонувати правила, а просто створювати його»): the merchant's rule made by
 * itself after a change of a transaction's category. From the security review of #2894: locks, connections, a scoped
 * member. The pools are the api's (3 a module). Synthetic data only.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
const SCAN_MAX = 1000;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let beforeTags: ((transactionId: string) => Promise<void>) | null = null;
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
  db = await setupRealModules(3);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const ruleTags = createTransactionRuleTags({
    db: db.databases.for("transactions"),
    accounts: createAccountDirectory(db.databases.for("accounts")),
    newId: randomUUID,
    flags: { isEnabled },
  });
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
        tags: {
          ...ruleTags,
          addTags: async (...args) => {
            await beforeTags?.(args[1]);
            return ruleTags.addTags(...args);
          },
        },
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

const waiting = async () =>
  (
    await db.owner.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
  ).rows;

async function untilWaiting(): Promise<void> {
  await expect
    .poll(async () => (await waiting()).length, { timeout: 5_000, interval: 20 })
    .toBeGreaterThan(0);
}

const within = <T>(work: Promise<T>, ms: number): Promise<T | "stuck"> =>
  Promise.race([work, new Promise<"stuck">((resolve) => setTimeout(() => resolve("stuck"), ms))]);

describe("BUD-14@poc FR 20, SEC: the merchant's rule made by itself", () => {
  it("BUD-14@poc FR 20, SEC: a run that adds tags and a change of the same transaction never wait for each other for good", async () => {
    const { space, groceries, home, id } = await setup();
    const rule = await createRule(space, {
      conditions: [merchantIs(MERCHANT)],
      categoryId: home,
      tags: ["synthetic"],
    });
    let change: ReturnType<typeof setCategory> | undefined;
    // The run holds the rules' lock and is about to write the tags; the change comes right then.
    beforeTags = async () => {
      beforeTags = null;
      change = setCategory(space, id, groceries, "auto");
      await untilWaiting();
    };
    const run = call(space, "POST", `/v1/category-rules/${rule.id}/apply`, {});
    const ended = await within(run, 15_000);
    if (ended === "stuck")
      for (const { pid } of await waiting()) await db.owner.query("SELECT pg_terminate_backend($1)", [pid]);
    const changedTo = await change!;
    expect(ended).not.toBe("stuck");
    expect((await run).statusCode).toBe(201);
    expect([200, 503]).toContain(changedTo.statusCode);
  }, 60_000);

  it("BUD-14@poc FR 20, SEC: changes in several spaces at once do not use up the connections of module transactions", async () => {
    const all = await Promise.all([setup(), setup(), setup(), setup(), setup(), setup()]);
    for (const mode of [undefined, "auto"] as const) {
      const results = await Promise.all(
        all.map((s) => setCategory(s.space, s.id, mode ? s.home : s.groceries, mode)),
      );
      expect(
        results.map((r) => r.statusCode),
        String(mode),
      ).toEqual(all.map(() => 200));
    }
  }, 60_000);

  it("BUD-14@poc AC32, SEC: the rule from the stored category takes the category the transaction has by then", async () => {
    const { space, groceries, home, id } = await setup();
    expect((await setCategory(space, id, groceries)).statusCode).toBe(200);
    await db.owner.query("BEGIN");
    await db.owner.query(
      `SELECT pg_advisory_xact_lock(hashtextextended('categorization.rules:' || $1::text, 0))`,
      [space.householdId],
    );
    const made = makeFromStored(space, id).then((r) => r);
    try {
      await untilWaiting();
      expect((await setCategory(space, id, home)).statusCode).toBe(200);
    } finally {
      await db.owner.query("COMMIT");
    }
    expect((await made).statusCode).toBe(200);
    expect(await listRules(space)).toMatchObject([{ categoryId: home }]);
  });

  it("BUD-14@poc FR 20, SEC: a scoped member who may write is refused on both ways, and nothing changes", async () => {
    const { space, groceries, id } = await setup();
    const scoped = { role: "editor", scoped: true };
    expect((await setCategory(space, id, groceries, "auto", scoped)).statusCode).toBe(403);
    expect((await setCategory(space, id, groceries)).statusCode).toBe(200);
    expect((await makeFromStored(space, id, scoped)).statusCode).toBe(403);
    expect(await listRules(space)).toEqual([]);
  });

  it("BUD-14@poc AC31, SEC: another space's rule is «not found» at any version, never a conflict", async () => {
    const { space, home } = await setup();
    const rule = await createRule(space, { conditions: [merchantIs(MERCHANT)], categoryId: home });
    const other = await newSpace();
    for (const version of [1, 2]) {
      const url = `/v1/category-rules/${rule.id}`;
      expect((await call(other, "DELETE", `${url}?ifVersion=${version}`)).statusCode).toBe(404);
      expect((await call(other, "PATCH", url, { enabled: false, ifVersion: version })).statusCode).toBe(404);
    }
    expect(await listRules(space)).toMatchObject([{ id: rule.id, enabled: true }]);
  });

  it("BUD-14@poc FR 20, SEC: a rule that cannot be written leaves the category and the audit log as they were", async () => {
    const { space, groceries, id } = await setup();
    const before = await categoryOf(space, id);
    await db.owner.query(
      `ALTER TABLE categorization.rules ADD CONSTRAINT sec_no_rule CHECK (household_id <> '${space.householdId}')`,
    );
    try {
      expect((await setCategory(space, id, groceries, "auto")).statusCode).toBe(500);
    } finally {
      await db.owner.query("ALTER TABLE categorization.rules DROP CONSTRAINT sec_no_rule");
    }
    expect(await categoryOf(space, id)).toEqual(before);
    expect(await auditCount(space, "categorization.transaction-category", id)).toBe(0);
  });

  it("BUD-14@poc FR 20, SEC: a category the transaction did not get by hand makes and changes no rule", async () => {
    const { space, account, groceries, home } = await setup();
    const rule = await createRule(space, { conditions: [merchantIs(MERCHANT)], categoryId: home });
    const id = await purchase(space, account, MERCHANT, "-12.00");
    await runWorker(space.householdId);
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: home, source: "rule" });
    const patched = await call(space, "PATCH", `/v1/category-rules/${rule.id}`, { categoryId: groceries });
    expect(patched.statusCode, patched.body).toBe(200);
    const res = await makeFromStored(space, id);
    expect(res.json()).toEqual({ autoRule: { result: "none", ruleId: null, change: null } });
    expect(await listRules(space)).toMatchObject([{ id: rule.id, categoryId: groceries }]);
  });

  it("BUD-14@poc FR 20, SEC: the user's rule of the merchant for one account is never rewritten", async () => {
    const { space, account, groceries, home, id } = await setup();
    const own = await createRule(space, {
      conditions: [merchantIs(MERCHANT)],
      accountIds: [account],
      categoryId: home,
    });
    const res = await setCategory(space, id, groceries, "always");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().autoRule).toMatchObject({ result: "created" });
    expect(await listRules(space)).toMatchObject([
      { id: own.id, accountIds: [account], categoryId: home },
      { accountIds: [], categoryId: groceries },
    ]);
  });
});
