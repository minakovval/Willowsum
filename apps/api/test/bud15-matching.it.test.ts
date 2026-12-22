import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createFxRates, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { receiptsAudit } from "../src/modules/receipts/adapters/audit.ts";
import { receiptsTx } from "../src/modules/receipts/adapters/db/store.ts";
import {
  createReceipt,
  readReceipt,
  type ReceiptsDeps,
  type ReceiptView,
} from "../src/modules/receipts/application/index.ts";
import { createReceiptsErasure } from "../src/modules/receipts/index.ts";
import { createReceiptTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { accountsAndTransactions } from "./space-ledger-app.ts";

/**
 * The matching of a receipt entered by hand with a transaction (BUD-15@import FR 3, FR 12; FLW-42@import FR 4; wave 19
 * row 13): the use cases over PostgreSQL, the transactions entered through the real API. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-04-20T12:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
let deps: ReceiptsDeps;

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  deps = {
    audit: receiptsAudit(audit),
    transactions: createReceiptTransactions(db.databases.for("transactions")),
    rates: officialDatedRates(fx),
    newId: randomUUID,
    now: () => new Date(NOW),
  };
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        ...accountsAndTransactions(db, audit, NOW),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
  // 1 EUR = 45 UAH and 1 USD = 40,50 UAH: 1 USD = 0,90 EUR.
  for (const [currency, uah] of [
    ["EUR", "45"],
    ["USD", "40.5"],
  ]) {
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at)
       VALUES ('2026-03-12', $1, $2, 'NBU', now())`,
      [currency, uah],
    );
  }
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly account: string;
}

function call(
  space: Pick<Space, "accountId" | "householdId">,
  method: "GET" | "POST" | "DELETE",
  url: string,
  body?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const res = await call({ accountId, householdId }, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний рахунок",
    balance: { amount: "10000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return { accountId, householdId, account: res.json().id as string };
}

async function spend(space: Space, amount: string, date: string, counterparty = "Магазин"): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId: space.account,
    amount: { amount, currency: "EUR" },
    date,
    counterparty,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const flat = (t: ReceiptView["candidates"][number]) => ({
  id: t.id,
  date: t.date,
  accountId: t.accountId,
  amount: t.amount.amount.toFixed(2),
});

const present = (view: ReceiptView) => ({
  id: view.receipt.id,
  status: view.status,
  matchedAutomatically: view.receipt.matchedAutomatically,
  transaction: view.transaction === null ? null : flat(view.transaction),
  candidates: view.candidates.map(flat),
});

const inSpace = <T>(space: Space, run: (tx: ReturnType<typeof receiptsTx>) => Promise<T>) =>
  db.databases.for("receipts").inHousehold(space.householdId, (q) => run(receiptsTx(q)));

async function receipt(
  space: Space,
  amount: string,
  date: string,
  extra: { currency?: string; merchant?: string; restaurant?: boolean } = {},
) {
  const result = await inSpace(space, (tx) =>
    createReceipt(deps, tx, space, {
      amount,
      currency: "EUR",
      date,
      merchant: "Carrefour",
      restaurant: false,
      ...extra,
    }),
  );
  if (result.kind !== "ok") throw new Error(result.kind);
  return present(result.value);
}

async function read(space: Space, id: string) {
  const result = await inSpace(space, (tx) => readReceipt(deps, tx, space.householdId, id));
  return result.kind === "ok" ? present(result.value) : result.kind;
}

describe("BUD-15@import FR 3 and FLW-42@import FR 4: automatic matching", () => {
  it("BUD-15@import FR 3: a receipt of 146,32 € of 10 March is bound to the only expense of 12 March, whose amount stays", async () => {
    const space = await newSpace();
    const id = await spend(space, "-146.32", "2026-03-12");
    const made = await receipt(space, "146.32", "2026-03-10");
    expect(made).toMatchObject({ status: "matched", matchedAutomatically: true, candidates: [] });
    expect(made.transaction).toMatchObject({ id, accountId: space.account, amount: "-146.32" });
    expect((await call(space, "GET", `/v1/transactions/${id}`)).json().amount.amount).toBe("-146.32");
  });

  it("FLW-42@import AC1: «Сільпо» 54,20 € of 12 March takes the receipt of 13 March", async () => {
    const space = await newSpace();
    const id = await spend(space, "-54.20", "2026-03-12", "Сільпо");
    const made = await receipt(space, "54.20", "2026-03-13", { merchant: "Сільпо" });
    expect(made.transaction?.id).toBe(id);
  });

  it("BUD-15@import AC4: a restaurant's 40,00 is bound to 46,00 (FLW-42@import AC3); without the mark it is not", async () => {
    const space = await newSpace();
    const id = await spend(space, "-46.00", "2026-03-12");
    expect((await receipt(space, "40.00", "2026-03-12")).status).toBe("unmatched");
    const made = await receipt(space, "40.00", "2026-03-12", { restaurant: true });
    expect(made.transaction?.id).toBe(id);
  });

  it("BUD-15@import AC4: an exact and a tipped expense are two candidates — nothing is chosen", async () => {
    const space = await newSpace();
    await spend(space, "-40.00", "2026-03-12");
    await spend(space, "-46.00", "2026-03-12");
    const made = await receipt(space, "40.00", "2026-03-12", { restaurant: true });
    expect(made.status).toBe("choose");
    expect(made.candidates).toHaveLength(2);
  });

  it("BUD-15@import AC2: two expenses of 499,99 € — both offered with date and account, neither is bound", async () => {
    const space = await newSpace();
    const first = await spend(space, "-499.99", "2026-04-04", "MediaMarkt");
    const second = await spend(space, "-499.99", "2026-04-06", "MediaMarkt");
    const made = await receipt(space, "499.99", "2026-04-05", { merchant: "MediaMarkt" });
    expect(made).toMatchObject({ status: "choose", transaction: null });
    expect(made.candidates.map((c) => [c.id, c.date, c.accountId])).toEqual([
      [first, "2026-04-04", space.account],
      [second, "2026-04-06", space.account],
    ]);
  });

  it("BUD-15@import FR 3: no candidate outside ±3 days, for another amount, or for an income", async () => {
    const space = await newSpace();
    await spend(space, "-20.00", "2026-03-06");
    await spend(space, "-20.01", "2026-03-10");
    await spend(space, "20.00", "2026-03-10");
    expect(await receipt(space, "20.00", "2026-03-10")).toMatchObject({
      status: "unmatched",
      candidates: [],
    });
  });

  it("BUD-15@import FR 3: an expense takes one receipt — a second one of the same purchase stays unmatched", async () => {
    const space = await newSpace();
    const id = await spend(space, "-31.00", "2026-03-10");
    expect((await receipt(space, "31.00", "2026-03-10")).transaction?.id).toBe(id);
    expect(await receipt(space, "31.00", "2026-03-10")).toMatchObject({
      status: "unmatched",
      candidates: [],
    });
  });

  it("BUD-15@import FR 3: an expense that two waiting receipts match is left to the user", async () => {
    const space = await newSpace();
    const earlier = await receipt(space, "32.00", "2026-03-10");
    const id = await spend(space, "-32.00", "2026-03-10");
    const later = await receipt(space, "32.00", "2026-03-11");
    expect(later.status).toBe("choose");
    expect(await read(space, earlier.id)).toMatchObject({ status: "choose", candidates: [{ id }] });
  });

  it("BUD-15@import FR 3: two receipts entered at once never share one expense", async () => {
    const space = await newSpace();
    await spend(space, "-33.00", "2026-03-10");
    const made = await Promise.all([
      receipt(space, "33.00", "2026-03-10"),
      receipt(space, "33.00", "2026-03-10"),
    ]);
    expect(made.map((r) => r.status).sort()).toEqual(["matched", "unmatched"]);
  });
});

describe("BUD-15@import FR 12: another currency than the account's", () => {
  const dollars = { currency: "USD" };

  it("BUD-15@import EC1: 100 USD = 90 EUR at the rate of the transaction's date — 92,70 is within 3 %, 92,71 is not", async () => {
    const over = await newSpace();
    await spend(over, "-92.71", "2026-03-12");
    expect((await receipt(over, "100.00", "2026-03-11", dollars)).status).toBe("unmatched");
    const edge = await newSpace();
    const id = await spend(edge, "-92.70", "2026-03-12");
    expect((await receipt(edge, "100.00", "2026-03-11", dollars)).transaction?.id).toBe(id);
  });

  it("BUD-15@import FR 12: without a rate of the currency there is no match", async () => {
    const space = await newSpace();
    await spend(space, "-90.00", "2026-03-12");
    expect((await receipt(space, "90.00", "2026-03-12", { currency: "GBP" })).status).toBe("unmatched");
  });
});

describe("BUD-15@import FR 3: what stays and what is cleared", () => {
  it("BUD-15@import FR 3: a deleted transaction leaves its receipt unmatched", async () => {
    const space = await newSpace();
    const gone = await spend(space, "-75.00", "2026-03-10");
    const made = await receipt(space, "75.00", "2026-03-10");
    expect(made.status).toBe("matched");
    expect((await call(space, "DELETE", `/v1/transactions/${gone}`)).statusCode).toBeLessThan(300);
    expect(await read(space, made.id)).toMatchObject({ status: "unmatched", transaction: null });
  });

  it("an entered receipt and its binding are in the space's log", async () => {
    const space = await newSpace();
    await spend(space, "-76.00", "2026-03-10");
    const made = await receipt(space, "76.00", "2026-03-10");
    const { rows } = await db.owner.query(
      `SELECT action FROM audit.entries WHERE household_id = $1 AND entity_id = $2 ORDER BY occurred_at, id`,
      [space.householdId, made.id],
    );
    expect(rows.map((r) => r.action)).toEqual(["create", "update"]);
  });

  it("BUD-15@import FR 3: another space's receipt is not found and its expense is no candidate", async () => {
    const owner = await newSpace();
    const stranger = await newSpace();
    const theirs = await receipt(owner, "84.00", "2026-03-10");
    await spend(owner, "-84.50", "2026-03-10");
    expect(await receipt(stranger, "84.50", "2026-03-10")).toMatchObject({
      status: "unmatched",
      candidates: [],
    });
    expect(await read(stranger, theirs.id)).toBe("not-found");
  });

  it("NFR-12@poc FR 3: erasing a space deletes its receipts", async () => {
    const space = await newSpace();
    const made = await receipt(space, "88.00", "2026-03-10");
    const erasure = createReceiptsErasure(db.databases.for("receipts"));
    expect(await erasure.eraseHousehold(space.householdId)).toEqual({
      receipts: 1,
      idempotencyKeys: 0,
      jobs: 0,
    });
    expect(await read(space, made.id)).toBe("not-found");
  });
});
