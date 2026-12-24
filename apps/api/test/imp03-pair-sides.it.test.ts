import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createRefundCategories,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import {
  createHoldSettlement,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createRefundPairLookup } from "../src/modules/transfer-matching/index.ts";
import type { OneSidedDeps } from "../src/modules/transfer-matching/application/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";

/**
 * IMP-03@poc FR 35: each side of a proposed and of a confirmed pair carries the operation's counterparty, its
 * description (with the bank's text of an imported row) and its category, through the real API on a real PostgreSQL. Every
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
          sideFacts: {
            texts: (householdId, ids) => candidates.pairingTexts(householdId, ids),
            categories: (householdId, ids) =>
              createTransactionCategories(db.databases.for("categorization")).categoriesOf(householdId, ids),
          },
          oneSided: {
            confirmed: (householdId, limit) => candidates.confirmed(householdId, limit),
          } as Partial<OneSidedDeps> as OneSidedDeps,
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

interface Side {
  transactionId: string;
  counterparty: string | null;
  description: string | null;
  categoryId: string | null;
}
interface Pair {
  pairKind: string;
  outflow: Side;
  inflow: Side;
}

const groceries = async (space: Space) => {
  const res = await call(space, "GET", "/v1/categories");
  const all = (res.json().groups as { categories: { id: string; kind: string }[] }[]).flatMap(
    (g) => g.categories,
  );
  return all.find((c) => c.kind === "expense")!.id;
};

const list = async (space: Space, url: string, principal: Principal = {}) => {
  const res = await call(space, "GET", url, undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as Pair[];
};

/** A refund, a transfer and a hold pair of one space; the purchase has a category and the bank's text. */
async function seed() {
  const space = await newSpace();
  const card = await account(space);
  const savings = await account(space, "Ощадний");
  const category = await groceries(space);
  const purchase = await add(space, card, "-80.00", "2026-10-01", "Синтетичний маркет", {
    description: "покупка тестова",
  });
  await db.owner.query(`UPDATE transactions.transactions SET bank_description = $2 WHERE id = $1`, [
    purchase.id,
    "SYNTHETIC MARKET 001",
  ]);
  const refund = await add(space, card, "80.00", "2026-10-21", "Синтетичний маркет");
  const res = await call(space, "PUT", `/v1/transactions/${purchase.id}/category`, { categoryId: category });
  expect(res.statusCode, res.body).toBe(200);
  const out = await add(space, card, "-200.00", "2026-11-02", "Олена Синтетична", {
    description: "переказ на ощадний",
  });
  const inn = await add(space, savings, "200.00", "2026-11-02", "Олена Синтетична");
  const hold = await add(space, card, "-45.00", "2026-11-10", "Синтетична кав'ярня", { status: "pending" });
  const charge = await add(space, card, "-45.00", "2026-11-11", "Синтетична кав'ярня");
  return { space, category, purchase, refund, out, inn, hold, charge };
}

const expected = (s: Awaited<ReturnType<typeof seed>>) => ({
  refund: {
    outflow: {
      transactionId: s.purchase.id,
      counterparty: "Синтетичний маркет",
      description: "покупка тестова SYNTHETIC MARKET 001",
      categoryId: s.category,
    },
    inflow: {
      transactionId: s.refund.id,
      counterparty: "Синтетичний маркет",
      description: null,
      categoryId: null,
    },
  },
  transfer: {
    outflow: {
      transactionId: s.out.id,
      counterparty: "Олена Синтетична",
      description: "переказ на ощадний",
      categoryId: null,
    },
    inflow: {
      transactionId: s.inn.id,
      counterparty: "Олена Синтетична",
      description: null,
      categoryId: null,
    },
  },
  hold: {
    outflow: { transactionId: s.hold.id, counterparty: "Синтетична кав'ярня", categoryId: null },
    inflow: { transactionId: s.charge.id, counterparty: "Синтетична кав'ярня", categoryId: null },
  },
});

describe("IMP-03@poc FR 35: each side of a pair says which operation it is", () => {
  it("IMP-03@poc FR 35: every kind of proposal carries counterparty, description and category of both sides; a scoped member reads neither list", async () => {
    const s = await seed();
    const items = await list(s.space, "/v1/transfer-proposals");
    const want = expected(s);
    for (const kind of ["refund", "transfer", "hold"] as const)
      expect(items.find((p) => p.pairKind === kind)).toMatchObject(want[kind]);
    for (const role of ["editor", "viewer", "advisor"])
      for (const url of ["/v1/transfer-proposals", "/v1/transfer-pairs"]) {
        const res = await call(s.space, "GET", url, undefined, { role, scoped: true });
        expect(res.statusCode, `${role} ${url}`).toBe(404);
        expect(leakText(res.body)).not.toContain("Синтетична");
      }
  });

  it("IMP-03@poc FR 35: «Підтверджені» carries the same for every confirmed kind", async () => {
    const s = await seed();
    const confirms = [
      call(s.space, "POST", "/v1/refund-pairs", { purchaseId: s.purchase.id, refundId: s.refund.id }),
      call(s.space, "POST", "/v1/hold-pairs", { holdId: s.hold.id, chargeId: s.charge.id }),
      call(s.space, "POST", `/v1/transactions/${s.out.id}/transfer`, { counterpartId: s.inn.id }),
    ];
    for (const pending of confirms) {
      const res = await pending;
      expect(res.statusCode, res.body).toBeLessThan(300);
    }
    const items = await list(s.space, "/v1/transfer-pairs");
    const want = expected(s);
    // The confirmed refund gave the refund the purchase's category.
    want.refund.inflow.categoryId = s.category as never;
    for (const kind of ["refund", "transfer", "hold"] as const)
      expect(items.find((p) => p.pairKind === kind)).toMatchObject(want[kind]);
  });

  it("IMP-03@poc FR 21: a same-currency pair without a difference has no fee — null, not 0.00", async () => {
    const space = await newSpace();
    const card = await account(space);
    const savings = await account(space, "Ощадний");
    const equal = await add(space, card, "-200.00", "2026-11-02");
    const equalIn = await add(space, savings, "200.00", "2026-11-02");
    const short = await add(space, card, "-100.00", "2026-10-05");
    await add(space, savings, "99.00", "2026-10-05");
    type Fee = Pair & { fee: { amount: string } | null };
    const proposals = (await list(space, "/v1/transfer-proposals")) as Fee[];
    const feeOf = (items: Fee[], id: string) => items.find((p) => p.outflow.transactionId === id)?.fee;
    expect(feeOf(proposals, equal.id)).toBeNull();
    expect(feeOf(proposals, short.id)).toMatchObject({ amount: "-1" });
    const res = await call(space, "POST", `/v1/transactions/${equal.id}/transfer`, {
      counterpartId: equalIn.id,
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(feeOf((await list(space, "/v1/transfer-pairs")) as Fee[], equal.id)).toBeNull();
  });
});
