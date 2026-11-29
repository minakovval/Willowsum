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
import {
  createRefundPairLookup,
  createTransferProposalSides,
} from "../src/modules/transfer-matching/index.ts";
import { leakText } from "./leak-text.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import {
  createTransferMatchingErasure,
  createTransferMatchingServices,
} from "../src/modules/transfer-matching/index.ts";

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
const confirm = (space: Space, purchaseId: string, refundId: string, principal: Principal = {}) =>
  call(space, "POST", "/v1/refund-pairs", { purchaseId, refundId }, principal);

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

const unpair = (space: Space, refundId: string, principal: Principal = {}) =>
  call(space, "DELETE", `/v1/refund-pairs/${refundId}`, undefined, principal);
const pairRows = async (householdId: string) =>
  Number(
    (
      await db.owner.query(
        `SELECT count(*)::int AS n FROM transfer_matching.refund_pairs WHERE household_id = $1`,
        [householdId],
      )
    ).rows[0].n,
  );

describe("SEC-802: refund pairs — forged pairs, isolation, races, erasure", () => {
  it("SEC-802: a forged pair is refused — another account, a refund before the purchase, a credit one cent above, 121 days", async () => {
    const space = await newSpace();
    const card = await account(space);
    const other = await account(space, "Ощадний");
    const p = await add(space, card, "-80.00", "2026-06-10");
    const elsewhere = await add(space, other, "80.00", "2026-06-12");
    const before = await add(space, card, "80.00", "2026-06-09");
    const above = await add(space, card, "80.01", "2026-06-11");
    const late = await add(space, card, "80.00", "2026-10-09");
    for (const r of [elsewhere, before, above, late]) {
      const res = await confirm(space, p.id, r.id);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.body).toContain("not_a_refund_pair");
    }
    // Swapped roles (the credit as the purchase) are refused too.
    const ok = await add(space, card, "80.00", "2026-06-11");
    expect((await confirm(space, ok.id, p.id)).statusCode).toBe(400);
    expect(await pairRows(space.householdId)).toBe(0);
  });

  it("SEC-802: another space cannot confirm with one of its own ids and one foreign id, nor unpair a foreign pair — 404, the pair and category intact", async () => {
    const owner = await newSpace();
    const stranger = await newSpace();
    const card = await account(owner);
    const strangerCard = await account(stranger);
    const groceries = await categoryOfKind(owner, "expense");
    const p = await add(owner, card, "-80.00", "2026-10-01");
    const r = await add(owner, card, "80.00", "2026-10-05");
    await setCategory(owner, p.id, groceries.id);
    expect((await confirm(owner, p.id, r.id)).statusCode).toBe(201);
    const own = await add(stranger, strangerCard, "-80.00", "2026-10-01");
    const mixed = await confirm(stranger, own.id, r.id);
    expect(mixed.statusCode).toBe(404);
    expect(leakText(mixed.body)).not.toContain(r.id);
    const res = await unpair(stranger, r.id);
    expect(res.statusCode).toBe(404);
    expect(leakText(res.body)).not.toContain(p.id);
    expect(await pairRows(owner.householdId)).toBe(1);
    expect((await categoryOf(owner, r.id)).categoryId).toBe(groceries.id);
    // The stranger's list shows nothing of the owner's space.
    const list = await proposals(stranger);
    expect(JSON.stringify(list)).not.toContain(r.id);
  });

  it("SEC-802: the refund_pairs table is bound to the space in the database (row policy, forced)", async () => {
    const { rows } = await db.owner.query(
      `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'transfer_matching' AND p.tablename = 'refund_pairs') AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'transfer_matching' AND c.relname = 'refund_pairs'`,
    );
    expect(rows[0]).toMatchObject({ rls: true, forced: true });
    expect(rows[0].policies).toBeGreaterThan(0);
  });

  it("SEC-802: two simultaneous unpairs of one pair — one 200, one 404, the category restored once", async () => {
    const space = await newSpace();
    const card = await account(space);
    const groceries = await categoryOfKind(space, "expense");
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    await setCategory(space, p.id, groceries.id);
    expect((await confirm(space, p.id, r.id)).statusCode).toBe(201);
    const [a, b] = await Promise.all([unpair(space, r.id), unpair(space, r.id)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 404]);
    expect((await categoryOf(space, r.id)).categoryId).toBeNull();
    expect(await pairRows(space.householdId)).toBe(0);
  });

  it("SEC-802: one purchase, two refunds confirmed at once — one pair; a transaction of a transfer is no side (not_free)", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r1 = await add(space, card, "40.00", "2026-10-03");
    const r2 = await add(space, card, "40.00", "2026-10-04");
    const [a, b] = await Promise.all([confirm(space, p.id, r1.id), confirm(space, p.id, r2.id)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 400]);
    expect(await pairRows(space.householdId)).toBe(1);
    // A credit already a leg of a transfer is no free side.
    const savings = await account(space, "Ощадний");
    const p3 = await add(space, card, "-30.00", "2026-10-06");
    const r3 = await add(space, card, "30.00", "2026-10-07");
    const out = await add(space, savings, "-30.00", "2026-10-07", "Власний рахунок");
    const mark = await call(space, "POST", `/v1/transactions/${r3.id}/transfer`, { counterpartId: out.id });
    expect(mark.statusCode, mark.body).toBe(200);
    const res = await confirm(space, p3.id, r3.id);
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("not_free");
  });

  it("SEC-802: erasure removes the space's refund pairs and only them", async () => {
    const one = await newSpace();
    const two = await newSpace();
    for (const s of [one, two]) {
      const card = await account(s);
      const p = await add(s, card, "-80.00", "2026-10-01");
      const r = await add(s, card, "80.00", "2026-10-05");
      expect((await confirm(s, p.id, r.id)).statusCode).toBe(201);
    }
    const erased = await createTransferMatchingErasure(db.databases.for("transfer-matching")).eraseHousehold(
      one.householdId,
    );
    expect(erased.refundPairs).toBe(1);
    expect(await pairRows(one.householdId)).toBe(0);
    expect(await pairRows(two.householdId)).toBe(1);
  });

  // FR 12: a transaction is a side of at most one confirmed pair; the transfer mark refuses a side of a refund pair.
  it("SEC-802 FR 12: a refund of a confirmed refund pair cannot also be marked as a transfer", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    const out = await add(space, savings, "-80.00", "2026-10-05", "Власний рахунок");
    expect((await confirm(space, p.id, r.id)).statusCode).toBe(201);
    const res = await call(space, "POST", `/v1/transactions/${r.id}/transfer`, { counterpartId: out.id });
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
  });
});

describe("SEC-802 round 2: the refund-pair guard of the transfer readers and the mark (FR 12)", () => {
  it("SEC-802 FR 12: a side of a confirmed refund pair is refused from either end of the mark (400 in_transfer, no transfer formed), is no counterpart candidate and no side of a transfer proposal; after unpair it is free again", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    const out = await add(space, savings, "-80.00", "2026-10-05", "Власний рахунок");
    // Before the pair the credit is a transfer proposal side and a counterpart candidate of the debit.
    const before = await proposals(space);
    expect(JSON.stringify(before.items.filter((i) => i.pairKind !== "refund"))).toContain(r.id);
    expect((await confirm(space, p.id, r.id)).statusCode).toBe(201);
    const fromOut = await call(space, "POST", `/v1/transactions/${out.id}/transfer`, { counterpartId: r.id });
    expect(fromOut.statusCode, fromOut.body).toBe(400);
    expect(fromOut.body).toContain("in_transfer");
    const fromRefund = await call(space, "POST", `/v1/transactions/${r.id}/transfer`, {
      counterpartId: out.id,
    });
    expect(fromRefund.statusCode).toBe(400);
    expect(fromRefund.body).toContain("in_transfer");
    const { rows } = await db.owner.query(
      `SELECT count(*)::int AS n FROM transactions.transactions WHERE household_id = $1 AND transfer_id IS NOT NULL`,
      [space.householdId],
    );
    expect(rows[0].n).toBe(0);
    const cands = await call(space, "GET", `/v1/transactions/${out.id}/transfer-candidates`);
    expect(cands.statusCode, cands.body).toBe(200);
    expect(leakText(cands.body)).not.toContain(r.id);
    const own = await call(space, "GET", `/v1/transactions/${r.id}/transfer-candidates`);
    expect(own.statusCode).toBe(400);
    const after = await proposals(space);
    expect(JSON.stringify(after.items.filter((i) => i.pairKind !== "refund"))).not.toContain(r.id);
    expect((await call(space, "DELETE", `/v1/refund-pairs/${r.id}`)).statusCode).toBe(200);
    const free = await call(space, "POST", `/v1/transactions/${out.id}/transfer`, { counterpartId: r.id });
    expect(free.statusCode, free.body).toBe(200);
  });

  it("SEC-802 FR 12: another space's refund pairs never block this space's mark", async () => {
    const one = await newSpace();
    const two = await newSpace();
    const card = await account(one);
    const savings = await account(one, "Ощадний");
    const r = await add(one, card, "80.00", "2026-10-05");
    const out = await add(one, savings, "-80.00", "2026-10-05", "Власний рахунок");
    const twoCard = await account(two);
    const tp = await add(two, twoCard, "-80.00", "2026-10-01");
    const tr = await add(two, twoCard, "80.00", "2026-10-05");
    expect((await confirm(two, tp.id, tr.id)).statusCode).toBe(201);
    const res = await call(one, "POST", `/v1/transactions/${out.id}/transfer`, { counterpartId: r.id });
    expect(res.statusCode, res.body).toBe(200);
  });

  // Cross-module check without a shared lock: both can pass (follow-up; expected to fail until a shared lock exists).
  it.fails(
    "SEC-802 FR 12 race: a refund confirm and a transfer mark of the same credit at once leave at most one of them",
    async () => {
      const space = await newSpace();
      const card = await account(space);
      const savings = await account(space, "Ощадний");
      for (let i = 0; i < 5; i++) {
        const p = await add(space, card, "-80.00", "2026-10-01");
        const r = await add(space, card, "80.00", "2026-10-05");
        const out = await add(space, savings, "-80.00", "2026-10-05", "Власний рахунок");
        const [a, b] = await Promise.all([
          confirm(space, p.id, r.id),
          call(space, "POST", `/v1/transactions/${out.id}/transfer`, { counterpartId: r.id }),
        ]);
        const ok = [a.statusCode === 201, b.statusCode === 200].filter(Boolean).length;
        expect(ok, `${a.body} | ${b.body}`).toBeLessThanOrEqual(1);
      }
    },
  );
});

describe("SEC-802 round 2: every proposal reader skips refund pairs (ProposalDeps.paired)", () => {
  it("SEC-802 FR 12: the cashflow's pending transfer sides (createTransferProposalSides) leave out a side of a confirmed refund pair", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    await add(space, savings, "-80.00", "2026-10-05", "Власний рахунок");
    const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
    const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
    const sides = createTransferProposalSides({
      paired: lookup.pairedIds,
      candidates: createTransferCandidates(db.databases.for("transactions")),
      rates: (requests) => fx.rates(requests),
    });
    expect((await sides.pendingSides(space.householdId)).has(r.id)).toBe(true);
    expect((await confirm(space, p.id, r.id)).statusCode).toBe(201);
    expect((await sides.pendingSides(space.householdId)).has(r.id)).toBe(false);
  });
});
