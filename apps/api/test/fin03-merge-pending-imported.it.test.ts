import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { personEntriesElsewhere } from "../src/wiring.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer, WEB } from "./test-server.ts";

/**
 * FIN-03@poc FR 24, FR 11; FIN-03@main-flows FR 4: two bank transactions of one operation, «Очікує» and «Проведена»,
 * merged by «Об'єднати» from either side — the posted one stays, the operation counts once, «Роз'єднати» gives both
 * back; a pending one holding an entry that cannot go over is refused from either side, so none is lost silently (what
 * goes over: fin03-merge-pending-carry.it.test.ts). Real API on a real
 * PostgreSQL; every name and amount is synthetic; the clock is fixed.
 */
const NOW = Date.parse("2026-10-17T10:00:00Z");

let db: RealModulesDatabase;
let parts: ReturnType<typeof testParts>;
let app: ReturnType<typeof buildServer>;

type Who = { readonly role?: "viewer" | "editor"; readonly scoped?: boolean };
interface Pair {
  readonly householdId: string;
  readonly userId: string;
  readonly account: string;
  readonly pending: string;
  readonly posted: string;
}
type Side = "pending" | "posted";
const SIDES = ["pending", "posted"] as const;
const other = (side: Side): Side => (side === "pending" ? "posted" : "pending");

beforeAll(async () => {
  db = await setupRealModules(6);
  parts = testParts(db, { now: () => NOW });
  app = testServer(db, {
    accounts: parts.accounts(),
    transactions: parts.transactions({
      categories: parts.categoryDirectory,
      flags: fakeFlags(),
      duplicates: createDuplicateCheck(),
      enteredElsewhere: personEntriesElsewhere(db.databases),
    }),
    categories: parts.categories(),
    categorization: parts.categorization(),
    recurring: parts.recurring(),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (
  space: Pick<Pair, "householdId" | "userId">,
  method: Method,
  url: string,
  body?: object,
  who: Who = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.userId, householdId: space.householdId, ...who }),
    },
    ...(body ? { payload: body } : {}),
  });

async function ok(space: Pick<Pair, "householdId" | "userId">, method: Method, url: string, body?: object) {
  const res = await call(space, method, url, body);
  expect([200, 201], res.body).toContain(res.statusCode);
  return res.json();
}

/** A row of the bank as an import leaves it, with no change by a person; a posted one then gets its journal event. */
async function bankRow(pair: Omit<Pair, Side>, status: Side, amount = "-30.00"): Promise<string> {
  const id = randomUUID();
  const { rowCount } = await db.owner.query(
    `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                            counterparty, description, status, source, import_batch_id, import_file_id,
                                            import_row, bank_description, review)
     SELECT $1, $2, $3, s.id, $4, 'EUR', $5, 'SYNTH CAFE', 'SYNTH CAFE *0001', 'pending', 'imported', $6, $7, 1,
            'SYNTH CAFE *0001', 'queued'
       FROM accounts.subaccounts s WHERE s.household_id = $1 AND s.account_id = $3 AND s.currency = 'EUR'`,
    [
      pair.householdId,
      id,
      pair.account,
      amount,
      status === "pending" ? "2026-10-10" : "2026-10-11",
      randomUUID(),
      randomUUID(),
    ],
  );
  expect(rowCount).toBe(1);
  if (status === "posted") await ok(pair, "PATCH", `/v1/transactions/${id}`, { status: "posted" });
  return id;
}

/** An account and the bank's −30,00 EUR «Очікує» (`amount`) and «Проведена», a day later. */
async function twoOfBank(amount?: string): Promise<Pair> {
  const userId = randomUUID();
  const { householdId } = await householdSpaces(db).ensureFirstSpace({
    accountId: userId,
    displayName: "Олена Синтетична",
  });
  const created = await ok({ householdId, userId }, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний EUR",
    balance: { amount: "0.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  const space = { householdId, userId, account: created.id as string };
  const pending = await bankRow(space, "pending", amount);
  const posted = await bankRow(space, "posted");
  expect(await balance(space)).toBe("-30");
  return { ...space, pending, posted };
}

const merge = (pair: Pair, side: Side, who?: Who) =>
  call(pair, "POST", `/v1/transactions/${pair[side]}/merge`, { duplicateId: pair[other(side)] }, who);
const get = (pair: Pair, side: Side) => ok(pair, "GET", `/v1/transactions/${pair[side]}`);
const balance = async (space: Omit<Pair, Side>) =>
  (await ok(space, "GET", `/v1/accounts/${space.account}`)).currencies[0].balance.amount as string;
const entries = async (pair: Pair, side: Side) =>
  (await parts.audit.entriesFor(pair.householdId, { type: "transactions.transaction", id: pair[side] }))
    .length;

/** Every stored column of the two rows and how much was audited: equal — nothing was written. */
async function stored(pair: Pair) {
  const { rows } = await db.owner.query(
    `SELECT * FROM transactions.transactions WHERE household_id = $1 ORDER BY id`,
    [pair.householdId],
  );
  return { rows, audited: [await entries(pair, "pending"), await entries(pair, "posted")] };
}

const withoutVersion = (t: Record<string, unknown>) => ({ ...t, version: null });
const expectMerged = async (pair: Pair) => {
  expect(await get(pair, "pending")).toMatchObject({ hidden: true, mergedInto: pair.posted });
  expect(await get(pair, "posted")).toMatchObject({ hidden: false, mergedInto: null });
  expect(await balance(pair)).toBe("-30");
};

describe("FIN-03@poc FR 24: «Об'єднати» of the bank's «Очікує» and «Проведена» ones", () => {
  it.each(SIDES)(
    "called on the %s one — the posted one stays, counted once; «Роз'єднати» gives both back; audited",
    async (side) => {
      const pair = await twoOfBank();
      const before = [await get(pair, "pending"), await get(pair, "posted")];
      const audited = await entries(pair, "pending");

      const res = await merge(pair, side);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ id: pair.posted, mergedDuplicates: [pair.pending] });
      await expectMerged(pair);
      expect(await entries(pair, "pending")).toBe(audited + 1);

      await ok(pair, "DELETE", `/v1/transactions/${pair[side]}/merge`);
      expect([await get(pair, "pending"), await get(pair, "posted")].map(withoutVersion)).toEqual(
        before.map(withoutVersion),
      );
      expect(await balance(pair)).toBe("-30");
      expect(await entries(pair, "pending")).toBe(audited + 2);
    },
  );

  it("EC3: the kept one became «Очікує» after the merge — «Роз'єднати» gives both back, neither in the balance", async () => {
    const pair = await twoOfBank();
    expect((await merge(pair, "pending")).statusCode).toBe(200);
    await ok(pair, "PATCH", `/v1/transactions/${pair.posted}`, { status: "pending" });
    await ok(pair, "DELETE", `/v1/transactions/${pair.pending}/merge`);
    for (const side of SIDES)
      expect(await get(pair, side)).toMatchObject({ hidden: false, mergedInto: null, status: "pending" });
    expect(await balance(pair)).toBe("0");
  });

  it("called from both sides at once — one merge, counted once", async () => {
    const pair = await twoOfBank();
    const answers = await Promise.all([merge(pair, "pending"), merge(pair, "posted")]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    await expectMerged(pair);
  });
});

describe("FIN-03@poc FR 24: a pending one holding an entry that cannot go over is refused from either side", () => {
  const url = (p: Pair) => `/v1/transactions/${p.pending}`;
  const category = async (p: Pair, name: string) =>
    (await ok(p, "GET", "/v1/categories")).groups
      .flatMap((g: { categories: { id: string; name: string }[] }) => g.categories)
      .find((c: { name: string }) => c.name === name).id as string;

  const entered: [string, (p: Pair) => Promise<unknown>, string?][] = [
    ["date", (p) => ok(p, "PATCH", url(p), { date: "2026-10-09" })],
    ["amount", (p) => ok(p, "PATCH", url(p), { amount: { amount: "-30.00", currency: "EUR" } }), "-31.00"],
    [
      "«Це переказ»",
      (p) =>
        db.owner.query(`UPDATE transactions.transactions SET one_sided = 'marked' WHERE id = $1`, [
          p.pending,
        ]),
    ],
    [
      "«Це не переказ»",
      (p) =>
        db.owner.query(`UPDATE transactions.transactions SET one_sided = 'dismissed' WHERE id = $1`, [
          p.pending,
        ]),
    ],
    [
      "confirmed «повернення» pair",
      (p) =>
        db.owner.query(
          `INSERT INTO transfer_matching.refund_pairs (household_id, refund_id, purchase_id) VALUES ($1, $2, $3)`,
          [p.householdId, randomUUID(), p.pending],
        ),
    ],
    [
      "duplicate merged into it",
      async (p) => ok(p, "POST", `${url(p)}/merge`, { duplicateId: await bankRow(p, "pending") }),
    ],
    [
      "regular payment's charge it settles",
      async (p) => {
        const { id } = await ok(p, "POST", "/v1/recurring/payments", {
          type: "expense",
          frequency: "month",
          name: "Спортзал",
          amount: { amount: "400.00", currency: "EUR" },
          anchorDate: "2026-10-05",
        });
        await db.owner.query(`UPDATE recurring.payments SET created_on = '2026-10-01' WHERE id = $1`, [id]);
        await ok(p, "POST", `/v1/recurring/payments/${id}/charges/2026-10-05/settle`, {
          transactionId: p.pending,
        });
      },
    ],
  ];

  describe.each(SIDES)("called on the %s one", (side) => {
    it.each(entered)("%s — 400 on the pending one's field, nothing written", async (name, enter, amount) => {
      const pair = await twoOfBank(amount);
      await enter(pair);
      const before = await stored(pair);
      const res = await merge(pair, side);
      expect(res.statusCode, res.body).toBe(400);
      // Others merged into the duplicate have had their own refusal before FR 24 was built.
      const nested = side === "posted" && name === "duplicate merged into it";
      expect(res.json().errors).toEqual([
        expect.objectContaining({
          path: side === "pending" ? "transactionId" : "duplicateId",
          issue: nested ? "has_duplicates" : "pending",
        }),
      ]);
      expect(await stored(pair)).toEqual(before);
      expect(await balance(pair)).toBe("-30");
    });
  });

  it("the pending one named in capital letters is the same transaction — still refused", async () => {
    const pair = await twoOfBank();
    await db.owner.query(
      `INSERT INTO transfer_matching.refund_pairs (household_id, refund_id, purchase_id) VALUES ($1, $2, $3)`,
      [pair.householdId, randomUUID(), pair.pending],
    );
    const res = await merge({ ...pair, pending: pair.pending.toUpperCase() }, "posted");
    expect(res.statusCode, res.body).toBe(400);
  });

  it("the confirmation of «До розбору» does not refuse; the posted one stays in the queue", async () => {
    const pair = await twoOfBank();
    const { version } = await get(pair, "pending");
    await ok(pair, "POST", `${url(pair)}/review/confirm`, { version });
    expect((await merge(pair, "pending")).statusCode).toBe(200);
    expect(await get(pair, "posted")).toMatchObject({ review: "queued" });
  });

  it("a category no person set (the dictionary's) does not refuse", async () => {
    const pair = await twoOfBank();
    await ok(pair, "PUT", `${url(pair)}/category`, { categoryId: await category(pair, "Кафе і ресторани") });
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET source = 'dictionary' WHERE transaction_id = $1`,
      [pair.pending],
    );
    expect((await merge(pair, "pending")).statusCode).toBe(200);
  });
});

describe("FIN-03@poc «Права доступу»: «Об'єднати» called on the pending one", () => {
  it.each([{ role: "viewer" }, { role: "editor", scoped: true }] as const)(
    "%o — 403, nothing written",
    async (who) => {
      const pair = await twoOfBank();
      const before = await stored(pair);
      expect((await merge(pair, "pending", who)).statusCode).toBe(403);
      expect(await stored(pair)).toEqual(before);
    },
  );

  it("another household — 404; a duplicateId of another household — 400 `not_found`; nothing written", async () => {
    const [mine, foreign] = [await twoOfBank(), await twoOfBank()];
    const before = [await stored(mine), await stored(foreign)];
    const stranger = { ...mine, householdId: foreign.householdId, userId: foreign.userId };
    expect((await merge(stranger, "pending")).statusCode).toBe(404);
    const res = await merge({ ...mine, posted: foreign.posted }, "pending");
    expect(res.statusCode).toBe(400);
    expect(res.json().errors).toEqual([expect.objectContaining({ path: "duplicateId", issue: "not_found" })]);
    expect([await stored(mine), await stored(foreign)]).toEqual(before);
  });
});
