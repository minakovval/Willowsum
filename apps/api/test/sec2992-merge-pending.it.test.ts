import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { personEntriesElsewhere, workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer, WEB } from "./test-server.ts";

/**
 * FIN-03@poc FR 24, FR 11; FIN-03@main-flows FR 4: two bank transactions of one operation, «Очікує» and «Проведена»,
 * merged by «Об'єднати» from either side — the posted one stays, the operation counts once, «Роз'єднати» gives both
 * back; a pending one holding a person's entry is refused as before, so no entry is lost silently. Real API on a real
 * PostgreSQL; every name and amount is synthetic; the clock is fixed.
 */
const NOW = Date.parse("2026-10-17T10:00:00Z");

let db: RealModulesDatabase;
let parts: ReturnType<typeof testParts>;
let app: ReturnType<typeof buildServer>;
let unwired: ReturnType<typeof buildServer>;

type Who = { readonly role?: "viewer" | "editor"; readonly scoped?: boolean };
interface Pair {
  readonly householdId: string;
  readonly userId: string;
  readonly account: string;
  readonly pending: string;
  readonly posted: string;
}
type Side = "pending" | "posted";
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
  // The same API without the port `enteredElsewhere`.
  unwired = testServer(db, {
    accounts: parts.accounts(),
    transactions: parts.transactions({
      categories: parts.categoryDirectory,
      flags: fakeFlags(),
      duplicates: createDuplicateCheck(),
    }),
  });
  await unwired.ready();
});

afterAll(async () => {
  await unwired?.close();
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

describe("FIN-03@poc FR 24: what other modules keep is never lost silently", () => {
  it.each(["pending", "posted"] as const)(
    "the port `enteredElsewhere` not wired, called on the %s one — refused, nothing written",
    async (side) => {
      const pair = await twoOfBank();
      const before = await stored(pair);
      const res = await unwired.inject({
        method: "POST",
        url: `/v1/transactions/${pair[side]}/merge`,
        headers: { origin: WEB, ...principalHeader({ userId: pair.userId, householdId: pair.householdId }) },
        payload: { duplicateId: pair[other(side)] },
      });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toEqual([
        expect.objectContaining({
          path: side === "pending" ? "transactionId" : "duplicateId",
          issue: "pending",
        }),
      ]);
      expect(await stored(pair)).toEqual(before);
    },
  );

  it("a category «з файлу» — merged, and the posted one has it", async () => {
    const pair = await twoOfBank();
    const category = randomUUID();
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'file')`,
      [pair.householdId, pair.pending, category],
    );
    const res = await merge(pair, "pending");
    expect(res.statusCode, res.body).toBe(200);
    const worker = createWorker({
      ...workerQueues(db.databases),
      households: async () => [pair.householdId],
    });
    while ((await worker.tick()) > 0) await worker.idle();
    await worker.stop();
    const { rows } = await db.owner.query(
      `SELECT category_id, source FROM categorization.transaction_categories WHERE transaction_id = $1`,
      [pair.posted],
    );
    expect(rows).toEqual([{ category_id: category, source: "file" }]);
  });
});
