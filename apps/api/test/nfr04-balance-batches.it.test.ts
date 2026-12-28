import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker, type JobStore, type WorkerQueue } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import {
  createLedger,
  createLedgerIntegrityCheck,
  type Ledger,
  type LedgerAccount,
  type PostInput,
} from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import {
  createTransactionPendingPostings,
  createTransactionsErasure,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";

/**
 * NFR-04@accounts «Швидкість»: the journal entries of one batch of hand-off jobs are written together and each account's
 * balance changes once per batch — with the same numbers as one job at a time. Real API, real PostgreSQL, the worker's
 * own queues; synthetic names and amounts, fixed clock.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
testTelemetryForFile();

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

async function ok<T = { id: string }>(
  space: Space,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
): Promise<T> {
  const res = await app.inject({
    method,
    url,
    headers: { origin: WEB, ...principalHeader({ userId: space.accountId, householdId: space.householdId }) },
    ...(body ? { payload: body as object } : {}),
  });
  expect([200, 201, 204], `${method} ${url} ${res.body}`).toContain(res.statusCode);
  return (res.body === "" ? undefined : res.json()) as T;
}

/** The sizes of the committed batches of hand-off jobs. */
type Batches = number[];

/** The transactions queue of the wiring; `batches` null — without the batch method: every job alone. */
function handOffQueue(batches: Batches | null): WorkerQueue {
  const queue = workerQueues(db.databases).queues.find((q) => q.store.module === "transactions")!;
  const store: JobStore = { ...queue.store };
  if (batches === null) delete store.completeMany;
  else
    store.completeMany = async (job, owner, limit, work) => {
      let held = 0;
      await queue.store.completeMany!(job, owner, limit, (jobs, q) => {
        held = jobs.length;
        return work(jobs, q);
      });
      batches.push(held);
    };
  return { ...queue, store };
}

async function drain(householdId: string, queue: WorkerQueue = handOffQueue([])): Promise<void> {
  const worker = createWorker({ queues: [queue], households: async () => [householdId], concurrency: 1 });
  try {
    for (let i = 0; i < 200; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) return;
    }
    throw new Error("the queue did not drain");
  } finally {
    await worker.stop();
  }
}

/** The request's own hand-off fails: the job stays in the queue with nothing in the journal, as after an import. */
function journalOff(): void {
  for (const method of ["post", "correct", "reverse"] as const)
    vi.spyOn(ledger, method).mockRejectedValue(new Error("injected"));
}

const money = (amount: string, currency = "EUR") => ({ amount, currency });

async function account(space: Space, extraUsd = false): Promise<string> {
  const { id } = await ok(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний поточний",
    balance: money("1000.00"),
    balanceDate: "2026-09-01",
    ...(extraUsd ? { extraCurrencies: [{ ...money("500.00", "USD"), date: "2026-09-01" }] } : {}),
  });
  return id;
}

async function purchase(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  rest: { currency?: string; status?: string } = {},
): Promise<string> {
  const { id } = await ok(space, "POST", "/v1/transactions", {
    accountId,
    amount: money(amount, rest.currency),
    date,
    counterparty: "Синтетичний магазин",
    ...(rest.status ? { status: rest.status } : {}),
  });
  return id;
}

const transferred = (
  space: Space,
  from: string,
  to: string,
  amount: string,
  received: string,
  date: string,
) =>
  ok<{ outflow: { id: string }; inflow: { id: string } }>(space, "POST", "/v1/transactions/transfers", {
    fromAccountId: from,
    toAccountId: to,
    amount: money(amount),
    received: money(received),
    date,
  });

/** `n` purchases of 1.00, 2.00, … whose jobs are still queued. */
async function pile(space: Space, accountId: string, n: number): Promise<string[]> {
  journalOff();
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(await purchase(space, accountId, `-${i + 1}.00`, "2026-10-12"));
  vi.restoreAllMocks();
  return ids;
}

const balances = async (space: Space, accountId: string) =>
  (
    await ok<{ currencies: { balance: { amount: string; currency: string } }[] }>(
      space,
      "GET",
      `/v1/accounts/${accountId}`,
    )
  ).currencies.map((c) => `${c.balance.amount} ${c.balance.currency}`);

const rows = async <T = Record<string, unknown>>(sql: string, values: unknown[]): Promise<T[]> =>
  (await db.owner.query(sql, values)).rows as T[];

const count = async (sql: string, householdId: string): Promise<number> =>
  (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, [householdId]))[0]!.n;

const entriesOf = (householdId: string) =>
  count("ledger.entries WHERE household_id = $1 AND event_type IN ('transaction', 'transfer')", householdId);
const jobsNotDone = (householdId: string) =>
  count("transactions.jobs WHERE household_id = $1 AND state <> 'done'", householdId);

/** Differences between the balance cache and the postings, and the ledger's daily integrity check. */
async function integrity(householdId: string) {
  const wrong = await rows(
    `WITH sides AS (
       SELECT e.operation_date AS day, s.account_id, s.debit, s.credit
         FROM ledger.postings p
         JOIN ledger.entries e ON e.household_id = p.household_id AND e.id = p.entry_id
         CROSS JOIN LATERAL (VALUES (p.debit_account_id, p.amount, 0::numeric),
                                    (p.credit_account_id, 0::numeric, p.amount)) AS s(account_id, debit, credit)
        WHERE p.household_id = $1)
     SELECT c.account_id, c.day FROM ledger.daily_balances c
      WHERE c.household_id = $1
        AND (c.debits <> (SELECT coalesce(sum(debit), 0) FROM sides
                           WHERE sides.account_id = c.account_id AND sides.day <= c.day)
          OR c.credits <> (SELECT coalesce(sum(credit), 0) FROM sides
                            WHERE sides.account_id = c.account_id AND sides.day <= c.day))
     UNION ALL
     SELECT account_id, day FROM sides
      WHERE NOT EXISTS (SELECT 1 FROM ledger.daily_balances c
                         WHERE c.household_id = $1 AND c.account_id = sides.account_id AND c.day = sides.day)`,
    [householdId],
  );
  const findings = await createLedgerIntegrityCheck(
    db.databases.for("ledger"),
    async () => [householdId],
    () => undefined,
    () => undefined,
  ).run();
  return { wrong, findings };
}

/** Everything the two ways of handling must agree on, with ids named by what they stand for. */
async function snapshot(space: Space, known: ReadonlyMap<string, string>) {
  const names = new Map(known);
  names.set(space.householdId, "space");
  names.set(space.accountId, "user");
  for (const a of await rows<{ id: string; owner_id: string | null; currency: string; service_kind: string }>(
    `SELECT id, owner_id, currency, service_kind FROM ledger.accounts WHERE household_id = $1`,
    [space.householdId],
  ))
    names.set(a.id, `${a.service_kind ?? "own"} ${a.currency} ${known.get(a.owner_id ?? "") ?? ""}`);
  for (const s of await rows<{ id: string; account_id: string; currency: string }>(
    `SELECT a.owner_id AS id, a.id AS account_id, a.currency FROM ledger.accounts a
      WHERE a.household_id = $1 AND a.owner_id IS NOT NULL`,
    [space.householdId],
  ))
    if (!known.has(s.id)) names.set(s.id, `subaccount ${s.currency}`);
  for (const t of await rows<{ id: string; outflow_id: string }>(
    `SELECT id, outflow_id FROM transactions.transfers WHERE household_id = $1`,
    [space.householdId],
  ))
    names.set(t.id, `transfer of ${known.get(t.outflow_id) ?? "?"}`);
  const entries = await rows<{ id: string; idempotency_key: string }>(
    `SELECT id, idempotency_key FROM ledger.entries WHERE household_id = $1`,
    [space.householdId],
  );
  // A reversal's key is a digest of the reversed entry's random id.
  const named = (value: unknown) =>
    JSON.stringify(value)
      .replace(/reversal:[0-9a-f]{40,}/g, "reversal:digest")
      .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => names.get(id) ?? "id")
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)?/g, "time");
  for (const e of entries) names.set(e.id, `entry(${named(e.idempotency_key)})`);
  const set = async (sql: string) => (await rows(sql, [space.householdId])).map(named).sort();
  return {
    entries: await set(
      `SELECT id, source_module, source_id, event_type, operation_date::text, idempotency_key,
              reverses_entry_id, rules_version FROM ledger.entries WHERE household_id = $1`,
    ),
    postings: await set(
      `SELECT entry_id, seq, debit_account_id, credit_account_id, amount::text, currency, leg
         FROM ledger.postings WHERE household_id = $1`,
    ),
    conversions: (await rows(`SELECT * FROM ledger.conversions WHERE household_id = $1`, [space.householdId]))
      .map((r) => named({ ...r, household_id: undefined }))
      .sort(),
    daily: await set(
      `SELECT account_id, day::text, currency, debits::text, credits::text
         FROM ledger.daily_balances WHERE household_id = $1`,
    ),
    events: await set(
      `SELECT event_name, event_version, payload FROM ledger.outbox_events WHERE household_id = $1`,
    ),
    audit: await set(
      `SELECT entity_type, entity_id, action, actor_kind, actor_id, channel, changes
         FROM audit.entries WHERE household_id = $1`,
    ),
  };
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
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
          clock: { now: () => NOW },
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
          clock: { now: () => NOW },
          rates: (requests) =>
            createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW }).rates(requests),
          duplicates: createDuplicateCheck(),
          newId: randomUUID,
          flags: fakeFlags(),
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

afterEach(() => vi.restoreAllMocks());

/** Mixed rows of two accounts and two currencies, queued; then handled by `queue`. */
async function mixed(queue: WorkerQueue) {
  const space = await newSpace();
  const a = await account(space, true);
  const b = await account(space);
  await drain(space.householdId);
  // Posted at once (its job still queued: the worker finds the entry in effect), and one to correct.
  const posted = await purchase(space, a, "-3.00", "2026-10-05");
  const corrected = await purchase(space, a, "-7.00", "2026-10-06");
  await drain(space.householdId);
  const already = await purchase(space, a, "-4.00", "2026-10-07");
  // A transfer in the journal, to be taken apart while no hand-off can run.
  const apart = await transferred(space, a, b, "30.00", "30.00", "2026-10-13");
  journalOff();
  await ok(space, "DELETE", `/v1/transactions/${apart.outflow.id}/transfer`);
  await ok(space, "PATCH", `/v1/transactions/${corrected}`, { amount: money("-9.00") });
  const ids = [
    posted,
    corrected,
    already,
    await purchase(space, a, "-10.00", "2026-10-15"),
    await purchase(space, a, "-11.00", "2026-10-03"),
    await purchase(space, a, "250.00", "2026-10-09"),
    await purchase(space, a, "-12.50", "2026-09-20", { currency: "USD" }),
    await purchase(space, b, "-13.00", "2026-10-09"),
    await purchase(space, a, "-14.00", "2026-10-02", { status: "pending" }),
    await purchase(space, a, "-102.00", "2026-10-11"),
  ];
  // IMP-02 FR 5: as an imported row with the bank's fee in its amount.
  await db.owner.query(
    `UPDATE transactions.transactions SET source = 'imported', bank_fee = 2.00, bank_fee_currency = 'EUR',
            import_file_id = gen_random_uuid(), import_batch_id = gen_random_uuid(), import_row = 1
      WHERE id = $1`,
    [ids.at(-1)],
  );
  // FIN-03 FR 8: the difference is the fee, so the outflow has an own event besides the transfer's.
  const transfer = await transferred(space, a, b, "20.00", "19.50", "2026-10-04");
  ids.push(transfer.outflow.id, transfer.inflow.id, apart.outflow.id, apart.inflow.id);
  // Two jobs of one row in one batch: created and edited before either ran.
  journalOff();
  await ok(space, "PATCH", `/v1/transactions/${ids[3]}`, { amount: money("-15.00"), date: "2026-10-08" });
  vi.restoreAllMocks();
  await drain(space.householdId, queue);
  expect(await jobsNotDone(space.householdId)).toBe(0);
  const known = new Map([...ids.map((id, i) => [id, `transaction ${i}`] as const), [a, "A"], [b, "B"]]);
  return {
    snapshot: await snapshot(space, known),
    balances: [...(await balances(space, a)), ...(await balances(space, b))],
    integrity: await integrity(space.householdId),
  };
}

describe("NFR-04@accounts: the hand-offs of one batch write what one job at a time writes", () => {
  it("NFR-04@accounts: entries, legs, daily balances, events and audit are the same as one by one", async () => {
    const batches: Batches = [];
    const together = await mixed(handOffQueue(batches));
    const alone = await mixed(handOffQueue(null));
    expect(Math.max(...batches)).toBeGreaterThan(5);
    expect(together.snapshot.entries.length).toBeGreaterThan(12);
    expect(together.snapshot.postings.some((p) => p.includes('"fee"'))).toBe(true);
    expect(together.snapshot).toEqual(alone.snapshot);
    expect(together.balances).toEqual(alone.balances);
    expect(together.integrity).toEqual(alone.integrity);
    expect(together.integrity.wrong).toEqual([]);
  });

  it("NFR-04@accounts: one refused job fails alone, the others are written once", async () => {
    const space = await newSpace();
    const a = await account(space);
    await drain(space.householdId);
    const ids = await pile(space, a, 5);
    await db.owner.query(`
      CREATE OR REPLACE FUNCTION public.refuse_one() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF NEW.source_id = '${ids[2]}' THEN RAISE 'refused'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER refuse_one BEFORE INSERT ON ledger.entries FOR EACH ROW EXECUTE FUNCTION public.refuse_one();`);
    try {
      await drain(space.householdId);
    } finally {
      await db.owner.query("DROP TRIGGER refuse_one ON ledger.entries");
    }
    expect(await jobsNotDone(space.householdId)).toBe(1);
    expect(await entriesOf(space.householdId)).toBe(4);
    expect(await balances(space, a)).toEqual(["988 EUR"]);
    expect((await integrity(space.householdId)).wrong).toEqual([]);
  });

  it("NFR-04@accounts: a failure after the journal committed and before the jobs ended doubles nothing", async () => {
    const space = await newSpace();
    const a = await account(space);
    await drain(space.householdId);
    await pile(space, a, 5);
    const audited = await count("audit.entries WHERE household_id = $1", space.householdId);
    // The first audit entry after the batch's posting fails, once (a sequence is not rolled back).
    await db.owner.query(`
      CREATE SEQUENCE public.crash_once;
      GRANT USAGE ON SEQUENCE public.crash_once TO PUBLIC;
      CREATE FUNCTION public.crash_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS
        $$ BEGIN IF nextval('public.crash_once') = 1 THEN RAISE 'crash'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER crash_audit BEFORE INSERT ON audit.entries FOR EACH ROW EXECUTE FUNCTION public.crash_audit();`);
    try {
      await drain(space.householdId);
    } finally {
      await db.owner.query("DROP TRIGGER crash_audit ON audit.entries");
    }
    expect(await jobsNotDone(space.householdId)).toBe(0);
    expect(await entriesOf(space.householdId)).toBe(5);
    expect(await count("audit.entries WHERE household_id = $1", space.householdId)).toBe(audited + 5);
    expect(await balances(space, a)).toEqual(["985 EUR"]);
  });

  it("NFR-04@accounts: a batch never reports a reversed event as posted", async () => {
    const space = await newSpace();
    const a = await account(space);
    await drain(space.householdId);
    await pile(space, a, 2);
    // Posted by the request itself, then reversed behind the queued job: its key answers with the reversed entry.
    const gone = await purchase(space, a, "-7.00", "2026-10-12");
    const [entry] = await ledger.liveEntries(
      space.householdId,
      { module: "transactions", id: gone },
      "transaction",
    );
    await ledger.reverse(space.householdId, entry!.id, `test:${entry!.id}`);
    await drain(space.householdId);
    expect(await jobsNotDone(space.householdId)).toBe(1);
    expect(await balances(space, a)).toEqual(["997 EUR"]);
  });

  it("NFR-04@accounts: a row another request holds does not make a batch wait", async () => {
    const space = await newSpace();
    const a = await account(space);
    await drain(space.householdId);
    const ids = await pile(space, a, 5);
    const other = await newSpace();
    const b = await account(other);
    await drain(other.householdId);
    await pile(other, b, 2);
    await db.owner.query("BEGIN");
    await db.owner.query("SELECT 1 FROM transactions.transactions WHERE id = $1 FOR UPDATE", [ids[4]]);
    const running = drain(space.householdId);
    try {
      // Every row but the held one is posted while the edit still holds its row.
      await vi.waitFor(async () => expect(await balances(space, a)).toEqual(["990 EUR"]), {
        timeout: 3000,
        interval: 100,
      });
    } finally {
      await db.owner.query("COMMIT");
      await running;
    }
    expect(await balances(space, a)).toEqual(["985 EUR"]);
    // The other space's jobs and journal are untouched.
    expect(await jobsNotDone(other.householdId)).toBe(2);
    expect(await entriesOf(other.householdId)).toBe(0);
  });

  it("NFR-04@accounts: the erasure of the space during a batch waits for it, without a deadlock", async () => {
    const space = await newSpace();
    const a = await account(space);
    await drain(space.householdId);
    await pile(space, a, 5);
    const queue = handOffQueue([]);
    const handler = queue.handlers[0]!;
    let erasure: Promise<unknown> | undefined;
    const failures: string[] = [];
    await drain(space.householdId, {
      store: queue.store,
      handlers: [
        {
          ...handler,
          runMany: async (...args: Parameters<NonNullable<typeof handler.runMany>>) => {
            erasure ??= createTransactionsErasure(db.databases.for("transactions"))
              .eraseHousehold(space.householdId)
              .then(
                () => "erased",
                (e: { code?: string }) => e.code,
              );
            await new Promise((r) => setTimeout(r, 300));
            await handler.runMany!(...args).catch((e: { code?: string }) => {
              failures.push(e.code ?? String(e));
              throw e;
            });
          },
        },
        ...queue.handlers.slice(1),
      ],
    });
    expect(failures).toEqual([]);
    expect(await erasure).toBe("erased");
    expect(await entriesOf(space.householdId)).toBe(5);
  });

  it("NFR-04@accounts: an account's hand-offs are settled during a batch and after it, once", async () => {
    const space = await newSpace();
    const a = await account(space);
    await drain(space.householdId);
    await pile(space, a, 5);
    const settling = createTransactionPendingPostings(db.databases.for("transactions"), {
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger,
      audit,
    });
    const queue = handOffQueue([]);
    const handler = queue.handlers[0]!;
    let during: Promise<readonly string[] | null> | undefined;
    await drain(space.householdId, {
      store: queue.store,
      handlers: [
        {
          ...handler,
          runMany: async (...args: Parameters<NonNullable<typeof handler.runMany>>) => {
            during ??= settling.settle(space.householdId, a);
            await new Promise((r) => setTimeout(r, 200));
            await handler.runMany!(...args);
          },
        },
        ...queue.handlers.slice(1),
      ],
    });
    expect((await during)?.length).toBeGreaterThan(0);
    expect(await settling.settle(space.householdId, a)).toEqual([]);
    expect(await entriesOf(space.householdId)).toBe(5);
    expect(await balances(space, a)).toEqual(["985 EUR"]);
  });
});

describe("NFR-04@accounts: the journal's bulk posting keeps the balance cache", () => {
  async function open(): Promise<{ householdId: string; cash: LedgerAccount }> {
    const householdId = randomUUID();
    const cash = await ledger.openAccount(
      householdId,
      { module: "accounts", id: randomUUID() },
      { type: "asset", currency: "EUR" },
    );
    return { householdId, cash };
  }
  const spend = (
    account: string,
    amount: string,
    operationDate: string,
    key: string = randomUUID(),
  ): PostInput => ({
    source: { module: "transactions", id: randomUUID() },
    idempotencyKey: key,
    operationDate,
    event: { type: "transaction", account, amount: Money.of(amount, "EUR") },
  });
  const at = async (householdId: string, id: string) =>
    (
      await ledger.balancesAt(householdId, id, [
        "2026-10-01",
        "2026-10-03",
        "2026-10-05",
        "2026-10-07",
        "2026-10-09",
        "2026-10-20",
      ])
    ).map((m) => m.toDecimalString());

  it("NFR-04@accounts: a first cache, then days before, between and after the cached ones", async () => {
    const { householdId, cash } = await open();
    const first = await ledger.postMany(householdId, [
      spend(cash.id, "100.00", "2026-10-05"),
      spend(cash.id, "-1.00", "2026-10-07"),
    ]);
    expect(first).toHaveLength(2);
    expect(await at(householdId, cash.id)).toEqual(["0", "0", "100", "99", "99", "99"]);
    await ledger.postMany(householdId, [
      spend(cash.id, "-2.00", "2026-10-09"),
      spend(cash.id, "-3.00", "2026-10-01"),
      spend(cash.id, "-4.00", "2026-10-03"),
      spend(cash.id, "-5.00", "2026-10-07"),
    ]);
    expect(await at(householdId, cash.id)).toEqual(["-3", "-7", "93", "87", "85", "85"]);
    expect((await integrity(householdId)).wrong).toEqual([]);
  });

  it("NFR-04@accounts: a repeated key posts once and answers with its entry, as `post` does", async () => {
    const { householdId, cash } = await open();
    const [one, two] = [`a:${randomUUID()}`, `b:${randomUUID()}`];
    const used = await ledger.post(householdId, spend(cash.id, "-1.00", "2026-10-05", one));
    const got = await ledger.postMany(householdId, [
      spend(cash.id, "-9.00", "2026-10-09", one),
      spend(cash.id, "-2.00", "2026-10-05", two),
      spend(cash.id, "-7.00", "2026-10-07", two),
    ]);
    expect(got[0]).toEqual(used);
    expect(got[2]).toEqual(got[1]);
    expect(await at(householdId, cash.id)).toEqual(["0", "0", "-3", "-3", "-3", "-3"]);
    expect(await count("ledger.outbox_events WHERE household_id = $1", householdId)).toBe(2);
  });

  it("NFR-04@accounts: a single posting that commits during a batch is not lost", async () => {
    const { householdId, cash } = await open();
    await ledger.post(householdId, spend(cash.id, "100.00", "2026-10-05"));
    const ledgerDb = db.databases.for("ledger");
    const original = ledgerDb.inHousehold.bind(ledgerDb);
    let done = false;
    // Before the batch's first change of the account's balance, another transaction posts to it and commits.
    vi.spyOn(ledgerDb, "inHousehold").mockImplementation((id, work) =>
      original(id, (q) =>
        work({
          ...q,
          query: (async (text: string, values?: readonly unknown[]) => {
            if (!done && /UPDATE balance_versions/.test(text)) {
              done = true;
              await ledger.post(householdId, spend(cash.id, "-30.00", "2026-10-03"));
            }
            return q.query(text, values as unknown[]);
          }) as typeof q.query,
        }),
      ),
    );
    await ledger.postMany(householdId, [
      spend(cash.id, "-1.00", "2026-10-01"),
      spend(cash.id, "-2.00", "2026-10-07"),
    ]);
    expect(done).toBe(true);
    expect(await at(householdId, cash.id)).toEqual(["-1", "-31", "69", "67", "67", "67"]);
    const { wrong, findings } = await integrity(householdId);
    expect(wrong).toEqual([]);
    expect(Object.values(findings).filter((n) => n !== 0)).toEqual([]);
  });

  it("NFR-04@accounts: a key another transaction uses between the batch's read and its insert posts once", async () => {
    const { householdId, cash } = await open();
    // The service account exists already: made first by the batch, it would hold the other posting back.
    await ledger.post(householdId, spend(cash.id, "100.00", "2026-10-01"));
    const key = `race:${randomUUID()}`;
    const ledgerDb = db.databases.for("ledger");
    const original = ledgerDb.inHousehold.bind(ledgerDb);
    let done = false;
    vi.spyOn(ledgerDb, "inHousehold").mockImplementation((id, work) =>
      original(id, (q) =>
        work({
          ...q,
          query: (async (text: string, values?: readonly unknown[]) => {
            if (!done && /INSERT INTO entries/.test(text)) {
              done = true;
              await ledger.post(householdId, spend(cash.id, "-30.00", "2026-10-03", key));
            }
            return q.query(text, values as unknown[]);
          }) as typeof q.query,
        }),
      ),
    );
    const got = await ledger.postMany(householdId, [
      spend(cash.id, "-30.00", "2026-10-03", key),
      spend(cash.id, "-1.00", "2026-10-05"),
    ]);
    expect(done).toBe(true);
    expect(got).toHaveLength(2);
    expect(await at(householdId, cash.id)).toEqual(["100", "70", "69", "69", "69", "69"]);
    expect(await count("ledger.entries WHERE household_id = $1", householdId)).toBe(3);
    expect(await count("ledger.outbox_events WHERE household_id = $1", householdId)).toBe(3);
    expect((await integrity(householdId)).wrong).toEqual([]);
  });

  it("NFR-04@accounts: another space's account, record or key is unknown to a batch, and nothing is written", async () => {
    const [one, two] = [await open(), await open()];
    const [theirs] = await ledger.postMany(two.householdId, [spend(two.cash.id, "-5.00", "2026-10-03", "k")]);
    await expect(
      ledger.postMany(one.householdId, [
        spend(one.cash.id, "-1.00", "2026-10-03"),
        spend(two.cash.id, "-1.00", "2026-10-03"),
      ]),
    ).rejects.toMatchObject({ code: "UNKNOWN_ACCOUNT" });
    expect(await count("ledger.entries WHERE household_id = $1", one.householdId)).toBe(0);
    const ids = [theirs!.source.id];
    expect(await ledger.liveEntriesOf(one.householdId, "transactions", ids, "transaction")).toEqual([]);
    const [ours] = await ledger.postMany(one.householdId, [spend(one.cash.id, "-1.00", "2026-10-03", "k")]);
    expect(ours!.id).not.toBe(theirs!.id);
    expect((await at(two.householdId, two.cash.id)).at(-1)).toBe("-5");
  });
});
