import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountNumbers,
  createAccountsServices,
} from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createRefundCategories } from "../src/modules/categorization/index.ts";
import {
  createOneSidedFlagging,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import {
  createRefundPairLookup,
  createTransferMatchingServices,
  type OneSidedDeps,
} from "../src/modules/transfer-matching/index.ts";

/**
 * IMP-03@PoC v2 FR 8, FR 23, AC19, AC23, AC24 — the server of «Шукати пари знову» and «Поєднати вручну» (wave 6 row 9),
 * through the real API on a real PostgreSQL: the repeated search over every free transaction; the halves of «Поєднати
 * вручну» list only free transactions (no side of a transfer, refund or hold pair, nothing marked «Це переказ»); «Поєднати в
 * пару» (`POST /v1/transactions/{id}/transfer`) makes a pair up to 30 days apart and refuses one farther apart or with a
 * side that is not free — checked again under the rows' locks, so two simultaneous requests never both win. The rights:
 * every role, a scoped member, another space. Every name and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-20";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();
const zone = process.env.TZ;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Principal {
  role?: string;
  scoped?: boolean;
}

interface Transaction {
  id: string;
  transfer: { id: string; counterpartId: string } | null;
  oneSidedTransfer: { state: string } | null;
}

interface Half {
  items: {
    transactionId: string;
    accountId: string;
    amount: { amount: string; currency: string };
    date: string;
    counterparty: string | null;
    description: string | null;
  }[];
  more: boolean;
}

async function newSpace(timeZone?: string): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId,
    displayName: "Олена Синтетична",
    ...(timeZone ? { timeZone } : {}),
  });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PUT" | "DELETE",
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

async function createAccount(space: Space, currency = "EUR"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Рахунок ${currency} ${randomUUID().slice(0, 6)}`,
    balance: { amount: "9000.00", currency },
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
  texts: { counterparty?: string; description?: string; currency?: string } = {},
) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: texts.currency ?? "EUR" },
    date,
    counterparty: texts.counterparty ?? "Синтетичний переказ",
    ...(texts.description ? { description: texts.description } : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Transaction;
}

const get = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json() as Transaction;

/** «Поєднати в пару» of the page «Поєднати вручну»: the transactions module's «Позначити як переказ». */
const pair = (space: Space, id: string, counterpartId: string, principal: Principal = {}) =>
  call(space, "POST", `/v1/transactions/${id}/transfer`, { counterpartId }, principal);

const markOneSided = (space: Space, id: string) =>
  call(space, "PUT", `/v1/transactions/${id}/one-sided-transfer`, { isTransfer: true });

const halfRes = (space: Space, query: string, principal: Principal = {}) =>
  call(space, "GET", `/v1/transfer-pairs/manual-sides?${query}`, undefined, principal);

async function half(space: Space, query: string): Promise<Half> {
  const res = await halfRes(space, query);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Half;
}

const idsOf = (h: Half) => h.items.map((i) => i.transactionId);

const proposals = async (space: Space) => {
  const res = await call(space, "GET", "/v1/transfer-proposals");
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    count: number;
    items: { outflow: { transactionId: string }; inflow: { transactionId: string } }[];
  };
};

const pairsOf = async (space: Space) =>
  (await proposals(space)).items.map((p) => [p.outflow.transactionId, p.inflow.transactionId]);

const search = (space: Space, principal: Principal = {}) =>
  call(space, "POST", "/v1/transfer-proposals/search", undefined, principal);

/** A space with «Поточний» and «Ощадний» (EUR). */
async function twoAccounts(timeZone?: string) {
  const space = await newSpace(timeZone);
  const current = await createAccount(space);
  const savings = await createAccount(space);
  return { space, current, savings };
}

const transfersIn = async (householdId: string) =>
  Number(
    (
      await db.owner.query(`SELECT count(*)::int AS n FROM transactions.transfers WHERE household_id = $1`, [
        householdId,
      ])
    ).rows[0].n,
  );

const entriesIn = async (householdId: string) =>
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
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const base = fakeFlags();
  const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const rates = (requests: readonly { from: string; to: string; date: string }[]) => fx.rates(requests);
  const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const oneSided: OneSidedDeps = {
    singles: (h, limit, after) => candidates.singles(h, limit, after),
    oneSided: (h, limit) => candidates.oneSided(h, limit),
    confirmed: (h, limit) => candidates.confirmed(h, limit),
    cards: async () => new Set<string>(),
    ownNumbers: (h) =>
      createAccountNumbers(
        db.databases.for("accounts"),
        createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
      ).numbers(h),
    flag: (h, actor, items) =>
      createOneSidedFlagging(db.databases.for("transactions"), { accounts, ledger, audit }).flag(
        h,
        actor,
        items,
      ),
    today: async () => TODAY,
  };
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
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          inRefundPair: lookup.inPair,
          accounts,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: directory,
          flags: { isEnabled },
          rates,
          duplicates: createDuplicateCheck(),
        }),
        transferMatching: createTransferMatchingServices({
          candidates,
          rates,
          paired: lookup.pairedIds,
          oneSided,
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
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

beforeEach(() => off.clear());

afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("IMP-03@PoC v2 FR 8, FR 23: «Шукати пари знову» and the pair made by hand", () => {
  it("IMP-03@PoC v2 FR 8: nothing is applied without the user — the search proposes and marks neither side; «Поєднати в пару» makes the pair", async () => {
    const { space, current, savings } = await twoAccounts();
    const out = await add(space, current, "-300.00", "2026-10-10");
    const into = await add(space, savings, "300.00", "2026-10-10");
    const searched = await search(space);
    expect(searched.statusCode, searched.body).toBe(200);
    expect(searched.json()).toMatchObject({ count: 1, more: false });
    expect((await get(space, out.id)).transfer).toBeNull();
    expect((await get(space, into.id)).transfer).toBeNull();
    expect(await transfersIn(space.householdId)).toBe(0);
    const made = await pair(space, out.id, into.id);
    expect(made.statusCode, made.body).toBe(200);
    expect((await get(space, into.id)).transfer?.counterpartId).toBe(out.id);
    expect(await pairsOf(space)).toEqual([]);
  });

  it("IMP-03@PoC v2 FR 23: «Шукати пари знову» searches every free transaction again — an old pair is proposed, a confirmed pair's side and a «Це переказ» are not, a one-sided transfer is flagged", async () => {
    const { space, current, savings } = await twoAccounts();
    // Long before today: the repeated search has no window of its own.
    const oldOut = await add(space, current, "-410.00", "2026-02-03");
    const oldIn = await add(space, savings, "410.00", "2026-02-04");
    const paidOut = await add(space, current, "-620.00", "2026-10-01");
    const paidIn = await add(space, savings, "620.00", "2026-10-01");
    expect((await pair(space, paidOut.id, paidIn.id)).statusCode).toBe(200);
    await add(space, savings, "620.00", "2026-10-02"); // could pair with `paidOut`, which is not free
    const markedOut = await add(space, current, "-77.00", "2026-10-05");
    expect((await markOneSided(space, markedOut.id)).statusCode).toBe(200);
    await add(space, savings, "77.00", "2026-10-05"); // could pair with `markedOut`, marked «Це переказ»
    const oneSided = await add(space, current, "-55.00", "2026-11-01", {
      description: "Переказ на власний рахунок",
    });
    const res = await search(space);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ count: 1, more: false, flagged: 1 });
    expect(await pairsOf(space)).toEqual([[oldOut.id, oldIn.id]]);
    expect((await get(space, oneSided.id)).oneSidedTransfer?.state).toBe("flagged");
    // Nothing confirmed by the search.
    expect((await get(space, oldOut.id)).transfer).toBeNull();
    expect(await transfersIn(space.householdId)).toBe(1);
  });

  it("IMP-03@PoC v2 FR 23: «Шукати пари знову» — a viewer, an advisor and a scoped member get 403 and nothing is flagged", async () => {
    const { space, current } = await twoAccounts();
    const t = await add(space, current, "-55.00", "2026-11-01", {
      description: "Переказ на власний рахунок",
    });
    for (const principal of [{ role: "viewer" }, { role: "advisor" }, { role: "owner", scoped: true }]) {
      expect((await search(space, principal)).statusCode, JSON.stringify(principal)).toBe(403);
    }
    expect((await get(space, t.id)).oneSidedTransfer).toBeNull();
  });
});

describe("IMP-03@PoC v2 AC19, AC23: at most 30 days between the sides of a pair made by hand", () => {
  it("IMP-03@PoC v2 AC19: −1 000,00 EUR on 1 October and +1 000,00 EUR on 26 October (25 days) — no proposal, yet «Поєднати в пару» makes the pair", async () => {
    const { space, current, savings } = await twoAccounts();
    const out = await add(space, current, "-1000.00", "2026-10-01");
    const into = await add(space, savings, "1000.00", "2026-10-26");
    expect((await search(space)).json().count).toBe(0);
    expect(await pairsOf(space)).toEqual([]);
    // Both are in their halves once «Період» of «Куди · надходження» is widened to 26 October.
    expect(idsOf(await half(space, "direction=outflow&from=2026-10-01&to=2026-10-31"))).toEqual([out.id]);
    expect(idsOf(await half(space, "direction=inflow&from=2026-09-24&to=2026-10-31"))).toEqual([into.id]);
    const made = await pair(space, into.id, out.id);
    expect(made.statusCode, made.body).toBe(200);
    expect((await get(space, out.id)).transfer?.counterpartId).toBe(into.id);
    const confirmed = await call(space, "GET", "/v1/transfer-pairs");
    expect(
      confirmed.json().items.map((p: { outflow: { transactionId: string } }) => p.outflow.transactionId),
    ).toEqual([out.id]);
    // A pair is no free transaction any more: neither half lists its sides.
    expect(idsOf(await half(space, "direction=outflow"))).toEqual([]);
    expect(idsOf(await half(space, "direction=inflow"))).toEqual([]);
  });

  it("IMP-03@PoC v2 AC23: 1 September and 15 October (44 days) — 400 `too_far_apart`, nothing changes", async () => {
    const { space, current, savings } = await twoAccounts();
    const out = await add(space, current, "-700.00", "2026-09-01");
    const into = await add(space, savings, "700.00", "2026-10-15");
    const entries = await entriesIn(space.householdId);
    for (const [a, b] of [
      [out.id, into.id],
      [into.id, out.id],
    ] as const) {
      const res = await pair(space, a, b);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toEqual([{ in: "body", path: "counterpartId", issue: "too_far_apart" }]);
    }
    expect((await get(space, out.id)).transfer).toBeNull();
    expect((await get(space, into.id)).transfer).toBeNull();
    expect(await transfersIn(space.householdId)).toBe(0);
    expect(await entriesIn(space.householdId)).toBe(entries);
  });

  it("IMP-03@PoC v2 AC23 boundary: in a space of Pacific/Kiritimati with the process in America/Los_Angeles, across the clock change — 30 days is a pair, 31 days is 400", async () => {
    process.env.TZ = "America/Los_Angeles";
    const { space, current, savings } = await twoAccounts("Pacific/Kiritimati");
    const out30 = await add(space, current, "-130.00", "2026-03-01");
    const in30 = await add(space, savings, "130.00", "2026-03-31");
    const out31 = await add(space, current, "-131.00", "2026-03-01");
    const in31 = await add(space, savings, "131.00", "2026-04-01");
    const far = await pair(space, out31.id, in31.id);
    expect(far.statusCode, far.body).toBe(400);
    expect(far.json().errors).toEqual([{ in: "body", path: "counterpartId", issue: "too_far_apart" }]);
    const near = await pair(space, out30.id, in30.id);
    expect(near.statusCode, near.body).toBe(200);
    expect((await get(space, in30.id)).transfer?.counterpartId).toBe(out30.id);
    expect((await get(space, in31.id)).transfer).toBeNull();
  });
});

describe("IMP-03@PoC v2 AC24: only free transactions in the halves of «Поєднати вручну» and in a pair made by hand", () => {
  it("IMP-03@PoC v2 AC24: a confirmed pair's −500,00 / +500,00 EUR and a one-sided «Це переказ» are in neither half over a period that covers them; a free and a flagged one are", async () => {
    const { space, current, savings } = await twoAccounts();
    const out = await add(space, current, "-500.00", "2026-10-10");
    const into = await add(space, savings, "500.00", "2026-10-10");
    expect((await pair(space, out.id, into.id)).statusCode).toBe(200);
    const markedOut = await add(space, current, "-250.00", "2026-10-12");
    const markedIn = await add(space, savings, "35.00", "2026-10-12");
    expect((await markOneSided(space, markedOut.id)).statusCode).toBe(200);
    expect((await markOneSided(space, markedIn.id)).statusCode).toBe(200);
    const freeOut = await add(space, current, "-40.00", "2026-10-14");
    const freeIn = await add(space, savings, "45.00", "2026-10-15");
    const flagged = await add(space, current, "-55.00", "2026-10-16", {
      description: "Переказ на власний рахунок",
    });
    expect((await search(space)).json().flagged).toBe(1);
    expect((await get(space, flagged.id)).oneSidedTransfer?.state).toBe("flagged");
    const period = "from=2026-10-01&to=2026-10-31";
    const outflows = await half(space, `direction=outflow&${period}`);
    expect(idsOf(outflows)).toEqual([flagged.id, freeOut.id]);
    expect(idsOf(await half(space, `direction=inflow&${period}`))).toEqual([freeIn.id]);
    expect(outflows.more).toBe(false);
    expect(outflows.items[1]).toEqual({
      transactionId: freeOut.id,
      accountId: current,
      amount: { amount: "-40", currency: "EUR" },
      date: "2026-10-14",
      counterparty: "Синтетичний переказ",
      description: null,
    });
    // The server refuses the same: a side marked «Це переказ», a side of a pair.
    const marked = await pair(space, markedOut.id, freeIn.id);
    expect(marked.statusCode, marked.body).toBe(400);
    expect(marked.json().errors).toEqual([
      { in: "body", path: "transactionId", issue: "one_sided_transfer" },
    ]);
    // 35,00 is no more than 40,00: the only issue is the mark.
    const marked2 = await pair(space, freeOut.id, markedIn.id);
    expect(marked2.json().errors).toEqual([
      { in: "body", path: "counterpartId", issue: "one_sided_transfer" },
    ]);
    const paired = await pair(space, freeOut.id, into.id);
    expect(paired.statusCode, paired.body).toBe(400);
    expect(paired.json().errors).toEqual([{ in: "body", path: "counterpartId", issue: "in_transfer" }]);
    expect((await get(space, markedOut.id)).oneSidedTransfer?.state).toBe("marked");
    expect((await get(space, freeOut.id)).transfer).toBeNull();
    // FR 14, AC11: a flagged one is free — paired, its flag goes.
    const flaggedIn = await add(space, savings, "55.00", "2026-10-17");
    expect((await pair(space, flagged.id, flaggedIn.id)).statusCode).toBe(200);
    expect((await get(space, flagged.id)).oneSidedTransfer).toBeNull();
  });

  it("IMP-03@PoC v2 AC24: the sides of a confirmed refund pair are in neither half and pair with nothing", async () => {
    const space = await newSpace();
    const card = await createAccount(space);
    const other = await createAccount(space);
    const purchase = await add(space, card, "-80.00", "2026-10-01", { counterparty: "Синтетична крамниця" });
    const refund = await add(space, card, "80.00", "2026-10-21", { counterparty: "Синтетична крамниця" });
    const confirmed = await call(space, "POST", "/v1/refund-pairs", {
      purchaseId: purchase.id,
      refundId: refund.id,
    });
    expect(confirmed.statusCode, confirmed.body).toBe(201);
    const free = await add(space, other, "80.00", "2026-10-02");
    expect(idsOf(await half(space, "direction=outflow"))).toEqual([]);
    expect(idsOf(await half(space, "direction=inflow"))).toEqual([free.id]);
    const res = await pair(space, purchase.id, free.id);
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().errors).toEqual([{ in: "body", path: "transactionId", issue: "in_transfer" }]);
  });

  it("IMP-03@PoC v2 AC24: each half's own filters — period, accounts, the amount (the preset one only in its currency) and the text", async () => {
    const { space, current, savings } = await twoAccounts();
    const uah = await createAccount(space, "UAH");
    await add(space, savings, "1950.00", "2026-08-18");
    await add(space, savings, "2300.00", "2026-08-19");
    const hryvnia = await add(space, uah, "80000.00", "2026-08-20", { currency: "UAH" });
    const near = await add(space, savings, "1950.00", "2026-08-18");
    const outside = await add(space, current, "1990.00", "2026-08-30", { description: "Повернення_100%" });
    const preset = "direction=inflow&from=2026-08-08&to=2026-08-22&amountFrom=1900.00&amountTo=2100.00";
    const withCurrency = await half(space, `${preset}&amountCurrency=EUR`);
    expect(withCurrency.items.map((i) => `${i.amount.amount} ${i.amount.currency}`)).toEqual([
      "80000 UAH",
      "1950 EUR",
      "1950 EUR",
    ]);
    // Without the currency the range holds for every row.
    expect((await half(space, preset)).items.map((i) => i.amount.currency)).toEqual(["EUR", "EUR"]);
    expect(idsOf(await half(space, `direction=inflow&accountId=${uah}`))).toEqual([hryvnia.id]);
    expect(idsOf(await half(space, `direction=inflow&accountId=${uah}&accountId=${current}`))).toEqual([
      outside.id,
      hryvnia.id,
    ]);
    // The text, any case; % and _ are plain characters.
    expect(
      idsOf(await half(space, `direction=inflow&search=${encodeURIComponent("повернення_100%")}`)),
    ).toEqual([outside.id]);
    expect(idsOf(await half(space, `direction=inflow&search=${encodeURIComponent("_1")}`))).toEqual([
      outside.id,
    ]);
    expect(idsOf(await half(space, "direction=inflow&search=%25"))).toEqual([outside.id]);
    expect((await half(space, "direction=inflow")).items).toHaveLength(5);
    expect(near.id).toBeTruthy();
    for (const bad of [
      "direction=sideways",
      "direction=inflow&from=1.10.2026",
      "direction=inflow&amountFrom=-5",
      "direction=inflow&amountCurrency=eur",
    ]) {
      expect((await halfRes(space, bad)).statusCode, bad).toBe(400);
    }
  });
});

describe("IMP-03@PoC v2 AC24: rights — every role, a scoped member and another space", () => {
  it("IMP-03@PoC v2 AC24: owner, admin and editor read the halves; a viewer, an advisor and a scoped member get 403 for the halves and «Поєднати в пару» — no records or amounts", async () => {
    const { space, current, savings } = await twoAccounts();
    const out = await add(space, current, "-512.34", "2026-10-10");
    const into = await add(space, savings, "512.34", "2026-10-20");
    for (const role of ["owner", "admin", "editor"]) {
      const res = await halfRes(space, "direction=outflow", { role });
      expect(res.statusCode, role).toBe(200);
      expect(res.json().items.map((i: { transactionId: string }) => i.transactionId)).toEqual([out.id]);
    }
    for (const principal of [
      { role: "viewer" },
      { role: "advisor" },
      { role: "editor", scoped: true },
      { role: "owner", scoped: true },
    ]) {
      const res = await halfRes(space, "direction=outflow", principal);
      expect(res.statusCode, JSON.stringify(principal)).toBe(403);
      expect(leakText(res.body)).not.toContain(out.id);
      expect(leakText(res.body)).not.toContain("512");
      const made = await pair(space, out.id, into.id, principal);
      expect(made.statusCode, JSON.stringify(principal)).toBe(403);
    }
    expect((await get(space, out.id)).transfer).toBeNull();
  });

  it("IMP-03@PoC v2 AC24: another space's transactions are in no half, and a pair with one is refused as unknown — nothing changes in either space", async () => {
    const a = await twoAccounts();
    const b = await twoAccounts();
    const outA = await add(a.space, a.current, "-321.00", "2026-10-10");
    const inA = await add(a.space, a.savings, "321.00", "2026-10-11");
    const outB = await add(b.space, b.current, "-321.00", "2026-10-10");
    expect(idsOf(await half(b.space, "direction=inflow"))).toEqual([]);
    expect(idsOf(await half(b.space, `direction=inflow&accountId=${a.savings}`))).toEqual([]);
    expect(idsOf(await half(b.space, "direction=outflow"))).toEqual([outB.id]);
    // Space B's outflow with space A's inflow: the other side is unknown (П-5).
    const cross = await pair(b.space, outB.id, inA.id);
    expect(cross.statusCode, cross.body).toBe(400);
    expect(cross.json().errors).toEqual([{ in: "body", path: "counterpartId", issue: "not_found" }]);
    expect(leakText(cross.body)).not.toContain("321");
    // Space A's transaction in the path from space B: not found.
    const foreign = await pair(b.space, outA.id, outB.id);
    expect(foreign.statusCode, foreign.body).toBe(404);
    expect(await transfersIn(a.space.householdId)).toBe(0);
    expect(await transfersIn(b.space.householdId)).toBe(0);
    expect((await get(a.space, inA.id)).transfer).toBeNull();
  });

  it("IMP-03@PoC v2 AC24: with the release flag `transactions.transfers` off the halves are not found", async () => {
    const { space, current } = await twoAccounts();
    await add(space, current, "-12.00", "2026-10-10");
    off.add("transactions.transfers");
    const res = await halfRes(space, "direction=outflow");
    expect(res.statusCode).toBe(404);
    expect(leakText(res.body)).not.toContain("12");
  });
});

describe("IMP-03@PoC v2 AC24: both sides free again under the rows' locks — two simultaneous requests", () => {
  it("IMP-03@PoC v2 AC24: two «Поєднати в пару» with one debit and two credits at once — exactly one pair, the other refused", async () => {
    const { space, current, savings } = await twoAccounts();
    const out = await add(space, current, "-900.00", "2026-10-10");
    const first = await add(space, savings, "900.00", "2026-10-11");
    const second = await add(space, savings, "900.00", "2026-10-12");
    const results = await Promise.all([pair(space, out.id, first.id), pair(space, out.id, second.id)]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 400]);
    const refused = results.find((r) => r.statusCode === 400)!;
    expect(refused.json().errors).toEqual([{ in: "body", path: "transactionId", issue: "in_transfer" }]);
    expect(await transfersIn(space.householdId)).toBe(1);
    const winner = results.find((r) => r.statusCode === 200)!.json() as Transaction;
    const loser = winner.transfer!.counterpartId === first.id ? second : first;
    expect((await get(space, loser.id)).transfer).toBeNull();
  });

  it("IMP-03@PoC v2 AC24: «Це переказ» and «Поєднати в пару» on the same credit at once — never both: a pair without the mark, or the mark without a pair", async () => {
    for (let round = 0; round < 3; round += 1) {
      const { space, current, savings } = await twoAccounts();
      const out = await add(space, current, "-150.00", "2026-10-10");
      const into = await add(space, savings, "150.00", "2026-10-10");
      const [marked, made] = await Promise.all([markOneSided(space, into.id), pair(space, out.id, into.id)]);
      const after = await get(space, into.id);
      if (made.statusCode === 200) {
        expect(after.transfer?.counterpartId).toBe(out.id);
        expect(after.oneSidedTransfer).toBeNull();
        expect(await transfersIn(space.householdId)).toBe(1);
      } else {
        expect(made.statusCode, made.body).toBe(400);
        expect(made.json().errors).toEqual([
          { in: "body", path: "counterpartId", issue: "one_sided_transfer" },
        ]);
        expect(marked.statusCode).toBe(200);
        expect(after.transfer).toBeNull();
        expect(after.oneSidedTransfer?.state).toBe("marked");
        expect(await transfersIn(space.householdId)).toBe(0);
      }
    }
  });
});
