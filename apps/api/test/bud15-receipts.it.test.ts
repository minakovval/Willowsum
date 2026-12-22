import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createFxRates, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import {
  createReceiptsErasure,
  createReceiptsMatchingRetry,
  createReceiptsServices,
  createReceiptsWorkerQueue,
  receiptsSubscriptions,
} from "../src/modules/receipts/index.ts";
import { createWorker, postgresJobStore } from "../src/platform/queue/index.ts";
import { createReceiptTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { accountsAndTransactions } from "./space-ledger-app.ts";

/**
 * Receipts entered by hand and their matching (BUD-15@import FR 3, FR 12; FLW-42@import FR 4; wave 19 row 13) over the
 * real API and PostgreSQL. Synthetic users, shops and amounts only.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-04-20T12:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
let enabled = true;

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled: async (_h, flag) => enabled || flag !== "receipts.matching" },
        authenticate: testAuthenticate,
        ...accountsAndTransactions(db, audit, NOW),
        receipts: createReceiptsServices({
          audit,
          transactions: createReceiptTransactions(db.databases.for("transactions")),
          rates: officialDatedRates(fx),
          newId: randomUUID,
          now: () => new Date(NOW),
        }),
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

interface Principal {
  role?: string;
  scoped?: boolean;
}

function call(
  space: Pick<Space, "accountId" | "householdId">,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  principal: Principal = {},
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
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

interface Receipt {
  id: string;
  status: "matched" | "choose" | "unmatched";
  matchedAutomatically: boolean;
  transaction: { id: string; date: string; accountId: string; amount: string } | null;
  candidates: { id: string; date: string; accountId: string; amount: string }[];
}

const fields = (amount: string, date: string, extra: Record<string, unknown> = {}) => ({
  amount,
  currency: "EUR",
  date,
  merchant: "Carrefour",
  ...extra,
});

async function receipt(
  space: Space,
  amount: string,
  date: string,
  extra: Record<string, unknown> = {},
): Promise<Receipt> {
  const res = await call(
    space,
    "POST",
    "/v1/receipts",
    fields(amount, date, extra),
    {},
    {
      "idempotency-key": randomUUID(),
    },
  );
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Receipt;
}

const read = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/receipts/${id}`)).json() as Receipt;

const unmatched = async (space: Space) =>
  ((await call(space, "GET", "/v1/receipts?status=unmatched")).json().items as Receipt[]).map((r) => r.id);

const choose = (space: Space, id: string, transactionId: string, principal: Principal = {}) =>
  call(space, "PUT", `/v1/receipts/${id}/transaction`, { transactionId }, principal);

describe("BUD-15@import FR 3 and FLW-42@import FR 4: automatic matching", () => {
  it("BUD-15@import FR 3: a receipt of 146,32 € of 10 March is bound to the only expense of 12 March, whose amount stays", async () => {
    const space = await newSpace();
    const id = await spend(space, "-146.32", "2026-03-12");
    const made = await receipt(space, "146.32", "2026-03-10");
    expect(made).toMatchObject({ status: "matched", matchedAutomatically: true, candidates: [] });
    expect(made.transaction).toMatchObject({ id, accountId: space.account, amount: "-146.32" });
    expect((await call(space, "GET", `/v1/transactions/${id}`)).json().amount.amount).toBe("-146.32");
    expect(await unmatched(space)).toEqual([]);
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

  it("BUD-15@import AC2: two expenses of 499,99 € — «Оберіть транзакцію» with each date and account, unmatched until chosen; «Жодна з них» keeps them off", async () => {
    const space = await newSpace();
    const first = await spend(space, "-499.99", "2026-04-04", "MediaMarkt");
    const second = await spend(space, "-499.99", "2026-04-06", "MediaMarkt");
    const made = await receipt(space, "499.99", "2026-04-05", { merchant: "MediaMarkt" });
    expect(made).toMatchObject({ status: "choose", transaction: null });
    expect(made.candidates.map((c) => [c.id, c.date, c.accountId])).toEqual([
      [first, "2026-04-04", space.account],
      [second, "2026-04-06", space.account],
    ]);
    expect(await unmatched(space)).toEqual([made.id]);

    const none = await call(space, "POST", `/v1/receipts/${made.id}/reject-candidates`);
    expect(none.statusCode, none.body).toBe(200);
    expect(none.json()).toMatchObject({ status: "unmatched", candidates: [] });
    expect(await unmatched(space)).toEqual([made.id]);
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
    expect((await read(space, earlier.id)).candidates.map((c) => c.id)).toEqual([id]);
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

describe("BUD-15@import FR 3: the user binds a receipt by hand", () => {
  it("binds any free expense; repeating is harmless; another one, a taken one and an income are refused", async () => {
    const space = await newSpace();
    const expense = await spend(space, "-70.00", "2026-02-01");
    const other = await spend(space, "-71.00", "2026-02-01");
    const income = await spend(space, "70.00", "2026-02-01");
    const made = await receipt(space, "70.00", "2026-03-10");
    const second = await receipt(space, "70.00", "2026-03-10");

    const refused = await choose(space, made.id, income);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().errors).toEqual([expect.objectContaining({ issue: "not_an_expense" })]);

    const bound = await choose(space, made.id, expense);
    expect(bound.statusCode, bound.body).toBe(200);
    expect(bound.json()).toMatchObject({ status: "matched", matchedAutomatically: false });
    expect((await choose(space, made.id, expense)).statusCode).toBe(200);
    expect((await choose(space, made.id, other)).json().code).toBe("RECEIPT_ALREADY_MATCHED");
    expect((await choose(space, second.id, expense)).json().code).toBe("RECEIPT_TRANSACTION_TAKEN");
    const none = await call(space, "POST", `/v1/receipts/${made.id}/reject-candidates`);
    expect(none.json().code).toBe("RECEIPT_ALREADY_MATCHED");
  });

  it("two receipts choosing one expense at once: one is bound, the other refused", async () => {
    const space = await newSpace();
    const one = await receipt(space, "72.00", "2026-03-10");
    const two = await receipt(space, "73.00", "2026-03-10");
    const expense = await spend(space, "-74.00", "2026-03-10");
    const answers = await Promise.all([choose(space, one.id, expense), choose(space, two.id, expense)]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);
  });

  it("a deleted transaction leaves its receipt unmatched, and it can be bound again", async () => {
    const space = await newSpace();
    const gone = await spend(space, "-75.00", "2026-03-10");
    const made = await receipt(space, "75.00", "2026-03-10");
    expect(made.status).toBe("matched");
    expect((await call(space, "DELETE", `/v1/transactions/${gone}`)).statusCode).toBeLessThan(300);
    expect(await read(space, made.id)).toMatchObject({ status: "unmatched", transaction: null });
    expect(await unmatched(space)).toEqual([made.id]);
    const next = await spend(space, "-75.00", "2026-03-10");
    expect((await choose(space, made.id, next)).json()).toMatchObject({ status: "matched" });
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
});

describe("BUD-15@import FR 3: rights and isolation", () => {
  it.each(["owner", "admin", "editor"])("%s enters, chooses and reads", async (role) => {
    const space = await newSpace();
    const res = await call(
      space,
      "POST",
      "/v1/receipts",
      fields("80.00", "2026-03-10"),
      { role },
      {
        "idempotency-key": randomUUID(),
      },
    );
    expect(res.statusCode, res.body).toBe(201);
    const expense = await spend(space, "-81.00", "2026-03-10");
    expect((await choose(space, res.json().id, expense, { role })).statusCode).toBe(200);
  });

  it.each(["viewer", "advisor"])("%s reads and changes nothing", async (role) => {
    const space = await newSpace();
    const made = await receipt(space, "82.00", "2026-03-10");
    expect((await call(space, "GET", "/v1/receipts", undefined, { role })).statusCode).toBe(200);
    expect((await call(space, "GET", `/v1/receipts/${made.id}`, undefined, { role })).statusCode).toBe(200);
    for (const res of [
      await call(
        space,
        "POST",
        "/v1/receipts",
        fields("1.00", "2026-03-10"),
        { role },
        {
          "idempotency-key": randomUUID(),
        },
      ),
      await choose(space, made.id, randomUUID(), { role }),
      await call(space, "POST", `/v1/receipts/${made.id}/reject-candidates`, undefined, { role }),
    ])
      expect(res.statusCode, res.body).toBe(403);
  });

  it.each(["editor", "viewer", "advisor"])("a scoped %s finds no receipts at all", async (role) => {
    const space = await newSpace();
    const made = await receipt(space, "83.00", "2026-03-10");
    const principal = { role, scoped: true };
    expect((await call(space, "GET", "/v1/receipts", undefined, principal)).statusCode).toBe(404);
    expect((await call(space, "GET", `/v1/receipts/${made.id}`, undefined, principal)).statusCode).toBe(404);
    const write = await call(space, "POST", "/v1/receipts", fields("1.00", "2026-03-10"), principal, {
      "idempotency-key": randomUUID(),
    });
    expect(write.statusCode).toBe(403);
  });

  it("another space's receipt and transaction answer exactly as unknown ids", async () => {
    const owner = await newSpace();
    const stranger = await newSpace();
    const theirs = await receipt(owner, "84.00", "2026-03-10");
    const expense = await spend(owner, "-84.50", "2026-03-10");
    const mine = await receipt(stranger, "84.50", "2026-03-10");
    expect(mine).toMatchObject({ status: "unmatched", candidates: [] });
    expect((await call(stranger, "GET", "/v1/receipts")).json().items.map((r: Receipt) => r.id)).toEqual([
      mine.id,
    ]);
    const same = async (a: ReturnType<typeof call>, b: ReturnType<typeof call>) => {
      const [x, y] = [await a, await b];
      expect(x.statusCode).toBe(404);
      const body = (r: typeof x) => ({
        ...r.json(),
        requestId: undefined,
        instance: undefined,
        traceId: undefined,
      });
      expect(body(x)).toEqual(body(y));
    };
    await same(
      call(stranger, "GET", `/v1/receipts/${theirs.id}`),
      call(stranger, "GET", `/v1/receipts/${randomUUID()}`),
    );
    await same(choose(stranger, theirs.id, expense), choose(stranger, randomUUID(), expense));
    await same(choose(stranger, mine.id, expense), choose(stranger, mine.id, randomUUID()));
    await same(
      call(stranger, "POST", `/v1/receipts/${theirs.id}/reject-candidates`),
      call(stranger, "POST", `/v1/receipts/${randomUUID()}/reject-candidates`),
    );
  });

  it("with the release flag off there is nothing", async () => {
    const space = await newSpace();
    enabled = false;
    try {
      expect((await call(space, "GET", "/v1/receipts")).statusCode).toBe(404);
    } finally {
      enabled = true;
    }
  });

  it("pages newest first", async () => {
    const space = await newSpace();
    const ids = [];
    for (const amount of ["85.00", "86.00", "87.00"])
      ids.push((await receipt(space, amount, "2026-03-10")).id);
    const first = (await call(space, "GET", "/v1/receipts?limit=2")).json();
    const rest = (await call(space, "GET", `/v1/receipts?limit=2&cursor=${first.nextCursor}`)).json();
    const listed = [...first.items, ...rest.items].map((r: Receipt) => r.id);
    expect(listed.sort()).toEqual([...ids].sort());
    expect(rest.nextCursor).toBeNull();
  });

  it("NFR-12@poc FR 3: erasing a space deletes its receipts and the stored responses of entering them", async () => {
    const space = await newSpace();
    await receipt(space, "88.00", "2026-03-10");
    const erasure = createReceiptsErasure(db.databases.for("receipts"));
    expect(await erasure.eraseHousehold(space.householdId)).toEqual({
      receipts: 1,
      idempotencyKeys: 1,
      jobs: 0,
    });
    expect((await call(space, "GET", "/v1/receipts")).json().items).toEqual([]);
  });
});

const DAY = 86_400_000;

/** One pass of the worker over the space until nothing is due: transactions' events, then the receipts' jobs. */
async function work(space: Space, at: number, on = true): Promise<void> {
  const worker = createWorker({
    queues: [
      { store: postgresJobStore(db.databases.for("transactions")), handlers: [] },
      createReceiptsWorkerQueue(db.databases.for("receipts"), {
        audit: createAuditLog(db.databases.for("audit")),
        transactions: createReceiptTransactions(db.databases.for("transactions")),
        rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: () => at })),
        enabled: async () => on,
        // The space's one member here is its creator, the owner; anyone else may not.
        mayWrite: async (householdId, accountId) =>
          householdId === space.householdId && accountId === space.accountId,
        now: () => new Date(at),
        newId: randomUUID,
      }),
    ],
    subscriptions: receiptsSubscriptions,
    households: async () => [space.householdId],
  });
  try {
    for (let i = 0; i < 20; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

describe("BUD-15@import FR 3: the repeated matching", () => {
  it("FLW-42@import AC5: a transaction that appears 5 days later is bound to the waiting receipt, as the system", async () => {
    const space = await newSpace();
    const made = await receipt(space, "90.10", "2026-04-18");
    expect(made.status).toBe("unmatched");
    const id = await spend(space, "-90.10", "2026-04-19");
    await work(space, NOW + 5 * DAY);
    expect(await read(space, made.id)).toMatchObject({ matchedAutomatically: true, transaction: { id } });
    const { rows } = await db.owner.query(
      `SELECT actor_kind FROM audit.entries WHERE household_id = $1 AND entity_id = $2 ORDER BY occurred_at, id`,
      [space.householdId, made.id],
    );
    expect(rows.map((r) => r.actor_kind)).toEqual(["user", "system"]);
  });

  it("BUD-15@import EC4: 14 days after the entry is still tried; later the receipt stays unmatched", async () => {
    const onTime = await newSpace();
    const last = await receipt(onTime, "90.20", "2026-04-18");
    await spend(onTime, "-90.20", "2026-04-18");
    await work(onTime, NOW + 14 * DAY);
    expect((await read(onTime, last.id)).status).toBe("matched");

    const late = await newSpace();
    const stale = await receipt(late, "90.30", "2026-04-18");
    const id = await spend(late, "-90.30", "2026-04-18");
    await work(late, NOW + 14 * DAY + 1);
    expect((await read(late, stale.id)).candidates.map((c) => c.id)).toEqual([id]);
    expect(await unmatched(late)).toEqual([stale.id]);
  });

  it("BUD-15@import FR 3: two waiting receipts of one new transaction stay with the user", async () => {
    const space = await newSpace();
    const one = await receipt(space, "90.40", "2026-04-18");
    const two = await receipt(space, "90.40", "2026-04-18");
    await spend(space, "-90.40", "2026-04-18");
    await work(space, NOW + DAY);
    expect((await read(space, one.id)).status).toBe("choose");
    expect((await read(space, two.id)).status).toBe("choose");
  });

  it("BUD-15@import FR 3: nothing is bound with the flag off, or for someone who may no longer change the space", async () => {
    const off = await newSpace();
    const made = await receipt(off, "90.50", "2026-04-18");
    await spend(off, "-90.50", "2026-04-18");
    await work(off, NOW + DAY, false);
    expect((await read(off, made.id)).status).toBe("choose");

    const left = await newSpace();
    const former = { ...left, accountId: randomUUID() };
    const theirs = await receipt(former, "90.60", "2026-04-18");
    await spend(left, "-90.60", "2026-04-18");
    await work(left, NOW + DAY);
    expect((await read(left, theirs.id)).status).toBe("choose");
  });

  it("ARC-04@poc FR 4: a dead matching job goes back with the daily task, which also tries the waiting receipts", async () => {
    const space = await newSpace();
    const made = await receipt(space, "90.70", "2026-04-18");
    const id = await spend(space, "-90.70", "2026-04-18");
    // The event becomes a job while the flag is off, then the job is made dead.
    await work(space, NOW + DAY, false);
    await db.owner.query(`UPDATE receipts.jobs SET state = 'dead', attempts = 8 WHERE household_id = $1`, [
      space.householdId,
    ]);
    const retry = createReceiptsMatchingRetry(
      db.databases.for("receipts"),
      async () => [space.householdId],
      () => NOW + 2 * DAY,
    );
    expect(await retry.run()).toBe(1);
    await work(space, NOW + 2 * DAY);
    expect((await read(space, made.id)).transaction?.id).toBe(id);
  });
});
