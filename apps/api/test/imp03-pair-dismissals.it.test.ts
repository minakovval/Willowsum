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
import { leakText } from "./leak-text.ts";

/**
 * IMP-03@PoC FR 10, FR 11, FR 12, FR 18, FR 19: «Не пара» for a refund pair and a hold pair (never proposed again, even
 * after «Роз'єднати»; audited; the space's own) and the confirmed refund and hold pairs in «Підтверджені».
 * Synthetic data; the clock is fixed.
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
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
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
const pairRows = async (householdId: string) =>
  Number(
    (
      await db.owner.query(
        `SELECT count(*)::int AS n FROM transfer_matching.hold_pairs WHERE household_id = $1`,
        [householdId],
      )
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
          oneSided: {
            singles: (h, limit) => candidates.singles(h, limit),
            oneSided: (h, limit) => candidates.oneSided(h, limit),
            confirmed: (h, limit) => candidates.confirmed(h, limit),
            cards: async () => new Set<string>(),
            flag: async () => 0,
            today: async () => "2026-11-20",
          },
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

const dismissRefund = (space: Space, purchaseId: string, refundId: string, principal: Principal = {}) =>
  call(space, "POST", "/v1/refund-pairs/dismiss", { purchaseId, refundId }, principal);
const dismissHold = (space: Space, holdId: string, chargeId: string, principal: Principal = {}) =>
  call(space, "POST", "/v1/hold-pairs/dismiss", { holdId, chargeId }, principal);
const confirmRefund = (space: Space, purchaseId: string, refundId: string) =>
  call(space, "POST", "/v1/refund-pairs", { purchaseId, refundId });
const proposals = async (space: Space) =>
  (
    (await call(space, "GET", "/v1/transfer-proposals")).json() as {
      items: { pairKind: string; outflow: { transactionId: string }; inflow: { transactionId: string } }[];
    }
  ).items;
const confirmedList = async (space: Space) =>
  (await call(space, "GET", "/v1/transfer-pairs")).json() as {
    items: {
      id: string;
      pairKind: string;
      kind: string;
      outflow: { transactionId: string };
      inflow: { transactionId: string };
    }[];
    count: number;
  };
const refundRows = async (householdId: string) =>
  Number(
    (
      await db.owner.query(
        `SELECT count(*)::int AS n FROM transfer_matching.refund_pairs WHERE household_id = $1`,
        [householdId],
      )
    ).rows[0].n,
  );
const dismissalRows = async (householdId: string) =>
  Number(
    (
      await db.owner.query(
        `SELECT count(*)::int AS n FROM transfer_matching.pair_dismissals WHERE household_id = $1`,
        [householdId],
      )
    ).rows[0].n,
  );
const dismissalAudits = async (householdId: string, type: string, entityId: string) =>
  Number(
    (
      await db.owner.query(
        `SELECT count(*)::int AS n FROM audit.entries WHERE household_id = $1 AND entity_type = $2 AND entity_id = $3`,
        [householdId, type, entityId],
      )
    ).rows[0].n,
  );

describe("IMP-03@PoC FR 10, FR 12, FR 19: «Не пара» for a refund pair", () => {
  it("IMP-03@PoC FR 10 AC8: «Не пара» of a refund proposal removes it from «Пропозиції», keeps both transactions untouched and writes an audit entry", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    expect((await proposals(space)).map((i) => i.pairKind)).toEqual(["refund"]);
    const res = await dismissRefund(space, p.id, r.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ purchaseId: p.id, refundId: r.id });
    expect(await proposals(space)).toEqual([]);
    expect(await refundRows(space.householdId)).toBe(0);
    expect(await dismissalAudits(space.householdId, "transfer-matching.refund-pair-dismissal", r.id)).toBe(1);
  });

  it("IMP-03@PoC FR 12: a dismissed refund pair stays dismissed after it is confirmed and unpaired; twice changes nothing (one audit entry)", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    expect((await dismissRefund(space, p.id, r.id)).statusCode).toBe(200);
    expect((await dismissRefund(space, p.id, r.id)).statusCode).toBe(200);
    expect(await dismissalRows(space.householdId)).toBe(1);
    expect(await dismissalAudits(space.householdId, "transfer-matching.refund-pair-dismissal", r.id)).toBe(1);
    expect((await confirmRefund(space, p.id, r.id)).statusCode).toBe(201);
    expect((await call(space, "DELETE", `/v1/refund-pairs/${r.id}`)).statusCode).toBe(200);
    expect(await proposals(space)).toEqual([]);
  });

  it("IMP-03@PoC FR 10: dismissing one refund pair leaves the other candidate of the purchase proposed", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r1 = await add(space, card, "80.00", "2026-10-05");
    const r2 = await add(space, card, "80.00", "2026-10-09");
    expect((await dismissRefund(space, p.id, r1.id)).statusCode).toBe(200);
    const left = await proposals(space);
    expect(left.map((i) => [i.outflow.transactionId, i.inflow.transactionId])).toEqual([[p.id, r2.id]]);
  });

  it("IMP-03@PoC FR 10, FR 12: a pair outside the rule is refused (400 not_a_refund_pair), a paired side too (400 already_paired), nothing stored", async () => {
    const space = await newSpace();
    const card = await account(space);
    const other = await account(space, "Інша картка");
    const p = await add(space, card, "-80.00", "2026-10-01");
    const elsewhere = await add(space, other, "80.00", "2026-10-05");
    const bad = await dismissRefund(space, p.id, elsewhere.id);
    expect(bad.statusCode, bad.body).toBe(400);
    expect(JSON.stringify(bad.json())).toContain("not_a_refund_pair");
    const r = await add(space, card, "80.00", "2026-10-06");
    expect((await confirmRefund(space, p.id, r.id)).statusCode).toBe(201);
    const paired = await dismissRefund(space, p.id, r.id);
    expect(paired.statusCode, paired.body).toBe(400);
    expect(JSON.stringify(paired.json())).toContain("already_paired");
    expect(await dismissalRows(space.householdId)).toBe(0);
  });

  it("IMP-03@PoC FR 10: a viewer, an advisor and a scoped member are refused (403); another space's pair is 404 and leaks nothing", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    for (const principal of [{ role: "viewer" }, { role: "advisor" }, { scoped: true }]) {
      const res = await dismissRefund(space, p.id, r.id, principal);
      expect(res.statusCode, JSON.stringify(principal)).toBe(403);
    }
    const stranger = await newSpace();
    const res = await dismissRefund(stranger, p.id, r.id);
    expect(res.statusCode, res.body).toBe(404);
    expect(leakText(res.body)).not.toContain(p.id);
    expect(await dismissalRows(space.householdId)).toBe(0);
    expect(await dismissalRows(stranger.householdId)).toBe(0);
    expect((await proposals(space)).length).toBe(1);
  });
});

describe("IMP-03@PoC FR 11, FR 12, FR 19: «Не пара» for a hold pair", () => {
  it("IMP-03@PoC FR 11 AC7: «Не пара» of a hold proposal removes it, leaves the hold shown and writes an audit entry; it stays dismissed after «Роз'єднати»", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    expect((await proposals(space)).map((i) => i.pairKind)).toEqual(["hold"]);
    const res = await dismissHold(space, h.id, c.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ holdId: h.id, chargeId: c.id });
    expect((await dismissHold(space, h.id, c.id)).statusCode).toBe(200);
    expect(await proposals(space)).toEqual([]);
    expect(await hiddenOf(space, h.id)).toBe(false);
    expect(await pairRows(space.householdId)).toBe(0);
    expect(await dismissalAudits(space.householdId, "transfer-matching.hold-pair-dismissal", h.id)).toBe(1);
    expect((await confirm(space, h.id, c.id)).statusCode).toBe(201);
    expect((await unpair(space, h.id)).statusCode).toBe(200);
    expect(await proposals(space)).toEqual([]);
  });

  it("IMP-03@PoC FR 11, FR 12: a pair outside the rule is 400 not_a_hold_pair, a paired side 400 already_paired; a viewer, an advisor and a scoped member 403; another space 404", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-50.00", "2026-11-10");
    const far = await add(space, card, "-70.50", "2026-11-11");
    const bad = await dismissHold(space, h.id, far.id);
    expect(bad.statusCode, bad.body).toBe(400);
    expect(JSON.stringify(bad.json())).toContain("not_a_hold_pair");
    const c = await add(space, card, "-51.00", "2026-11-12");
    for (const principal of [{ role: "viewer" }, { role: "advisor" }, { scoped: true }])
      expect((await dismissHold(space, h.id, c.id, principal)).statusCode).toBe(403);
    expect((await confirm(space, h.id, c.id)).statusCode).toBe(201);
    const paired = await dismissHold(space, h.id, c.id);
    expect(paired.statusCode, paired.body).toBe(400);
    expect(JSON.stringify(paired.json())).toContain("already_paired");
    const stranger = await newSpace();
    const res = await dismissHold(stranger, h.id, c.id);
    expect(res.statusCode, res.body).toBe(404);
    expect(leakText(res.body)).not.toContain(h.id);
    expect(await dismissalRows(space.householdId)).toBe(0);
  });
});

describe("IMP-03@PoC FR 18: «Підтверджені» lists the confirmed refund and hold pairs", () => {
  it("IMP-03@PoC FR 18: GET /v1/transfer-pairs has the refund and hold pairs with pairKind next to the transfers, counted, and they leave it once unpaired", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    const h = await hold(space, card, "-45.20", "2026-11-10", "Hold");
    const c = await add(space, card, "-46.00", "2026-11-12");
    const out = await add(space, card, "-20.00", "2026-11-01", "Власний");
    const into = await add(space, savings, "20.00", "2026-11-01", "Власний");
    expect((await confirmRefund(space, p.id, r.id)).statusCode).toBe(201);
    expect((await confirm(space, h.id, c.id)).statusCode).toBe(201);
    expect(
      (await call(space, "POST", `/v1/transactions/${out.id}/transfer`, { counterpartId: into.id }))
        .statusCode,
    ).toBe(200);
    const list = await confirmedList(space);
    expect(list.count).toBe(3);
    const byKind = Object.fromEntries(list.items.map((i) => [i.pairKind, i]));
    expect(Object.keys(byKind).sort()).toEqual(["hold", "refund", "transfer"]);
    // `id` is what the delete route takes: the refund, the hold, the transfer.
    expect(byKind.refund).toMatchObject({
      id: r.id,
      outflow: { transactionId: p.id },
      inflow: { transactionId: r.id },
    });
    expect(byKind.hold).toMatchObject({
      id: h.id,
      outflow: { transactionId: h.id },
      inflow: { transactionId: c.id },
    });
    expect(list.items.map((i) => i.pairKind)).toEqual(["hold", "transfer", "refund"]);
    expect((await call(space, "DELETE", `/v1/refund-pairs/${byKind.refund!.id}`)).statusCode).toBe(200);
    expect((await call(space, "DELETE", `/v1/hold-pairs/${byKind.hold!.id}`)).statusCode).toBe(200);
    expect((await confirmedList(space)).items.map((i) => i.pairKind)).toEqual(["transfer"]);
  });

  it("IMP-03@PoC FR 18: another space sees none of them; a scoped member is refused", async () => {
    const space = await newSpace();
    const card = await account(space);
    const p = await add(space, card, "-80.00", "2026-10-01");
    const r = await add(space, card, "80.00", "2026-10-05");
    expect((await confirmRefund(space, p.id, r.id)).statusCode).toBe(201);
    const stranger = await newSpace();
    const res = await call(stranger, "GET", "/v1/transfer-pairs");
    expect(res.statusCode).toBe(200);
    expect(leakText(res.body)).not.toContain(p.id);
    expect((await confirmedList(stranger)).count).toBe(0);
    expect([403, 404]).toContain(
      (await call(space, "GET", "/v1/transfer-pairs", undefined, { scoped: true })).statusCode,
    );
  });
});

describe("IMP-03@PoC FR 10, FR 11: erasure of the dismissals (NFR-12@PoC FR 3)", () => {
  it("IMP-03@PoC FR 12: erasure removes the space's dismissals and only them", async () => {
    const one = await newSpace();
    const two = await newSpace();
    for (const s of [one, two]) {
      const card = await account(s);
      const p = await add(s, card, "-80.00", "2026-10-01");
      const r = await add(s, card, "80.00", "2026-10-05");
      expect((await dismissRefund(s, p.id, r.id)).statusCode).toBe(200);
    }
    const erased = await createTransferMatchingErasure(db.databases.for("transfer-matching")).eraseHousehold(
      one.householdId,
    );
    expect(erased.pairDismissals).toBe(1);
    expect(await dismissalRows(one.householdId)).toBe(0);
    expect(await dismissalRows(two.householdId)).toBe(1);
  });
});
