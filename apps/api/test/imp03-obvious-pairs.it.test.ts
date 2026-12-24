import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { urlAs } from "./db.ts";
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
import {
  createCategorizationServices,
  createRefundCategories,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import {
  createHoldSettlement,
  createOneSidedFlagging,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
  createTransferMarking,
} from "../src/modules/transactions/index.ts";
import {
  createCardPaymentTransfers,
  createObviousPairs,
  createRefundPairLookup,
  createTransferMatchingServices,
  type ObviousPairs,
} from "../src/modules/transfer-matching/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { moduleRoleName } from "../src/platform/modules/rules.ts";

/**
 * IMP-03@poc «Очевидна пара» (FR 25–29, AC23–AC40, AC53–AC59) through the real API on a real PostgreSQL: the search
 * joins only the obvious pair, as the system; every guard leaves a proposal; «Роз'єднати» is remembered. Every name and
 * amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");
const OWN = "Переказ між своїми рахунками";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
let audit: ReturnType<typeof createAuditLog>;
let obvious: ObviousPairs;
let cardPayments: ReturnType<typeof createCardPaymentTransfers>;
let flagOn = true;
const cardAccounts = new Set<string>();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

const newSpace = async (): Promise<Space> => {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
};

const call = (space: Space, method: "GET" | "POST" | "PUT" | "DELETE", url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

async function account(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Рахунок ${randomUUID().slice(0, 6)}`,
    balance: { amount: "5000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function setup() {
  const space = await newSpace();
  return { space, current: await account(space), savings: await account(space) };
}

async function add(space: Space, accountId: string, amount: string, date: string, text = "Крамниця Тест") {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: text,
    // Transfer words are read in the description only (FR 25); the merchant of a refund is the counterparty.
    description: text,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function search(space: Space) {
  const res = await call(space, "POST", "/v1/transfer-proposals/search");
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { count: number; joined?: number };
}

interface Confirmed {
  id: string;
  pairKind: string;
  outflow: { transactionId: string };
  inflow: { transactionId: string };
  joinedBySystem: boolean;
}
const confirmed = async (space: Space) =>
  (await call(space, "GET", "/v1/transfer-pairs")).json().items as Confirmed[];

interface Proposal {
  outflow: { transactionId: string };
  inflow: { transactionId: string };
  pairKind: string;
  score: number;
  confidence: string;
}
const proposals = async (space: Space) =>
  (await call(space, "GET", "/v1/transfer-proposals")).json().items as Proposal[];

async function categories(space: Space, kind: string) {
  const res = await call(space, "GET", "/v1/categories");
  return (res.json().groups as { categories: { id: string; kind: string }[] }[])
    .flatMap((g) => g.categories)
    .filter((c) => c.kind === kind);
}
async function setCategory(space: Space, id: string, categoryId: string) {
  const res = await call(space, "PUT", `/v1/transactions/${id}/category`, { categoryId });
  expect(res.statusCode, res.body).toBe(200);
}
/** A category as a rule would have given it (not set by hand). */
const ruleCategory = (space: Space, id: string, categoryId: string) =>
  db.owner.query(
    `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
     VALUES ($1, $2, $3, 'rule')`,
    [space.householdId, id, categoryId],
  );
const categoryOf = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}/category`)).json() as {
    categoryId: string | null;
    source: string;
  };

/** One debit on «current» and one credit of the same amount on «savings», both saying transfer. */
async function ownTransfer(days = 1, debit = OWN, credit = OWN, inflow = "500.00") {
  const s = await setup();
  const out = await add(s.space, s.current, "-500.00", "2026-10-10", debit);
  const into = await add(s.space, s.savings, inflow, `2026-10-${10 + days}`, credit);
  return { ...s, out, into };
}

/** A purchase and its full refund `days` later on one card. */
async function refundPair(days = 30, amount = "80.00") {
  const s = await setup();
  const purchase = await add(s.space, s.current, "-80.00", "2026-10-01");
  const day = new Date(Date.parse("2026-10-01T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
  const refund = await add(s.space, s.current, amount, day);
  return { ...s, purchase, refund };
}

/** The ports of «Очевидна пара» over `databases`, wired as main.ts does. */
function portsOver(databases: RealModulesDatabase["databases"]) {
  const trail = createAuditLog(databases.for("audit"));
  const directory = createCategoryDirectory({
    db: databases.for("categories"),
    audit: trail,
    newId: randomUUID,
  });
  const fx = createFxRates({ db: databases.for("fx-rates"), now: () => NOW });
  const rates = (requests: Parameters<typeof fx.rates>[0]) => fx.rates(requests);
  const lookup = createRefundPairLookup(databases.for("transfer-matching"));
  const candidates = createTransferCandidates(databases.for("transactions"));
  const marking = createTransferMarking(databases.for("transactions"), {
    inRefundPair: lookup.inPair,
    accounts: createAccountDirectory(databases.for("accounts")),
    ledger: createLedger(databases.for("ledger")),
    audit: trail,
    newId: randomUUID,
    rates,
  });
  return {
    db: databases.for("transfer-matching"),
    enabled: async () => flagOn,
    candidates,
    marking,
    rates,
    refunds: {
      audit: trail,
      sides: candidates,
      categories: createRefundCategories(databases.for("categorization"), directory),
    },
    holds: { sides: candidates },
  };
}

const transferAudit = (space: Space, id: string) =>
  audit.entriesFor(space.householdId, { type: "transactions.transaction", id });
const refundAudit = (space: Space, id: string) =>
  audit.entriesFor(space.householdId, { type: "transfer-matching.refund-pair", id });

/** The API over `databases`, wired as main.ts does. */
function serverOver(databases: RealModulesDatabase["databases"]) {
  const audit = createAuditLog(databases.for("audit"));
  const ledger = createLedger(databases.for("ledger"));
  const directory = createCategoryDirectory({ db: databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxRates({ db: databases.for("fx-rates"), now: () => NOW });
  const rates = (requests: Parameters<typeof fx.rates>[0]) => fx.rates(requests);
  const isEnabled = async (_h: string, flag: string) => flag !== "transactions.obvious-pairs" || flagOn;
  const accounts = createAccountDirectory(databases.for("accounts"));
  const lookup = createRefundPairLookup(databases.for("transfer-matching"));
  const ports = portsOver(databases);
  const { candidates, refunds } = ports;
  const oneSided = {
    singles: candidates.singles,
    oneSided: candidates.oneSided,
    confirmed: candidates.confirmed,
    cards: async () => cardAccounts,
    ownNumbers: (h: string) =>
      createAccountNumbers(
        databases.for("accounts"),
        createSpaceKeys(databases.for("household"), audit, localKeyManagement()),
      ).numbers(h),
    flag: (
      h: string,
      actor: string,
      items: Parameters<ReturnType<typeof createOneSidedFlagging>["flag"]>[2],
    ) =>
      createOneSidedFlagging(databases.for("transactions"), { accounts, ledger, audit }).flag(
        h,
        actor,
        items,
      ),
    today: async () => "2026-11-20",
  };
  const serverObvious = createObviousPairs(ports);
  return buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases,
        entitlements: "all-enabled",
        rateLimits: "off",
        flags: { ...fakeFlags(), isEnabled },
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(databases.for("liabilities"), audit),
          keys: createSpaceKeys(databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: databases.for("fx-rates"), now: () => NOW }),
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
          // As main.ts wires it: what says which operation a side is (IMP-03 FR 35).
          sideFacts: {
            texts: (householdId, ids) => candidates.pairingTexts(householdId, ids),
            categories: (householdId, ids) =>
              createTransactionCategories(db.databases.for("categorization")).categoriesOf(householdId, ids),
          },
          oneSided,
          refunds,
          holds: {
            audit,
            sides: candidates,
            settlement: createHoldSettlement(databases.for("transactions"), { accounts, ledger, audit }),
          },
          obvious: serverObvious,
          totals: (amounts) =>
            createFxReporting({ db: databases.for("fx-rates"), now: () => NOW }).total(amounts),
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(databases.for("transactions")),
          categories: directory,
          audit,
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ports = portsOver(db.databases);
  obvious = createObviousPairs(ports);
  cardPayments = createCardPaymentTransfers({
    candidates: ports.candidates,
    paired: createRefundPairLookup(db.databases.for("transfer-matching")).pairedIds,
    texts: ports.candidates.pairingTexts,
    rates: ports.rates,
    cards: async () => cardAccounts,
    enabled: async () => true,
    mark: ports.marking.mark,
    obvious,
  });
  app = serverOver(db.databases);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

beforeEach(() => {
  flagOn = true;
});

describe("IMP-03@poc FR 25, FR 28: the obvious transfer is joined by the system", () => {
  it("IMP-03@poc AC23 FR 29: two «Переказ між своїми рахунками» a day apart are confirmed, marked, audited as the system", async () => {
    const t = await ownTransfer(1);
    expect(await search(t.space)).toMatchObject({ joined: 1, count: 0 });
    expect(await confirmed(t.space)).toMatchObject([
      {
        pairKind: "transfer",
        joinedBySystem: true,
        outflow: { transactionId: t.out },
        inflow: { transactionId: t.into },
      },
    ]);
    const entry = (await transferAudit(t.space, t.out)).find((e) =>
      e.changes.some((c) => c.field === "transfer.side"),
    );
    expect(entry?.actorKind).toBe("system");
    expect(await search(t.space)).toMatchObject({ joined: 0 });
  });

  it.each([
    ["AC24: two days apart", 2, OWN, OWN, "500.00"],
    ["AC25: transfer words on one side only", 1, OWN, "Поповнення ТЕСТ", "500.00"],
    ["AC54: one minor unit apart", 1, OWN, OWN, "499.99"],
  ])("IMP-03@poc %s — stays a proposal", async (_name, days, debit, credit, inflow) => {
    const t = await ownTransfer(days, debit, credit, inflow);
    expect(await search(t.space)).toMatchObject({ joined: 0, count: 1 });
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@poc FR 30 AC26: the same pair −500/+498 is a proposal, never «висока»", async () => {
    const t = await ownTransfer(0, OWN, OWN, "498.00");
    expect(await search(t.space)).toMatchObject({ joined: 0, count: 1 });
    expect((await proposals(t.space))[0]!.confidence).not.toBe("high");
  });

  it("IMP-03@poc AC27 AC55 FR 26: one debit and two credits — nothing joined, also after one is rejected; no «висока»", async () => {
    const t = await ownTransfer(1);
    const second = await account(t.space);
    const other = await add(t.space, second, "500.00", "2026-10-11", OWN);
    expect(await search(t.space)).toMatchObject({ joined: 0 });
    expect((await proposals(t.space)).map((p) => p.confidence)).not.toContain("high");
    const res = await call(t.space, "POST", `/v1/transactions/${t.out}/not-transfer`, {
      counterpartId: other,
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(await search(t.space)).toMatchObject({ joined: 0, count: 1 });
  });

  it("IMP-03@poc AC59 FR 28: a split debit, which «Підтвердити» refuses, is not joined", async () => {
    const t = await ownTransfer(1);
    const [first, second] = await categories(t.space, "expense");
    const split = await call(t.space, "POST", `/v1/transactions/${t.out}/split`, {
      mode: "categories",
      parts: [
        { categoryId: first!.id, amount: "-300.00" },
        { categoryId: second!.id, amount: "-200.00" },
      ],
    });
    expect(split.statusCode, split.body).toBe(200);
    expect(await search(t.space)).toMatchObject({ joined: 0 });
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@poc AC38 FR 26: a rejected pair is never joined", async () => {
    const t = await ownTransfer(1);
    await call(t.space, "POST", `/v1/transactions/${t.out}/not-transfer`, { counterpartId: t.into });
    expect(await search(t.space)).toMatchObject({ joined: 0, count: 0 });
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@poc AC39 FR 28: a proposal opened before is joined by «Шукати пари знову»; with the flag off nothing changes", async () => {
    flagOn = false;
    const t = await ownTransfer(1);
    const off = await search(t.space);
    expect(off.count).toBe(1);
    expect(off).not.toHaveProperty("joined");
    expect(await confirmed(t.space)).toEqual([]);
    flagOn = true;
    expect(await search(t.space)).toMatchObject({ joined: 1, count: 0 });
  });

  it("IMP-03@poc AC40 FR 27: a category set by hand keeps the pair a proposal", async () => {
    const t = await ownTransfer(1);
    await setCategory(t.space, t.out, (await categories(t.space, "expense"))[0]!.id);
    expect(await search(t.space)).toMatchObject({ joined: 0, count: 1 });
  });

  it("IMP-03@poc AC53 FR 27: a side marked «Це не переказ» keeps the pair a proposal", async () => {
    const s = await setup();
    const out = await add(s.space, s.current, "-500.00", "2026-10-10", OWN);
    await search(s.space);
    const res = await call(s.space, "PUT", `/v1/transactions/${out}/one-sided-transfer`, {
      isTransfer: false,
    });
    expect(res.statusCode, res.body).toBe(200);
    await add(s.space, s.savings, "500.00", "2026-10-11", OWN);
    expect(await search(s.space)).toMatchObject({ joined: 0, count: 1 });
  });

  it("IMP-03@poc AC37 FR 29: «Роз'єднати» restores the category a rule gave before the join; never joined again", async () => {
    const t = await ownTransfer(1);
    const gifts = (await categories(t.space, "expense"))[1]!.id;
    await ruleCategory(t.space, t.out, gifts);
    expect(await search(t.space)).toMatchObject({ joined: 1 });
    const res = await call(t.space, "DELETE", `/v1/transactions/${t.out}/transfer`);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect((await categoryOf(t.space, t.out)).categoryId).toBe(gifts);
    expect(await search(t.space)).toMatchObject({ joined: 0, count: 1 });
    expect(await confirmed(t.space)).toEqual([]);
  });

  // A transfer side takes no category while paired (409 TRANSACTION_IN_TRANSFER), so AC57 names a refund pair.
  it("IMP-03@poc AC57 FR 29: «Роз'єднати» keeps the category a person set since the join; the credit gets its own back", async () => {
    const r = await refundPair(3);
    expect(await search(r.space)).toMatchObject({ joined: 1 });
    const gifts = (await categories(r.space, "expense"))[1]!.id;
    await setCategory(r.space, r.purchase, gifts);
    const res = await call(r.space, "DELETE", `/v1/refund-pairs/${r.refund}`);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect((await categoryOf(r.space, r.purchase)).categoryId).toBe(gifts);
    expect((await categoryOf(r.space, r.refund)).categoryId).toBeNull();
    expect(await search(r.space)).toMatchObject({ joined: 0 });
  });

  it("IMP-03@poc FR 26 FR 29: «Роз'єднати» alone (no category) keeps the pair a proposal", async () => {
    const t = await ownTransfer(1);
    await search(t.space);
    await call(t.space, "DELETE", `/v1/transactions/${t.out}/transfer`);
    expect(await search(t.space)).toMatchObject({ joined: 0, count: 1 });
  });
});

describe("IMP-03@poc FR 25, FR 28: the obvious refund", () => {
  it("IMP-03@poc AC40 FR 27: a purchase's category set by hand keeps the refund pair a proposal", async () => {
    const r = await refundPair(30);
    await setCategory(r.space, r.purchase, (await categories(r.space, "expense"))[0]!.id);
    expect(await search(r.space)).toMatchObject({ joined: 0 });
    expect(await proposals(r.space)).toHaveLength(1);
  });

  it("IMP-03@poc AC31 FR 28 FR 29: 30 days — joined, takes the category a rule gave the purchase, marked, audited as the system; «Роз'єднати» gives it back", async () => {
    const r = await refundPair(30);
    const groceries = (await categories(r.space, "expense"))[0]!.id;
    await ruleCategory(r.space, r.purchase, groceries);
    expect(await search(r.space)).toMatchObject({ joined: 1, count: 0 });
    expect(await confirmed(r.space)).toMatchObject([
      { pairKind: "refund", joinedBySystem: true, inflow: { transactionId: r.refund } },
    ]);
    expect((await categoryOf(r.space, r.refund)).categoryId).toBe(groceries);
    expect((await refundAudit(r.space, r.refund))[0]?.actorKind).toBe("system");
    const res = await call(r.space, "DELETE", `/v1/refund-pairs/${r.refund}`);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect((await categoryOf(r.space, r.refund)).categoryId).toBeNull();
    expect(await search(r.space)).toMatchObject({ joined: 0 });
    expect(await proposals(r.space)).toHaveLength(1);
  });

  it("IMP-03@poc FR 29 FR 35: a pair the system joined carries counterparty, description and category of both sides", async () => {
    const r = await refundPair(30);
    const groceries = (await categories(r.space, "expense"))[0]!.id;
    await ruleCategory(r.space, r.purchase, groceries);
    await db.owner.query(`UPDATE transactions.transactions SET bank_description = $2 WHERE id = $1`, [
      r.purchase,
      "SYNTHETIC MARKET 001",
    ]);
    const out = await add(r.space, r.current, "-500.00", "2026-10-10", OWN);
    const into = await add(r.space, r.savings, "500.00", "2026-10-11", OWN);
    expect(await search(r.space)).toMatchObject({ joined: 2 });
    const items = await confirmed(r.space);
    const side = (transactionId: string, text: string, categoryId: string | null) => ({
      transactionId,
      counterparty: text,
      // The same text as the counterparty was typed as the description too.
      description: text,
      categoryId,
    });
    expect(items.find((p) => p.pairKind === "refund")).toMatchObject({
      joinedBySystem: true,
      outflow: {
        ...side(r.purchase, "Крамниця Тест", groceries),
        description: "Крамниця Тест SYNTHETIC MARKET 001",
      },
      inflow: side(r.refund, "Крамниця Тест", groceries),
    });
    expect(items.find((p) => p.pairKind === "transfer")).toMatchObject({
      joinedBySystem: true,
      outflow: side(out, OWN, null),
      inflow: side(into, OWN, null),
    });
  });

  it.each([
    ["AC32: 31 days", 31, "80.00"],
    ["AC33: a partial refund", 3, "50.00"],
  ])("IMP-03@poc %s — stays a proposal, never «висока» when partial", async (_name, days, amount) => {
    const r = await refundPair(days, amount);
    expect(await search(r.space)).toMatchObject({ joined: 0 });
    expect(await proposals(r.space)).toHaveLength(1);
    if (amount === "50.00") expect((await proposals(r.space))[0]!.confidence).not.toBe("high");
  });

  it("IMP-03@poc AC35 FR 26: two purchases of the refund's amount — nothing joined", async () => {
    const two = await refundPair(5);
    await add(two.space, two.current, "-80.00", "2026-10-02");
    expect(await search(two.space)).toMatchObject({ joined: 0 });
    expect((await proposals(two.space)).map((p) => p.confidence)).not.toContain("high");
  });

  it("IMP-03@poc AC56 FR 26: a refund credit that is also a transfer candidate — neither is joined", async () => {
    const r = await refundPair(3);
    await add(r.space, r.savings, "-80.00", "2026-10-04", OWN);
    expect(await search(r.space)).toMatchObject({ joined: 0 });
    expect(await confirmed(r.space)).toEqual([]);
  });
});

describe("IMP-03@poc FR 26: the one purchase of exactly the refund's amount is joined, other amounts aside", () => {
  /** Purchases `[amount, date, merchant?]` and refunds `[amount, date]` on one card. */
  async function shop(
    purchases: [string, string, string?][],
    refunds: [string, string][] = [["80.00", "2026-10-12"]],
  ) {
    const s = await setup();
    const bought: string[] = [];
    for (const [amount, date, merchant] of purchases)
      bought.push(await add(s.space, s.current, amount, date, merchant));
    const back: string[] = [];
    for (const [amount, date] of refunds) back.push(await add(s.space, s.current, amount, date));
    return { ...s, bought, back };
  }
  const joinedPairs = async (space: Space) =>
    (await confirmed(space)).map((p) => [p.outflow.transactionId, p.inflow.transactionId]).sort();
  const nothingJoined = async (space: Space) => {
    expect(await search(space)).toMatchObject({ joined: 0 });
    expect(await confirmed(space)).toEqual([]);
  };

  it("IMP-03@poc FR 26: one exact purchase among dearer ones is joined; the others are no longer offered with them", async () => {
    const s = await shop([
      ["-80.00", "2026-10-01"],
      ["-120.00", "2026-10-05"],
      ["-500.00", "2026-10-11"],
    ]);
    expect(await search(s.space)).toMatchObject({ joined: 1, count: 0 });
    expect(await joinedPairs(s.space)).toEqual([[s.bought[0], s.back[0]]]);
    expect(await proposals(s.space)).toEqual([]);
  });

  it("IMP-03@poc FR 26: two refunds, each with its one exact purchase, are both joined, though the dearer purchase fits both", async () => {
    const s = await shop(
      [
        ["-80.00", "2026-10-01"],
        ["-120.00", "2026-10-02"],
      ],
      [
        ["80.00", "2026-10-12"],
        ["120.00", "2026-10-13"],
      ],
    );
    expect(await search(s.space)).toMatchObject({ joined: 2 });
    expect(await joinedPairs(s.space)).toEqual(
      [
        [s.bought[0], s.back[0]],
        [s.bought[1], s.back[1]],
      ].sort(),
    );
  });

  it("IMP-03@poc FR 26: a smaller partial refund of the same purchase does not stop the exact one", async () => {
    const s = await shop(
      [["-80.00", "2026-10-01"]],
      [
        ["80.00", "2026-10-12"],
        ["30.00", "2026-10-11"],
      ],
    );
    expect(await search(s.space)).toMatchObject({ joined: 1, count: 0 });
    expect(await joinedPairs(s.space)).toEqual([[s.bought[0], s.back[0]]]);
  });

  it("IMP-03@poc AC34 FR 26: −80 and −120 bought, +80 and +30 back — the −80 is joined with the +80", async () => {
    const s = await shop(
      [
        ["-80.00", "2026-10-07"],
        ["-120.00", "2026-10-07"],
      ],
      [
        ["80.00", "2026-10-12"],
        ["30.00", "2026-10-12"],
      ],
    );
    expect(await search(s.space)).toMatchObject({ joined: 1 });
    expect(await joinedPairs(s.space)).toEqual([[s.bought[0], s.back[0]]]);
    const offered = (await proposals(s.space)).flatMap((p) => [
      p.outflow.transactionId,
      p.inflow.transactionId,
    ]);
    expect(offered).not.toContain(s.bought[0]);
    expect(offered).not.toContain(s.back[0]);
  });

  it("IMP-03@poc AC64 FR 26 FR 31: the exact purchase is 41 days back, another 2 days — nothing joined, the nearer suggested", async () => {
    const s = await shop([
      ["-80.00", "2026-09-01"],
      ["-80.00", "2026-10-10"],
    ]);
    await nothingJoined(s.space);
    const [card] = (await proposals(s.space)) as (Proposal & { purchases: { transactionId: string }[] })[];
    expect(card!.purchases[0]!.transactionId).toBe(s.bought[1]);
  });

  it("IMP-03@poc FR 26: two equal refunds of one purchase — nothing joined", async () => {
    const s = await shop(
      [["-80.00", "2026-10-01"]],
      [
        ["80.00", "2026-10-12"],
        ["80.00", "2026-10-13"],
      ],
    );
    await nothingJoined(s.space);
  });

  it.each([
    [
      "the only exact purchase is older than 30 days",
      [
        ["-80.00", "2026-09-01"],
        ["-120.00", "2026-10-10"],
      ],
    ],
    [
      "the exact amount is another merchant's",
      [
        ["-80.00", "2026-10-10", "Інша Крамниця Тест"],
        ["-120.00", "2026-10-01"],
      ],
    ],
  ] as [string, [string, string, string?][]][])(
    "IMP-03@poc FR 26: %s — nothing joined",
    async (_n, bought) => {
      await nothingJoined((await shop(bought)).space);
    },
  );

  const pairOfAmongOthers = () =>
    shop([
      ["-80.00", "2026-10-01"],
      ["-120.00", "2026-10-05"],
    ]);

  it("IMP-03@poc FR 26: the exact pair a person rejected is not joined", async () => {
    const s = await pairOfAmongOthers();
    const res = await call(s.space, "POST", "/v1/refund-pairs/dismiss", {
      purchaseId: s.bought[0],
      refundId: s.back[0],
    });
    expect(res.statusCode, res.body).toBe(200);
    await nothingJoined(s.space);
  });

  it("IMP-03@poc FR 26: the exact purchase that is also a transfer candidate is not joined", async () => {
    const s = await pairOfAmongOthers();
    await add(s.space, s.savings, "80.00", "2026-10-02", OWN);
    await nothingJoined(s.space);
  });

  it("IMP-03@poc FR 27: the exact purchase with a category set by hand is not joined", async () => {
    const s = await pairOfAmongOthers();
    const [expense] = await categories(s.space, "expense");
    await setCategory(s.space, s.bought[0]!, expense!.id);
    await nothingJoined(s.space);
  });

  it("IMP-03@poc FR 29: «Роз'єднати» of such a pair holds at the next search", async () => {
    const s = await pairOfAmongOthers();
    expect(await search(s.space)).toMatchObject({ joined: 1 });
    const res = await call(s.space, "DELETE", `/v1/refund-pairs/${s.back[0]}`);
    expect(res.statusCode, res.body).toBeLessThan(300);
    await nothingJoined(s.space);
    expect(await proposals(s.space)).toHaveLength(1);
  });

  it("IMP-03@poc AC63 FR 31: the list starts with the same amount, then from the nearest date to the oldest; nothing joined", async () => {
    const s = await shop([
      ["-80.00", "2026-08-20"],
      ["-90.00", "2026-10-11"],
      ["-80.00", "2026-09-30"],
      ["-500.00", "2026-10-02"],
    ]);
    await nothingJoined(s.space);
    const [card] = (await proposals(s.space)) as (Proposal & { purchases: { transactionId: string }[] })[];
    const [old, dearest, equal, mid] = s.bought;
    expect(card!.purchases.map((p) => p.transactionId)).toEqual([equal, dearest, mid, old]);
  });

  it("IMP-03@poc AC63 FR 26 FR 31: no purchase of the refund's amount — nothing joined, the nearest before the refund first", async () => {
    const s = await shop([
      ["-90.00", "2026-10-01"],
      ["-500.00", "2026-10-09"],
    ]);
    await nothingJoined(s.space);
    const [card] = (await proposals(s.space)) as (Proposal & { purchases: { transactionId: string }[] })[];
    expect(card!.purchases.map((p) => p.transactionId)).toEqual([s.bought[1], s.bought[0]]);
  });

  it("IMP-03@poc FR 26: a rejected purchase of the refund's amount still counts against another of that amount", async () => {
    const s = await shop([
      ["-80.00", "2026-10-01"],
      ["-80.00", "2026-10-05"],
      ["-120.00", "2026-10-06"],
    ]);
    const res = await call(s.space, "POST", "/v1/refund-pairs/dismiss", {
      purchaseId: s.bought[0],
      refundId: s.back[0],
    });
    expect(res.statusCode, res.body).toBe(200);
    await nothingJoined(s.space);
  });

  it("IMP-03@poc FR 26: an obvious transfer whose debit also has a partial refund candidate is not joined", async () => {
    const t = await ownTransfer(1);
    await add(t.space, t.current, "30.00", "2026-10-12", OWN);
    await nothingJoined(t.space);
  });

  it("IMP-03@poc FR 12 FR 26: a purchase already paired with a partial refund takes no second refund of its full amount", async () => {
    const s = await shop([["-80.00", "2026-10-01"]], [["30.00", "2026-10-05"]]);
    const res = await call(s.space, "POST", "/v1/refund-pairs", {
      purchaseId: s.bought[0],
      refundId: s.back[0],
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    await add(s.space, s.current, "80.00", "2026-10-12");
    expect(await search(s.space)).toMatchObject({ joined: 0 });
    expect(await joinedPairs(s.space)).toEqual([[s.bought[0], s.back[0]]]);
  });

  it("IMP-03@poc FR 26 FR 28: two searches at once join the exact purchase among dearer ones once", async () => {
    const s = await pairOfAmongOthers();
    const found = await Promise.all([search(s.space), search(s.space)]);
    expect(found.reduce((sum, f) => sum + (f.joined ?? 0), 0)).toBe(1);
    expect(await joinedPairs(s.space)).toEqual([[s.bought[0], s.back[0]]]);
    expect(await refundAudit(s.space, s.back[0]!)).toHaveLength(1);
  });
});

describe("IMP-03@poc FR 34: the pairs the system joined in «Загальна сума»", () => {
  const sumOf = async (space: Space, part: "proposals" | "confirmed") => {
    const res = await call(space, "GET", `/v1/pair-totals?part=${part}`);
    expect(res.statusCode, res.body).toBe(200);
    const [sum] = res.json().directions as { amount: { amount: string } | null; count: number }[];
    return [Number(sum!.amount?.amount ?? 0), sum!.count];
  };
  const both = async (space: Space) => ({
    proposals: await sumOf(space, "proposals"),
    confirmed: await sumOf(space, "confirmed"),
  });

  it("IMP-03@poc FR 34 FR 28 FR 29: a joined pair counts in «Підтверджені», not in «Пропозиції»; «Роз'єднати» moves it back", async () => {
    const t = await ownTransfer(1);
    await add(t.space, t.current, "-80.00", "2026-09-01");
    const refund = await add(t.space, t.current, "80.00", "2026-09-20");
    // Equal amounts with no transfer words: stays a proposal.
    await add(t.space, t.current, "-100.00", "2026-08-10", "Оренда Тест");
    await add(t.space, t.savings, "100.00", "2026-08-11", "Внесок Тест");
    expect(await both(t.space)).toEqual({ proposals: [680, 3], confirmed: [0, 0] });

    expect(await search(t.space)).toMatchObject({ joined: 2, count: 1 });
    expect(await both(t.space)).toEqual({ proposals: [100, 1], confirmed: [580, 2] });

    const transfer = await call(t.space, "DELETE", `/v1/transactions/${t.out}/transfer`);
    expect(transfer.statusCode, transfer.body).toBeLessThan(300);
    expect(await both(t.space)).toEqual({ proposals: [600, 2], confirmed: [80, 1] });
    const unpaired = await call(t.space, "DELETE", `/v1/refund-pairs/${refund}`);
    expect(unpaired.statusCode, unpaired.body).toBeLessThan(300);
    expect(await both(t.space)).toEqual({ proposals: [680, 3], confirmed: [0, 0] });
  });
});

describe("IMP-03@poc FR 31: one refund that several purchases fit is one proposal with their list", () => {
  interface Listed extends Proposal {
    purchases?: {
      transactionId: string;
      date: string;
      counterparty: string | null;
      confidence: string;
      evidence: { code: string }[];
    }[];
  }
  async function twoPurchases(first = "-80.00", second = "-80.00") {
    const s = await setup();
    const early = await add(s.space, s.current, first, "2026-10-03");
    const late = await add(s.space, s.current, second, "2026-10-10");
    const refund = await add(s.space, s.current, "80.00", "2026-10-12");
    return { ...s, early, late, refund };
  }
  const listed = async (space: Space) => (await proposals(space)) as Listed[];

  it("IMP-03@poc FR 28: the search counts every open proposal, a refund's too, as «Пари · N» does", async () => {
    const t = await twoPurchases();
    await add(t.space, t.current, "-500.00", "2026-10-10", "Payment one");
    await add(t.space, t.savings, "500.00", "2026-10-11", "Credit one");
    const counted = await search(t.space);
    const list = (await call(t.space, "GET", "/v1/transfer-proposals")).json() as { count: number };
    expect(list.count).toBe(2);
    expect(counted.count).toBe(2);
  });

  it("IMP-03@poc FR 31: a purchase that two cards offer leaves the other once one is confirmed with it", async () => {
    const t = await twoPurchases();
    const third = await add(t.space, t.current, "-80.00", "2026-10-11");
    const second = await add(t.space, t.current, "80.00", "2026-10-13");
    const offered = (card: Listed) =>
      (card.purchases ?? [{ transactionId: card.outflow.transactionId }]).map((p) => p.transactionId);
    const cards = await listed(t.space);
    expect(cards).toHaveLength(2);
    const [one, other] = cards as [Listed, Listed];
    const shared = offered(one).find((id) => offered(other).includes(id))!;
    expect([t.early, t.late, third]).toContain(shared);
    expect([t.refund, second]).toContain(one.inflow.transactionId);
    const res = await call(t.space, "POST", "/v1/refund-pairs", {
      purchaseId: shared,
      refundId: one.inflow.transactionId,
    });
    expect(res.statusCode, res.body).toBe(201);
    const left = await listed(t.space);
    expect(left.map((card) => card.inflow.transactionId)).toEqual([other.inflow.transactionId]);
    expect(offered(left[0]!)).not.toContain(shared);
  });

  it("IMP-03@poc AC35 FR 31: one card with both purchases, the nearer first; the chosen one is paired and the other is not proposed", async () => {
    const t = await twoPurchases();
    expect(await search(t.space)).toMatchObject({ joined: 0 });
    const [card, ...rest] = await listed(t.space);
    expect(rest).toEqual([]);
    expect(card!.confidence).toBe("medium");
    expect(card!.purchases!.map((p) => p.transactionId)).toEqual([t.late, t.early]);
    expect(card!.purchases![0]).toMatchObject({ counterparty: "Крамниця Тест", confidence: "medium" });
    const chosen = card!.outflow.transactionId === t.late ? t.early : t.late;
    const res = await call(t.space, "POST", "/v1/refund-pairs", { purchaseId: chosen, refundId: t.refund });
    expect(res.statusCode, res.body).toBe(201);
    expect(await confirmed(t.space)).toMatchObject([{ outflow: { transactionId: chosen } }]);
    expect(await listed(t.space)).toEqual([]);
  });

  it("IMP-03@poc FR 31, FR 12: two refunds that the same two purchases fit — each card lists both, whichever the other card took", async () => {
    const t = await twoPurchases();
    const second = await add(t.space, t.current, "80.00", "2026-10-13");
    const cards = await listed(t.space);
    expect(cards.map((card) => card.inflow.transactionId).sort()).toEqual([t.refund, second].sort());
    for (const card of cards) expect(card.purchases?.map((p) => p.transactionId)).toEqual([t.late, t.early]);
    // The purchase the other card took is confirmed here; the other refund keeps the one left, with nothing to choose.
    const [one, other] = cards as [Listed, Listed];
    const res = await call(t.space, "POST", "/v1/refund-pairs", {
      purchaseId: other.outflow.transactionId,
      refundId: one.inflow.transactionId,
    });
    expect(res.statusCode, res.body).toBe(201);
    const left = await listed(t.space);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({
      inflow: { transactionId: other.inflow.transactionId },
      outflow: { transactionId: one.outflow.transactionId },
    });
    expect(left[0]!.purchases).toBeUndefined();
  });

  it("IMP-03@poc FR 31: a dearer purchase is in the list too, with its own evidence", async () => {
    const t = await twoPurchases("-80.00", "-120.00");
    const [card] = await listed(t.space);
    expect(card!.purchases!.map((p) => p.transactionId)).toEqual([t.early, t.late]);
    expect(card!.purchases![1]!.evidence.map((e) => e.code)).toContain("partial-refund");
  });

  it("IMP-03@poc AC60 FR 31: «Не пара» for every purchase of the list — the refund is not proposed or joined again", async () => {
    const t = await twoPurchases();
    for (const purchaseId of [t.early, t.late]) {
      const res = await call(t.space, "POST", "/v1/refund-pairs/dismiss", { purchaseId, refundId: t.refund });
      expect(res.statusCode, res.body).toBe(200);
    }
    expect(await search(t.space)).toMatchObject({ joined: 0 });
    expect(await listed(t.space)).toEqual([]);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@poc FR 12, FR 31: a hold pair whose charge is offered on a refund's list is not a second proposal", async () => {
    const s = await setup();
    const hold = await call(s.space, "POST", "/v1/transactions", {
      accountId: s.current,
      amount: { amount: "-80.00", currency: "EUR" },
      date: "2026-10-10",
      counterparty: "Крамниця Тест",
      status: "pending",
    });
    expect(hold.statusCode, hold.body).toBe(201);
    const charge = await add(s.space, s.current, "-80.00", "2026-10-11");
    expect((await proposals(s.space)).map((p) => p.pairKind)).toEqual(["hold"]);
    // The nearer purchase is the card's own; the charge is only one of the others in its list.
    const nearer = await add(s.space, s.current, "-80.00", "2026-10-12");
    await add(s.space, s.current, "80.00", "2026-10-12");
    const cards = await listed(s.space);
    expect(cards.map((card) => card.pairKind)).toEqual(["refund"]);
    expect(cards[0]!.outflow.transactionId).toBe(nearer);
    expect(cards[0]!.purchases!.map((p) => p.transactionId)).toContain(charge);
  });

  it("IMP-03@poc FR 31: one fitting purchase has no list, and with the flag off there is none either", async () => {
    const one = await refundPair(31);
    expect((await listed(one.space))[0]!.purchases).toBeUndefined();
    flagOn = false;
    const two = await twoPurchases();
    expect((await listed(two.space))[0]!.purchases).toBeUndefined();
  });
});

describe("IMP-03@poc FR 26, FR 30: what the rule never joins", () => {
  it("IMP-03@poc AC30: a hold and its charge stay a proposal", async () => {
    const s = await setup();
    const res = await call(s.space, "POST", "/v1/transactions", {
      accountId: s.current,
      amount: { amount: "-45.20", currency: "EUR" },
      date: "2026-10-10",
      counterparty: "Крамниця Тест",
      status: "pending",
    });
    expect(res.statusCode, res.body).toBe(201);
    await add(s.space, s.current, "-45.20", "2026-10-11");
    expect(await search(s.space)).toMatchObject({ joined: 0 });
    expect((await proposals(s.space)).map((p) => p.pairKind)).toEqual(["hold"]);
    expect(await confirmed(s.space)).toEqual([]);
  });

  it("IMP-03@poc AC52: a card payment −500/+498 is still marked without a confirmation, and nowhere «висока»", async () => {
    const s = await setup();
    cardAccounts.add(s.savings);
    const out = await add(s.space, s.current, "-500.00", "2026-10-10", OWN);
    await add(
      s.space,
      s.savings,
      "498.00",
      "2026-10-10",
      "Погашення заборгованості, переказ між своїми рахунками",
    );
    const [proposal] = await proposals(s.space);
    expect(proposal!.score).toBeGreaterThanOrEqual(80);
    expect(proposal!.confidence).toBe("medium");
    await cardPayments.markFor(s.space.householdId, s.space.accountId, { transactionIds: [out] });
    expect(await confirmed(s.space)).toMatchObject([{ pairKind: "transfer", joinedBySystem: false }]);
  });
});

describe("IMP-03@poc FR 17, FR 28: after an import", () => {
  it("IMP-03@poc AC58: the pairs the system joined are counted by the batch", async () => {
    const t = await ownTransfer(1);
    const batch = randomUUID();
    await cardPayments.pairAfterImport(t.space.householdId, t.space.accountId, { importBatchId: batch });
    expect(await obvious.joinedCount(t.space.householdId, batch)).toBe(1);
    expect(await confirmed(t.space)).toHaveLength(1);
  });
});

describe("IMP-03@poc FR 28: joining next to other changes", () => {
  it("IMP-03@poc AC23: two searches at once join the pair once, with one audit entry", async () => {
    const t = await ownTransfer(1);
    const [a, b] = await Promise.all([search(t.space), search(t.space)]);
    expect(a.joined! + b.joined!).toBe(1);
    expect(await confirmed(t.space)).toHaveLength(1);
    const marks = (await transferAudit(t.space, t.out)).filter((e) =>
      e.changes.some((c) => c.field === "transfer.side"),
    );
    expect(marks).toHaveLength(1);
    const r = await refundPair(3);
    const [c, d] = await Promise.all([search(r.space), search(r.space)]);
    expect(c.joined! + d.joined!).toBe(1);
    expect(await refundAudit(r.space, r.refund)).toHaveLength(1);
  });

  it("IMP-03@poc FR 12 FR 28: a refund confirmed between the search and the join leaves the transfer unjoined", async () => {
    const t = await ownTransfer(1);
    const ports = portsOver(db.databases);
    let refund: string | undefined;
    const late = createObviousPairs({
      ...ports,
      marking: {
        holding: ports.marking.holding,
        join: async (...args) => {
          // Smaller than the debit: a refund of it, and no second candidate of the transfer's credit.
          refund = await add(t.space, t.current, "100.00", "2026-10-12", OWN);
          const res = await call(t.space, "POST", "/v1/refund-pairs", {
            purchaseId: t.out,
            refundId: refund,
          });
          expect(res.statusCode, res.body).toBeLessThan(300);
          return ports.marking.join(...args);
        },
      },
    });
    expect(await late.join(t.space.householdId, null)).toBe(0);
    expect(await confirmed(t.space)).toMatchObject([
      { pairKind: "refund", inflow: { transactionId: refund } },
    ]);
  });

  it("IMP-03@poc FR 28: several spaces joining at once on a small pool all finish", async () => {
    const spaced: { space: Space }[] = [];
    for (let i = 0; i < 6; i++) {
      const s = await setup();
      for (const day of ["01", "02", "03"]) {
        const shop = `Крамниця ${day}`;
        await add(s.space, s.current, `-${day}0.00`, `2026-10-${day}`, shop);
        await add(s.space, s.current, `${day}0.00`, `2026-10-${day}`, shop);
      }
      await add(s.space, s.current, "-500.00", "2026-10-10", OWN);
      await add(s.space, s.savings, "500.00", "2026-10-11", OWN);
      spaced.push(s);
    }
    const small = new ModuleDatabases({
      connectionFor: (module) => ({
        connectionString: urlAs(
          db.url,
          moduleRoleName(module),
          new URL(db.context.connectionString!).password,
        ),
      }),
      context: db.context,
      poolSize: 2,
      connectionTimeoutMillis: 5_000,
    });
    try {
      const crowded = createObviousPairs(portsOver(small));
      const joined = await Promise.all(spaced.map((s) => crowded.join(s.space.householdId, null)));
      expect(joined).toEqual(spaced.map(() => 4));
    } finally {
      await small.end();
    }
  });

  it("IMP-03@poc AC38: a search next to «Не пара» leaves either the dismissal or a joined pair, never both", async () => {
    for (let i = 0; i < 4; i++) {
      const t = await ownTransfer(1);
      const [found, dismissed] = await Promise.all([
        search(t.space),
        call(t.space, "POST", `/v1/transactions/${t.out}/not-transfer`, { counterpartId: t.into }),
      ]);
      const pairs = await confirmed(t.space);
      expect(pairs.length).toBe(found.joined);
      expect(dismissed.statusCode < 300).toBe(found.joined === 0);
    }
  });

  it("IMP-03@poc AC39: a search next to «Підтвердити» by a person leaves one pair", async () => {
    for (let i = 0; i < 4; i++) {
      const t = await ownTransfer(1);
      const [found, person] = await Promise.all([
        search(t.space),
        call(t.space, "POST", `/v1/transactions/${t.out}/transfer`, { counterpartId: t.into }),
      ]);
      const pairs = await confirmed(t.space);
      expect(pairs).toHaveLength(1);
      expect(pairs[0]!.joinedBySystem).toBe(found.joined === 1);
      expect(person.statusCode < 300).toBe(found.joined === 0);
    }
  });

  it("IMP-03@poc AC31: a search next to «Підтвердити» or «Не пара» of the refund leaves one decision", async () => {
    for (const url of ["/v1/refund-pairs", "/v1/refund-pairs/dismiss"]) {
      for (let i = 0; i < 3; i++) {
        const r = await refundPair(3);
        const [found, person] = await Promise.all([
          search(r.space),
          call(r.space, "POST", url, { purchaseId: r.purchase, refundId: r.refund }),
        ]);
        const pairs = await confirmed(r.space);
        expect(person.statusCode < 300, person.body).toBe(found.joined === 0);
        expect(pairs.length).toBe(url.endsWith("dismiss") ? found.joined : 1);
      }
    }
  });
});
/** `createObviousPairs` whose first join runs `before` after the search and before anything is locked. */
function lateJoin(before: () => Promise<void>, databases = db.databases) {
  const ports = portsOver(databases);
  let done = false;
  const once = async () => {
    if (done) return;
    done = true;
    await before();
  };
  return createObviousPairs({
    ...ports,
    marking: {
      holding: async (...args) => {
        await once();
        return ports.marking.holding(...args);
      },
      join: async (...args) => {
        await once();
        return ports.marking.join(...args);
      },
    },
  });
}

describe("IMP-03@poc FR 26, FR 27, FR 28: a decision between the search and the join wins", () => {
  it("IMP-03@poc AC40 FR 27: a category set by hand after the search leaves the transfer a proposal", async () => {
    const t = await ownTransfer(1);
    const category = (await categories(t.space, "expense"))[0]!.id;
    const late = lateJoin(() => setCategory(t.space, t.out, category));
    expect(await late.join(t.space.householdId, null)).toBe(0);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it.each(["purchase", "refund"] as const)(
    "IMP-03@poc AC40 FR 27: a category set by hand on the %s after the search leaves the refund a proposal",
    async (side) => {
      const r = await refundPair(3);
      const category = (await categories(r.space, "expense"))[0]!.id;
      const late = lateJoin(() => setCategory(r.space, r[side], category));
      expect(await late.join(r.space.householdId, null)).toBe(0);
      expect(await confirmed(r.space)).toEqual([]);
      expect(await refundAudit(r.space, r.refund)).toEqual([]);
      expect((await categoryOf(r.space, r[side])).categoryId).toBe(category);
    },
  );

  it("IMP-03@poc AC38 FR 26: «Не пара» of a refund after the search is kept", async () => {
    const r = await refundPair(3);
    const late = lateJoin(async () => {
      const body = { purchaseId: r.purchase, refundId: r.refund };
      expect((await call(r.space, "POST", "/v1/refund-pairs/dismiss", body)).statusCode).toBe(200);
    });
    expect(await late.join(r.space.householdId, null)).toBe(0);
    expect(await confirmed(r.space)).toEqual([]);
  });

  it("IMP-03@poc FR 26 FR 29: a refund confirmed and taken apart by a person after the search is not joined", async () => {
    const r = await refundPair(3);
    const late = lateJoin(async () => {
      const body = { purchaseId: r.purchase, refundId: r.refund };
      expect((await call(r.space, "POST", "/v1/refund-pairs", body)).statusCode).toBe(201);
      expect((await call(r.space, "DELETE", `/v1/refund-pairs/${r.refund}`)).statusCode).toBe(200);
    });
    expect(await late.join(r.space.householdId, null)).toBe(0);
    expect(await confirmed(r.space)).toEqual([]);
  });

  it("IMP-03@poc AC53 FR 27: «Це не переказ» after the search leaves the transfer a proposal", async () => {
    const t = await ownTransfer(1);
    const late = lateJoin(async () => {
      await db.owner.query(`UPDATE transactions.transactions SET one_sided = 'dismissed' WHERE id = $1`, [
        t.out,
      ]);
    });
    expect(await late.join(t.space.householdId, null)).toBe(0);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@poc AC32 FR 28: a purchase whose date moved out of 30 days after the search is not joined", async () => {
    const r = await refundPair(3);
    const late = lateJoin(async () => {
      await db.owner.query(`UPDATE transactions.transactions SET occurred_on = '2026-08-25' WHERE id = $1`, [
        r.purchase,
      ]);
    });
    expect(await late.join(r.space.householdId, null)).toBe(0);
    expect(await confirmed(r.space)).toEqual([]);
  });
});

describe("IMP-03@poc FR 26: what else blocks", () => {
  it.each(["transfers", "refunds", "holds"] as const)(
    "IMP-03@poc AC36: a truncated read of %s joins nothing",
    async (kind) => {
      const t = await ownTransfer(1);
      const ports = portsOver(db.databases);
      const long = <T>(rows: readonly T[], limit: number): T[] =>
        Object.assign([...rows], { length: limit }) as T[];
      const cut = createObviousPairs({
        ...ports,
        candidates: {
          ...ports.candidates,
          candidatePairs: async (h, q) => {
            const rows = await ports.candidates.candidatePairs(h, q);
            if (kind !== "transfers") return rows;
            const other = await ports.candidates.candidatePairs(fillerPair.space.householdId, q);
            return long(rows, q.limit).fill(other[0]!, rows.length);
          },
        },
        refunds: {
          ...ports.refunds,
          sides: {
            ...ports.refunds.sides,
            refundCandidates: async (h, q) => {
              const rows = await ports.refunds.sides.refundCandidates(h, q);
              if (kind !== "refunds") return rows;
              const other = await ports.refunds.sides.refundCandidates(filler.space.householdId, q);
              return long(rows, q.limit).fill(other[0]!, rows.length);
            },
          },
        },
        holds: {
          sides: {
            ...ports.holds.sides,
            holdCandidates: async (h, q) => {
              const rows = await ports.holds.sides.holdCandidates(h, q);
              if (kind !== "holds") return rows;
              const [side] = await ports.refunds.sides.refundCandidates(filler.space.householdId, {
                windowDays: 120,
                limit: 1,
              });
              const pair = { hold: side!.outflow, charge: side!.inflow } as unknown as (typeof rows)[number];
              return long(rows, q.limit).fill(pair, rows.length);
            },
          },
        },
      });
      const filler = await refundPair(3);
      const fillerPair = await ownTransfer(1);
      expect(await cut.join(t.space.householdId, null)).toBe(0);
      expect(await confirmed(t.space)).toEqual([]);
    },
  );

  it("IMP-03@poc FR 26: a purchase that is also the charge of a hold candidate is not joined with its refund", async () => {
    const r = await refundPair(3);
    const hold = await call(r.space, "POST", "/v1/transactions", {
      accountId: r.current,
      amount: { amount: "-80.00", currency: "EUR" },
      date: "2026-09-30",
      counterparty: "Крамниця Тест",
      status: "pending",
    });
    expect(hold.statusCode, hold.body).toBe(201);
    expect(await search(r.space)).toMatchObject({ joined: 0 });
    expect(await confirmed(r.space)).toEqual([]);
  });

  it("IMP-03@poc FR 26 FR 28: a search joins and counts only its own space's pairs", async () => {
    const mine = await ownTransfer(1);
    const other = await ownTransfer(1);
    const batch = randomUUID();
    expect(await obvious.join(mine.space.householdId, batch)).toBe(1);
    expect(await confirmed(other.space)).toEqual([]);
    expect(await obvious.joinedCount(other.space.householdId, batch)).toBe(0);
    const r = await refundPair(3);
    expect(await obvious.join(r.space.householdId, batch)).toBe(1);
    expect(await obvious.joinedCount(r.space.householdId, batch)).toBe(1);
    expect(await obvious.joinedCount(mine.space.householdId, batch)).toBe(1);
    // Another import of the same space counts none of them.
    expect(await obvious.joinedCount(r.space.householdId, randomUUID())).toBe(0);
    expect(await obvious.joinedCount(mine.space.householdId, randomUUID())).toBe(0);
    expect((await call(other.space, "DELETE", `/v1/refund-pairs/${r.refund}`)).statusCode).toBe(404);
    expect(await confirmed(r.space)).toHaveLength(1);
  });
});

describe("IMP-03@poc FR 26, FR 27, FR 28: the join waits for a change in flight", () => {
  const pause = () => new Promise((r) => setTimeout(r, 300));

  it("IMP-03@poc AC38 FR 28: «Не пара» not yet committed holds the join of the refund, which then refuses", async () => {
    const r = await refundPair(3);
    let running: Promise<number> | undefined;
    await db.databases.for("transfer-matching").inHousehold(r.space.householdId, async (q) => {
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('transfer-matching.pairs:' || $1::text, 0))`,
        [r.space.householdId],
      );
      await q.query(
        `INSERT INTO pair_dismissals (household_id, kind, first_id, second_id) VALUES ($1, 'refund', $2, $3)`,
        [r.space.householdId, r.purchase, r.refund],
      );
      running = obvious.join(r.space.householdId, null);
      await pause();
    });
    expect(await running).toBe(0);
    expect(await confirmed(r.space)).toEqual([]);
  });

  it("IMP-03@poc AC38 FR 28: «Не пара» during the join of the refund waits and is refused", async () => {
    const r = await refundPair(3);
    const ports = portsOver(db.databases);
    let dismissal: ReturnType<typeof call> | undefined;
    const slow = createObviousPairs({
      ...ports,
      refunds: {
        ...ports.refunds,
        categories: {
          ...ports.refunds.categories,
          carry: async (...args) => {
            const body = { purchaseId: r.purchase, refundId: r.refund };
            dismissal = call(r.space, "POST", "/v1/refund-pairs/dismiss", body);
            // Sent now, not when it is awaited.
            void dismissal.then(() => undefined);
            await pause();
            return ports.refunds.categories.carry(...args);
          },
        },
      },
    });
    expect(await slow.join(r.space.householdId, null)).toBe(1);
    expect((await dismissal!).statusCode).toBe(400);
    expect(await confirmed(r.space)).toHaveLength(1);
  });

  it("IMP-03@poc AC40 FR 27: a category being set by hand holds the join of the refund, which then refuses", async () => {
    const r = await refundPair(3);
    const category = (await categories(r.space, "expense"))[0]!.id;
    await ruleCategory(r.space, r.purchase, category);
    let running: Promise<number> | undefined;
    await db.databases.for("categorization").inHousehold(r.space.householdId, async (q) => {
      await q.query(
        `UPDATE transaction_categories SET source = 'manual' WHERE household_id = $1 AND transaction_id = $2`,
        [r.space.householdId, r.purchase],
      );
      running = obvious.join(r.space.householdId, null);
      await pause();
    });
    expect(await running).toBe(0);
    expect(await confirmed(r.space)).toEqual([]);
  });
});

describe("IMP-03@poc FR 28: the flag on the import path", () => {
  it("IMP-03@poc FR 28: with the flag off the search after an import joins nothing", async () => {
    const t = await ownTransfer(1);
    const r = await refundPair(3);
    flagOn = false;
    for (const { space } of [t, r]) {
      const batch = randomUUID();
      const fresh = { importBatchId: batch };
      expect(await cardPayments.pairAfterImport(space.householdId, space.accountId, fresh)).toBe(0);
      expect(await obvious.joinedCount(space.householdId, batch)).toBe(0);
      expect(await confirmed(space)).toEqual([]);
    }
  });
});

/** Obvious pairs whose search is followed by `before`, ahead of the first pair's join. */
function lateSearch(before: () => Promise<void>) {
  const ports = portsOver(db.databases);
  let done = false;
  return createObviousPairs({
    ...ports,
    candidates: {
      ...ports.candidates,
      obviousFacts: async (...args) => {
        const found = await ports.candidates.obviousFacts(...args);
        if (!done) {
          done = true;
          await before();
        }
        return found;
      },
    },
  });
}

describe("IMP-03@poc FR 26: a third candidate that appears after the search", () => {
  it("IMP-03@poc FR 26: a second credit of the amount added after the search leaves the transfer a proposal", async () => {
    const t = await ownTransfer(1);
    const third = await account(t.space);
    const late = lateSearch(async () => void (await add(t.space, third, "500.00", "2026-10-11", OWN)));
    expect(await late.join(t.space.householdId, null)).toBe(0);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it.each([
    ["purchase", "-80.00", "2026-10-02"],
    ["refund", "80.00", "2026-10-05"],
  ])(
    "IMP-03@poc FR 26: a second %s of the merchant added after the search leaves the refund a proposal",
    async (_side, amount, date) => {
      const r = await refundPair(3);
      const late = lateSearch(async () => void (await add(r.space, r.current, amount, date)));
      expect(await late.join(r.space.householdId, null)).toBe(0);
      expect(await confirmed(r.space)).toEqual([]);
    },
  );

  it("IMP-03@poc FR 26, FR 28: a candidate of another pair added after the search does not stop this one", async () => {
    const t = await ownTransfer(1);
    const late = lateSearch(async () => void (await add(t.space, t.current, "-31.00", "2026-10-11")));
    expect(await late.join(t.space.householdId, null)).toBe(1);
  });
});

describe("IMP-03@poc FR 28: one order of the locks, the system's join and a person's action", () => {
  const smallPool = () =>
    new ModuleDatabases({
      connectionFor: (module) => ({
        connectionString: urlAs(
          db.url,
          moduleRoleName(module),
          new URL(db.context.connectionString!).password,
        ),
      }),
      context: db.context,
      poolSize: 2,
      connectionTimeoutMillis: 3_000,
    });

  it.each([
    ["Підтвердити", "/v1/refund-pairs", 201],
    ["Не пара", "/v1/refund-pairs/dismiss", 200],
  ] as const)(
    "IMP-03@poc FR 28: «%s» by hand while the system joins, on pools of two, fails on neither side",
    async (_name, url, status) => {
      const N = 6;
      const system: Awaited<ReturnType<typeof refundPair>>[] = [];
      const person: typeof system = [];
      for (let i = 0; i < N; i++) {
        system.push(await refundPair(3));
        person.push(await refundPair(3));
      }
      const small = smallPool();
      const server = serverOver(small);
      try {
        await server.ready();
        const ports = portsOver(small);
        let ready = 0;
        let go!: () => void;
        const start = new Promise<void>((resolve) => (go = resolve));
        const joining = createObviousPairs({
          ...ports,
          marking: {
            ...ports.marking,
            holding: async (...args) => {
              if (++ready === N) go();
              await start;
              return ports.marking.holding(...args);
            },
          },
        });
        const joins = system.map((s) => joining.join(s.space.householdId, null));
        await start;
        const answers = person.map((r) =>
          server.inject({
            method: "POST",
            url,
            headers: {
              origin: WEB,
              ...principalHeader({ userId: r.space.accountId, householdId: r.space.householdId }),
              "content-type": "application/json",
            },
            payload: JSON.stringify({ purchaseId: r.purchase, refundId: r.refund }),
          }),
        );
        const [joined, answered] = await Promise.all([Promise.allSettled(joins), Promise.all(answers)]);
        expect(joined).toEqual(Array(N).fill({ status: "fulfilled", value: 1 }));
        expect(answered.map((a) => a.statusCode)).toEqual(Array(N).fill(status));
      } finally {
        await server.close();
        await small.end();
      }
    },
    60_000,
  );
});

describe("IMP-03@poc FR 12, FR 28: one debit is never in a transfer and a refund pair at once", () => {
  /**
   * «Підтвердити» of the refund is stopped at its insert (the pairs' table is locked for writes), `meanwhile` runs, then
   * the table is let go.
   */
  async function duringConfirm<T>(
    r: Awaited<ReturnType<typeof refundPair>>,
    meanwhile: () => Promise<T>,
  ): Promise<{ confirm: number; other: T }> {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 400));
    let confirm: ReturnType<typeof call> | undefined;
    let other: Promise<T> | undefined;
    await db.databases.for("transfer-matching").inHousehold(r.space.householdId, async (q) => {
      await q.query(`LOCK TABLE refund_pairs IN EXCLUSIVE MODE`);
      const body = { purchaseId: r.purchase, refundId: r.refund };
      confirm = call(r.space, "POST", "/v1/refund-pairs", body);
      void confirm.then(() => undefined);
      await pause();
      other = meanwhile();
      await pause();
    });
    return { confirm: (await confirm!).statusCode, other: await other! };
  }
  const inTransfer = async (space: Space, id: string) =>
    (await confirmed(space)).filter((p) => p.outflow.transactionId === id).map((p) => p.pairKind);

  it("IMP-03@poc FR 12: «Позначити як переказ» next to «Підтвердити» of the refund leaves the debit in one pair", async () => {
    const r = await refundPair(3);
    const into = await add(r.space, r.savings, "80.00", "2026-10-02");
    const { confirm, other } = await duringConfirm(r, async () =>
      call(r.space, "POST", `/v1/transactions/${r.purchase}/transfer`, { counterpartId: into }),
    );
    expect(await inTransfer(r.space, r.purchase)).toEqual(["refund"]);
    expect(confirm).toBe(201);
    expect(other.statusCode).toBe(400);
  });

  it("IMP-03@poc FR 12, FR 28: the system's transfer next to «Підтвердити» of a refund that appeared after its search leaves the debit in one pair", async () => {
    const s = await setup();
    const purchase = await add(s.space, s.current, "-80.00", "2026-10-01", OWN);
    await add(s.space, s.savings, "80.00", "2026-10-02", OWN);
    let outcome: Awaited<ReturnType<typeof duringConfirm>> | undefined;
    const ports = portsOver(db.databases);
    let done = false;
    const late = createObviousPairs({
      ...ports,
      marking: {
        ...ports.marking,
        join: async (...args) => {
          if (done) return ports.marking.join(...args);
          done = true;
          // The refund arrives between the last check and the join.
          const refund = await add(s.space, s.current, "80.00", "2026-10-03", OWN);
          let join: Promise<boolean> | undefined;
          outcome = await duringConfirm({ ...s, purchase, refund }, async () => {
            join = ports.marking.join(...args);
            void join.then(() => undefined);
          });
          return join!;
        },
      },
    });
    expect(await late.join(s.space.householdId, null)).toBe(0);
    expect(await inTransfer(s.space, purchase)).toEqual(["refund"]);
    expect(outcome!.confirm).toBe(201);
  });
});

describe("IMP-03@poc FR 26: a third candidate at the edge of its window", () => {
  const pending = async (space: Space, accountId: string, date: string) => {
    const res = await call(space, "POST", "/v1/transactions", {
      accountId,
      amount: { amount: "-80.00", currency: "EUR" },
      date,
      counterparty: "Крамниця Тест",
      status: "pending",
    });
    expect(res.statusCode, res.body).toBe(201);
  };

  it.each([
    ["three days before the credit", "2026-10-08"],
    ["three days after the credit", "2026-10-14"],
  ])("IMP-03@poc FR 26: a second debit %s, added after the search", async (_when, date) => {
    const t = await ownTransfer(1);
    const third = await account(t.space);
    const late = lateSearch(async () => void (await add(t.space, third, "-500.00", date, OWN)));
    expect(await late.join(t.space.householdId, null)).toBe(0);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@poc FR 26: a purchase 120 days before the refund, added after the search", async () => {
    const r = await refundPair(3);
    const late = lateSearch(async () => void (await add(r.space, r.current, "-80.00", "2026-06-06")));
    expect(await late.join(r.space.householdId, null)).toBe(0);
    expect(await confirmed(r.space)).toEqual([]);
  });

  it("IMP-03@poc FR 26: a hold ten days before the purchase, added after the search", async () => {
    const r = await refundPair(3);
    const late = lateSearch(() => pending(r.space, r.current, "2026-09-21"));
    expect(await late.join(r.space.householdId, null)).toBe(0);
    expect(await confirmed(r.space)).toEqual([]);
  });
});

describe("IMP-03@poc FR 10, FR 11: a refund's action next to «Підтвердити» of a hold never waits for good", () => {
  const pause = () => new Promise((r) => setTimeout(r, 400));
  async function newHold(space: Space, accountId: string): Promise<string> {
    const res = await call(space, "POST", "/v1/transactions", {
      accountId,
      amount: { amount: "-80.00", currency: "EUR" },
      date: "2026-10-10",
      counterparty: "Крамниця Тест",
      status: "pending",
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  }
  /** The answers' statuses in the order sent; "blocked" when they do not come. */
  async function settled(answers: readonly ReturnType<typeof call>[]) {
    const all = Promise.all(answers).then((r) => r.map((a) => a.statusCode));
    const outcome = await Promise.race([
      all,
      new Promise<string>((r) => setTimeout(() => r("blocked"), 9_000)),
    ]);
    if (outcome === "blocked") {
      // Nothing else ends the wait: let the server close.
      await db.owner.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`,
      );
      await all;
    }
    return outcome;
  }

  it("IMP-03@poc FR 11, FR 12: a refused «Не пара» that names the hold does not block the hold's confirmation", async () => {
    const s = await setup();
    const hold = await newHold(s.space, s.current);
    const charge = await add(s.space, s.current, "-80.00", "2026-10-11");
    const answers: ReturnType<typeof call>[] = [];
    const send = (url: string, body: unknown) => {
      const sent = call(s.space, "POST", url, body);
      void sent.then(() => undefined);
      answers.push(sent);
    };
    // Both wait for the hold's row, «Не пара» first; the confirmation has the pairing lock by then.
    await db.databases.for("transactions").inHousehold(s.space.householdId, async (q) => {
      await q.query(`SELECT 1 FROM transactions WHERE id = $1 FOR UPDATE`, [hold]);
      send("/v1/refund-pairs/dismiss", { purchaseId: hold, refundId: charge });
      await pause();
      send("/v1/hold-pairs", { holdId: hold, chargeId: charge });
      await pause();
    });
    expect(await settled(answers)).toEqual([400, 201]);
  }, 30_000);

  it("IMP-03@poc FR 12: «Підтвердити» of a refund of a hold posted meanwhile gives up instead of blocking the hold's", async () => {
    const s = await setup();
    const hold = await newHold(s.space, s.current);
    const charge = await add(s.space, s.current, "-80.00", "2026-10-11");
    const refund = await add(s.space, s.current, "80.00", "2026-10-12");
    const answers: ReturnType<typeof call>[] = [];
    const send = (url: string, body: unknown) => {
      const sent = call(s.space, "POST", url, body);
      void sent.then(() => undefined);
      answers.push(sent);
    };
    // The hold's confirmation has read it as pending and is first for the pairing lock; the refund's has the row.
    await db.databases.for("transfer-matching").inHousehold(s.space.householdId, async (q) => {
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('transfer-matching.pairs:' || $1::text, 0))`,
        [s.space.householdId],
      );
      send("/v1/hold-pairs", { holdId: hold, chargeId: charge });
      await pause();
      await db.owner.query(`UPDATE transactions.transactions SET status = 'posted' WHERE id = $1`, [hold]);
      send("/v1/refund-pairs", { purchaseId: hold, refundId: refund });
      await pause();
    });
    // The refund's wait is bounded: it is refused, and the hold's action answers that the hold is posted now.
    expect(await settled(answers)).toEqual([400, 500]);
    expect(await confirmed(s.space)).toEqual([]);
  }, 30_000);
});
