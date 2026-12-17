import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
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
  type AccountDirectory,
} from "../src/modules/accounts/index.ts";
import {
  createDuplicateCandidates,
  createImportCandidates,
  createImportedTransactions,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
} from "../src/modules/duplicate-matching/index.ts";

/**
 * FIN-03@accounts FR 16, FR 18, AC9 (wave 5 row 16, server part): «Видалити» of a transaction entered by hand reverses its
 * journal postings — the storno nets to zero on every journal account and currency — and «Відмінити» posts exactly the
 * same postings again; an imported transaction (a technical record: it came from the bank) is hidden instead, by
 * «Видалити» or by «Приховати», and keeps its posting; a manual one that is no duplicate and any side of a transfer are
 * never hidden. Through the real API on a real PostgreSQL; names and amounts synthetic; the clock injected.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let directory: AccountDirectory;
let app: ReturnType<typeof buildServer>;
let clock = NOW;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Principal {
  role?: string;
  scoped?: boolean;
}

interface Posting {
  debit: string;
  credit: string;
  amount: string;
  currency: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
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

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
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

async function createAccount(space: Space, amount: string, currency = "EUR"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Синтетичний ${currency} ${randomUUID().slice(0, 6)}`,
    balance: { amount, currency },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function manual(space: Space, accountId: string, amount: string, date: string, currency = "EUR") {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    counterparty: "Синтетична крамниця",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** One statement row written by the import's apply step (module transactions' `createImportedTransactions`). */
async function imported(space: Space, accountId: string, amount: string, date: string): Promise<string> {
  const fileId = randomUUID();
  await createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
  }).write(
    space.householdId,
    {
      batchId: randomUUID(),
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [accountId],
      fileIds: [fileId],
    },
    async (context) => {
      await context.create([
        {
          fileId,
          row: 1,
          accountId,
          amount: Money.of(amount, "EUR"),
          date,
          description: "SYNTH SHOP *0001",
          counterparty: "SYNTH SHOP",
          balanceAfter: null,
        },
      ]);
      return { imported: 1 };
    },
  );
  await runWorker(space.householdId);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2`,
    [space.householdId, fileId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

const del = (space: Space, id: string, principal: Principal = {}) =>
  call(space, "DELETE", `/v1/transactions/${id}`, undefined, principal);
const hide = (space: Space, id: string, principal: Principal = {}) =>
  call(space, "POST", `/v1/transactions/${id}/hide`, undefined, principal);
const show = (space: Space, id: string, principal: Principal = {}) =>
  call(space, "POST", `/v1/transactions/${id}/show`, undefined, principal);
const restore = (space: Space, id: string) => call(space, "POST", `/v1/transactions/${id}/restore`);

const balance = async (space: Space, accountId: string) =>
  (await call(space, "GET", `/v1/accounts/${accountId}`)).json().currencies[0].balance.amount as string;

const get = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json() as {
    id: string;
    hidden: boolean;
    source: string;
  };

const listed = async (space: Space, query = "") => {
  const res = await call(space, "GET", `/v1/transactions${query}`);
  expect(res.statusCode, res.body).toBe(200);
  const list = res.json();
  return { ids: (list.items as { id: string }[]).map((t) => t.id), count: list.count as number };
};

/** The postings of the transaction's live journal entry (not reversed), in their order. */
async function livePostings(householdId: string, id: string): Promise<Posting[]> {
  const { rows } = await db.owner.query<Posting>(
    `SELECT p.debit_account_id AS debit, p.credit_account_id AS credit, trim_scale(p.amount)::text AS amount, p.currency
       FROM ledger.postings p JOIN ledger.entries e ON e.household_id = p.household_id AND e.id = p.entry_id
      WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.source_id = $2
        AND e.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id
                          AND r.reverses_entry_id = e.id)
      ORDER BY p.seq`,
    [householdId, id],
  );
  return rows;
}

/**
 * Every journal entry of the transaction and its reversals, netted per journal account and currency (a debit plus, a
 * credit minus): after a storno each is zero. Also how many entries there are, so an empty journal never passes.
 */
async function netOf(householdId: string, id: string) {
  const { rows } = await db.owner.query<{ account: string; currency: string; net: string }>(
    `WITH mine AS (
       SELECT e.id FROM ledger.entries e
        WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.source_id = $2
       UNION
       SELECT r.id FROM ledger.entries r JOIN ledger.entries e
           ON e.household_id = r.household_id AND e.id = r.reverses_entry_id
        WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.source_id = $2
     ), sides AS (
       SELECT p.debit_account_id AS account, p.currency, p.amount FROM ledger.postings p
        WHERE p.household_id = $1 AND p.entry_id IN (SELECT id FROM mine)
       UNION ALL
       SELECT p.credit_account_id, p.currency, -p.amount FROM ledger.postings p
        WHERE p.household_id = $1 AND p.entry_id IN (SELECT id FROM mine)
     )
     SELECT account::text, currency, trim_scale(sum(amount))::text AS net FROM sides GROUP BY account, currency
      ORDER BY account, currency`,
    [householdId, id],
  );
  const entries = Number(
    (
      await db.owner.query(
        `SELECT count(*)::int AS n FROM ledger.entries e
          WHERE e.household_id = $1 AND (e.source_id = $2 OR e.reverses_entry_id IN (
            SELECT id FROM ledger.entries WHERE household_id = $1 AND source_id = $2))`,
        [householdId, id],
      )
    ).rows[0]!.n,
  );
  return { entries, nets: rows };
}

const auditActions = async (householdId: string, id: string) =>
  (await audit.entriesFor(householdId, { type: "transactions.transaction", id })).map((e) => e.action);

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  directory = createAccountDirectory(db.databases.for("accounts"));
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
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => clock },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: directory,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => clock },
          newId: randomUUID,
          flags: fakeFlags(),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        duplicateMatching: createDuplicateMatchingServices({
          candidates: createDuplicateCandidates(db.databases.for("transactions")),
        }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => fx.rates(requests),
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
});

describe("FIN-03@accounts FR 16: «Видалити» of a manual transaction reverses its postings; «Відмінити» posts them again", () => {
  it("FIN-03@accounts FR16: the storno nets to zero on every journal account and currency (EUR and UAH); the balances are back; audited", async () => {
    const space = await newSpace();
    const eur = await createAccount(space, "1000.00");
    const uah = await createAccount(space, "5000.00", "UAH");
    const coffee = await manual(space, eur, "-45.50", "2026-10-15");
    const salary = await manual(space, uah, "1200.25", "2026-10-14", "UAH");
    await runWorker(space.householdId);
    expect(await balance(space, eur)).toBe("954.5");
    expect(await balance(space, uah)).toBe("6200.25");
    for (const id of [coffee, salary]) expect(await livePostings(space.householdId, id)).not.toEqual([]);

    for (const id of [coffee, salary]) {
      const res = await del(space, id);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().deleted).toBe(true);
    }
    await runWorker(space.householdId);

    for (const [id, currency] of [
      [coffee, "EUR"],
      [salary, "UAH"],
    ] as const) {
      const { entries, nets } = await netOf(space.householdId, id);
      // The entry and its reversal: two entries, two journal accounts, each netted to zero in its own currency.
      expect(entries).toBe(2);
      expect(nets).toHaveLength(2);
      for (const n of nets) expect(n).toMatchObject({ currency, net: "0" });
      expect(await livePostings(space.householdId, id)).toEqual([]);
      expect(await auditActions(space.householdId, id)).toEqual(["create", "delete"]);
    }
    expect(await balance(space, eur)).toBe("1000");
    expect(await balance(space, uah)).toBe("5000");
    expect(await listed(space)).toEqual({ ids: [], count: 0 });
  });

  it("FIN-03@accounts FR16: deleted, then «Відмінити» — the same postings (accounts, amounts, currency) are live again, the balance as before", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "300.00");
    const id = await manual(space, a, "-12.34", "2026-10-15");
    await runWorker(space.householdId);
    const before = await livePostings(space.householdId, id);
    expect(before).toHaveLength(1);

    // The delete's hand-off runs in the request; no worker here, whose erasure job reads the real clock.
    expect((await del(space, id)).statusCode).toBe(200);
    expect(await balance(space, a)).toBe("300");
    clock = NOW + 30_000;
    const back = await restore(space, id);
    expect(back.statusCode, back.body).toBe(200);
    await runWorker(space.householdId);

    expect(await livePostings(space.householdId, id)).toEqual(before);
    expect(await balance(space, a)).toBe("287.66");
    // Two postings of the first entry and its reversal net to zero; the live one is the only one left counting.
    const { entries, nets } = await netOf(space.householdId, id);
    expect(entries).toBe(3);
    expect(nets.map((n) => n.net).sort()).toEqual(["-12.34", "12.34"]);
  });

  it("FIN-03@accounts FR16: two «Видалити» of one transaction at once — one deletes, the other is 404; reversed once", async () => {
    for (let round = 0; round < 3; round++) {
      const space = await newSpace();
      const a = await createAccount(space, "100.00");
      const id = await manual(space, a, "-30.00", "2026-10-15");
      await runWorker(space.householdId);
      const both = await Promise.all([del(space, id), del(space, id)]);
      expect(both.map((r) => r.statusCode).sort()).toEqual([200, 404]);
      await runWorker(space.householdId);
      const { entries, nets } = await netOf(space.householdId, id);
      expect(entries).toBe(2);
      for (const n of nets) expect(n.net).toBe("0");
      expect(await balance(space, a)).toBe("100");
    }
  });

  it("FIN-03@accounts FR16: deleting the «Коригування» of «Оновити залишок» brings the previous balance back; its storno nets to zero", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "3150.00");
    const made = await call(space, "POST", `/v1/accounts/${a}/balance`, {
      balance: { amount: "3100.00", currency: "EUR" },
    });
    expect(made.statusCode, made.body).toBe(200);
    const adjustment = made.json().adjustment.id as string;
    const res = await call(space, "DELETE", `/v1/accounts/${a}/balance-adjustments/${adjustment}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ balance: { amount: "3150", currency: "EUR" } });
    const { rows } = await db.owner.query<{ net: string }>(
      `WITH sides AS (
         SELECT p.debit_account_id AS account, p.amount FROM ledger.postings p JOIN ledger.entries e
             ON e.household_id = p.household_id AND e.id = p.entry_id
          WHERE e.household_id = $1 AND (e.id = $2 OR e.reverses_entry_id = $2)
         UNION ALL
         SELECT p.credit_account_id, -p.amount FROM ledger.postings p JOIN ledger.entries e
             ON e.household_id = p.household_id AND e.id = p.entry_id
          WHERE e.household_id = $1 AND (e.id = $2 OR e.reverses_entry_id = $2)
       ) SELECT trim_scale(sum(amount))::text AS net FROM sides GROUP BY account`,
      [space.householdId, adjustment],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.net).toBe("0");
  });

  it("FIN-03@accounts FR16: an imported transaction is not deleted but hidden, and can be shown again — its posting never moves", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const id = await imported(space, a, "-20.00", "2026-10-12");
    const posting = await livePostings(space.householdId, id);
    expect(posting).toHaveLength(1);
    const res = await del(space, id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ deleted: true, restorableUntil: null });
    await runWorker(space.householdId);
    expect((await get(space, id)).hidden).toBe(true);
    expect(await livePostings(space.householdId, id)).toEqual(posting);
    const shown = await show(space, id);
    expect(shown.statusCode, shown.body).toBe(200);
    await runWorker(space.householdId);
    expect((await get(space, id)).hidden).toBe(false);
    expect(await livePostings(space.householdId, id)).toEqual(posting);
    expect(await balance(space, a)).toBe("80");
  });
});

describe("FIN-03@accounts AC9: «Видалити» of an imported transaction hides it", () => {
  it("FIN-03@accounts AC9: hidden, out of the list and its totals, the balance unchanged; the next import's search still finds it, as hidden", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const id = await imported(space, a, "-30.00", "2026-10-12");
    const kept = await manual(space, a, "-5.00", "2026-10-13");
    await runWorker(space.householdId);
    expect(await balance(space, a)).toBe("65");

    const res = await del(space, id);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);

    expect(await listed(space)).toEqual({ ids: [kept], count: 1 });
    const summary = (await call(space, "GET", "/v1/transactions")).json().summary;
    expect(summary.expense.total).toEqual({ amount: "-5", currency: "EUR" });
    expect(await balance(space, a)).toBe("65");
    expect(await listed(space, "?filter=hidden.eq:true")).toEqual({ ids: [id], count: 1 });
    // The bank's next statement (or, with bank connections, its sync) reads the account's rows through this search: the
    // hidden row is there, marked hidden, so the same operation is matched to it and never written visible again.
    const found = await createImportCandidates(db.databases.for("transactions")).page(space.householdId, {
      accountId: a,
      from: "2026-10-01",
      to: "2026-10-31",
      limit: 50,
    });
    expect(found.filter((r) => r.transactionId === id)).toEqual([
      expect.objectContaining({ transactionId: id, hidden: true, source: "imported" }),
    ]);
    // «Видалити» again: hidden already — nothing changes, no second audit entry.
    expect((await del(space, id)).statusCode).toBe(200);
    expect(await auditActions(space.householdId, id)).toEqual(["create", "update"]);
  });
});

describe("FIN-03@accounts FR 18: only a duplicate or a technical record is hidden; never a transfer", () => {
  it("FIN-03@accounts FR18: «Приховати» of an imported transaction (a technical record) hides it; its posting and the balance stay; audited", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const id = await imported(space, a, "-15.00", "2026-10-12");
    const posting = await livePostings(space.householdId, id);
    const res = await hide(space, id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id, hidden: true, source: "imported" });
    await runWorker(space.householdId);
    expect(await livePostings(space.householdId, id)).toEqual(posting);
    expect(await balance(space, a)).toBe("85");
    expect(await listed(space)).toEqual({ ids: [], count: 0 });
    expect(await auditActions(space.householdId, id)).toEqual(["create", "update"]);
    // Hidden twice at once: hidden once, one audit entry more at most.
    const other = await imported(space, a, "-16.00", "2026-10-13");
    const both = await Promise.all([hide(space, other), hide(space, other)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await auditActions(space.householdId, other)).toEqual(["create", "update"]);
  });

  it("FIN-03@accounts FR18: a manual transaction that is no duplicate is not hidden (409 TRANSACTION_NOT_HIDEABLE) — it is deleted", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const id = await manual(space, a, "-7.00", "2026-10-12");
    const res = await hide(space, id);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("TRANSACTION_NOT_HIDEABLE");
    expect((await get(space, id)).hidden).toBe(false);
  });

  it("FIN-03@accounts FR18: neither side of a transfer is hidden — the manual nor the imported one (409 TRANSACTION_IN_TRANSFER), nor «Видалити» hides the imported one", async () => {
    const space = await newSpace();
    const from = await createAccount(space, "100.00");
    const into = await createAccount(space, "0.00");
    const out = await manual(space, from, "-40.00", "2026-10-12");
    const bank = await imported(space, into, "40.00", "2026-10-12");
    const marked = await call(space, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: bank });
    expect(marked.statusCode, marked.body).toBe(200);
    for (const id of [out, bank]) {
      const res = await hide(space, id);
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("TRANSACTION_IN_TRANSFER");
    }
    const removed = await del(space, bank);
    expect(removed.statusCode).toBe(409);
    expect(removed.json().code).toBe("TRANSACTION_IN_TRANSFER");
    for (const id of [out, bank]) expect((await get(space, id)).hidden).toBe(false);
  });

  it("FIN-03@accounts FR18: while a manual and an imported transaction are a «Можливий дубль», neither is hidden; «Видалити» of the manual one deletes it", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const hand = await manual(space, a, "-30.00", "2026-10-10");
    const bank = await imported(space, a, "-30.00", "2026-10-11");
    for (const id of [hand, bank]) {
      const res = await hide(space, id);
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("TRANSACTION_NOT_HIDEABLE");
    }
    expect((await del(space, bank)).json().code).toBe("TRANSACTION_NOT_HIDEABLE");
    const removed = await del(space, hand);
    expect(removed.statusCode, removed.body).toBe(200);
    await runWorker(space.householdId);
    expect(await balance(space, a)).toBe("70");
    expect(await listed(space)).toEqual({ ids: [bank], count: 1 });
  });
});

describe("FIN-03@accounts FR 16, FR 18: who may delete or hide, and in which space", () => {
  it("FIN-03@accounts FR16: another space's transaction is «not found» to «Видалити», «Приховати» and «Показати»; nothing changes", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const a = await createAccount(theirs, "100.00");
    const hand = await manual(theirs, a, "-10.00", "2026-10-12");
    const bank = await imported(theirs, a, "-11.00", "2026-10-12");
    for (const id of [hand, bank]) {
      expect((await del(mine, id)).statusCode).toBe(404);
      expect((await hide(mine, id)).statusCode).toBe(404);
      expect((await show(mine, id)).statusCode).toBe(404);
      expect((await get(theirs, id)).hidden).toBe(false);
    }
    await runWorker(theirs.householdId);
    expect(await balance(theirs, a)).toBe("79");
  });

  it.each([
    ["viewer", {}],
    ["advisor", {}],
    ["editor", { scoped: true }],
  ] as const)(
    "FIN-03@accounts FR18: a %s %o neither deletes nor hides (403); nothing changes",
    async (role, extra) => {
      const space = await newSpace();
      const a = await createAccount(space, "100.00");
      const hand = await manual(space, a, "-10.00", "2026-10-12");
      const bank = await imported(space, a, "-11.00", "2026-10-12");
      const who = { role, ...extra };
      for (const id of [hand, bank]) {
        expect((await del(space, id, who)).statusCode).toBe(403);
        expect((await hide(space, id, who)).statusCode).toBe(403);
        expect((await get(space, id)).hidden).toBe(false);
      }
      await runWorker(space.householdId);
      expect(await balance(space, a)).toBe("79");
    },
  );

  it.each(["owner", "admin", "editor"])(
    "FIN-03@accounts FR18: a %s hides an imported transaction and deletes a manual one",
    async (role) => {
      const space = await newSpace();
      const a = await createAccount(space, "100.00");
      const hand = await manual(space, a, "-10.00", "2026-10-12");
      const bank = await imported(space, a, "-11.00", "2026-10-13");
      expect((await hide(space, bank, { role })).statusCode).toBe(200);
      expect((await del(space, hand, { role })).statusCode).toBe(200);
    },
  );
});

describe("FIN-03@accounts FR 18 (review, PR 1186): both imported copies of one duplicate", () => {
  it("FIN-03@accounts FR18: both imported copies of one «Можливий дубль» can be hidden; both postings and the balance stay", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const one = await imported(space, a, "-30.00", "2026-10-10");
    const two = await imported(space, a, "-30.00", "2026-10-11");
    for (const id of [one, two]) expect((await hide(space, id)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await balance(space, a)).toBe("40");
    expect(await listed(space)).toEqual({ ids: [], count: 0 });
  });
});

describe("FIN-03@accounts FR 16, FR 18 (security review, PR 1186): a closed account is read only", () => {
  it("FIN-03@accounts FR18: «Приховати» and «Видалити» of an imported transaction on a closed account are 409; nothing changes", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "0.00");
    const out = await imported(space, a, "-15.00", "2026-10-12");
    const back = await imported(space, a, "15.00", "2026-10-13");
    const closed = await call(space, "POST", `/v1/accounts/${a}/close`, { closedOn: "2026-10-14" });
    expect(closed.statusCode, closed.body).toBe(200);
    await runWorker(space.householdId);
    for (const [id, act] of [
      [out, hide],
      [back, del],
    ] as const) {
      const res = await act(space, id);
      expect(res.statusCode, res.body).toBe(409);
      expect((await get(space, id)).hidden).toBe(false);
    }
    expect(await auditActions(space.householdId, out)).toEqual(["create"]);
  });
});
