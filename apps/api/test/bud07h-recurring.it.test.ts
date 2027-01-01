import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { recurringTx } from "../src/modules/recurring/adapters/db/store.ts";
import {
  createRecurringCategoryUsage,
  createRecurringErasure,
  createRecurringMonth,
  type RecurringMonth,
} from "../src/modules/recurring/index.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * BUD-07@poc FR 23: «Змінити платіж» (PATCH) through the real API on a real PostgreSQL — the paid charges stay as they
 * were, the new terms start today, the version conflict, the audit entry, another space, roles, the race with the learnt
 * amount, a category merge and the space's erasure. Every name and amount is synthetic; the clock is fixed (today — 16
 * November 2026 in Kyiv).
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-16T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let month: RecurringMonth;
const off = new Set<string>();
testTelemetryForFile();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function createAccount(space: Space, body: Record<string, unknown> = {}): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний рахунок",
    balance: { amount: "5000.00", currency: "EUR" },
    balanceDate: "2025-01-01",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function tx(space: Space, accountId: string, date: string, amount: string, counterparty: string) {
  const t = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty,
  });
  expect(t.statusCode, t.body).toBe(201);
  return t.json().id as string;
}

async function n(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const base = fakeFlags();
  const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);
  const categories = createCategoryDirectory({
    db: db.databases.for("categories"),
    audit,
    newId: randomUUID,
  });
  const parts = testParts(db, { now: () => NOW, categoryDirectory: categories, audit });
  const recurring = parts.recurring();
  month = createRecurringMonth(db.databases.for("recurring"), recurring);
  app = testServer(db, {
    flags: { ...base, isEnabled },
    accounts: parts.accounts(),
    transactions: parts.transactions({
      categories,
      flags: { isEnabled },
    }),
    merchants: parts.merchants(),
    categorization: parts.categorization(),
    categories: parts.categories({
      usage: [createRecurringCategoryUsage(db.databases.for("recurring"))],
    }),
    recurring,
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

afterEach(() => {
  off.clear();
  vi.restoreAllMocks();
});

interface PaymentBody {
  id: string;
  name: string;
  version: number;
  nextDate: string | null;
  accountId: string | null;
  categoryId: string | null;
  expectedAmount: { amount: string; currency: string };
}

const eur = (amount: string) => ({ amount, currency: "EUR" });

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    // Until nothing is left: a merge is a chain (the event, the module's job, the audit hand-off), one link a pass.
    for (let pass = 0; pass < 20 && (await worker.tick()) > 0; pass += 1) await worker.idle();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

async function payment(space: Space, id: string): Promise<PaymentBody> {
  const res = await call(space, "GET", `/v1/recurring/payments/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as PaymentBody;
}

const patch = (space: Space, id: string, body: unknown, principal = {}) =>
  call(space, "PATCH", `/v1/recurring/payments/${id}`, body, principal);

const charges = async (space: Space, id: string) => {
  const res = await call(space, "GET", `/v1/recurring/payments/${id}/charges`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().items as { dueOn: string; status: string; expectedAmount: { amount: string } }[]).map(
    (c) => [c.dueOn, c.status, c.expectedAmount.amount],
  );
};

const updates = (householdId: string, actor = "user") =>
  n(
    "audit.entries WHERE household_id = $1 AND entity_type = 'recurring.payment' AND action = 'update' AND actor_kind = $2",
    householdId,
    actor,
  );

/** «Спортзал» 40,00 € on the 10th, added on 1 September; September to November paid by «Зарахувати». */
async function gym(space: Space, body: Record<string, unknown> = {}) {
  const account = await createAccount(space);
  const res = await call(space, "POST", "/v1/recurring/payments", {
    name: "Спортзал",
    type: "expense",
    frequency: "month",
    amount: eur("40.00"),
    anchorDate: "2026-09-10",
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  await db.owner.query(`UPDATE recurring.payments SET created_on = $3 WHERE household_id = $1 AND id = $2`, [
    space.householdId,
    id,
    "2026-09-01",
  ]);
  for (const due of ["2026-09-10", "2026-10-10", "2026-11-10"]) {
    const t = await tx(space, account, due, "-40.00", "GYM SYNTH");
    const settled = await call(space, "POST", `/v1/recurring/payments/${id}/charges/${due}/settle`, {
      transactionId: t,
    });
    expect(settled.statusCode, settled.body).toBe(200);
  }
  return { id, account };
}

// Newest first, as the list is shown.
const PAID = [
  ["2026-11-10", "paid-late", "40"],
  ["2026-10-10", "paid-late", "40"],
  ["2026-09-10", "paid-late", "40"],
];

describe("BUD-07@poc FR 23: «Змінити платіж» through the API", () => {
  it("BUD-07@poc AC20: 40 → 45 is the next charge's; the paid ones stay 40 and the amount never goes back", async () => {
    const space = await newSpace();
    const { id } = await gym(space);
    const before = await payment(space, id);
    const res = await patch(space, id, { version: before.version, amount: eur("45") });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      expectedAmount: eur("45"),
      version: before.version + 1,
      nextDate: "2026-12-10",
    });
    expect(await charges(space, id)).toEqual([["2026-12-10", "expected", "45"], ...PAID]);
    // The read above records nothing back: the old 40s teach the new terms nothing.
    expect(await charges(space, id)).toEqual([["2026-12-10", "expected", "45"], ...PAID]);
    expect((await payment(space, id)).expectedAmount).toEqual(eur("45"));
    const entries = await audit.entriesFor(space.householdId, { type: "recurring.payment", id });
    expect(entries.filter((e) => e.action === "update")).toMatchObject([
      { actorKind: "user", changes: [{ field: "amount", before: "40", after: "45" }] },
    ]);
    // The budget's month keeps the charge that was due.
    expect((await month.chargesIn(space.householdId, "2026-11")).map((c) => [c.dueOn, c.status])).toEqual([
      ["2026-11-10", "paid-late"],
    ]);
  });

  it("BUD-07@poc AC21: another date or frequency changes no paid charge; a month with the change in the middle loses none", async () => {
    const space = await newSpace();
    const { id } = await gym(space);
    const res = await patch(space, id, {
      version: (await payment(space, id)).version,
      frequency: "week",
      anchorDate: "2026-11-20",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await charges(space, id)).toEqual([["2026-11-20", "expected", "40"], ...PAID]);
    expect((await month.chargesIn(space.householdId, "2026-11")).map((c) => c.dueOn)).toEqual([
      "2026-11-10",
      "2026-11-20",
      "2026-11-27",
    ]);
    expect((await month.chargesIn(space.householdId, "2026-10")).map((c) => c.dueOn)).toEqual(["2026-10-10"]);
    expect(await n("recurring.payment_terms WHERE household_id = $1", space.householdId)).toBe(1);
  });

  it("BUD-07@poc FR 23: a name or an account alone keeps no former terms; nothing changed — no entry, the version stays", async () => {
    const space = await newSpace();
    const { id, account } = await gym(space);
    const before = await payment(space, id);
    const same = await patch(space, id, { version: before.version, name: "Спортзал", amount: eur("40.00") });
    expect(same.statusCode, same.body).toBe(200);
    expect(same.json()).toMatchObject({ version: before.version });
    expect(await updates(space.householdId)).toBe(0);
    const renamed = await patch(space, id, { version: before.version, name: "Зал", accountId: account });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json()).toMatchObject({ name: "Зал", accountId: account, version: before.version + 1 });
    expect(await updates(space.householdId)).toBe(1);
    expect(await n("recurring.payment_terms WHERE household_id = $1", space.householdId)).toBe(0);
    // An account closed since does not stop another field's change (only what changes is asked of again).
    await db.owner.query(`UPDATE recurring.payments SET account_id = $2 WHERE household_id = $1`, [
      space.householdId,
      randomUUID(),
    ]);
    const again = await patch(space, id, { version: before.version + 1, name: "Спорт" });
    expect(again.statusCode, again.body).toBe(200);
  });

  it("BUD-07@poc FR 23: a charge left overdue before the change is paid and skipped on its own terms", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const created = await call(space, "POST", "/v1/recurring/payments", {
      name: "Оренда",
      type: "expense",
      frequency: "month",
      amount: eur("40.00"),
      anchorDate: "2026-10-10",
    });
    const id = created.json().id as string;
    await db.owner.query(`UPDATE recurring.payments SET created_on = $2 WHERE household_id = $1`, [
      space.householdId,
      "2026-10-01",
    ]);
    const { version } = await payment(space, id);
    expect((await patch(space, id, { version, type: "income" })).statusCode).toBe(200);
    // The October charge stays an expense: an expense pays it.
    const t = await tx(space, account, "2026-10-25", "-40.00", "RENT SYNTH");
    const settled = await call(space, "POST", `/v1/recurring/payments/${id}/charges/2026-10-10/settle`, {
      transactionId: t,
    });
    expect(settled.statusCode, settled.body).toBe(200);
    const skipped = await call(space, "POST", `/v1/recurring/payments/${id}/charges/2026-11-10/skip`, {});
    expect(skipped.statusCode, skipped.body).toBe(200);
  });

  it("BUD-07@poc FR 23: a bad field is refused with its path and nothing is written", async () => {
    const space = await newSpace();
    const { id } = await gym(space);
    const { version } = await payment(space, id);
    for (const [body, path] of [
      [{ amount: eur("0") }, "amount"],
      [{ endDate: "2026-09-01" }, "endDate"],
      [{ accountId: randomUUID() }, "accountId"],
    ] as const) {
      const res = await patch(space, id, { version, ...body });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toMatchObject([{ path }]);
    }
    expect((await patch(space, id, { name: "Без версії" })).statusCode).toBe(400);
    expect((await patch(space, id, { version, source: "proposal" })).statusCode).toBe(400);
    expect((await payment(space, id)).version).toBe(version);
    expect(await updates(space.householdId)).toBe(0);
  });

  it("BUD-07@poc AC22: two windows — the second save of the same version is a conflict, at once too", async () => {
    const space = await newSpace();
    const { id } = await gym(space);
    const { version } = await payment(space, id);
    const both = await Promise.all([
      patch(space, id, { version, amount: eur("45") }),
      patch(space, id, { version, amount: eur("50.00") }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.statusCode === 409)!.json()).toMatchObject({
      code: "VERSION_CONFLICT",
      currentVersion: version + 1,
    });
    expect(await updates(space.householdId)).toBe(1);
    expect(await n("recurring.payment_terms WHERE household_id = $1", space.householdId)).toBe(1);
    const late = await patch(space, id, { version, name: "Запізно" });
    expect([late.statusCode, late.json().code]).toEqual([409, "VERSION_CONFLICT"]);
  });

  it("BUD-07@poc AC23, «Права доступу»: another space's payment is not found; a viewer and a scoped member are refused; the flag off — not found", async () => {
    const owner = await newSpace();
    const stranger = await newSpace();
    const { id } = await gym(owner);
    const { version } = await payment(owner, id);
    const body = { version, amount: eur("45") };
    const foreign = await patch(stranger, id, body);
    const unknown = await patch(stranger, randomUUID(), body);
    expect([foreign.statusCode, unknown.statusCode]).toEqual([404, 404]);
    expect(leakText(foreign.body)).not.toContain("Спортзал");
    for (const principal of [{ role: "viewer" }, { scoped: true }])
      expect((await patch(owner, id, body, principal)).statusCode).toBe(403);
    off.add("recurring.payments");
    expect((await patch(owner, id, body)).statusCode).toBe(404);
    expect((await updates(owner.householdId)) + (await updates(stranger.householdId))).toBe(0);
    expect(await n("recurring.payment_terms WHERE household_id = $1", owner.householdId)).toBe(0);
  });

  it("BUD-07@poc FR 23: a read from before the change cannot write its learnt amount over the new one", async () => {
    const space = await newSpace();
    const { id } = await gym(space);
    const recurringDb = db.databases.for("recurring");
    const stale = await recurringDb.inHousehold(space.householdId, (q) =>
      recurringTx(q).payment(space.householdId, id),
    );
    expect((await patch(space, id, { version: stale!.version, amount: eur("45") })).statusCode).toBe(200);
    const written = await recurringDb.inHousehold(space.householdId, (q) =>
      recurringTx(q).setCurrentAmount(space.householdId, id, stale!.current, stale!.expected, stale!.version),
    );
    expect(written).toBe(false);
    expect((await payment(space, id)).expectedAmount).toEqual(eur("45"));
  });

  it("BUD-07@poc FR 23, BUD-01@poc FR 8: a merge moves a category of the former terms, with one audit entry of the system", async () => {
    const space = await newSpace();
    const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
      id: string;
      name: string;
    }[];
    const custom = async (name: string) => {
      const res = await call(space, "POST", "/v1/categories", {
        groupId: groups.find((g) => g.name === "Житло")!.id,
        name,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().id as string;
    };
    const source = await custom("Синтетичний зал");
    const target = await custom("Синтетичний спорт");
    const other = await custom("Синтетичний басейн");
    const { id } = await gym(space, { categoryId: source });
    const { version } = await payment(space, id);
    expect((await patch(space, id, { version, categoryId: other })).statusCode).toBe(200);
    // Only the former terms name it now: still in use (FR 12).
    const refused = await call(space, "DELETE", `/v1/categories/${source}`);
    expect([refused.statusCode, refused.json().code]).toEqual([409, "CATEGORY_NOT_EMPTY"]);
    expect(
      (await call(space, "POST", `/v1/categories/${source}/merge`, { targetId: target })).statusCode,
    ).toBe(200);
    await runWorker(space.householdId);
    expect(
      await n(
        "recurring.payment_terms WHERE household_id = $1 AND category_id = $2",
        space.householdId,
        target,
      ),
    ).toBe(1);
    expect((await payment(space, id)).categoryId).toBe(other);
    expect(await updates(space.householdId, "system")).toBe(1);
  });

  it("BUD-07@poc FR 23, NFR-12@poc FR 3: former terms are the space's only (row security) and go with its erasure", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const { id } = await gym(space);
    expect(
      (await patch(space, id, { version: (await payment(space, id)).version, amount: eur("45") })).statusCode,
    ).toBe(200);
    const recurringDb = db.databases.for("recurring");
    const seen = (householdId: string) =>
      recurringDb.inHousehold(
        householdId,
        async (q) => (await q.query(`SELECT 1 FROM payment_terms`)).rowCount,
      );
    expect([await seen(space.householdId), await seen(other.householdId)]).toEqual([1, 0]);
    const elsewhere = db.databases
      .for("categories")
      .inHousehold(space.householdId, (q) => q.query(`SELECT 1 FROM recurring.payment_terms`));
    await expect(elsewhere).rejects.toMatchObject({ code: "42501" });
    await createRecurringErasure(recurringDb).eraseHousehold(space.householdId);
    expect(await n("recurring.payment_terms WHERE household_id = $1", space.householdId)).toBe(0);
  });
});

describe("BUD-07@poc FR 23: security review of «Змінити платіж»", () => {
  it("BUD-07@poc FR 23, BUD-01@poc FR 8: a merge that meets an edit in flight leaves no former terms of the merged category", async () => {
    const space = await newSpace();
    const source = randomUUID(),
      target = randomUUID();
    const { id } = await gym(space);
    await db.owner.query(`UPDATE recurring.payments SET category_id=$2 WHERE household_id=$1`, [
      space.householdId,
      source,
    ]);
    const rdb = db.databases.for("recurring");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let ready!: () => void;
    const written = new Promise<void>((r) => (ready = r));
    const edit = rdb.inHousehold(space.householdId, async (q) => {
      const t = recurringTx(q);
      const p = (await t.lockPayment(space.householdId, id))!;
      const { type, frequency, expected, variable, anchorDate, endDate, categoryId } = p;
      await t.updatePayment(
        space.householdId,
        { ...p, expected: p.expected },
        {
          id: randomUUID(),
          until: "2026-11-15",
          type,
          frequency,
          expected,
          variable,
          anchorDate,
          endDate,
          categoryId,
        },
      );
      ready();
      await gate;
    });
    await written;
    const merge = rdb.inHousehold(space.householdId, (q) =>
      recurringTx(q).moveCategory(space.householdId, source, target),
    );
    await new Promise((r) => setTimeout(r, 700));
    release();
    await edit;
    await merge;
    const { rows } = await db.owner.query(
      `SELECT (SELECT category_id FROM recurring.payments WHERE household_id=$1) p, (SELECT category_id FROM recurring.payment_terms WHERE household_id=$1) t`,
      [space.householdId],
    );
    expect(rows[0]).toEqual({ p: target, t: target });
  });

  it("BUD-07@poc FR 23: one payment's former terms are never another's", async () => {
    const space = await newSpace();
    const { id } = await gym(space);
    const body = {
      name: "Інший",
      type: "expense",
      frequency: "month",
      amount: eur("10.00"),
      anchorDate: "2026-11-16",
    };
    expect((await call(space, "POST", "/v1/recurring/payments", body)).statusCode).toBe(201);
    const { version } = await payment(space, id);
    expect((await patch(space, id, { version, amount: eur("45") })).statusCode).toBe(200);
    const list = await db.databases
      .for("recurring")
      .inHousehold(space.householdId, (q) => recurringTx(q).payments(space.householdId));
    expect(list.map((p) => [p.name, p.former!.length]).sort()).toEqual([
      ["Інший", 0],
      ["Спортзал", 1],
    ]);
  });

  it("BUD-07@poc FR 23: another space's category and account read as unknown ones; former terms count as use", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const custom = async (s: Space, name: string) => {
      const groups = (await call(s, "GET", "/v1/categories")).json().groups as { id: string; name: string }[];
      const groupId = groups.find((g) => g.name === "Житло")!.id;
      const res = await call(s, "POST", "/v1/categories", { groupId, name });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().id as string;
    };
    const [own, next, foreign] = [
      await custom(space, "Синтетична перша"),
      await custom(space, "Синтетична друга"),
      await custom(other, "Синтетична чужа"),
    ];
    const foreignAccount = await createAccount(other);
    const { id } = await gym(space, { categoryId: own });
    const { version } = await payment(space, id);
    const errors = async (body: object) => {
      const res = await patch(space, id, { version, ...body });
      expect(res.statusCode, res.body).toBe(400);
      return res.json().errors;
    };
    expect(await errors({ categoryId: foreign })).toEqual(await errors({ categoryId: randomUUID() }));
    expect(await errors({ accountId: foreignAccount })).toEqual(await errors({ accountId: randomUUID() }));
    expect(await errors({ type: "income" })).toMatchObject([{ path: "categoryId", issue: "kind" }]);
    expect((await patch(space, id, { version, categoryId: next })).statusCode).toBe(200);
    const usage = createRecurringCategoryUsage(db.databases.for("recurring"));
    expect(await usage.holds!(space.householdId, own)).toEqual({ recurringPayments: 1 });
  });
});

describe("BUD-07@poc FR 23: a merge's audit entry and the payments «Змінити платіж» meets", () => {
  it("BUD-07@poc FR 23, BUD-01@poc FR 8: a merge that moves former terms alone does not report the payment's category changed", async () => {
    const space = await newSpace();
    const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
      id: string;
      name: string;
    }[];
    const custom = async (name: string) => {
      const res = await call(space, "POST", "/v1/categories", {
        groupId: groups.find((g) => g.name === "Житло")!.id,
        name,
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().id as string;
    };
    const [source, target, other] = [
      await custom("Синтетичний зал"),
      await custom("Синтетичний спорт"),
      await custom("Синтетичний басейн"),
    ];
    const { id } = await gym(space, { categoryId: source });
    const { version } = await payment(space, id);
    expect((await patch(space, id, { version, categoryId: other })).statusCode).toBe(200);
    expect(
      (await call(space, "POST", `/v1/categories/${source}/merge`, { targetId: target })).statusCode,
    ).toBe(200);
    await runWorker(space.householdId);
    const { rows } = await db.owner.query<{ changes: unknown }>(
      `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_type = 'recurring.payment' AND actor_kind = 'system'`,
      [space.householdId],
    );
    expect(rows.map((r) => r.changes)).toEqual([
      [{ field: "formerCategoryId", before: source, after: target, masked: false }],
    ]);
  });

  it.each(["pause", "cancel"])(
    "BUD-07@poc FR 23, FR 13: a payment after «%s» can be changed, and the hold stays",
    async (action) => {
      const space = await newSpace();
      const { id } = await gym(space);
      const held = await call(space, "POST", `/v1/recurring/payments/${id}/${action}`, {});
      expect(held.statusCode, held.body).toBe(200);
      const before = held.json() as { holds: unknown[]; version: number };
      const res = await patch(space, id, { version: before.version, amount: eur("45") });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ expectedAmount: { amount: "45" }, holds: before.holds });
    },
  );

  it("BUD-07@poc FR 23, ACC-06@accounts AC6: the kept amount of a withdrawn currency lets another field change", async () => {
    const space = await newSpace();
    const { id } = await gym(space, { anchorDate: "2022-09-10" });
    await db.owner.query(
      `UPDATE recurring.payments SET expected_currency = 'HRK' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    const { version } = await payment(space, id);
    const hrk = (amount: string) => ({ amount, currency: "HRK" });
    const renamed = await patch(space, id, { version, name: "Зал", amount: hrk("40.00") });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const next = (renamed.json() as { version: number }).version;
    for (const [body, path] of [
      [{ amount: hrk("41.00") }, "amount"],
      [{ anchorDate: "2022-10-10", amount: hrk("40.00") }, "amount"],
    ] as const) {
      const res = await patch(space, id, { version: next, ...body });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toMatchObject([{ path }]);
    }
    const untouched = await patch(space, id, { version: next, name: "Басейн" });
    expect(untouched.statusCode, untouched.body).toBe(200);
  });
});
