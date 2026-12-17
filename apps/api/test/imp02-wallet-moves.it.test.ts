import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  type MergeTransactions,
} from "../src/modules/accounts/index.ts";
import {
  createTransactionMergeTransactions,
  createTransactionPendingPostings,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";

/**
 * IMP-02@main-flows FR 2, AC2 (issue #1772): «Винести в окремий рахунок», «Приєднати рахунок як гаманець» and «Скасувати»
 * (7 days) on a real PostgreSQL through the real API, with the real accounts, transactions and ledger modules as main.ts
 * wires them. The wallet keeps its ledger account, so the journal is not touched and every balance stays what it was, in
 * minor units, in both currencies. Synthetic data only; the accounts' clock is the test's.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

let clock = NOW;
let moveDown = false;
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

type Principal = { role?: string; scoped?: boolean };
function call(space: Space, method: "POST" | "GET", url: string, body?: unknown, principal: Principal = {}) {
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

/** «Wise»: EUR main with 1 000,00 and a PLN wallet with 4 000,00 (both opened 2026-01-01). */
async function wise(space: Space, extra = true): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Wise",
    balance: { amount: "1000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
    ...(extra ? { extraCurrencies: [{ amount: "4000.00", currency: "PLN", date: "2026-01-01" }] } : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function plnAccount(space: Space, name: string, amount = "250.00", code = "PLN"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name,
    balance: { amount, currency: code },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function transaction(space: Space, accountId: string, amount: string, currency: string, n: number) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date: "2026-10-03",
    counterparty: "Синтетичний магазин",
    description: `покупка ${n}`,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** The account's wallets as the accounts table has them. */
async function wallets(space: Space, accountId: string) {
  const { rows } = await db.owner.query<{ id: string; currency: string; position: number; ledger: string }>(
    `SELECT id, currency, position, ledger_account_id AS ledger FROM accounts.subaccounts
      WHERE household_id = $1 AND account_id = $2 ORDER BY position`,
    [space.householdId, accountId],
  );
  return rows;
}

/** The wallet's balance in the journal, as a decimal string (the amount in minor units made readable). */
async function balance(space: Space, ledgerAccountId: string): Promise<string> {
  return (await ledger.balanceAt(space.householdId, ledgerAccountId, "2026-11-20")).toDecimalString();
}

async function txRows(space: Space, accountId: string, currency: string) {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND account_id = $2 AND currency = $3`,
    [space.householdId, accountId, currency],
  );
  return rows.map((r) => r.id);
}

const accountStatus = async (space: Space, id: string) =>
  (
    await db.owner.query<{ status: string }>(
      `SELECT status FROM accounts.accounts WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    )
  ).rows[0]!.status;

const journalSize = async (householdId: string) =>
  (
    await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ledger.entries WHERE household_id = $1`,
      [householdId],
    )
  ).rows[0]!.n;

const split = (space: Space, id: string, code: string, principal?: Principal) =>
  call(space, "POST", `/v1/accounts/${id}/wallets/${code}/split`, undefined, principal);
const join = (space: Space, id: string, other: string, principal?: Principal) =>
  call(space, "POST", `/v1/accounts/${id}/join`, { accountId: other }, principal);
const undo = (space: Space, moveId: string, principal?: Principal) =>
  call(space, "POST", `/v1/accounts/wallet-moves/${moveId}/undo`, undefined, principal);
const listed = async (space: Space) =>
  ((await call(space, "GET", "/v1/accounts")).json().items as { id: string }[]).map((a) => a.id);

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const moving = createTransactionMergeTransactions(db.databases.for("transactions"), {
    accounts,
    ledger,
    audit,
  });
  const flaky: MergeTransactions = {
    ...moving,
    moveWallet: (...args) =>
      moveDown ? Promise.reject(new Error("the transactions module is down")) : moving.moveWallet(...args),
  };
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
          mergeTransactions: [flaky],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => clock },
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

beforeEach(() => {
  clock = NOW;
  moveDown = false;
});

describe("IMP-02@main-flows FR 2: «Винести в окремий рахунок»", () => {
  it("IMP-02@main-flows AC2: «Wise» with a PLN wallet of 12 transactions — «Wise · PLN» has the 12 transactions and the same balance, «Wise» keeps one currency", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const [eur, pln] = await wallets(space, id);
    for (let n = 1; n <= 12; n++) await transaction(space, id, "-12.34", "PLN", n);
    await transaction(space, id, "-5.00", "EUR", 13);
    await runWorker(space.householdId);
    const before = { eur: await balance(space, eur!.ledger), pln: await balance(space, pln!.ledger) };
    // 4 000,00 − 12 × 12,34 = 3 851,92 and 1 000,00 − 5,00 = 995,00, to the minor unit.
    expect(before).toEqual({ eur: "995", pln: "3851.92" });
    const entries = await journalSize(space.householdId);

    const res = await split(space, id, "PLN");
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.account).toMatchObject({ name: "Wise · PLN", kind: "current", status: "active" });
    expect(body.account.currencies).toHaveLength(1);
    expect(body.account.currencies[0].currency).toBe("PLN");
    expect(body.source.currencies.map((c: { currency: string }) => c.currency)).toEqual(["EUR"]);
    expect(body.undoableUntil).toBe(new Date(NOW + 7 * DAY).toISOString());
    await runWorker(space.householdId);

    const [moved] = await wallets(space, body.account.id);
    expect(moved).toMatchObject({ id: pln!.id, ledger: pln!.ledger, position: 0 });
    expect(await txRows(space, body.account.id, "PLN")).toHaveLength(12);
    expect(await txRows(space, id, "PLN")).toHaveLength(0);
    expect(await txRows(space, id, "EUR")).toHaveLength(1);
    expect({ eur: await balance(space, eur!.ledger), pln: await balance(space, moved!.ledger) }).toEqual(
      before,
    );
    // The journal is not touched: nothing moved, nothing posted.
    expect(await journalSize(space.householdId)).toBe(entries);
    expect(
      (await call(space, "GET", `/v1/accounts/${body.account.id}`)).json().currencies[0].balance,
    ).toEqual({
      amount: "3851.92",
      currency: "PLN",
    });
    expect(await listed(space)).toEqual(expect.arrayContaining([id, body.account.id]));
    for (const accountId of [id, body.account.id])
      expect(
        (await audit.entriesFor(space.householdId, { type: "accounts.account", id: accountId })).some(
          (e) => e.action === "update" && e.changes.some((c) => c.field === "wallets.PLN.account"),
        ),
      ).toBe(true);
  });

  it("IMP-02@main-flows FR 2: a transfer to the wallet from another account stays a transfer, now to the new account", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const other = await plnAccount(space, "Готівка PLN");
    const res = await call(space, "POST", "/v1/transactions/transfers", {
      fromAccountId: other,
      toAccountId: id,
      amount: { amount: "20.00", currency: "PLN" },
      received: { amount: "20.00", currency: "PLN" },
      date: "2026-10-05",
      description: "Синтетичний переказ",
    });
    expect(res.statusCode, res.body).toBe(201);
    const { outflow, inflow } = res.json() as { outflow: { id: string }; inflow: { id: string } };
    const out = await split(space, id, "PLN");
    expect(out.statusCode, out.body).toBe(200);
    await runWorker(space.householdId);
    const get = async (tid: string) => (await call(space, "GET", `/v1/transactions/${tid}`)).json();
    expect((await get(outflow.id)).accountId).toBe(other);
    expect((await get(inflow.id)).accountId).toBe(out.json().account.id);
    expect((await get(inflow.id)).transfer).not.toBeNull();
  });

  it("IMP-02@main-flows FR 2: the main wallet and an account with one currency have nothing to split", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const single = await wise(space, false);
    expect([
      (await split(space, id, "EUR")).statusCode,
      (await split(space, single, "EUR")).statusCode,
    ]).toEqual([409, 409]);
    expect((await split(space, id, "UAH")).statusCode).toBe(404);
    expect((await split(space, randomUUID(), "PLN")).statusCode).toBe(404);
    expect(await wallets(space, id)).toHaveLength(2);
  });

  it("IMP-02@main-flows FR 2: a non-current account has no wallets to split", async () => {
    const space = await newSpace();
    const id = await wise(space);
    await db.owner.query(
      `UPDATE accounts.accounts SET kind = 'savings' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    const res = await split(space, id, "PLN");
    expect([res.statusCode, res.json().code]).toEqual([400, "VALIDATION_FAILED"]);
  });

  it("IMP-02@main-flows FR 2: a closed account is not split", async () => {
    const space = await newSpace();
    const id = await wise(space);
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-01' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    expect([(await split(space, id, "PLN")).json().code]).toEqual(["ACCOUNT_CLOSED"]);
  });

  it("IMP-02@main-flows FR 2: two simultaneous splits of one wallet make one account", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const [a, b] = await Promise.all([split(space, id, "PLN"), split(space, id, "PLN")]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 404]);
    await runWorker(space.householdId);
    expect((await listed(space)).length).toBe(2);
  });

  it("IMP-02@main-flows FR 2: a split whose transactions could not move yet answers, and the worker finishes it after an undo too", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const tx = await transaction(space, id, "-12.34", "PLN", 1);
    moveDown = true;
    const res = await split(space, id, "PLN");
    expect(res.statusCode, res.body).toBe(200);
    const newId = res.json().account.id as string;
    expect((await call(space, "GET", `/v1/transactions/${tx}`)).json().accountId).toBe(id);
    // The undo does not wait for the transactions: the hand-off follows the wallet to wherever it is when it runs.
    const back = await undo(space, res.json().moveId);
    expect(back.statusCode, back.body).toBe(200);
    moveDown = false;
    await runWorker(space.householdId);
    expect((await call(space, "GET", `/v1/transactions/${tx}`)).json().accountId).toBe(id);
    expect(await txRows(space, newId, "PLN")).toHaveLength(0);
  });
});

describe("IMP-02@main-flows FR 2: «Скасувати» within 7 days", () => {
  it("IMP-02@main-flows FR 2: the undo gives back the exact previous state — wallet, position, transactions made since, balances", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const [eur, pln] = await wallets(space, id);
    for (let n = 1; n <= 3; n++) await transaction(space, id, "-10.10", "PLN", n);
    const res = await split(space, id, "PLN");
    const newId = res.json().account.id as string;
    await runWorker(space.householdId);
    const later = await transaction(space, newId, "-1.01", "PLN", 4);

    clock = NOW + 7 * DAY;
    const back = await undo(space, res.json().moveId);
    expect(back.statusCode, back.body).toBe(200);
    await runWorker(space.householdId);
    expect(back.json().id).toBe(id);
    expect(await wallets(space, id)).toEqual([eur, pln]);
    expect(await txRows(space, id, "PLN")).toHaveLength(4);
    expect((await call(space, "GET", `/v1/transactions/${later}`)).json().accountId).toBe(id);
    expect(await balance(space, pln!.ledger)).toBe("3968.69");
    expect(await balance(space, eur!.ledger)).toBe("1000");
    expect(await listed(space)).toEqual([id]);
    expect((await call(space, "GET", `/v1/accounts/${newId}`)).statusCode).toBe(404);
    expect(await accountStatus(space, newId)).toBe("closed");
  });

  it("IMP-02@main-flows FR 2: after 7 days the undo is refused, nothing is written", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const res = await split(space, id, "PLN");
    await runWorker(space.householdId);
    clock = NOW + 7 * DAY + 1;
    const late = await undo(space, res.json().moveId);
    expect([late.statusCode, late.json().code]).toEqual([409, "ACCOUNT_WALLET_MOVE_EXPIRED"]);
    expect(await wallets(space, id)).toHaveLength(1);
    expect(await wallets(space, res.json().account.id)).toHaveLength(1);
  });

  it("IMP-02@main-flows FR 2: a move is undone once, and not after the new account was changed", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const first = await split(space, id, "PLN");
    await runWorker(space.householdId);
    expect((await undo(space, first.json().moveId)).statusCode).toBe(200);
    await runWorker(space.householdId);
    const again = await undo(space, first.json().moveId);
    expect([again.statusCode, again.json().code]).toEqual([409, "ACCOUNT_WALLET_MOVE_NOT_UNDOABLE"]);

    const second = await split(space, id, "PLN");
    await runWorker(space.householdId);
    const added = await call(space, "POST", `/v1/accounts/${second.json().account.id}/wallets`, {
      balance: { amount: "1.00", currency: "USD" },
      balanceDate: "2026-11-01",
    });
    expect(added.statusCode, added.body).toBe(200);
    await runWorker(space.householdId);
    const refused = await undo(space, second.json().moveId);
    expect([refused.statusCode, refused.json().code]).toEqual([409, "ACCOUNT_WALLET_MOVE_NOT_UNDOABLE"]);
    expect((await undo(space, randomUUID())).statusCode).toBe(404);
  });

  it("IMP-02@main-flows FR 2: another space's move is not found", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const id = await wise(space);
    const res = await split(space, id, "PLN");
    expect((await undo(stranger, res.json().moveId)).statusCode).toBe(404);
    expect((await split(stranger, id, "PLN")).statusCode).toBe(404);
  });
});

describe("IMP-02@main-flows FR 2: the permission of a wallet move (#1855 follow-up)", () => {
  it("IMP-02@main-flows FR 2: «Винести в окремий рахунок» makes an account, so it needs `accounts.create` — an Editor gets 403 and nothing is made; the Owner gets 200", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const before = await wallets(space, id);
    const refused = await split(space, id, "PLN", { role: "editor" });
    expect(refused.statusCode, refused.body).toBe(403);
    expect(await wallets(space, id)).toEqual(before);
    const ok = await split(space, id, "PLN", { role: "owner" });
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it("IMP-02@main-flows FR 2: join and undo make no account — an Editor (data write, no `accounts.create`) may join and undo; a Viewer may not", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const split1 = await split(space, id, "PLN");
    expect(split1.statusCode, split1.body).toBe(200);
    expect((await undo(space, split1.json().moveId, { role: "viewer" })).statusCode).toBe(403);
    const undone = await undo(space, split1.json().moveId, { role: "editor" });
    expect(undone.statusCode, undone.body).toBe(200);

    const target = await wise(space, false);
    const other = await plnAccount(space, "Готівка PLN", "250.00");
    expect((await join(space, target, other, { role: "viewer" })).statusCode).toBe(403);
    const joined = await join(space, target, other, { role: "editor" });
    expect(joined.statusCode, joined.body).toBe(200);
  });
});

describe("IMP-02@main-flows FR 2: «Приєднати рахунок як гаманець»", () => {
  it("IMP-02@main-flows FR 2: a PLN account joins «Wise» as a wallet with its transactions and balance; it is closed", async () => {
    const space = await newSpace();
    const id = await wise(space, false);
    const other = await plnAccount(space, "Готівка PLN", "250.00");
    const [otherWallet] = await wallets(space, other);
    await transaction(space, other, "-12.34", "PLN", 1);
    await transaction(space, other, "-0.66", "PLN", 2);
    await runWorker(space.householdId);

    const res = await join(space, id, other);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect(res.json().currencies.map((c: { currency: string }) => c.currency)).toEqual(["EUR", "PLN"]);
    expect(res.json().currencies[1].balance).toEqual({ amount: "237", currency: "PLN" });
    expect((await wallets(space, id)).map((w) => [w.currency, w.position])).toEqual([
      ["EUR", 0],
      ["PLN", 1],
    ]);
    expect(await txRows(space, id, "PLN")).toHaveLength(2);
    expect(await balance(space, otherWallet!.ledger)).toBe("237");
    expect(await listed(space)).toEqual([id]);
    expect(await accountStatus(space, other)).toBe("closed");
    // A join is not undone by the move's undo (nothing in the text asks for it).
    const { rows } = await db.owner.query<{ id: string }>(
      `SELECT id FROM accounts.wallet_moves WHERE household_id = $1 AND kind = 'join'`,
      [space.householdId],
    );
    expect((await undo(space, rows[0]!.id)).json().code).toBe("ACCOUNT_WALLET_MOVE_NOT_UNDOABLE");
  });

  it("IMP-02@main-flows FR 2: two accounts of one currency, an account with several, the same account or another space's are refused", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const id = await wise(space, false);
    const eurToo = await wise(space, false);
    const multi = await wise(space);
    const foreign = await plnAccount(stranger, "Чужий PLN");
    const codes = async (other: string) => {
      const res = await join(space, id, other);
      return [res.statusCode, res.json().errors?.[0]?.issue];
    };
    expect(await codes(eurToo)).toEqual([400, "same_currency"]);
    expect(await codes(multi)).toEqual([400, "multi_currency"]);
    expect(await codes(id)).toEqual([400, "same_account"]);
    expect(await codes(foreign)).toEqual([400, "not_found"]);
    expect((await join(space, randomUUID(), eurToo)).statusCode).toBe(404);
    expect(await wallets(space, id)).toHaveLength(1);
  });

  it("IMP-02@main-flows FR 2: accounts with different owners are not joined", async () => {
    const space = await newSpace();
    const id = await wise(space, false);
    const other = await plnAccount(space, "Спільний PLN");
    await db.owner.query(
      `UPDATE accounts.account_owners SET share = 50 WHERE household_id = $1 AND account_id = $2`,
      [space.householdId, other],
    );
    const res = await join(space, id, other);
    expect([res.statusCode, res.json().errors?.[0]?.issue]).toEqual([400, "owners_differ"]);
  });

  it("IMP-02@main-flows FR 2: a closed account is not joined", async () => {
    const space = await newSpace();
    const id = await wise(space, false);
    const other = await plnAccount(space, "Закритий PLN");
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-01' WHERE household_id = $1 AND id = $2`,
      [space.householdId, other],
    );
    expect((await join(space, id, other)).json().code).toBe("ACCOUNT_CLOSED");
  });
});

describe("IMP-02@main-flows FR 2: who may move a wallet", () => {
  it("IMP-02@main-flows FR 2: Owner, Admin and Editor may; Viewer, advisor and a scoped member may not, and learn nothing", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const other = await plnAccount(space, "Запасний PLN");
    const principals: Principal[] = [
      { role: "viewer", scoped: false },
      { role: "advisor", scoped: false },
      { role: "owner", scoped: true },
      { role: "admin", scoped: true },
      { role: "editor", scoped: true },
      { role: "viewer", scoped: true },
    ];
    for (const principal of principals) {
      const results = [
        (await split(space, id, "PLN", principal)).statusCode,
        (await join(space, id, other, principal)).statusCode,
        (await undo(space, randomUUID(), principal)).statusCode,
      ];
      expect([principal, results]).toEqual([principal, [403, 403, 403]]);
    }
    expect(await wallets(space, id)).toHaveLength(2);
    // Every role that writes may.
    for (const role of ["owner", "admin", "editor"] as const) {
      const space2 = await newSpace();
      const wiseId = await wise(space2);
      const otherId = await plnAccount(space2, "Запасний USD", "250.00", "USD");
      // The split makes an account: `accounts.create` (Owner, Admin); undo and join make none: every role that writes.
      const out = await split(space2, wiseId, "PLN", { role });
      expect([role, out.statusCode]).toEqual([role, role === "editor" ? 403 : 200]);
      if (role === "editor") {
        const made = await split(space2, wiseId, "PLN");
        expect([role, (await undo(space2, made.json().moveId, { role })).statusCode]).toEqual([role, 200]);
        expect([role, (await join(space2, wiseId, otherId, { role })).statusCode]).toEqual([role, 200]);
        continue;
      }
      expect([role, (await undo(space2, out.json().moveId, { role })).statusCode]).toEqual([role, 200]);
      expect([role, (await join(space2, wiseId, otherId, { role })).statusCode]).toEqual([role, 200]);
    }
  });
});

/** A merge of the account whose hand-off has not finished (a dead job keeps it pending; the worker never takes it). */
async function pendingMerge(space: Space, accountId: string) {
  await db.owner.query(
    `INSERT INTO accounts.jobs (household_id, name, dedupe_key, payload, state)
     VALUES ($1, 'accounts.hand-off', $2, $3, 'dead')`,
    [
      space.householdId,
      randomUUID(),
      JSON.stringify({ kind: "merged", accountId, mergedAccountId: randomUUID() }),
    ],
  );
}

const owners = async (space: Space, accountId: string) =>
  (
    await db.owner.query<{ o: string }>(
      `SELECT owner_account_id::text || '|' || share::text AS o FROM accounts.account_owners
        WHERE household_id = $1 AND account_id = $2 ORDER BY 1`,
      [space.householdId, accountId],
    )
  ).rows.map((r) => r.o);

describe("IMP-02@main-flows FR 2: security properties", () => {
  it("IMP-02@main-flows FR 2: wallet_moves is under the household row policy, forced", async () => {
    const { rows } = await db.owner.query<{ rls: boolean; forced: boolean; policies: number }>(
      `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'accounts' AND p.tablename = 'wallet_moves') AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'accounts' AND c.relname = 'wallet_moves'`,
    );
    expect(rows[0]).toEqual({ rls: true, forced: true, policies: 1 });
  });

  it("IMP-02@main-flows FR 2: a non-current account is not joined, and nothing joins a non-current one", async () => {
    const space = await newSpace();
    const id = await wise(space, false);
    const other = await plnAccount(space, "Кредитка PLN");
    await db.owner.query(
      `UPDATE accounts.accounts SET kind = 'savings' WHERE household_id = $1 AND id = $2`,
      [space.householdId, other],
    );
    const res = await join(space, id, other);
    expect([res.statusCode, res.json().errors?.[0]?.issue]).toEqual([400, "not_current"]);
    const back = await join(space, other, id);
    expect([back.statusCode, back.json().errors?.[0]?.issue]).toEqual([400, "not_current"]);
    expect(await wallets(space, id)).toHaveLength(1);
    expect(await wallets(space, other)).toHaveLength(1);
  });

  it("IMP-02@main-flows FR 2: the undo is refused when the old account was closed, nothing is written", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const res = await split(space, id, "PLN");
    await runWorker(space.householdId);
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-20' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    const refused = await undo(space, res.json().moveId);
    expect([refused.statusCode, refused.json().code]).toEqual([409, "ACCOUNT_WALLET_MOVE_NOT_UNDOABLE"]);
    expect(await wallets(space, id)).toHaveLength(1);
    expect(await accountStatus(space, res.json().account.id)).toBe("active");
  });

  it("IMP-02@main-flows FR 2: the undo is refused when the new account was closed, nothing is written", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const res = await split(space, id, "PLN");
    await runWorker(space.householdId);
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-20' WHERE household_id = $1 AND id = $2`,
      [space.householdId, res.json().account.id],
    );
    const refused = await undo(space, res.json().moveId);
    expect([refused.statusCode, refused.json().code]).toEqual([409, "ACCOUNT_WALLET_MOVE_NOT_UNDOABLE"]);
    expect(await wallets(space, id)).toHaveLength(1);
  });

  it("IMP-02@main-flows FR 2: the undo is refused when the old account has the currency again, nothing is written", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const res = await split(space, id, "PLN");
    await runWorker(space.householdId);
    const added = await call(space, "POST", `/v1/accounts/${id}/wallets`, {
      balance: { amount: "1.00", currency: "PLN" },
      balanceDate: "2026-11-01",
    });
    expect(added.statusCode, added.body).toBe(200);
    await runWorker(space.householdId);
    const refused = await undo(space, res.json().moveId);
    expect([refused.statusCode, refused.json().code]).toEqual([409, "ACCOUNT_WALLET_MOVE_NOT_UNDOABLE"]);
    expect(await wallets(space, res.json().account.id)).toHaveLength(1);
  });

  it("IMP-02@main-flows FR 2: split, join and undo wait for an unfinished merge of either account", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const res = await split(space, id, "PLN");
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    const made = res.json().account.id as string;
    const usd = await plnAccount(space, "Готівка USD", "5.00", "USD");
    const other = await wise(space);
    await pendingMerge(space, made);
    await pendingMerge(space, usd);
    await pendingMerge(space, other);
    expect((await undo(space, res.json().moveId)).json().code).toBe("ACCOUNT_POSTINGS_PENDING");
    expect((await join(space, id, usd)).json().code).toBe("ACCOUNT_POSTINGS_PENDING");
    expect((await split(space, other, "PLN")).json().code).toBe("ACCOUNT_POSTINGS_PENDING");
    expect(await wallets(space, made)).toHaveLength(1);
    expect(await wallets(space, other)).toHaveLength(2);
  });

  it("IMP-02@main-flows FR 2: the new account has the owners and shares of the old one", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const res = await split(space, id, "PLN");
    expect(res.statusCode, res.body).toBe(200);
    expect(await owners(space, res.json().account.id)).toEqual(await owners(space, id));
    expect(await owners(space, id)).toHaveLength(1);
  });

  it("IMP-02@main-flows FR 2: a scoped member is refused even with a role that writes (scope check, not only the role)", async () => {
    const space = await newSpace();
    const id = await wise(space);
    const res = await split(space, id, "PLN", { role: "owner", scoped: true });
    expect(res.statusCode).toBe(403);
    expect(await wallets(space, id)).toHaveLength(2);
  });
  it("IMP-02@main-flows FR 2: nothing joins a closed account, nothing is written", async () => {
    const space = await newSpace();
    const id = await wise(space, false);
    const other = await plnAccount(space, "Готівка PLN");
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-01' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    expect((await join(space, id, other)).json().code).toBe("ACCOUNT_CLOSED");
    expect(await wallets(space, other)).toHaveLength(1);
    expect(await accountStatus(space, other)).toBe("active");
  });
});

describe("IMP-02@main-flows FR 2: the split keeps the account's money flags", () => {
  it("IMP-02@main-flows FR 2: a wallet split from an account out of net worth and hidden stays out of net worth and hidden", async () => {
    const space = await newSpace();
    const id = await wise(space);
    await db.owner.query(
      `UPDATE accounts.accounts SET hidden = true, in_net_worth = false WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
    const res = await split(space, id, "PLN");
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ hidden: boolean; in_net_worth: boolean }>(
      `SELECT hidden, in_net_worth FROM accounts.accounts WHERE household_id = $1 AND id = $2`,
      [space.householdId, res.json().account.id],
    );
    expect(rows[0]).toEqual({ hidden: true, in_net_worth: false });
  });
});
