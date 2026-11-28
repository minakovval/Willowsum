import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { leakText } from "./leak-text.ts";
import { createAccountsHandOffRecovery } from "../src/modules/accounts/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import {
  createTransactionMergeTransactions,
  createTransactionPendingPostings,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";

/**
 * FIN-12@PoC FR 12, AC8, AC20, EC2 («Об'єднати з іншим рахунком») on a real PostgreSQL through the real API, with the
 * real accounts, transactions and ledger modules as main.ts wires them: the merged account's transactions move to the
 * kept one with deduplication by date, amount and description; the opening balance by the user's choice (by source,
 * or by role for two of one source — owner decision 2026-11-28, 1 а); transfers move with the account, one between the
 * two stops being a transfer with a warning (2 а); the merged account leaves the list. Balances from the journal.
 * Synthetic data only; the API's clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;
/** When true, the route's own run of a merge hand-off fails (as a crash would): the job stays for the worker. */
let deferMoves = false;
function deferrable<T extends { move: (...a: never[]) => Promise<unknown> }>(m: T): T {
  return {
    ...m,
    move: (async (...a: Parameters<T["move"]>) => {
      if (deferMoves) throw new Error("synthetic crash");
      return (m.move as (...x: unknown[]) => Promise<unknown>)(...a);
    }) as T["move"],
  };
}

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "POST" | "GET" | "DELETE" | "PATCH",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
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

/** The worker as main.ts wires it, until nothing is due. */
async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({
    ...workerQueues(db.databases),
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 8; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

/** A current account in EUR with the opening balance `opening` on `date`; `import` — as one an import created. */
async function account(
  space: Space,
  opening: string,
  source: "manual" | "import" = "manual",
  date = "2026-01-01",
): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: source === "import" ? "monobank Чорна (імпорт)" : "monobank Чорна",
    balance: { amount: opening, currency: "EUR" },
    balanceDate: date,
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  if (source === "import")
    await db.owner.query(
      `UPDATE accounts.accounts SET source = 'import' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
  await runWorker(space.householdId);
  return id;
}

async function transaction(
  space: Space,
  accountId: string,
  amount: string,
  description: string,
  date = "2026-10-03",
): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: "Синтетичний магазин",
    description,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function transfer(space: Space, fromAccountId: string, toAccountId: string, amount: string) {
  const res = await call(space, "POST", "/v1/transactions/transfers", {
    fromAccountId,
    toAccountId,
    amount: { amount, currency: "EUR" },
    date: "2026-10-05",
    description: "Синтетичний переказ",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { outflow: { id: string }; inflow: { id: string } };
}

/** The account's EUR balance today and its opening balance, as the journal has them. */
async function balances(space: Space, accountId: string) {
  const { rows } = await db.owner.query<{ id: string; sub: string }>(
    `SELECT ledger_account_id AS id, id AS sub FROM accounts.subaccounts WHERE household_id = $1 AND account_id = $2`,
    [space.householdId, accountId],
  );
  const balance = await ledger.balanceAt(space.householdId, rows[0]!.id, "2026-11-20");
  const openings = await ledger.liveEntries(
    space.householdId,
    { module: "accounts", id: rows[0]!.sub },
    "opening-balance",
  );
  const opening = openings
    .flatMap((e) => e.postings)
    .find((p) => p.debitAccountId === rows[0]!.id || p.creditAccountId === rows[0]!.id);
  const signed = opening
    ? opening.debitAccountId === rows[0]!.id
      ? opening.amount
      : opening.amount.negated()
    : null;
  return { balance: balance.toDecimalString(), opening: signed?.toDecimalString() ?? "0" };
}

const listed = async (space: Space) =>
  ((await call(space, "GET", "/v1/accounts?includeClosed=true")).json().items as { id: string }[]).map(
    (a) => a.id,
  );

const merge = (space: Space, keptId: string, body: Record<string, unknown>) =>
  call(space, "POST", `/v1/accounts/${keptId}/merge`, body);

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [
            createTransactionPendingPostings(db.databases.for("transactions"), { accounts, ledger, audit }),
          ],
          mergeTransactions: [
            deferrable(
              createTransactionMergeTransactions(db.databases.for("transactions"), {
                accounts,
                ledger,
                audit,
              }),
            ),
          ],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          rates: (requests) => fx.rates(requests),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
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

const jobs = async (householdId: string) =>
  (
    await db.owner.query<{ state: string }>(
      `SELECT state FROM accounts.jobs WHERE household_id = $1 AND payload->>'kind' = 'merged' ORDER BY created_at`,
      [householdId],
    )
  ).rows.map((r) => r.state);

/** A merge whose hand-off failed in the request (a crash): the job is left for the worker. */
async function pendingMerge(
  space: Space,
  keptId: string,
  mergedId: string,
  body: Record<string, unknown> = {},
) {
  deferMoves = true;
  try {
    const res = await merge(space, keptId, { mergeAccountId: mergedId, ...body });
    expect(res.statusCode, res.body).toBe(200);
  } finally {
    deferMoves = false;
  }
  expect(await jobs(space.householdId)).not.toContain("done");
}

describe("pr781-sec: merge security probes", () => {
  it("pr781-sec P1: a scoped member gets the same 403 for an own, an unknown and another space's account (no existence signal)", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const theirs = await account(stranger, "777.00");
    const scoped = { role: "editor", scoped: true };
    const answers = [];
    for (const [k, m] of [
      [kept, dup],
      [kept, randomUUID()],
      [randomUUID(), dup],
      [theirs, kept],
      [kept, theirs],
    ] as const) {
      const res = await call(space, "POST", `/v1/accounts/${k}/merge`, { mergeAccountId: m }, scoped);
      expect(leakText(res.body)).not.toContain(theirs);
      expect(leakText(res.body)).not.toContain("777");
      answers.push([res.statusCode, res.json().code]);
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]![0]).toBe(403);
    expect(await listed(space)).toEqual(expect.arrayContaining([kept, dup]));
  });

  it("pr781-sec P2: another space's account and an unknown id answer alike, and no error body names an id", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const kept = await account(space, "1000.00");
    const theirs = await account(stranger, "777.00");
    const unknown = randomUUID();
    const a = await merge(space, kept, { mergeAccountId: theirs });
    const b = await merge(space, kept, { mergeAccountId: unknown });
    expect([a.statusCode, a.json().errors]).toEqual([b.statusCode, b.json().errors]);
    const c = await merge(space, theirs, { mergeAccountId: kept });
    const d = await merge(space, unknown, { mergeAccountId: kept });
    expect([c.statusCode, c.json().code]).toEqual([d.statusCode, d.json().code]);
    for (const r of [a, b, c, d]) {
      expect(leakText(r.body)).not.toContain(theirs);
      expect(leakText(r.body)).not.toContain(unknown);
      expect(leakText(r.body)).not.toContain(kept);
    }
    // The stranger's ledger and audit untouched.
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.entries WHERE household_id = $1 AND changes::text LIKE '%mergedAccountId%'`,
      [stranger.householdId],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("pr781-sec P3: a merged account cannot be kept or merged again; a closed one cannot be merged", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const third = await account(space, "1000.00");
    const old = await account(space, "0.00");
    expect((await merge(space, kept, { mergeAccountId: dup })).statusCode).toBe(200);
    await runWorker(space.householdId);
    const intoMerged = await merge(space, dup, { mergeAccountId: third });
    expect(intoMerged.statusCode, intoMerged.body).toBe(409);
    const mergedAgain = await merge(space, third, { mergeAccountId: dup });
    expect(mergedAgain.statusCode, mergedAgain.body).toBe(400);
    const closed = await call(space, "POST", `/v1/accounts/${old}/close`, {
      closedOn: "2026-11-20",
      settlement: { kind: "adjustment" },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    expect((await merge(space, kept, { mergeAccountId: old })).statusCode).toBe(400);
    expect((await balances(space, kept)).balance).toBe("1000");
    expect((await balances(space, third)).balance).toBe("1000");
  });

  it("pr781-sec P4: A into B and B into A at once — one wins, no deadlock, money kept", async () => {
    const space = await newSpace();
    const a = await account(space, "100.00");
    const b = await account(space, "100.00", "import");
    await transaction(space, a, "-10.00", "ATB");
    await transaction(space, b, "-20.00", "Silpo");
    const [x, y] = await Promise.all([
      merge(space, a, { mergeAccountId: b }),
      merge(space, b, { mergeAccountId: a }),
    ]);
    expect([x.statusCode, y.statusCode].sort()).toEqual([200, 409]);
    await runWorker(space.householdId);
    const winner = x.statusCode === 200 ? a : b;
    const loser = winner === a ? b : a;
    expect((await balances(space, winner)).balance).toBe("70");
    expect((await balances(space, loser)).balance).toBe("0");
  });

  it("pr781-sec P4b: many opposite merges at once — each pair one 200 and one refusal, never a server error", async () => {
    const space = await newSpace();
    const pairs: [string, string][] = [];
    for (let i = 0; i < 4; i++) {
      const a = await account(space, "100.00");
      const b = await account(space, "100.00", "import");
      await transaction(space, a, "-10.00", "ATB");
      await transaction(space, b, "-20.00", "Silpo");
      pairs.push([a, b]);
    }
    const res = await Promise.all(
      pairs.flatMap(([a, b]) => [
        merge(space, a, { mergeAccountId: b }),
        merge(space, b, { mergeAccountId: a }),
      ]),
    );
    for (let i = 0; i < pairs.length; i++)
      expect([res[2 * i]!.statusCode, res[2 * i + 1]!.statusCode].sort()).toEqual([200, 409]);
    await runWorker(space.householdId);
    for (const [i, [a, b]] of pairs.entries()) {
      const winner = res[2 * i]!.statusCode === 200 ? a : b;
      expect((await balances(space, winner)).balance).toBe("70");
    }
  });

  it("pr781-sec P5: totals before and after for every opening choice with equal openings (no choice needed) and a dissolved transfer", async () => {
    for (const choice of [undefined, "kept", "merged", "sum"] as const) {
      const space = await newSpace();
      const kept = await account(space, "300.00");
      const dup = await account(space, "300.00");
      await transfer(space, kept, dup, "25.00");
      await transaction(space, dup, "-5.00", "ATB");
      const res = await merge(space, kept, {
        mergeAccountId: dup,
        ...(choice ? { openingBalance: choice } : {}),
      });
      expect(res.statusCode, res.body).toBe(200);
      await runWorker(space.householdId);
      const expected = choice === "sum" ? "595" : "295";
      expect([choice, (await balances(space, kept)).balance]).toEqual([choice, expected]);
      expect((await balances(space, dup)).balance).toBe("0");
    }
  });

  it("pr781-sec P10: one pass of the transactions move puts both sides of an internal transfer on the kept account", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const pair = await transfer(space, dup, kept, "50.00");
    const sub = async (id: string) =>
      (
        await db.owner.query<{ id: string }>(
          `SELECT id FROM accounts.subaccounts WHERE household_id = $1 AND account_id = $2`,
          [space.householdId, id],
        )
      ).rows[0]!.id;
    const mover = createTransactionMergeTransactions(db.databases.for("transactions"), {
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger,
      audit,
    });
    const done = await mover.move(space.householdId, {
      fromAccountId: dup,
      toAccountId: kept,
      subaccounts: [{ currency: "EUR", from: await sub(dup), to: await sub(kept) }],
      actorAccountId: space.accountId,
    });
    expect(done.dissolved).toBe(1);
    const { rows } = await db.owner.query<{ id: string; account_id: string }>(
      `SELECT id, account_id FROM transactions.transactions WHERE household_id = $1 AND id = ANY($2::uuid[])`,
      [space.householdId, [pair.outflow.id, pair.inflow.id]],
    );
    expect(rows.map((r) => r.account_id)).toEqual([kept, kept]);
  });

  it("pr781-sec P6: a dead merge job blocks a closing; the daily recovery puts it back and the worker finishes it", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    await transaction(space, dup, "-30.00", "ATB");
    await pendingMerge(space, kept, dup);
    await db.owner.query(
      `UPDATE accounts.jobs SET state = 'dead' WHERE household_id = $1 AND payload->>'kind' = 'merged'`,
      [space.householdId],
    );
    const close = () =>
      call(space, "POST", `/v1/accounts/${kept}/close`, {
        closedOn: "2026-11-20",
        settlement: { kind: "adjustment" },
      });
    const early = await close();
    expect(early.statusCode, early.body).toBe(409);
    expect(leakText(early.body)).not.toContain(dup);
    const recovery = createAccountsHandOffRecovery(db.databases.for("accounts"), async () => [
      space.householdId,
    ]);
    expect(await recovery.run()).toBeGreaterThanOrEqual(1);
    await runWorker(space.householdId);
    expect(await jobs(space.householdId)).toEqual(["done"]);
    expect((await balances(space, kept)).balance).toBe("970");
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.entries WHERE household_id = $1 AND entity_id = $2 AND changes::text LIKE '%mergedAccountId%'`,
      [space.householdId, kept],
    );
    expect(rows[0]!.n).toBe(1);
    expect((await close()).statusCode).not.toBe(409);
  });

  it("pr781-sec P7: while a merge hand-off is pending, merging the kept account onward is refused (pending guard)", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const third = await account(space, "1000.00");
    await transaction(space, dup, "-30.00", "ATB");
    await pendingMerge(space, kept, dup);
    const onward = await merge(space, third, { mergeAccountId: kept });
    expect(onward.statusCode, onward.body).toBe(409);
    await runWorker(space.householdId);
    expect((await balances(space, kept)).balance).toBe("970");
  });

  it("pr781-sec N2: while a merge hand-off is pending, a kind change of the kept account is refused; after the hand-off it is allowed", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    await pendingMerge(space, kept, dup);
    const early = await call(space, "PATCH", `/v1/accounts/${kept}`, { kind: "savings" });
    expect(early.statusCode, early.body).toBe(409);
    expect(early.json().code).toBe("ACCOUNT_POSTINGS_PENDING");
    await runWorker(space.householdId);
    const late = await call(space, "PATCH", `/v1/accounts/${kept}`, { kind: "savings" });
    expect(late.statusCode, late.body).toBe(200);
  });

  it("pr781-sec P8: while a merge hand-off is pending, the kept account's wallet the merge moves into cannot be removed", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    for (const id of [kept, dup]) {
      const w = await call(space, "POST", `/v1/accounts/${id}/wallets`, {
        balance: { amount: "0.00", currency: "USD" },
        balanceDate: "2026-01-01",
      });
      expect(w.statusCode, w.body).toBe(200);
    }
    await runWorker(space.householdId);
    const usd = await call(space, "POST", "/v1/transactions", {
      accountId: dup,
      amount: { amount: "-7.00", currency: "USD" },
      date: "2026-10-03",
      counterparty: "Синтетичний магазин",
      description: "USD",
    });
    expect(usd.statusCode, usd.body).toBe(201);
    await pendingMerge(space, kept, dup);
    const removed = await call(space, "DELETE", `/v1/accounts/${kept}/wallets/USD`);
    expect(removed.statusCode, removed.body).toBe(409);
  });

  it("pr781-sec P9: a merged account cannot be reopened (answers a refusal, not a server error)", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    expect((await merge(space, kept, { mergeAccountId: dup })).statusCode).toBe(200);
    await runWorker(space.householdId);
    const res = await call(space, "POST", `/v1/accounts/${dup}/reopen`);
    expect(res.statusCode, res.body).toBeLessThan(500);
    expect(res.statusCode, res.body).not.toBe(200);
  });

  it("pr781-sec P11: the pending-merge guards hold for an account id written in upper case (kind, wallet, closing)", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const w = await call(space, "POST", `/v1/accounts/${kept}/wallets`, {
      balance: { amount: "0.00", currency: "USD" },
      balanceDate: "2026-01-01",
    });
    expect(w.statusCode, w.body).toBe(200);
    await runWorker(space.householdId);
    await pendingMerge(space, kept, dup);
    const id = kept.toUpperCase();
    const kind = await call(space, "PATCH", `/v1/accounts/${id}`, { kind: "savings" });
    expect(kind.statusCode, kind.body).toBe(409);
    const wallet = await call(space, "DELETE", `/v1/accounts/${id}/wallets/USD`);
    expect(wallet.statusCode, wallet.body).toBe(409);
    const close = await call(space, "POST", `/v1/accounts/${id}/close`, {
      closedOn: "2026-11-20",
      settlement: { kind: "adjustment" },
    });
    expect(close.statusCode, close.body).toBe(409);
    await runWorker(space.householdId);
    expect((await balances(space, kept)).balance).toBe("1000");
  });

  it("pr781-sec P12: without the column's constraints, every merged account stays closed and points at an account of its own space", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    expect((await merge(space, kept.toUpperCase(), { mergeAccountId: dup.toUpperCase() })).statusCode).toBe(
      200,
    );
    await runWorker(space.householdId);
    const reopen = await call(space, "POST", `/v1/accounts/${dup.toUpperCase()}/reopen`);
    expect(reopen.statusCode, reopen.body).toBe(409);
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM accounts.accounts a
        WHERE a.merged_into IS NOT NULL AND (a.status <> 'closed' OR a.merged_into = a.id OR NOT EXISTS (
          SELECT 1 FROM accounts.accounts k WHERE k.household_id = a.household_id AND k.id = a.merged_into))`,
    );
    expect(rows[0]!.n).toBe(0);
  });
});
