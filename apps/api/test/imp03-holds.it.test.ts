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
import { createHoldSettlement } from "../src/modules/transactions/index.ts";
import { createTransferMatchingErasure } from "../src/modules/transfer-matching/index.ts";

/**
 * IMP-03@PoC FR 11, FR 5 and AC7, the hold part only (refunds are in imp03-refunds.it.test.ts), through the real API on a
 * real PostgreSQL: the «холд → списання» pair is in the same «Пропозиції» list as the transfers; confirmed, the hold is
 * hidden and the ledger does not change; «Роз'єднати» shows the hold again. Every name and amount is synthetic; the clock
 * is fixed.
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
  counterparty = "Синтетична кав'ярня",
  extra: { status?: string; description?: string } = {},
) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty,
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; transfer: unknown };
}

interface Proposal {
  outflow: { transactionId: string };
  inflow: { transactionId: string };
  pairKind: string;
  kind: string;
  score: number;
  evidence: { code: string }[];
}
const proposals = async (space: Space, principal: Principal = {}) => {
  const res = await call(space, "GET", "/v1/transfer-proposals", undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { count: number; items: Proposal[] };
};
const holdsOf = async (space: Space) => (await proposals(space)).items.filter((p) => p.pairKind === "hold");

const hold = (space: Space, accountId: string, amount: string, date: string, text?: string) =>
  add(space, accountId, amount, date, undefined, {
    status: "pending",
    ...(text ? { description: text } : {}),
  });
const confirm = (space: Space, holdId: string, chargeId: string, principal: Principal = {}) =>
  call(space, "POST", "/v1/hold-pairs", { holdId, chargeId }, principal);
const unpair = (space: Space, holdId: string, principal: Principal = {}) =>
  call(space, "DELETE", `/v1/hold-pairs/${holdId}`, undefined, principal);
const hiddenOf = async (space: Space, id: string) =>
  ((await call(space, "GET", `/v1/transactions/${id}`)).json() as { hidden: boolean }).hidden;
const shownIds = async (space: Space) =>
  ((await call(space, "GET", "/v1/transactions")).json().items as { id: string }[]).map((t) => t.id);
const pairRows = async (householdId: string) =>
  Number(
    (
      await db.owner.query(
        `SELECT count(*)::int AS n FROM transfer_matching.hold_pairs WHERE household_id = $1`,
        [householdId],
      )
    ).rows[0].n,
  );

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
          holds: {
            audit,
            sides: candidates,
            settlement: createHoldSettlement(db.databases.for("transactions"), {
              accounts: createAccountDirectory(db.databases.for("accounts")),
              ledger,
              audit,
            }),
          },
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

describe("IMP-03@PoC FR 11 and AC7, hold part: the pair in «Пропозиції» and what confirming does", () => {
  it("IMP-03@PoC AC7: hold −45,20 EUR at a café and a −46,00 EUR charge 2 days later, confirmed — the hold is gone from the list; «Роз'єднати» — the hold is back", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    const before = await entries(space.householdId);

    // FR 11: the hold pair is in the same list as the transfers (no separate section).
    const listed = await proposals(space);
    expect(listed.count).toBe(1);
    expect(listed.items[0]).toMatchObject({
      pairKind: "hold",
      kind: "hold",
      outflow: { transactionId: h.id },
      inflow: { transactionId: c.id },
    });
    expect(listed.items[0]!.evidence.map((e) => e.code)).toEqual([
      "same-merchant",
      "hold-amount-close",
      "hold-within-3-days",
    ]);

    const res = await confirm(space, h.id, c.id);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({ holdId: h.id, chargeId: c.id });
    expect(await hiddenOf(space, h.id)).toBe(true);
    expect(await shownIds(space)).toEqual([c.id]);
    expect(await entries(space.householdId)).toBe(before);
    expect(await holdsOf(space)).toEqual([]);
    expect((await proposals(space)).count).toBe(0);

    const back = await unpair(space, h.id);
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toEqual({ holdId: h.id, chargeId: c.id, holdRestored: true });
    expect(await hiddenOf(space, h.id)).toBe(false);
    expect((await shownIds(space)).sort()).toEqual([c.id, h.id].sort());
    expect((await holdsOf(space)).map((p) => p.outflow.transactionId)).toEqual([h.id]);
    expect((await unpair(space, h.id)).statusCode).toBe(404);
  });

  it("IMP-03@PoC EC «холд → списання з іншою сумою до 40 %»: a charge 40 % above the hold is proposed as «холд → списання», 41 % is not", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-50.00", "2026-11-10", "Card hold");
    await add(space, card, "-70.50", "2026-11-11"); // 41 %
    expect(await holdsOf(space)).toEqual([]);
    const ok = await add(space, card, "-70.00", "2026-11-11");
    const found = await holdsOf(space);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ outflow: { transactionId: h.id }, inflow: { transactionId: ok.id } });
    expect(found[0]!.evidence.map((e) => e.code)).toEqual([
      "same-merchant",
      "hold-amount-differs",
      "hold-within-3-days",
      "hold-marker",
    ]);
    expect((await confirm(space, h.id, ok.id)).statusCode).toBe(201);
  });

  it("IMP-03@PoC FR 5 hold part: 10 days after the hold is proposed, 11 days is not; another shop and a charge before the hold are not", async () => {
    const space = await newSpace();
    const card = await account(space);
    await hold(space, card, "-45.20", "2026-11-01");
    await add(space, card, "-45.20", "2026-11-12"); // 11 days
    await add(space, card, "-45.20", "2026-11-05", "Інша кав'ярня");
    await add(space, card, "-45.20", "2026-10-31");
    expect(await holdsOf(space)).toEqual([]);
    const ok = await add(space, card, "-45.20", "2026-11-11"); // 10 days
    expect((await holdsOf(space)).map((p) => p.inflow.transactionId)).toEqual([ok.id]);
  });

  it("IMP-03@PoC FR 11 hold part: a pair that is no hold pair (a posted «hold», 11 days, another shop) is refused with 400 not_a_hold_pair; another space's transaction is 404", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-01");
    const late = await add(space, card, "-45.20", "2026-11-12");
    const posted = await add(space, card, "-45.20", "2026-11-01");
    const bad = await confirm(space, h.id, late.id);
    expect(bad.statusCode).toBe(400);
    expect(JSON.stringify(bad.json())).toContain("not_a_hold_pair");
    expect(JSON.stringify((await confirm(space, posted.id, late.id)).json())).toContain("not_a_hold_pair");
    expect(await hiddenOf(space, h.id)).toBe(false);
    const stranger = await newSpace();
    expect((await confirm(stranger, h.id, late.id)).statusCode).toBe(404);
  });
});

describe("IMP-03@PoC FR 11 hold part: the hidden hold of a confirmed pair", () => {
  it("IMP-03@PoC FR 11 hold part: «Показати» on the hold of a confirmed pair is refused (409) — only «Роз'єднати» shows it, so the hold and its charge are never both counted", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    expect((await confirm(space, h.id, c.id)).statusCode).toBe(201);
    const show = await call(space, "POST", `/v1/transactions/${h.id}/show`, undefined);
    expect(show.statusCode).toBe(409);
    expect(await hiddenOf(space, h.id)).toBe(true);
    expect(await shownIds(space)).toEqual([c.id]);
    expect((await unpair(space, h.id)).json()).toMatchObject({ holdRestored: true });
    expect(await hiddenOf(space, h.id)).toBe(false);
  });
});

describe("IMP-03@PoC FR 11 hold part: the audit of a pair (П-10)", () => {
  it("IMP-03@PoC FR 11 hold part: confirming and unpairing write an audit entry each — who, the pair's ids, no amounts or texts", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    await confirm(space, h.id, c.id);
    await unpair(space, h.id);
    const { rows } = await db.owner.query(
      `SELECT action, actor_id, changes::text AS changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'transfer-matching.hold-pair' AND entity_id = $2 ORDER BY occurred_at`,
      [space.householdId, h.id],
    );
    expect(rows.map((e) => e.action)).toEqual(["create", "delete"]);
    expect(rows[0].actor_id).toBe(space.accountId);
    expect(rows[0].changes).toContain(c.id);
    expect(rows[0].changes).not.toContain("Синтетична кав'ярня");
    // The hold's own hide and show are audited by the transactions module.
    const own = await db.owner.query(
      `SELECT action FROM audit.entries WHERE household_id = $1 AND entity_type = 'transactions.transaction' AND entity_id = $2`,
      [space.householdId, h.id],
    );
    expect(own.rows.length).toBeGreaterThanOrEqual(3);
  });
});

describe("IMP-03@PoC FR 12 hold part: a transaction is in one pair of one kind", () => {
  it("IMP-03@PoC FR 12 hold part: the charge of a hold pair is no refund purchase and no transfer leg; a refund pair's purchase is no charge", async () => {
    const space = await newSpace();
    const card = await account(space);
    const other = await account(space, "Інша картка");
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    const refund = await add(space, card, "46.00", "2026-11-15");
    // The charge is also a purchase with a refund: open proposals are one-to-one — the refund pair wins the list.
    expect((await proposals(space)).items.map((p) => p.pairKind)).toEqual(["refund"]);
    expect((await confirm(space, h.id, c.id)).statusCode).toBe(201);
    const refundRes = await call(space, "POST", "/v1/refund-pairs", {
      purchaseId: c.id,
      refundId: refund.id,
    });
    expect(refundRes.statusCode).toBe(400);
    expect(JSON.stringify(refundRes.json())).toContain("already_paired");
    expect(await proposals(space)).toMatchObject({ count: 0 });
    // A transfer mark with the charge is refused.
    const credit = await add(space, other, "46.00", "2026-11-12");
    const mark = await call(space, "POST", `/v1/transactions/${c.id}/transfer`, { counterpartId: credit.id });
    expect(mark.statusCode).toBe(400);
    expect(JSON.stringify(mark.json())).toContain("in_transfer");
    // And the other way: a refund pair's purchase cannot be the charge of a hold pair.
    const h2 = await hold(space, card, "-30.00", "2026-11-16");
    const p2 = await add(space, card, "-30.00", "2026-11-17");
    const r2 = await add(space, card, "30.00", "2026-11-18");
    expect(
      (await call(space, "POST", "/v1/refund-pairs", { purchaseId: p2.id, refundId: r2.id })).statusCode,
    ).toBe(201);
    const res = await confirm(space, h2.id, p2.id);
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json())).toContain("already_paired");
  });
});

describe("IMP-03@PoC FR 11 hold part: rights, one pair per transaction, concurrency", () => {
  it("IMP-03@PoC FR 11 hold part: a viewer, an advisor and a scoped member cannot confirm or unpair (403)", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    for (const principal of [{ role: "viewer" }, { role: "advisor" }, { scoped: true }]) {
      expect((await confirm(space, h.id, c.id, principal)).statusCode, JSON.stringify(principal)).toBe(403);
      expect((await unpair(space, h.id, principal)).statusCode).toBe(403);
    }
    expect(await hiddenOf(space, h.id)).toBe(false);
    expect(await pairRows(space.householdId)).toBe(0);
  });

  it("IMP-03@PoC FR 11 hold part: two simultaneous confirmations of one charge leave one pair — the other is refused, one hold hidden", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h1 = await hold(space, card, "-45.20", "2026-11-10");
    const h2 = await hold(space, card, "-45.00", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    const [a, b] = await Promise.all([confirm(space, h1.id, c.id), confirm(space, h2.id, c.id)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 400]);
    expect(await pairRows(space.householdId)).toBe(1);
    expect([await hiddenOf(space, h1.id), await hiddenOf(space, h2.id)].sort()).toEqual([false, true]);
  });

  it("IMP-03@PoC FR 12 hold part: a hold pair and a refund pair confirmed at the same moment on one charge leave one pair of the two", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    const r = await add(space, card, "46.00", "2026-11-13");
    const [a, b] = await Promise.all([
      confirm(space, h.id, c.id),
      call(space, "POST", "/v1/refund-pairs", { purchaseId: c.id, refundId: r.id }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 400]);
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM transfer_matching.hold_pairs WHERE household_id = $1)::int
            + (SELECT count(*) FROM transfer_matching.refund_pairs WHERE household_id = $1)::int AS n`,
      [space.householdId],
    );
    expect(rows[0].n).toBe(1);
  });
});

describe("IMP-03@PoC FR 11 hold part: erasure (NFR-12@PoC FR 3)", () => {
  it("IMP-03@PoC FR 11 hold part: erasure removes the space's hold pairs and only them", async () => {
    const one = await newSpace();
    const two = await newSpace();
    for (const s of [one, two]) {
      const card = await account(s);
      const h = await hold(s, card, "-45.20", "2026-11-10");
      const c = await add(s, card, "-46.00", "2026-11-12");
      expect((await confirm(s, h.id, c.id)).statusCode).toBe(201);
    }
    const erased = await createTransferMatchingErasure(db.databases.for("transfer-matching")).eraseHousehold(
      one.householdId,
    );
    expect(erased.holdPairs).toBe(1);
    expect(await pairRows(one.householdId)).toBe(0);
    expect(await pairRows(two.householdId)).toBe(1);
  });
});
