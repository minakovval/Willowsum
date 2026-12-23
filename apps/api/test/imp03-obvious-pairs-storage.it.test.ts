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
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import {
  createHoldSettlement,
  createTransactionLookup,
  createTransactionsErasure,
  createTransactionsServices,
  createTransferCandidates,
  createTransferMarking,
  type TransferCandidates,
  type TransferMarking,
} from "../src/modules/transactions/index.ts";
import { isObviousPair } from "../src/modules/transfer-matching/domain/index.ts";
import {
  createRefundPairLookup,
  createTransferMatchingServices,
} from "../src/modules/transfer-matching/index.ts";

/**
 * IMP-03@PoC FR 25–29: the transactions side of «Очевидна пара»: isolation, refusals under the rows' locks, the system
 * as the actor, «Роз'єднати», erasure. Synthetic data; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
let marking: TransferMarking;
let candidates: TransferCandidates;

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

async function account(space: Space, name: string): Promise<string> {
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
  extra: { description?: string } = {},
) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: "Синтетичний банк",
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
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
  candidates = createTransferCandidates(db.databases.for("transactions"));
  marking = createTransferMarking(db.databases.for("transactions"), {
    inRefundPair: lookup.inPair,
    accounts: createAccountDirectory(db.databases.for("accounts")),
    ledger,
    audit,
    newId: randomUUID,
    rates: (requests) => fx.rates(requests),
  });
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

const WORDS = "Переказ між своїми рахунками";
const QUERY = { windowDays: 3, sameCurrencyMinShare: "0.95", limit: 50 } as const;
const yes = { batchId: null, allows: async () => true };

async function pairOf(space: Space, out = "-500.00", into = "500.00") {
  const a = await account(space, "Поточний");
  const b = await account(space, "Ощадний");
  const o = await add(space, a, out, "2026-11-10", { description: WORDS });
  const i = await add(space, b, into, "2026-11-11", { description: WORDS });
  return { a, b, o: o.id, i: i.id };
}
const rowsOf = async (table: "transfers" | "transfer_unpairs", householdId: string) =>
  (await db.owner.query(`SELECT * FROM transactions.${table} WHERE household_id = $1`, [householdId])).rows;
const unpair = (space: Space, id: string) => call(space, "DELETE", `/v1/transactions/${id}/transfer`);
const facts = async (space: Space, id: string) =>
  (await candidates.obviousFacts(space.householdId, [id]))[0]!;

describe("IMP-03@PoC: the system's join", () => {
  it("IMP-03@PoC FR 28, FR 29, FR 17: joined as the system, marked, counted; twice is refused", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    const batchId = randomUUID();
    expect(await marking.join(s.householdId, p.o, p.i, { ...yes, batchId })).toBe(true);
    expect(await marking.join(s.householdId, p.o, p.i, { ...yes, batchId })).toBe(false);
    expect((await candidates.confirmed(s.householdId, 10)).items.map((x) => x.joinedBySystem)).toEqual([
      true,
    ]);
    expect(await candidates.joinedCount(s.householdId, batchId)).toBe(1);
    expect(await candidates.joinedCount(s.householdId, randomUUID())).toBe(0);
    const { rows } = await db.owner.query(
      `SELECT actor_kind, channel FROM audit.entries
        WHERE household_id = $1 AND entity_id = ANY($2) AND action = 'update'`,
      [s.householdId, [p.o, p.i]],
    );
    expect(rows).toEqual([
      { actor_kind: "system", channel: "system" },
      { actor_kind: "system", channel: "system" },
    ]);
  });

  it("IMP-03@PoC FR 29: a person's own mark is not «поєднала система»", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    expect(await marking.mark(s.householdId, s.accountId, p.o, p.i)).toBe(true);
    expect((await candidates.confirmed(s.householdId, 10)).items.map((x) => x.joinedBySystem)).toEqual([
      false,
    ]);
  });

  it("IMP-03@PoC FR 26, AC37: «Роз'єднати» frees both, keeps the pair a proposal and stops the next join", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    const before = await candidates.obviousFacts(s.householdId, [p.o, p.i]);
    expect(await marking.join(s.householdId, p.o, p.i, yes)).toBe(true);
    expect((await facts(s, p.o)).free).toBe(false);
    expect((await unpair(s, p.i)).statusCode).toBe(200);
    expect(await candidates.obviousFacts(s.householdId, [p.o, p.i])).toEqual(before);
    expect(await marking.join(s.householdId, p.o, p.i, yes)).toBe(false);
    expect(await marking.join(s.householdId, p.i, p.o, yes)).toBe(false);
    expect(await candidates.candidatePairs(s.householdId, QUERY)).toHaveLength(1);
    const all = await candidates.candidatePairs(s.householdId, { ...QUERY, includeRefused: true });
    expect(all.map((c) => c.refused)).toEqual([true]);
    // A person may still confirm it.
    expect(await marking.mark(s.householdId, s.accountId, p.o, p.i)).toBe(true);
  });

  it("IMP-03@PoC FR 26, AC38, AC55: «Не пара» stops the join and still counts as a candidate", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    const res = await call(s, "POST", `/v1/transactions/${p.o}/not-transfer`, { counterpartId: p.i });
    expect(res.statusCode, res.body).toBe(200);
    expect(await marking.join(s.householdId, p.o, p.i, yes)).toBe(false);
    expect(await candidates.candidatePairs(s.householdId, QUERY)).toEqual([]);
    const all = await candidates.candidatePairs(s.householdId, { ...QUERY, includeRefused: true });
    expect(all.map((c) => c.refused)).toEqual([true]);
  });

  it("IMP-03@PoC FR 26: `allows` false changes nothing", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    expect(await marking.join(s.householdId, p.o, p.i, { batchId: null, allows: async () => false })).toBe(
      false,
    );
    expect(await rowsOf("transfers", s.householdId)).toEqual([]);
    expect((await facts(s, p.o)).free).toBe(true);
  });

  it("IMP-03@PoC FR 26: `allows` and `holding` get the rows as read under their locks", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    const byId = (rows: readonly { transactionId: string }[]) =>
      [...rows].sort((x, y) => x.transactionId.localeCompare(y.transactionId));
    const expected = byId(await candidates.obviousFacts(s.householdId, [p.o, p.i]));
    const seen: unknown[] = [];
    await marking.holding(s.householdId, [p.o, p.i], async (rows) => void seen.push(byId(rows)));
    await marking.join(s.householdId, p.o, p.i, {
      batchId: null,
      allows: async (rows) => {
        seen.push(byId(rows));
        return false;
      },
    });
    expect(seen).toEqual([expected, expected]);
  });

  it("П-5: another space's pair is neither read, counted nor joined", async () => {
    const s = await newSpace();
    const other = await newSpace();
    const p = await pairOf(s);
    expect(await marking.join(other.householdId, p.o, p.i, yes)).toBe(false);
    expect(await candidates.obviousFacts(other.householdId, [p.o, p.i])).toEqual([]);
    const batchId = randomUUID();
    expect(await marking.join(s.householdId, p.o, p.i, { ...yes, batchId })).toBe(true);
    expect(await candidates.joinedCount(other.householdId, batchId)).toBe(0);
    expect((await unpair(other, p.o)).statusCode).toBe(404);
    expect((await unpair(s, p.o)).statusCode).toBe(200);
    // The policy alone: no household filter in the SQL.
    const seen = (h: string) =>
      db.databases
        .for("transactions")
        .inHousehold(h, async (q) => (await q.query(`SELECT * FROM transfer_unpairs`)).rows.length);
    expect([await seen(s.householdId), await seen(other.householdId)]).toEqual([1, 0]);
    await expect(
      db.databases
        .for("transactions")
        .inHousehold(other.householdId, (q) =>
          q.query(`INSERT INTO transfer_unpairs (household_id, outflow_id, inflow_id) VALUES ($1, $2, $3)`, [
            s.householdId,
            randomUUID(),
            randomUUID(),
          ]),
        ),
    ).rejects.toThrow();
  });

  it("IMP-03@PoC FR 26: «Не пара» or a second join at the same time never lands beside the join", async () => {
    for (let n = 0; n < 4; n++) {
      const s = await newSpace();
      const p = await pairOf(s);
      const [joined, dismissed] = await Promise.all([
        marking.join(s.householdId, p.o, p.i, yes),
        call(s, "POST", `/v1/transactions/${p.i}/not-transfer`, { counterpartId: p.o }),
      ]);
      expect(joined).toBe(dismissed.statusCode !== 200);
      const q = await pairOf(s, "-70.00", "70.00");
      const twice = await Promise.all([1, 2].map(() => marking.join(s.householdId, q.o, q.i, yes)));
      expect(twice.sort()).toEqual([false, true]);
    }
  });

  it("IMP-03@PoC FR 26: `allows` and `holding` see an edit that committed while they waited for the lock", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    for (const how of ["join", "holding"] as const) {
      const seen: (string | null)[] = [];
      const take = async (rows: readonly { transactionId: string; description: string | null }[]) => {
        seen.push(rows.find((r) => r.transactionId === p.o)!.description);
        return false;
      };
      let running: Promise<unknown> | undefined;
      await db.databases.for("transactions").inHousehold(s.householdId, async (q) => {
        await q.query(`UPDATE transactions SET description = $2 WHERE id = $1`, [p.o, `Змінено ${how}`]);
        running =
          how === "join"
            ? marking.join(s.householdId, p.o, p.i, { batchId: null, allows: take })
            : marking.holding(s.householdId, [p.o, p.i], take);
        await new Promise((r) => setTimeout(r, 300));
      });
      await running;
      expect(seen).toEqual([`Змінено ${how}`]);
    }
  });

  it("IMP-03@PoC FR 28: `holding` makes an edit of either row wait", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    let done = false;
    let edit: Promise<unknown> | undefined;
    await marking.holding(s.householdId, [p.i, p.o], async () => {
      edit = marking.mark(s.householdId, s.accountId, p.o, p.i).then(() => (done = true));
      await new Promise((r) => setTimeout(r, 300));
      expect(done).toBe(false);
    });
    await edit;
    expect(done).toBe(true);
  });

  it("NFR-12: the erasure takes the unpaired pairs of this space only", async () => {
    const [s, other] = [await newSpace(), await newSpace()];
    for (const x of [s, other]) {
      const p = await pairOf(x);
      await marking.join(x.householdId, p.o, p.i, yes);
      expect((await unpair(x, p.o)).statusCode).toBe(200);
    }
    await createTransactionsErasure(db.databases.for("transactions")).eraseHousehold(s.householdId);
    expect(await rowsOf("transfer_unpairs", s.householdId)).toEqual([]);
    expect(await rowsOf("transfer_unpairs", other.householdId)).toHaveLength(1);
  });

  it("IMP-03@PoC FR 29: categories are the same after a join and «Роз'єднати»", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    const c = await call(s, "GET", "/v1/categories");
    const cats = (c.json() as { groups: { categories: { id: string; kind: string }[] }[] }).groups.flatMap(
      (g) => g.categories,
    );
    const put = await call(s, "PUT", `/v1/transactions/${p.o}/category`, {
      categoryId: cats.find((x) => x.kind === "expense")!.id,
    });
    expect(put.statusCode, put.body).toBe(200);
    const read = async () => (await call(s, "GET", `/v1/transactions/${p.o}/category`)).json();
    const before = await read();
    expect(await marking.join(s.householdId, p.o, p.i, yes)).toBe(true);
    expect((await unpair(s, p.o)).statusCode).toBe(200);
    expect(await read()).toEqual(before);
  });

  it("IMP-03@PoC FR 25: amounts stay exact at the largest digits", async () => {
    const s = await newSpace();
    const p = await pairOf(s, "-90071992547409.93", "90071992547409.92");
    const [o, i] = await Promise.all([facts(s, p.o), facts(s, p.i)]);
    expect([o.amount.toDecimalString(), i.amount.toDecimalString()]).toEqual([
      "-90071992547409.93",
      "90071992547409.92",
    ]);
    expect(isObviousPair("transfer", o, i)).toBe(false);
  });

  it("IMP-03@PoC FR 12, FR 26: a side of a confirmed refund pair is refused, as by hand", async () => {
    const s = await newSpace();
    const p = await pairOf(s);
    const buy = await add(s, p.b, "-500.00", "2026-11-09");
    const pair = await call(s, "POST", "/v1/refund-pairs", { purchaseId: buy.id, refundId: p.i });
    expect(pair.statusCode, pair.body).toBe(201);
    const byHand = await call(s, "POST", `/v1/transactions/${p.o}/transfer`, { counterpartId: p.i });
    expect(byHand.statusCode).toBe(400);
    expect(await marking.join(s.householdId, p.o, p.i, yes)).toBe(false);
    expect(await marking.mark(s.householdId, s.accountId, p.o, p.i)).toBe(false);
    expect(await rowsOf("transfers", s.householdId)).toEqual([]);
  });
});
