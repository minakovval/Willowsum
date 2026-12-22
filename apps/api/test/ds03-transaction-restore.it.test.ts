import { randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { schedulerDailyTasks, workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { AUDIT_MASK, createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createTransactionsErasure, createTransactionsServices } from "../src/modules/transactions/index.ts";
import { leakText } from "./leak-text.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { RESTORE_ROW_SQL, RESTORED_COLUMNS } from "../src/modules/transactions/adapters/db/deleted.ts";

/**
 * DS-03@poc AC10, server part (wave 4 row 22, the first point of #1041): «Відмінити» in the toast after «Видалити» of a transaction
 * entered by hand. The deleted row leaves `transactions` and its journal event is reversed (FIN-03 FR 16); a copy is
 * kept for the window (60 s) and then erased — by its job, or by the daily recovery — so nothing lingers (lead decision
 * 2026-12-04, wave-4.md). Through the real API on a real PostgreSQL; names and amounts synthetic; the clock injected.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const WINDOW_MS = 60_000;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let clock = NOW;
const off = new Set<string>();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Principal {
  role?: string;
  scoped?: boolean;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "DELETE",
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

async function createAccount(space: Space, amount: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Щоденний",
    balance: { amount, currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

async function add(space: Space, accountId: string, amount: string, counterparty = "Синтетична крамниця") {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date: "2026-10-15",
    counterparty,
    description: "Синтетичний опис",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
}

const restore = (space: Space, id: string, principal: Principal = {}) =>
  call(space, "POST", `/v1/transactions/${id}/restore`, undefined, principal);

const balance = async (space: Space, accountId: string) =>
  (await call(space, "GET", `/v1/accounts/${accountId}`)).json().currencies[0].balance.amount as string;

const listed = async (space: Space) => {
  const list = (await call(space, "GET", "/v1/transactions")).json();
  return { ids: (list.items as { id: string }[]).map((t) => t.id), count: list.count as number };
};

const count = async (sql: string, ...values: unknown[]) =>
  Number((await db.owner.query(`SELECT count(*)::int AS n FROM ${sql}`, values)).rows[0]!.n);

const copies = (householdId: string) =>
  count("transactions.deleted_transactions WHERE household_id = $1", householdId);

const liveEntries = (householdId: string, id: string) =>
  count(
    `ledger.entries e WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.source_id = $2
        AND e.event_type = 'transaction'
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id
                          AND r.reverses_entry_id = e.id)`,
    householdId,
    id,
  );

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const base = fakeFlags();
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled: async (_householdId, flag) => !off.has(flag) },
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
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW })),
            now: () => NOW,
          }),
          audit,
          clock: { now: () => clock },
          newId: randomUUID,
          // FIN-03 FR 35: hidden duplicates shown again by a deletion.
          flags: { isEnabled: async (_householdId: string, flag: string) => !off.has(flag) },
          duplicates: createDuplicateCheck(),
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
  off.clear();
  clock = NOW;
});

describe("DS-03@poc AC10 (server): «Відмінити» after «Видалити» puts the transaction back within the toast's window", () => {
  it("DS-03@poc AC10: deleted — out of the list, the totals and the balance; «Відмінити» — back as it was, the balance as before", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "1000.00");
    const t = await add(space, a, "-45.50");
    const kept = await add(space, a, "-4.50");
    const before = (await call(space, "GET", `/v1/transactions/${t.id}`)).json();

    const deleted = await call(space, "DELETE", `/v1/transactions/${t.id}`);
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({
      deleted: true,
      restorableUntil: new Date(NOW + WINDOW_MS).toISOString(),
    });
    // Gone from every read: the row, the list with its count, the balance (its journal event reversed).
    expect((await call(space, "GET", `/v1/transactions/${t.id}`)).statusCode).toBe(404);
    expect(await listed(space)).toEqual({ ids: [kept.id], count: 1 });
    expect(await balance(space, a)).toBe("995.5");
    expect(await liveEntries(space.householdId, t.id)).toBe(0);
    expect(
      await count("transactions.transactions WHERE household_id = $1 AND id = $2", space.householdId, t.id),
    ).toBe(0);

    clock = NOW + WINDOW_MS - 1;
    const back = await restore(space, t.id);
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json()).toEqual({ ...before, version: before.version + 1 });
    expect(await listed(space)).toEqual({ ids: expect.arrayContaining([t.id, kept.id]), count: 2 });
    expect(await balance(space, a)).toBe("950");
    expect(await liveEntries(space.householdId, t.id)).toBe(1);
    expect(await copies(space.householdId)).toBe(0);
    // ARC-04 FR 2: the restore's hand-off is in the queue with the row, so the worker posts it if the request could not.
    expect(
      await count(
        "transactions.jobs WHERE household_id = $1 AND name = 'transactions.hand-off' AND dedupe_key = $2",
        space.householdId,
        `create:${t.id}:${before.version + 1}`,
      ),
    ).toBe(1);
    // Deleted again: reversed again and kept again — the restored row has a new version, so new keys.
    expect((await call(space, "DELETE", `/v1/transactions/${t.id}`)).statusCode).toBe(200);
    expect(await balance(space, a)).toBe("995.5");
    expect((await restore(space, t.id)).statusCode).toBe(200);
    expect(await balance(space, a)).toBe("950");
  });

  it("DS-03@poc AC10: the split's parts, the note and the tags, and a «Не дубль» pair come back with the row", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-10.00");
    const other = await add(space, a, "-10.00");
    const [c1, c2] = [randomUUID(), randomUUID()];
    await db.owner.query(
      `UPDATE transactions.transactions SET split_mode = 'categories', note = 'Синтетична нотатка'
        WHERE household_id = $1 AND id = $2`,
      [space.householdId, t.id],
    );
    await db.owner.query(
      `INSERT INTO transactions.transaction_parts (household_id, transaction_id, position, category_id, amount, currency)
       VALUES ($1, $2, 0, $3, -6, 'EUR'), ($1, $2, 1, $4, -4, 'EUR')`,
      [space.householdId, t.id, c1, c2],
    );
    const [first, second] = [t.id, other.id].sort();
    await db.owner.query(
      `INSERT INTO transactions.duplicate_dismissals (household_id, first_id, second_id) VALUES ($1, $2, $3)`,
      [space.householdId, first, second],
    );
    const parts = () =>
      db.owner.query(
        `SELECT position, category_id, amount::text FROM transactions.transaction_parts
          WHERE household_id = $1 AND transaction_id = $2 ORDER BY position`,
        [space.householdId, t.id],
      );
    const partsBefore = (await parts()).rows;

    expect((await call(space, "DELETE", `/v1/transactions/${t.id}`)).statusCode).toBe(200);
    expect((await parts()).rows).toEqual([]);
    expect(await count("transactions.duplicate_dismissals WHERE household_id = $1", space.householdId)).toBe(
      0,
    );

    expect((await restore(space, t.id)).statusCode).toBe(200);
    expect((await parts()).rows).toEqual(partsBefore);
    const row = await db.owner.query(
      `SELECT split_mode, note, is_split, search_text FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, t.id],
    );
    expect(row.rows[0]).toEqual({
      split_mode: "categories",
      note: "Синтетична нотатка",
      is_split: true,
      search_text: "Синтетична крамниця Синтетичний опис",
    });
    expect(await count("transactions.duplicate_dismissals WHERE household_id = $1", space.householdId)).toBe(
      1,
    );
  });

  it("IMP-04@main-flows AC12 (#1706): «Відмінити» gives back the doubtful pairs an import stored — the ones whose other transaction is still there, and only those", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-10.00");
    const kept = await add(space, a, "-11.00");
    const gone = await add(space, a, "-12.00");
    const batch = randomUUID();
    const pair = async (other: string, reason: string, difference: string | null) => {
      const [first, second] = [t.id, other].sort();
      await db.owner.query(
        `INSERT INTO transactions.doubtful_pairs (household_id, first_id, second_id, reason, amount_difference, import_batch_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [space.householdId, first, second, reason, difference, batch],
      );
    };
    await pair(kept.id, "amount", "-1.00");
    await pair(gone.id, "date", null);
    const pairs = () =>
      db.owner.query(
        `SELECT first_id, second_id, reason, amount_difference::text AS difference, import_batch_id
           FROM transactions.doubtful_pairs WHERE household_id = $1 ORDER BY first_id, second_id`,
        [space.householdId],
      );
    expect((await call(space, "DELETE", `/v1/transactions/${t.id}`)).statusCode).toBe(200);
    expect((await pairs()).rows).toEqual([]);
    // The other transaction of one pair is deleted while the toast is open: that pair is gone with it.
    expect((await call(space, "DELETE", `/v1/transactions/${gone.id}`)).statusCode).toBe(200);
    expect((await restore(space, t.id)).statusCode).toBe(200);
    const back = (await pairs()).rows;
    expect(back).toHaveLength(1);
    const [first, second] = [t.id, kept.id].sort();
    expect(back[0]).toMatchObject({
      first_id: first,
      second_id: second,
      reason: "amount",
      import_batch_id: batch,
    });
    expect(new Decimal(back[0].difference).toFixed(2)).toBe("-1.00");
    // Another space's pair is never touched by a restore here.
    expect(await count("transactions.doubtful_pairs WHERE household_id <> $1", space.householdId)).toBe(0);
  });

  it("DS-03@poc AC10: after the window, twice, or for a transaction never deleted — 404; nothing changes", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const late = await add(space, a, "-1.00");
    const twice = await add(space, a, "-2.00");
    const live = await add(space, a, "-3.00");
    await call(space, "DELETE", `/v1/transactions/${late.id}`);
    await call(space, "DELETE", `/v1/transactions/${twice.id}`);
    expect((await restore(space, twice.id)).statusCode).toBe(200);
    clock = NOW + WINDOW_MS;
    const results = [
      await restore(space, late.id),
      await restore(space, twice.id),
      await restore(space, live.id),
    ];
    expect(results.map((r) => [r.statusCode, r.json().code])).toEqual([
      [404, "NOT_FOUND"],
      [404, "NOT_FOUND"],
      [404, "NOT_FOUND"],
    ]);
    expect(await listed(space)).toEqual({ ids: expect.arrayContaining([twice.id, live.id]), count: 2 });
    expect(await balance(space, a)).toBe("95");
  });

  it("DS-03@poc AC10: on an account closed meanwhile — 409 ACCOUNT_CLOSED (FIN-12 FR 8); nothing restored", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "0.00");
    const t = await add(space, a, "-10.00");
    await call(space, "DELETE", `/v1/transactions/${t.id}`);
    expect((await call(space, "POST", `/v1/accounts/${a}/close`, { closedOn: TODAY })).statusCode).toBe(200);
    const res = await restore(space, t.id);
    expect([res.statusCode, res.json().code]).toEqual([409, "ACCOUNT_CLOSED"]);
    expect(await liveEntries(space.householdId, t.id)).toBe(0);
    expect(await copies(space.householdId)).toBe(1);
  });

  it("DS-03@poc AC10: an imported transaction is hidden, not deleted — no copy, `restorableUntil` null", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-1.00");
    await db.owner.query(
      `UPDATE transactions.transactions SET source = 'imported' WHERE household_id = $1 AND id = $2`,
      [space.householdId, t.id],
    );
    const res = await call(space, "DELETE", `/v1/transactions/${t.id}`);
    expect(res.json()).toEqual({ deleted: true, restorableUntil: null });
    expect(await copies(space.householdId)).toBe(0);
    expect((await restore(space, t.id)).statusCode).toBe(404);
  });

  it("DS-03@poc AC10: two «Відмінити» at once put it back once — one 200, one 404, one journal event in effect", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-7.00");
    await call(space, "DELETE", `/v1/transactions/${t.id}`);
    const results = await Promise.all([restore(space, t.id), restore(space, t.id)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    await runWorker(space.householdId);
    expect(await liveEntries(space.householdId, t.id)).toBe(1);
    expect(await balance(space, a)).toBe("93");
    expect(await listed(space)).toEqual({ ids: [t.id], count: 1 });
  });

  it("DS-03@poc AC10: the audit log has the delete and the restore (a create marked `restored`), texts masked", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-5.00", "Синтетична Особа");
    await call(space, "DELETE", `/v1/transactions/${t.id}`);
    await restore(space, t.id);
    const log = await audit.entriesFor(space.householdId, { type: "transactions.transaction", id: t.id });
    expect(log.map((e) => e.action)).toEqual(["create", "delete", "create"]);
    expect(log[2]!.actorId).toBe(space.accountId);
    expect(log[2]!.changes.find((c) => c.field === "restored")).toMatchObject({
      before: null,
      after: "true",
    });
    expect(log[2]!.changes.find((c) => c.field === "counterparty")).toMatchObject({ after: AUDIT_MASK });
    expect(JSON.stringify(log)).not.toContain("Синтетична Особа");
  });
});

describe("DS-03@poc AC10 (server): «Відмінити» leaves the balance as before the deletion", () => {
  it("DS-03@poc AC10, FIN-03 FR 35: a hidden duplicate the deletion showed again is hidden again by «Відмінити» — 70, as before", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const first = await add(space, a, "-30.00");
    const second = await add(space, a, "-30.00");
    expect((await call(space, "POST", `/v1/transactions/${second.id}/hide`)).statusCode).toBe(200);
    expect(await balance(space, a)).toBe("70");
    expect((await call(space, "DELETE", `/v1/transactions/${first.id}`)).statusCode).toBe(200);
    expect((await call(space, "GET", `/v1/transactions/${second.id}`)).json().hidden).toBe(false);
    expect(await balance(space, a)).toBe("70");
    expect((await restore(space, first.id)).statusCode).toBe(200);
    expect((await call(space, "GET", `/v1/transactions/${second.id}`)).json().hidden).toBe(true);
    expect(await balance(space, a)).toBe("70");
    expect([
      await liveEntries(space.householdId, first.id),
      await liveEntries(space.householdId, second.id),
    ]).toEqual([1, 0]);
  });

  it("DS-03@poc AC10, FIN-03 FR 35: a copy changed after the deletion showed it stays shown — «Відмінити» does not undo that change", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const first = await add(space, a, "-30.00");
    const second = await add(space, a, "-30.00");
    expect((await call(space, "POST", `/v1/transactions/${second.id}/hide`)).statusCode).toBe(200);
    expect((await call(space, "DELETE", `/v1/transactions/${first.id}`)).statusCode).toBe(200);
    const res = await app.inject({
      method: "PATCH",
      url: `/v1/transactions/${second.id}`,
      headers: {
        origin: WEB,
        "content-type": "application/json",
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      },
      payload: JSON.stringify({ amount: { amount: "-25.00", currency: "EUR" } }),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await restore(space, first.id)).statusCode).toBe(200);
    expect((await call(space, "GET", `/v1/transactions/${second.id}`)).json().hidden).toBe(false);
    expect(await balance(space, a)).toBe("45");
  });
});

describe("DS-03@poc AC10 (server): the restored row has every column it was deleted with", () => {
  it("DS-03@poc AC10: RESTORED_COLUMNS and RESTORE_ROW_SQL name every non-generated column of `transactions`, in order", async () => {
    const { rows } = await db.owner.query<{ name: string }>(
      `SELECT attname::text AS name FROM pg_attribute
        WHERE attrelid = 'transactions.transactions'::regclass AND attnum > 0 AND NOT attisdropped
          AND attgenerated = '' ORDER BY attnum`,
    );
    expect([...RESTORED_COLUMNS]).toEqual(rows.map((r) => r.name));
    const flat = RESTORE_ROW_SQL.replace(/\s+/g, " ");
    const list = RESTORED_COLUMNS.join(", ");
    expect(flat).toContain(`INSERT INTO transactions ( ${list})`);
    expect(flat).toContain(`SELECT ${list} FROM`);
  });
});

describe("DS-03@poc AC10 (server): «Відмінити» is the caller's own space only", () => {
  it("DS-03@poc AC10: row security alone hides another space's copies from the transactions role (no filter in SQL)", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const account = await createAccount(a, "100.00");
    const t = await add(a, account, "-1.00");
    expect((await call(a, "DELETE", `/v1/transactions/${t.id}`)).statusCode).toBe(200);
    const seen = (householdId: string) =>
      db.databases
        .for("transactions")
        .inHousehold(householdId, async (q) =>
          Number((await q.query(`SELECT count(*)::int AS n FROM deleted_transactions`)).rows[0]!.n),
        );
    expect([await seen(a.householdId), await seen(b.householdId)]).toEqual([1, 0]);
  });

  it("DS-03@poc AC10: a viewer (no household.data.write) — 403; nothing restored, the copy stays", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-1.00");
    expect((await call(space, "DELETE", `/v1/transactions/${t.id}`)).statusCode).toBe(200);
    expect((await restore(space, t.id, { role: "viewer" })).statusCode).toBe(403);
    expect(await copies(space.householdId)).toBe(1);
    expect(await balance(space, a)).toBe("100");
    expect(await listed(space)).toEqual({ ids: [], count: 0 });
  });

  it("DS-03@poc AC10: another space's deleted transaction is «not found», like an unknown id; nothing restored", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const account = await createAccount(a, "100.00");
    const t = await add(a, account, "-45.50", "Сільпо");
    await call(a, "DELETE", `/v1/transactions/${t.id}`);
    const foreign = await restore(b, t.id);
    const unknown = await restore(b, randomUUID());
    expect([foreign.statusCode, unknown.statusCode]).toEqual([404, 404]);
    const strip = (body: string) => ({ ...JSON.parse(body), supportId: undefined });
    expect(strip(foreign.body)).toEqual(strip(unknown.body));
    expect(leakText(foreign.body)).not.toContain("Сільпо");
    expect(await copies(a.householdId)).toBe(1);
    expect(await copies(b.householdId)).toBe(0);
    expect(await balance(a, account)).toBe("100");
    expect((await restore(a, t.id)).statusCode).toBe(200);
  });

  it("DS-03@poc AC10: a scoped member — 403; the flag transactions.manual off — 404; nothing restored", async () => {
    const space = await newSpace();
    const account = await createAccount(space, "100.00");
    const t = await add(space, account, "-1.00");
    await call(space, "DELETE", `/v1/transactions/${t.id}`);
    expect((await restore(space, t.id, { role: "editor", scoped: true })).statusCode).toBe(403);
    off.add("transactions.manual");
    expect((await restore(space, t.id)).statusCode).toBe(404);
    off.clear();
    expect(await copies(space.householdId)).toBe(1);
    expect(await balance(space, account)).toBe("100");
  });
});

describe("DS-03@poc AC10 (server): the deleted transaction is erased when the window ends", () => {
  it("DS-03@poc AC10: the job `transactions.erase-deleted` runs at the window's end and erases the copy; run again, it erases nothing", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-1.00");
    await call(space, "DELETE", `/v1/transactions/${t.id}`);
    const job = await db.owner.query(
      `SELECT dedupe_key, run_after, state FROM transactions.jobs
        WHERE household_id = $1 AND name = 'transactions.erase-deleted'`,
      [space.householdId],
    );
    expect(job.rows).toEqual([
      { dedupe_key: expect.stringContaining(t.id), run_after: new Date(NOW + WINDOW_MS), state: "queued" },
    ]);
    // The tests' clock is in the past, so the job is due now.
    await runWorker(space.householdId);
    expect(await copies(space.householdId)).toBe(0);
    expect((await restore(space, t.id)).statusCode).toBe(404);
    await db.owner.query(
      `UPDATE transactions.jobs SET state = 'queued', finished_at = NULL WHERE household_id = $1 AND name = 'transactions.erase-deleted'`,
      [space.householdId],
    );
    await runWorker(space.householdId);
    expect(
      await count(
        "transactions.jobs WHERE household_id = $1 AND name = 'transactions.erase-deleted' AND state = 'done'",
        space.householdId,
      ),
    ).toBe(1);
  });

  it("DS-03@poc AC10: the erase job of an earlier deletion leaves the copy of a later one", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-1.00");
    await call(space, "DELETE", `/v1/transactions/${t.id}`);
    await restore(space, t.id);
    await call(space, "DELETE", `/v1/transactions/${t.id}`);
    // Only the first job runs: the second waits for its own window.
    await db.owner.query(
      `UPDATE transactions.jobs SET run_after = now() + interval '1 hour'
        WHERE household_id = $1 AND name = 'transactions.erase-deleted' AND dedupe_key LIKE '%:2'`,
      [space.householdId],
    );
    await runWorker(space.householdId);
    expect(await copies(space.householdId)).toBe(1);
    expect((await restore(space, t.id)).statusCode).toBe(200);
  });

  it("DS-03@poc AC10: a dead erase job — the daily recovery erases the copy past its window and puts the job back", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const kept = await add(space, a, "-1.00");
    const t = await add(space, a, "-2.00");
    await call(space, "DELETE", `/v1/transactions/${t.id}`);
    clock = NOW + 30_000;
    await call(space, "DELETE", `/v1/transactions/${kept.id}`);
    await db.owner.query(
      `UPDATE transactions.jobs SET state = 'dead', attempts = 8, finished_at = now()
        WHERE household_id = $1 AND name = 'transactions.erase-deleted'`,
      [space.householdId],
    );
    const tasks = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: () => NOW + WINDOW_MS,
    });
    await tasks.find((t) => t.name === "transactions.hand-off-recovery")!.run();
    // The first window is over (erased), the second is not (kept) until its own job runs.
    expect(
      (
        await db.owner.query(
          `SELECT transaction_id FROM transactions.deleted_transactions WHERE household_id = $1`,
          [space.householdId],
        )
      ).rows,
    ).toEqual([{ transaction_id: kept.id }]);
    expect(
      await count(
        "transactions.jobs WHERE household_id = $1 AND name = 'transactions.erase-deleted' AND state = 'queued'",
        space.householdId,
      ),
    ).toBe(2);
    await runWorker(space.householdId);
    // One pass may come before the requeued jobs are due (`run_after = now()`); the next one runs them.
    await runWorker(space.householdId);
    expect(await copies(space.householdId)).toBe(0);
  });

  it("NFR-12@poc FR 3: the erasure of a space erases the copies of its deleted transactions too; the neighbour keeps its own", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const accountA = await createAccount(a, "100.00");
    const accountB = await createAccount(b, "100.00");
    const ta = await add(a, accountA, "-1.00");
    const tb = await add(b, accountB, "-1.00");
    await call(a, "DELETE", `/v1/transactions/${ta.id}`);
    await call(b, "DELETE", `/v1/transactions/${tb.id}`);
    await createTransactionsErasure(db.databases.for("transactions")).eraseHousehold(a.householdId);
    expect([await copies(a.householdId), await copies(b.householdId)]).toEqual([0, 1]);
  });
});

describe("DS-03@poc AC10 (server, 0026_table_transfer.sql): a copy kept before the column comes back", () => {
  it("DS-03@poc AC10: a copy kept before 0026 has no table_transfer — «Відмінити» puts the row back, not marked", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-30.00");
    expect((await call(space, "DELETE", `/v1/transactions/${t.id}`)).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE transactions.deleted_transactions SET row_data = row_data - 'table_transfer'
        WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, t.id],
    );
    const res = await restore(space, t.id);
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ table_transfer: boolean }>(
      `SELECT table_transfer FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, t.id],
    );
    expect(rows).toEqual([{ table_transfer: false }]);
  });
});

describe("DS-03@poc AC10 (server, 0029_bank_conflict.sql): a copy kept before the columns comes back", () => {
  it("DS-03@poc AC10: a copy kept before 0029 has no superseded_by_bank — «Відмінити» puts the row back, not superseded", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const t = await add(space, a, "-30.00");
    expect((await call(space, "DELETE", `/v1/transactions/${t.id}`)).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE transactions.deleted_transactions
          SET row_data = row_data - 'superseded_by_bank' - 'edited_amount' - 'edited_date' - 'edited_currency'
        WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, t.id],
    );
    const res = await restore(space, t.id);
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query(
      `SELECT superseded_by_bank, edited_amount, edited_date, edited_currency
         FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, t.id],
    );
    expect(rows).toEqual([
      { superseded_by_bank: false, edited_amount: null, edited_date: null, edited_currency: null },
    ]);
  });
});
