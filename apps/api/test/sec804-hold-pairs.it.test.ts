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

/**
 * SEC-804 (security review of PR 804): a hold pair is stored only together with its effect and its audit entry;
 * forged and reused pairs are refused through the API; another space cannot unpair. Synthetic data; the clock is fixed.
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
const holdPairAudits = async (householdId: string, holdId: string) =>
  Number(
    (
      await db.owner.query(
        `SELECT count(*)::int AS n FROM audit.entries
          WHERE household_id = $1 AND entity_type = 'transfer-matching.hold-pair' AND entity_id = $2`,
        [householdId, holdId],
      )
    ).rows[0].n,
  );

describe("SEC-804 IMP-03@PoC FR 11 hold part: a refused confirmation stores nothing", () => {
  it("SEC-804 IMP-03@PoC FR 11 hold part: when the hold cannot be hidden (its account is closed) the confirmation is refused and no pair row stays without its audit entry", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    const closed = await call(space, "POST", `/v1/accounts/${card}/close`, {
      closedOn: "2026-11-19",
      settlement: { kind: "adjustment" },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    const res = await confirm(space, h.id, c.id);
    expect(res.statusCode, res.body).toBe(400);
    expect(JSON.stringify(res.json())).toContain("not_settled");
    expect(await hiddenOf(space, h.id)).toBe(false);
    expect(await holdPairAudits(space.householdId, h.id)).toBe(0);
    expect(await pairRows(space.householdId)).toBe(0);
  });
});

describe("SEC-804 IMP-03@PoC FR 11, FR 12 hold part: forged and reused pairs through the API", () => {
  it("SEC-804 IMP-03@PoC FR 5 hold part: a confirmation outside the rule (41 %, a charge before the hold, another account) is refused and hides nothing", async () => {
    const space = await newSpace();
    const card = await account(space);
    const other = await account(space, "Інша картка");
    const h = await hold(space, card, "-50.00", "2026-11-10");
    const far = await add(space, card, "-70.50", "2026-11-11");
    const early = await add(space, card, "-50.00", "2026-11-09");
    const elsewhere = await add(space, other, "-50.00", "2026-11-11");
    for (const c of [far, early, elsewhere]) {
      const res = await confirm(space, h.id, c.id);
      expect(res.statusCode, res.body).toBe(400);
      expect(JSON.stringify(res.json())).toContain("not_a_hold_pair");
    }
    expect(await hiddenOf(space, h.id)).toBe(false);
    expect(await pairRows(space.householdId)).toBe(0);
  });

  it("SEC-804 IMP-03@PoC FR 12 hold part: a charge of a confirmed pair is no charge of a second hold; the second hold stays shown", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h1 = await hold(space, card, "-45.20", "2026-11-10");
    const h2 = await hold(space, card, "-45.00", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    expect((await confirm(space, h1.id, c.id)).statusCode).toBe(201);
    const again = await confirm(space, h2.id, c.id);
    expect(again.statusCode, again.body).toBe(400);
    expect(JSON.stringify(again.json())).toContain("already_paired");
    expect(await hiddenOf(space, h2.id)).toBe(false);
    expect(await pairRows(space.householdId)).toBe(1);
  });

  it("SEC-804 IMP-03@PoC FR 11 hold part: another space cannot unpair a pair (404) — the pair stays and the hold stays hidden", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    expect((await confirm(space, h.id, c.id)).statusCode).toBe(201);
    const stranger = await newSpace();
    expect((await unpair(stranger, h.id)).statusCode).toBe(404);
    expect(await hiddenOf(space, h.id)).toBe(true);
    expect(await pairRows(space.householdId)).toBe(1);
  });
});

const ledgerEntries = async (householdId: string) =>
  Number(
    (
      await db.owner.query(`SELECT count(*)::int AS n FROM ledger.entries WHERE household_id = $1`, [
        householdId,
      ])
    ).rows[0].n,
  );

describe("SEC-804 IMP-03@PoC FR 11 hold part: a hidden hold never hides a posted amount", () => {
  it("SEC-804 IMP-03@PoC FR 11 hold part: a hold hidden by its pair cannot be posted while hidden — the balance never loses a posted amount unseen", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    expect((await confirm(space, h.id, c.id)).statusCode).toBe(201);
    const before = await ledgerEntries(space.householdId);
    const res = await call(space, "PATCH", `/v1/transactions/${h.id}`, { status: "posted" });
    expect(res.statusCode, res.body).toBe(400);
    const row = (await call(space, "GET", `/v1/transactions/${h.id}`)).json() as {
      hidden: boolean;
      status: string;
    };
    expect(row).toMatchObject({ hidden: true, status: "pending" });
    expect(await ledgerEntries(space.householdId)).toBe(before);
  });
});

describe("SEC-804 IMP-03@PoC FR 11 hold part: the sides' states are checked on the server", () => {
  it("SEC-804 IMP-03@PoC FR 11 hold part: two posted debits, or a hold and another pending debit, are no hold pair (400 not_a_hold_pair)", async () => {
    const space = await newSpace();
    const card = await account(space);
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const posted = await add(space, card, "-45.20", "2026-11-10");
    const charge = await add(space, card, "-46.00", "2026-11-12");
    const pending = await hold(space, card, "-46.00", "2026-11-12");
    for (const [a, b] of [
      [posted.id, charge.id],
      [h.id, pending.id],
    ] as const) {
      const res = await confirm(space, a, b);
      expect(res.statusCode, res.body).toBe(400);
      expect(JSON.stringify(res.json())).toContain("not_a_hold_pair");
    }
    expect(await hiddenOf(space, posted.id)).toBe(false);
    expect(await hiddenOf(space, h.id)).toBe(false);
    expect(await pairRows(space.householdId)).toBe(0);
  });

  it("SEC-804 IMP-03@PoC FR 12 hold part: a charge that is a transfer leg is not free (400 not_free); the hold stays shown", async () => {
    const space = await newSpace();
    const card = await account(space);
    const other = await account(space, "Інша картка");
    const h = await hold(space, card, "-45.20", "2026-11-10");
    const c = await add(space, card, "-46.00", "2026-11-12");
    const credit = await add(space, other, "46.00", "2026-11-12");
    const mark = await call(space, "POST", `/v1/transactions/${c.id}/transfer`, { counterpartId: credit.id });
    expect(mark.statusCode, mark.body).toBe(200);
    const res = await confirm(space, h.id, c.id);
    expect(res.statusCode, res.body).toBe(400);
    expect(JSON.stringify(res.json())).toContain("not_free");
    expect(await hiddenOf(space, h.id)).toBe(false);
    expect(await pairRows(space.householdId)).toBe(0);
  });
});
