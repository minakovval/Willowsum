import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createCategorizationServices, createRefundCategories } from "../src/modules/categorization/index.ts";
import {
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createRefundPairLookup } from "../src/modules/transfer-matching/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";

/**
 * IMP-03@PoC FR 10 and AC8, the refund part only (holds are a later part), through the real API on a real PostgreSQL: the
 * refund pair is in the same «Пропозиції» list as the transfers; confirmed, the refund is no income, takes the purchase's
 * category if it had an income category or none, and the ledger does not change; «Роз'єднати» restores the category. Every
 * name and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}
interface Principal {
  role?: string;
  scoped?: boolean;
}
interface Category {
  id: string;
  name: string;
  kind: string;
}

const newSpace = async (): Promise<Space> => {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
};

const call = (
  space: Space,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  principal: Principal = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

async function account(space: Space, name = "Картка"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name,
    balance: { amount: "5000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function add(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  counterparty = "Синтетичний маркет",
) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; transfer: unknown };
}

async function categoryOfKind(space: Space, kind: string, skip = 0): Promise<Category> {
  const res = await call(space, "GET", "/v1/categories");
  const all = (res.json().groups as { categories: Category[] }[]).flatMap((g) => g.categories);
  return all.filter((c) => c.kind === kind)[skip]!;
}

async function setCategory(space: Space, id: string, categoryId: string) {
  const res = await call(space, "PUT", `/v1/transactions/${id}/category`, { categoryId });
  expect(res.statusCode, res.body).toBe(200);
}

const categoryOf = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}/category`)).json() as {
    categoryId: string | null;
    source: string;
  };

interface Proposal {
  outflow: { transactionId: string };
  inflow: { transactionId: string };
  pairKind: string;
  kind: string;
  score: number;
  shortfall: { amount: string } | null;
  evidence: { code: string }[];
}
const proposals = async (space: Space, principal: Principal = {}) => {
  const res = await call(space, "GET", "/v1/transfer-proposals", undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { count: number; items: Proposal[] };
};
const refundsOf = async (space: Space) =>
  (await proposals(space)).items.filter((p) => p.pairKind === "refund");

const confirm = (space: Space, purchaseId: string, refundId: string, principal: Principal = {}) =>
  call(space, "POST", "/v1/refund-pairs", { purchaseId, refundId }, principal);

const entries = async (householdId: string) =>
  Number(
    (
      await db.owner.query(`SELECT count(*)::int AS n FROM ledger.entries WHERE household_id = $1`, [
        householdId,
      ])
    ).rows[0].n,
  );

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const flags = { ...fakeFlags(), isEnabled: async () => true };
  const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags,
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          inRefundPair: lookup.inPair,
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: directory,
          flags: { isEnabled: flags.isEnabled },
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        transferMatching: createTransferMatchingServices({
          candidates,
          rates: (requests) => fx.rates(requests),
          paired: lookup.pairedIds,
          refunds: {
            audit,
            sides: candidates,
            categories: createRefundCategories(db.databases.for("categorization"), directory),
          },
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

describe("IMP-03@PoC FR 10 and AC8, refund part: the pair in «Пропозиції» and what confirming does", () => {
  it("IMP-03@PoC AC8 refund part: −80,00 EUR purchase and +80,00 EUR refund from the same shop after 20 days, confirmed — not income, takes the purchase's category", async () => {
    const space = await newSpace();
    const card = await account(space);
    const groceries = await categoryOfKind(space, "expense");
    const salary = await categoryOfKind(space, "income");
    const purchase = await add(space, card, "-80.00", "2026-10-01");
    const refund = await add(space, card, "80.00", "2026-10-21");
    await setCategory(space, purchase.id, groceries.id);
    await setCategory(space, refund.id, salary.id); // «надходження» by default reading: an income category
    const before = await entries(space.householdId);

    // FR 10: the refund pair is in the same list as the transfers (no separate section).
    const listed = await proposals(space);
    expect(listed.count).toBe(1);
    expect(listed.items[0]).toMatchObject({
      pairKind: "refund",
      kind: "refund",
      outflow: { transactionId: purchase.id },
      inflow: { transactionId: refund.id },
      score: 100,
      shortfall: { amount: "0" },
    });

    const res = await confirm(space, purchase.id, refund.id);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ purchaseId: purchase.id, refundId: refund.id, categoryTaken: true });
    expect(await categoryOf(space, refund.id)).toMatchObject({ categoryId: groceries.id, source: "manual" });
    // Not income: an expense category (the budget counts by the category's kind) and no transfer; the purchase is kept.
    expect(groceries.kind).toBe("expense");
    expect(
      ((await call(space, "GET", `/v1/transactions/${refund.id}`)).json() as { transfer: unknown }).transfer,
    ).toBeNull();
    expect((await categoryOf(space, purchase.id)).categoryId).toBe(groceries.id);
    // The ledger does not change; the pair is no proposal any more.
    expect(await entries(space.householdId)).toBe(before);
    expect(await refundsOf(space)).toEqual([]);
  });

  it("IMP-03@PoC FR 10 refund part: a refund without any category takes the purchase's; one with its own expense category keeps it", async () => {
    const space = await newSpace();
    const card = await account(space);
    const groceries = await categoryOfKind(space, "expense");
    const other = await categoryOfKind(space, "expense", 1);
    const p1 = await add(space, card, "-80.00", "2026-10-01");
    const r1 = await add(space, card, "80.00", "2026-10-02");
    const p2 = await add(space, card, "-30.00", "2026-10-03", "Інший магазин");
    const r2 = await add(space, card, "30.00", "2026-10-04", "Інший магазин");
    await setCategory(space, p1.id, groceries.id);
    await setCategory(space, p2.id, groceries.id);
    await setCategory(space, r2.id, other.id);
    expect((await confirm(space, p1.id, r1.id)).json().categoryTaken).toBe(true);
    expect((await categoryOf(space, r1.id)).categoryId).toBe(groceries.id);
    expect((await confirm(space, p2.id, r2.id)).json().categoryTaken).toBe(false);
    expect((await categoryOf(space, r2.id)).categoryId).toBe(other.id);
  });

  it("IMP-03@PoC FR 10 refund part: «Роз'єднати» restores the refund's previous category; a category changed since is kept", async () => {
    const space = await newSpace();
    const card = await account(space);
    const groceries = await categoryOfKind(space, "expense");
    const salary = await categoryOfKind(space, "income");
    const p1 = await add(space, card, "-80.00", "2026-10-01");
    const r1 = await add(space, card, "80.00", "2026-10-02");
    const p2 = await add(space, card, "-20.00", "2026-10-03", "Інший магазин");
    const r2 = await add(space, card, "20.00", "2026-10-04", "Інший магазин");
    await setCategory(space, p1.id, groceries.id);
    await setCategory(space, p2.id, groceries.id);
    await setCategory(space, r1.id, salary.id);
    await confirm(space, p1.id, r1.id);
    await confirm(space, p2.id, r2.id);
    // The second refund's category is changed by hand after the pair.
    await setCategory(space, r2.id, salary.id);

    const back = await call(space, "DELETE", `/v1/refund-pairs/${r1.id}`);
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toMatchObject({ purchaseId: p1.id, categoryRestored: true });
    expect(await categoryOf(space, r1.id)).toMatchObject({ categoryId: salary.id });
    // The pair is a proposal again.
    expect((await refundsOf(space)).map((p) => p.inflow.transactionId)).toContain(r1.id);

    const kept = await call(space, "DELETE", `/v1/refund-pairs/${r2.id}`);
    expect(kept.json()).toMatchObject({ categoryRestored: false });
    expect((await categoryOf(space, r2.id)).categoryId).toBe(salary.id);
    expect((await call(space, "DELETE", `/v1/refund-pairs/${r2.id}`)).statusCode).toBe(404);
  });
  it("IMP-03@PoC FR 10 refund part: a refund with an income category and a purchase without one is no income once confirmed (no category); unpair restores it", async () => {
    const space = await newSpace();
    const card = await account(space);
    const salary = await categoryOfKind(space, "income");
    const purchase = await add(space, card, "-80.00", "2026-10-01");
    const refund = await add(space, card, "80.00", "2026-10-21");
    await setCategory(space, refund.id, salary.id);
    const res = await confirm(space, purchase.id, refund.id);
    expect(res.statusCode, res.body).toBe(201);
    expect(await categoryOf(space, refund.id)).toMatchObject({ categoryId: null, source: "none" });
    const back = await call(space, "DELETE", `/v1/refund-pairs/${refund.id}`);
    expect(back.json()).toMatchObject({ categoryRestored: true });
    expect((await categoryOf(space, refund.id)).categoryId).toBe(salary.id);
  });
});

describe("IMP-03@PoC FR 10 refund part: the audit of a pair (П-10)", () => {
  it("IMP-03@PoC FR 10 refund part: confirming and unpairing write an audit entry each — who, the pair's ids, no amounts or texts", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-02");
    await confirm(space, p.id, r.id);
    await call(space, "DELETE", `/v1/refund-pairs/${r.id}`);
    const { rows } = await db.owner.query(
      `SELECT action, actor_id, changes::text AS changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'transfer-matching.refund-pair' AND entity_id = $2 ORDER BY occurred_at`,
      [space.householdId, r.id],
    );
    expect(rows.map((e) => e.action)).toEqual(["create", "delete"]);
    expect(rows[0].actor_id).toBe(space.accountId);
    expect(rows[0].changes).toContain(p.id);
    expect(rows[0].changes).not.toContain("Синтетичний маркет");
  });
});

describe("IMP-03@PoC FR 5 refund part: which pairs are proposed", () => {
  it("IMP-03@PoC FR 5 refund part: 120 days after the purchase is proposed, 121 days is not; a partial refund is proposed with its shortfall; another shop is not", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-01-01");
    const late = await add(space, card, "80.00", "2026-05-02"); // 121 days
    expect(await refundsOf(space)).toEqual([]);
    const ok = await add(space, card, "30.00", "2026-05-01", "СИНТЕТИЧНИЙ  маркет"); // 120 days, partial
    await add(space, card, "10.00", "2026-01-05", "Інший магазин");
    const found = await refundsOf(space);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      outflow: { transactionId: p.id },
      inflow: { transactionId: ok.id },
      shortfall: { amount: "50" },
    });
    expect(found[0]?.evidence.map((e) => e.code)).toContain("partial-refund");
    expect(late.id).not.toBe(ok.id);
  });

  it("IMP-03@PoC FR 10 refund part: a pair that is no refund (another shop, a bigger credit) is refused with 400 not_a_refund_pair; another space's transaction is 404", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const other = await add(space, card, "80.00", "2026-10-02", "Інший магазин");
    const bigger = await add(space, card, "90.00", "2026-10-02");
    for (const r of [other, bigger]) {
      const res = await confirm(space, p.id, r.id);
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.json())).toContain("not_a_refund_pair");
    }
    const stranger = await newSpace();
    expect((await confirm(stranger, p.id, other.id)).statusCode).toBe(404);
  });
});

describe("IMP-03@PoC FR 10 refund part: rights, one pair per transaction, concurrency", () => {
  it("IMP-03@PoC FR 10 refund part: a viewer, an advisor and a scoped member cannot confirm or unpair (403)", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-02");
    for (const principal of [{ role: "viewer" }, { role: "advisor" }, { scoped: true }]) {
      expect((await confirm(space, p.id, r.id, principal)).statusCode, JSON.stringify(principal)).toBe(403);
      expect((await call(space, "DELETE", `/v1/refund-pairs/${r.id}`, undefined, principal)).statusCode).toBe(
        403,
      );
    }
    // The list is closed to a scoped member as the transfers' proposals are.
    expect((await call(space, "GET", "/v1/transfer-proposals", undefined, { scoped: true })).statusCode).toBe(
      403,
    );
  });

  it("IMP-03@PoC FR 10 refund part: two simultaneous confirmations of one refund leave one pair — the other is refused, the category written once", async () => {
    const space = await newSpace();
    const card = await account(space);
    const groceries = await categoryOfKind(space, "expense");
    const p1 = await add(space, card, "-80.00", "2026-10-01");
    const p2 = await add(space, card, "-80.00", "2026-10-02");
    const r = await add(space, card, "80.00", "2026-10-03");
    await setCategory(space, p1.id, groceries.id);
    const [a, b] = await Promise.all([confirm(space, p1.id, r.id), confirm(space, p2.id, r.id)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 400]);
    const { rows } = await db.owner.query(
      `SELECT count(*)::int AS n FROM transfer_matching.refund_pairs WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows[0].n).toBe(1);
    const again = await confirm(space, p1.id, r.id);
    expect(JSON.stringify(again.json())).toContain("already_paired");
  });
});
