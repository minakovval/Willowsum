import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createBulkActionsWorkerQueue } from "../src/modules/bulk-actions/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { leakText } from "./leak-text.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountNumbers,
  createAccountsServices,
} from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createRefundCategories,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import {
  createHoldSettlement,
  createOneSidedFlagging,
  createTransactionsErasure,
  createTransactionLookup,
  createTransactionOneSidedBulkActions,
  createTransactionPairing,
  createTransactionsServices,
  createTransferCandidates,
  createTransferMarking,
} from "../src/modules/transactions/index.ts";
import {
  createCardPaymentTransfers,
  createObviousPairs,
  createRefundPairLookup,
  createTransferMatchingServices,
  type ObviousPairs,
} from "../src/modules/transfer-matching/index.ts";
import { bulkActionsServicesFor } from "../src/wiring.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";

/**
 * IMP-03@PoC FR 33, FR 34 (AC43, AC50): the bulk actions of «Односторонні» and the sum of a selection of «Пари» through the real API on a real
 * PostgreSQL. Every name and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");
/** The clock of the bulk actions alone: moved to pass the 24 hours of «Відмінити». */
let bulkNow = NOW;
const OWN = "Переказ між своїми рахунками";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
let audit: ReturnType<typeof createAuditLog>;
let obvious: ObviousPairs;
/** What runs after a transaction entered by hand and after an import, wired as main.ts does. */
let afterArrival: ReturnType<typeof createCardPaymentTransfers>;
let flagOn = true;
let transfersOn = true;
const cardAccounts = new Set<string>();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

const newSpace = async (): Promise<Space> => {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
};

const call = (
  space: Space,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean; userId?: string } = {},
  extra: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...extra,
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

async function account(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Рахунок ${randomUUID().slice(0, 6)}`,
    balance: { amount: "5000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function setup() {
  const space = await newSpace();
  return { space, current: await account(space), savings: await account(space) };
}

async function add(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  text = "Крамниця Тест",
  status?: "pending",
  description = text,
) {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: text,
    // Transfer words are read in the description only (FR 25); the merchant of a refund is the counterparty.
    description,
    ...(status ? { status } : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function search(space: Space) {
  const res = await call(space, "POST", "/v1/transfer-proposals/search");
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { count: number; joined?: number };
}

interface Confirmed {
  id: string;
  pairKind: string;
  outflow: { transactionId: string };
  inflow: { transactionId: string };
  joinedBySystem: boolean;
}
const confirmed = async (space: Space) =>
  (await call(space, "GET", "/v1/transfer-pairs")).json().items as Confirmed[];

interface Proposal {
  outflow: { transactionId: string };
  inflow: { transactionId: string };
  pairKind: string;
  score: number;
  confidence: string;
}

/** The ports of «Очевидна пара» over `databases`, wired as main.ts does. */
function portsOver(databases: RealModulesDatabase["databases"]) {
  const trail = createAuditLog(databases.for("audit"));
  const directory = createCategoryDirectory({
    db: databases.for("categories"),
    audit: trail,
    newId: randomUUID,
  });
  const fx = createFxRates({ db: databases.for("fx-rates"), now: () => NOW });
  const rates = (requests: Parameters<typeof fx.rates>[0]) => fx.rates(requests);
  const lookup = createRefundPairLookup(databases.for("transfer-matching"));
  const candidates = createTransferCandidates(databases.for("transactions"));
  const marking = createTransferMarking(databases.for("transactions"), {
    inRefundPair: lookup.inPair,
    accounts: createAccountDirectory(databases.for("accounts")),
    ledger: createLedger(databases.for("ledger")),
    audit: trail,
    newId: randomUUID,
    rates,
  });
  return {
    db: databases.for("transfer-matching"),
    enabled: async () => flagOn,
    candidates,
    marking,
    rates,
    refunds: {
      audit: trail,
      sides: candidates,
      categories: createRefundCategories(databases.for("categorization"), directory),
    },
    holds: { sides: candidates },
  };
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const rates = (requests: Parameters<typeof fx.rates>[0]) => fx.rates(requests);
  const isEnabled = async (_h: string, flag: string) =>
    flag === "transactions.obvious-pairs" ? flagOn : flag !== "transactions.transfers" || transfersOn;
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
  const ports = portsOver(db.databases);
  const { candidates, refunds } = ports;
  const oneSided = {
    singles: candidates.singles,
    oneSided: candidates.oneSided,
    confirmed: candidates.confirmed,
    cards: async () => cardAccounts,
    ownNumbers: (h: string) =>
      createAccountNumbers(
        db.databases.for("accounts"),
        createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
      ).numbers(h),
    flag: (
      h: string,
      actor: string,
      items: Parameters<ReturnType<typeof createOneSidedFlagging>["flag"]>[2],
    ) =>
      createOneSidedFlagging(db.databases.for("transactions"), { accounts, ledger, audit }).flag(
        h,
        actor,
        items,
      ),
    today: async () => "2026-11-20",
  };
  obvious = createObviousPairs(ports);
  afterArrival = createCardPaymentTransfers({
    candidates,
    rates,
    paired: lookup.pairedIds,
    texts: candidates.pairingTexts,
    tableSides: candidates.tableTransferSides,
    cards: async () => cardAccounts,
    enabled: async () => true,
    mark: ports.marking.mark,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled },
        authenticate: testAuthenticate,
        rateLimits: "off",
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
          accounts,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: directory,
          flags: { isEnabled },
          rates,
          duplicates: createDuplicateCheck(),
        }),
        transferMatching: createTransferMatchingServices({
          candidates,
          rates,
          paired: lookup.pairedIds,
          // As main.ts wires it: what says which operation a side is (IMP-03 FR 35).
          sideFacts: {
            texts: (householdId, ids) => candidates.pairingTexts(householdId, ids),
            categories: (householdId, ids) =>
              createTransactionCategories(db.databases.for("categorization")).categoriesOf(householdId, ids),
          },
          oneSided,
          refunds,
          holds: {
            audit,
            sides: candidates,
            settlement: createHoldSettlement(db.databases.for("transactions"), { accounts, ledger, audit }),
          },
          obvious,
          totals: (amounts) =>
            createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }).total(amounts),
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
        bulkActions: bulkActionsServicesFor(
          audit,
          db.databases,
          { now: () => bulkNow },
          {
            isEnabled,
          },
        ),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/** The worker as main.ts wires it for bulk actions (no flags), until no job of the space is left. */
async function drain(space: Space, flags?: Parameters<typeof bulkActionsServicesFor>[3]): Promise<void> {
  const worker = createWorker({
    queues: [
      createBulkActionsWorkerQueue(
        db.databases.for("bulk-actions"),
        bulkActionsServicesFor(audit, db.databases, { now: () => bulkNow }, flags),
      ),
    ],
    households: async () => [space.householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 100; i++) {
      await worker.tick();
      await worker.idle();
      const { rows } = await db.owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM bulk_actions.jobs WHERE household_id = $1 AND state = 'queued'`,
        [space.householdId],
      );
      if (rows[0]!.n === 0) return;
    }
  } finally {
    await worker.stop();
  }
}

const audited = (space: Space, type: string, id: string) => audit.entriesFor(space.householdId, { type, id });

interface Report {
  id: string;
  status: string;
  count: number;
  changed: number;
  processed: number;
  skipped: Record<string, number>;
  skippedRecords: { id: string; reason: string; issue: string | null }[];
  undo: { restored: number; notRestored: number };
}
const MARK = "transactions.mark-transfer";
const NOT = "transactions.not-a-transfer";
const byIds = (action: string, ids: readonly string[]) => ({ action, selection: { kind: "ids", ids } });
async function run(space: Space, body: unknown) {
  const res = await call(space, "POST", "/v1/bulk-actions", body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Report;
}
async function undo(space: Space, id: string) {
  const res = await call(space, "POST", `/v1/bulk-actions/${id}/undo`);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as Report;
}
const report = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/bulk-actions/${id}`)).json() as Report;
const states = async (space: Space, ids: readonly string[]) => {
  const { rows } = await db.owner.query<{ state: string | null }>(
    `SELECT one_sided AS state FROM transactions.transactions
      WHERE household_id = $1 AND id = ANY($2::uuid[]) ORDER BY amount`,
    [space.householdId, [...ids]],
  );
  return rows.map((r) => r.state);
};

/** Two flagged one-sided transfers: a debit and a credit that are no pair of each other. */
async function two() {
  const s = await setup();
  const debit = await add(s.space, s.current, "-30.00", "2026-10-10", OWN);
  const credit = await add(s.space, s.current, "40.00", "2026-10-20", OWN);
  await search(s.space);
  return { ...s, debit, credit, ids: [debit, credit] };
}

describe("IMP-03@PoC FR 33: bulk actions on «Односторонні»", () => {
  beforeEach(() => {
    flagOn = true;
    bulkNow = NOW;
  });

  it.each([
    ["AC43: «Це переказ»", MARK, "marked"],
    ["AC61: «Це не переказ»", NOT, "dismissed"],
  ])("IMP-03@PoC %s on two, then undo", async (_name, action, state) => {
    const t = await two();
    expect(await states(t.space, t.ids)).toEqual(["flagged", "flagged"]);
    const preview = await call(t.space, "POST", "/v1/bulk-actions/preview", byIds(action, t.ids));
    expect(preview.json()).toMatchObject({ count: 2, changes: 2, background: false });
    expect(await states(t.space, t.ids)).toEqual(["flagged", "flagged"]);
    const done = await run(t.space, byIds(action, t.ids));
    expect(done).toMatchObject({ changed: 2, status: "completed" });
    expect(await states(t.space, t.ids)).toEqual([state, state]);
    // FR 22: only a marked one is out of income and expense.
    await drain(t.space);
    for (const id of t.ids) {
      const entries = await audited(t.space, "transactions.transaction", id);
      // DAT-03 FR 11: the flag's own entry only; the action writes one group entry.
      expect(entries.filter((e) => e.changes.some((c) => c.field === "oneSidedTransfer"))).toHaveLength(1);
    }
    expect(await audited(t.space, "bulk-actions.action", done.id)).toHaveLength(1);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 2, notRestored: 0 });
    expect(await states(t.space, t.ids)).toEqual(["flagged", "flagged"]);
  });

  it.each([
    ["«Це переказ», undone", MARK, true],
    ["«Це не переказ», undone", NOT, true],
    ["«Це не переказ»", NOT, false],
  ])("IMP-03@PoC FR 33: after %s the system joins no pair with the operation", async (_n, action, undone) => {
    const s = await setup();
    const debit = await add(s.space, s.current, "-500.00", "2026-10-10", OWN);
    await search(s.space);
    const done = await run(s.space, byIds(action, [debit]));
    if (undone) await undo(s.space, done.id);
    // The other side arrives later: an obvious pair (FR 25) but for the bulk action.
    await add(s.space, s.savings, "500.00", "2026-10-11", OWN);
    expect(await search(s.space)).toMatchObject({ joined: 0 });
    expect(await confirmed(s.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 25: without a bulk action the same two are joined (the control of the test above)", async () => {
    const s = await setup();
    await add(s.space, s.current, "-500.00", "2026-10-10", OWN);
    await search(s.space);
    await add(s.space, s.savings, "500.00", "2026-10-11", OWN);
    expect(await search(s.space)).toMatchObject({ joined: 1 });
  });

  it.each([
    ["no bulk action (the control)", 1, null, false],
    ["«Це переказ», undone", 0, MARK, true],
    ["«Це не переказ», undone", 0, NOT, true],
    ["«Це не переказ»", 0, NOT, false],
  ])(
    "IMP-03@PoC FR 33: a card payment that arrives after %s: the system joins %i",
    async (_n, joined, action, undone) => {
      const s = await setup();
      const debit = await add(s.space, s.current, "-200.00", "2026-10-10", OWN);
      await search(s.space);
      if (action) {
        const done = await run(s.space, byIds(action, [debit]));
        if (undone) await undo(s.space, done.id);
      }
      const credit = await add(s.space, s.savings, "200.00", "2026-10-11", "Payment received, thank you");
      cardAccounts.add(s.savings);
      try {
        const marked = await afterArrival.markFor(s.space.householdId, s.space.accountId, {
          transactionIds: [credit],
        });
        expect(marked).toBe(joined);
        expect(await confirmed(s.space)).toHaveLength(joined);
      } finally {
        cardAccounts.delete(s.savings);
      }
    },
  );

  it("IMP-03@PoC FR 33: the transfers of a table leave out an operation of a bulk action, also one read before it", async () => {
    const s = await setup();
    const batch = randomUUID();
    const debit = await add(s.space, s.current, "-70.00", "2026-10-10", OWN);
    const credit = await add(s.space, s.savings, "70.00", "2026-10-10", OWN);
    await db.owner.query(
      `UPDATE transactions.transactions SET source = 'imported', table_transfer = true, import_batch_id = $2 WHERE household_id = $1`,
      [s.space.householdId, batch],
    );
    const ports = portsOver(db.databases);
    const before = await ports.candidates.tableTransferSides(s.space.householdId, batch, 10);
    expect(before.map((t) => t.transactionId).sort()).toEqual([debit, credit].sort());
    const done = await run(s.space, byIds(MARK, [debit]));
    await undo(s.space, done.id);
    const after = await ports.candidates.tableTransferSides(s.space.householdId, batch, 10);
    expect(after.map((t) => t.transactionId)).toEqual([credit]);
    // The search read both sides before the action: refused under the rows' locks.
    expect(await ports.marking.mark(s.space.householdId, s.space.accountId, debit, credit)).toBe(false);
    // A person still joins them (FR 33).
    const byHand = await call(s.space, "POST", `/v1/transactions/${debit}/transfer`, {
      counterpartId: credit,
    });
    expect(byHand.statusCode, byHand.body).toBeLessThan(300);
  });

  it.each(["debit", "credit"] as const)(
    "IMP-03@PoC FR 33 (security): a join that waits for the %s sees the block committed meanwhile",
    async (side) => {
      const s = await setup();
      const h = s.space.householdId;
      const ids = {
        debit: await add(s.space, s.current, "-70.00", "2026-10-10", OWN),
        credit: await add(s.space, s.savings, "70.00", "2026-10-10", OWN),
      };
      let held!: (pid: number) => void;
      let release!: () => void;
      const holding = new Promise<number>((resolve) => (held = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      // As the bulk write: the row locked and its block inserted, not committed yet.
      const bulk = db.databases.for("transactions").inHousehold(h, async (q) => {
        await q.query(`SELECT 1 FROM transactions WHERE household_id = $1 AND id = $2 FOR UPDATE`, [
          h,
          ids[side],
        ]);
        await q.query(`INSERT INTO auto_join_blocks (household_id, transaction_id) VALUES ($1, $2)`, [
          h,
          ids[side],
        ]);
        held((await q.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows[0]!.pid);
        await gate;
      });
      const pid = await holding;
      const joining = portsOver(db.databases).marking.mark(h, s.space.accountId, ids.debit, ids.credit);
      try {
        await expect
          .poll(
            async () =>
              (
                await db.owner.query(
                  `SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`,
                  [pid],
                )
              ).rows.length,
            { timeout: 5000 },
          )
          .toBe(1);
      } finally {
        release();
        await bulk;
      }
      expect(await joining).toBe(false);
      expect(await confirmed(s.space)).toEqual([]);
    },
  );

  it("IMP-03@PoC FR 33 (security): a write checks the scope, the version and the operation's state again under its lock", async () => {
    const t = await two();
    const other = await two();
    const [target] = createTransactionOneSidedBulkActions(db.databases.for("transactions"), {
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger: createLedger(db.databases.for("ledger")),
      audit,
      enabled: async () => true,
    }).targets;
    const caller = { householdId: t.space.householdId, actorId: t.space.accountId, scoped: false };
    const marked = { state: "marked", evidence: null };
    const at = (await target!.read(caller, [t.debit])).get(t.debit)!.version;
    const scoped = { ...caller, scoped: true };
    expect((await target!.read(scoped, t.ids)).size).toBe(0);
    expect(await target!.write(scoped, t.debit, at, marked)).toEqual({ kind: "unavailable" });
    expect((await target!.read(caller, other.ids)).size).toBe(0);
    expect(await target!.write(caller, other.debit, at, marked)).toEqual({ kind: "unavailable" });
    expect(await target!.write(caller, t.debit, at - 1, marked)).toEqual({ kind: "conflict" });
    const [p] = await pairs(t, ["90.00"]);
    const paired = await call(t.space, "POST", `/v1/transactions/${p!.out}/transfer`, {
      counterpartId: p!.into,
    });
    expect(paired.statusCode, paired.body).toBeLessThan(300);
    const side = (await target!.read(caller, [p!.out])).get(p!.out)!.version;
    expect(await target!.write(caller, p!.out, side, marked)).toEqual({
      kind: "invalid",
      issue: "transaction.in_transfer",
    });
    expect(await states(t.space, t.ids)).toEqual(["flagged", "flagged"]);
  });

  it("IMP-03@PoC FR 33: the record of a changed operation is the space's own and is erased with it", async () => {
    const t = await two();
    const other = await two();
    await run(t.space, byIds(MARK, t.ids));
    await run(other.space, byIds(MARK, other.ids));
    const seen = (householdId: string) =>
      db.databases
        .for("transactions")
        .inHousehold(householdId, async (q) => (await q.query(`SELECT * FROM auto_join_blocks`)).rows.length);
    expect([await seen(t.space.householdId), await seen(other.space.householdId)]).toEqual([2, 2]);
    await createTransactionsErasure(db.databases.for("transactions")).eraseHousehold(t.space.householdId);
    expect([await seen(t.space.householdId), await seen(other.space.householdId)]).toEqual([0, 2]);
  });

  it("IMP-03@PoC FR 33: undo leaves what was changed after the action", async () => {
    const t = await two();
    const done = await run(t.space, byIds(MARK, t.ids));
    const changed = await call(t.space, "PUT", `/v1/transactions/${t.debit}/one-sided-transfer`, {
      isTransfer: false,
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 1, notRestored: 1 });
    expect(await states(t.space, t.ids)).toEqual(["dismissed", "flagged"]);
  });

  it("IMP-03@PoC FR 33: no undo 24 hours after the action", async () => {
    const t = await two();
    const done = await run(t.space, byIds(MARK, t.ids));
    bulkNow = NOW + 25 * 3_600_000;
    const res = await call(t.space, "POST", `/v1/bulk-actions/${done.id}/undo`);
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    expect(await states(t.space, t.ids)).toEqual(["marked", "marked"]);
  });

  it("IMP-03@PoC AC62: another space's and an unknown operation are skipped alike; the audit holds nothing of theirs", async () => {
    const t = await two();
    const other = await two();
    const unknown = randomUUID();
    const done = await run(t.space, byIds(NOT, [t.debit, other.debit, unknown]));
    expect(done).toMatchObject({ changed: 1, skipped: { unavailable: 2 } });
    expect(done.skippedRecords.map((r) => [r.reason, r.issue])).toEqual([
      ["unavailable", null],
      ["unavailable", null],
    ]);
    expect(await states(other.space, other.ids)).toEqual(["flagged", "flagged"]);
    await drain(t.space);
    const [entry] = await audited(t.space, "bulk-actions.action", done.id);
    expect(JSON.stringify(entry)).not.toContain(other.debit);
    expect(JSON.stringify(entry)).not.toContain(unknown);
    const none = await call(t.space, "POST", "/v1/bulk-actions", byIds(NOT, [other.debit, unknown]));
    expect(none.statusCode, none.body).toBe(404);
  });

  it("IMP-03@PoC FR 33: a side of a pair and a closed account are skipped with the reason", async () => {
    const t = await two();
    const [p] = await pairs(t, ["90.00"]);
    const paired = await call(t.space, "POST", `/v1/transactions/${p!.out}/transfer`, {
      counterpartId: p!.into,
    });
    expect(paired.statusCode, paired.body).toBeLessThan(300);
    const closedAccount = await account(t.space);
    const closed = await add(t.space, closedAccount, "-10.00", "2026-10-02");
    const res = await call(t.space, "POST", `/v1/accounts/${closedAccount}/close`, {
      closedOn: "2026-11-19",
      settlement: { kind: "adjustment" },
    });
    expect(res.statusCode, res.body).toBe(200);
    const done = await run(t.space, byIds(MARK, [t.debit, p!.out, closed]));
    expect(done).toMatchObject({ changed: 1, skipped: { invalid: 2 } });
    expect(done.skippedRecords.map((r) => r.issue).sort()).toEqual([
      "account.closed",
      "transaction.in_transfer",
    ]);
  });

  it("IMP-03@PoC FR 33: the same Idempotency-Key runs the action once", async () => {
    const t = await two();
    const key = { "idempotency-key": randomUUID() };
    const first = await call(t.space, "POST", "/v1/bulk-actions", byIds(MARK, t.ids), {}, key);
    const again = await call(t.space, "POST", "/v1/bulk-actions", byIds(MARK, t.ids), {}, key);
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.json().id).toBe(first.json().id);
  });

  it("IMP-03@PoC FR 33 (concurrency): two «Це переказ» at once change each operation once", async () => {
    const t = await two();
    const both = await Promise.all(
      [0, 1].map(() => call(t.space, "POST", "/v1/bulk-actions", byIds(MARK, t.ids))),
    );
    const changed = both.filter((r) => r.statusCode === 201).map((r) => (r.json() as Report).changed);
    expect(changed.reduce((a, b) => a + b, 0)).toBe(2);
    expect(await states(t.space, t.ids)).toEqual(["marked", "marked"]);
  });

  /** `n` copies of one stored operation, written straight to the table. */
  async function copies(space: Space, id: string, n: number) {
    const { rows } = await db.owner.query<{ id: string }>(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on)
       SELECT household_id, gen_random_uuid(), account_id, subaccount_id, amount - n, currency, occurred_on
         FROM transactions.transactions, generate_series(1, $3::int) n
        WHERE household_id = $1 AND id = $2
       RETURNING id`,
      [space.householdId, id, n],
    );
    return rows.map((r) => r.id);
  }

  it("IMP-03@PoC FR 33: more than 50 operations are marked and undone by the worker", async () => {
    const s = await setup();
    const one = await add(s.space, s.current, "-10.00", "2026-10-10");
    const ids = [one, ...(await copies(s.space, one, 50))];
    const started = await run(s.space, byIds(MARK, ids));
    expect(started).toMatchObject({ count: 51, status: "running", processed: 0 });
    await drain(s.space);
    expect(await report(s.space, started.id)).toMatchObject({ status: "completed", changed: 51 });
    await undo(s.space, started.id);
    await drain(s.space);
    expect((await report(s.space, started.id)).undo).toMatchObject({ restored: 51, notRestored: 0 });
    expect(new Set(await states(s.space, ids))).toEqual(new Set([null]));
  }, 120_000);

  it("IMP-03@PoC FR 33: 501 operations are refused and nothing changes", async () => {
    const s = await setup();
    const one = await add(s.space, s.current, "-10.00", "2026-10-10");
    const ids = [one, ...(await copies(s.space, one, 500))];
    const res = await call(s.space, "POST", "/v1/bulk-actions", byIds(MARK, ids));
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
    expect(new Set(await states(s.space, ids))).toEqual(new Set([null]));
  });

  it("IMP-03@PoC FR 33: without the release flag the actions do not exist", async () => {
    const t = await two();
    flagOn = false;
    transfersOn = false;
    const res = await call(t.space, "POST", "/v1/bulk-actions", byIds(MARK, t.ids));
    transfersOn = true;
    expect(res.statusCode, res.body).toBe(400);
    expect(await states(t.space, t.ids)).toEqual(["flagged", "flagged"]);
  });

  it.each(["owner", "admin", "editor"])(
    "IMP-03@PoC FR 33: «%s» runs and undoes both actions",
    async (role) => {
      const t = await two();
      for (const action of [MARK, NOT]) {
        const preview = await call(t.space, "POST", "/v1/bulk-actions/preview", byIds(action, t.ids), {
          role,
        });
        expect(preview.statusCode, preview.body).toBe(200);
        const res = await call(t.space, "POST", "/v1/bulk-actions", byIds(action, t.ids), { role });
        expect(res.statusCode, res.body).toBe(201);
        const back = await call(t.space, "POST", `/v1/bulk-actions/${res.json().id}/undo`, undefined, {
          role,
        });
        expect(back.statusCode, back.body).toBeLessThan(300);
      }
      expect(await states(t.space, t.ids)).toEqual(["flagged", "flagged"]);
    },
  );

  it.each([
    ["viewer", { role: "viewer" }],
    ["advisor", { role: "advisor" }],
    ["a scoped editor", { role: "editor", scoped: true }],
    ["a scoped viewer", { role: "viewer", scoped: true }],
  ])("IMP-03@PoC FR 33: %s runs, previews and undoes nothing", async (_n, principal) => {
    const t = await two();
    const done = await run(t.space, byIds(MARK, t.ids));
    for (const action of [MARK, NOT])
      for (const url of ["/v1/bulk-actions/preview", "/v1/bulk-actions"]) {
        const res = await call(t.space, "POST", url, byIds(action, t.ids), principal);
        expect(res.statusCode, res.body).toBe(403);
      }
    const back = await call(t.space, "POST", `/v1/bulk-actions/${done.id}/undo`, undefined, principal);
    expect(back.statusCode, back.body).toBe(403);
    expect(await states(t.space, t.ids)).toEqual(["marked", "marked"]);
  });
});

/** `n` transfer pairs, each on its own day, of different amounts — no pair is another's candidate. */
async function pairs(s: Awaited<ReturnType<typeof setup>>, amounts: readonly string[], text?: string) {
  const made: { out: string; into: string }[] = [];
  for (const [i, amount] of amounts.entries()) {
    const date = `2026-${String(i + 3).padStart(2, "0")}-10`;
    made.push({
      out: await add(s.space, s.current, `-${amount}`, date, text),
      into: await add(s.space, s.savings, amount, date, text),
    });
  }
  return made;
}

describe("IMP-03@PoC FR 34: the sum of a selection", () => {
  beforeEach(() => {
    flagOn = false;
  });
  const URL_ = "/v1/pair-totals/selection";
  const chosen = (...of: readonly (readonly [string, string])[]) => ({
    part: "proposals",
    proposals: of.map(([pairKind, inflowTransactionId]) => ({ pairKind, inflowTransactionId })),
  });
  const sumOf = async (space: Space, body: unknown) => {
    const res = await call(space, "POST", URL_, body);
    expect(res.statusCode, res.body).toBe(200);
    return res.json().directions as { direction: string; amount: unknown; count: number }[];
  };

  /** AC45's three proposals: a transfer, a refund and a hold. */
  async function three() {
    const s = await setup();
    const out = await add(s.space, s.current, "-500.00", "2026-05-10");
    const into = await add(s.space, s.savings, "498.00", "2026-05-10");
    await add(s.space, s.current, "-80.00", "2026-08-01", "Крамниця Друга");
    const refund = await add(s.space, s.current, "80.00", "2026-08-05", "Крамниця Друга");
    await add(s.space, s.current, "-45.20", "2026-10-10", "Кавʼярня Тест", "pending");
    const charge = await add(s.space, s.current, "-46.00", "2026-10-11", "Кавʼярня Тест");
    return { ...s, out, into, refund, charge };
  }

  it("IMP-03@PoC AC50: two ticked of 500, 80 and 46 sum to 580; the part's total stays 626", async () => {
    const t = await three();
    expect(await sumOf(t.space, chosen(["transfer", t.into], ["refund", t.refund]))).toMatchObject([
      { direction: "all", amount: { amount: "580", currency: "EUR" }, count: 2 },
    ]);
    expect(await sumOf(t.space, chosen(["hold", t.charge]))).toMatchObject([
      { amount: { amount: "46", currency: "EUR" }, count: 1 },
    ]);
    const all = await call(t.space, "GET", "/v1/pair-totals?part=proposals");
    expect(all.json().directions[0]).toMatchObject({ amount: { amount: "626" }, count: 3 });
  });

  it("IMP-03@PoC FR 34: an operation in two ticked proposals counts once", async () => {
    const s = await setup();
    await add(s.space, s.current, "-80.00", "2026-10-01");
    await add(s.space, s.savings, "-80.00", "2026-10-30");
    const credit = await add(s.space, s.current, "80.00", "2026-10-31");
    const listed = (await call(s.space, "GET", "/v1/transfer-proposals")).json().items as Proposal[];
    expect(listed.map((p) => [p.pairKind, p.inflow.transactionId]).sort()).toEqual([
      ["refund", credit],
      ["transfer", credit],
    ]);
    const [sum] = await sumOf(s.space, chosen(["transfer", credit], ["refund", credit]));
    expect(sum).toMatchObject({ amount: { amount: "80" }, count: 1 });
  });

  it("IMP-03@PoC FR 34: ticked one-sided transfers sum apart, debits and credits", async () => {
    const t = await two();
    await add(t.space, t.current, "-100.00", "2026-10-02", OWN);
    await search(t.space);
    const sums = await sumOf(t.space, { part: "one-sided", ids: [t.debit, t.credit, t.debit] });
    expect(sums).toMatchObject([
      { direction: "out", amount: { amount: "30" }, count: 1 },
      { direction: "in", amount: { amount: "40" }, count: 1 },
    ]);
  });

  it("IMP-03@PoC FR 34: another space's and unknown elements add nothing", async () => {
    const t = await three();
    const other = await three();
    const mixed = chosen(
      ["transfer", t.into],
      ["transfer", other.into],
      ["refund", other.refund],
      ["hold", randomUUID()],
    );
    expect(await sumOf(t.space, mixed)).toMatchObject([{ amount: { amount: "500" }, count: 1 }]);
    const theirs = await two();
    expect(await sumOf(t.space, { part: "one-sided", ids: theirs.ids })).toMatchObject([
      { count: 0 },
      { count: 0 },
    ]);
  });

  it("IMP-03@PoC FR 34: every role reads the sum of a selection; a scoped member gets nothing", async () => {
    const t = await three();
    const body = chosen(["transfer", t.into]);
    for (const role of ["owner", "admin", "editor", "viewer", "advisor"]) {
      const res = await call(t.space, "POST", URL_, body, { role });
      expect(res.statusCode, role).toBe(200);
      expect(res.json().directions[0]).toMatchObject({ count: 1 });
      // As GET /v1/pair-totals: a scoped member gets nothing (an owner or admin is never scoped).
      const scoped = await call(t.space, "POST", URL_, body, { role, scoped: true });
      expect(scoped.statusCode, role).toBe(["owner", "admin"].includes(role) ? 403 : 404);
      expect(leakText(scoped.body)).not.toContain('"directions"');
    }
  });
});

interface Listed {
  id: string;
  unambiguous: boolean;
  pairKind: string;
  outflow: { transactionId: string };
  inflow: { transactionId: string };
  purchases?: { transactionId: string }[];
}
const listed = async (space: Space) => {
  const res = await call(space, "GET", "/v1/transfer-proposals");
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { items: Listed[]; count: number; unambiguousCount: number; more: boolean };
};

/** Two clear pairs and a debit two credits fit equally: three proposals, one of them ambiguous. */
async function three() {
  const s = await setup();
  const clear = await pairs(s, ["11.00", "22.00"], OWN);
  const out = await add(s.space, s.current, "-33.00", "2026-05-10");
  const one = await add(s.space, s.savings, "33.00", "2026-05-10");
  const two = await add(s.space, s.savings, "33.00", "2026-05-10");
  const { items } = await listed(s.space);
  expect(items).toHaveLength(3);
  const doubted = items.find((p) => p.outflow.transactionId === out)!;
  expect([one, two]).toContain(doubted.inflow.transactionId);
  return { ...s, clear, out, doubted, items, ids: items.map((p) => p.id) };
}

/** A refund two purchases of the same merchant fit: one card with their list. */
async function refundCard() {
  const s = await setup();
  const older = await add(s.space, s.current, "-40.00", "2026-09-01", "Магазин Ромашка");
  const newer = await add(s.space, s.current, "-40.00", "2026-09-15", "Магазин Ромашка");
  const refund = await add(s.space, s.current, "40.00", "2026-09-20", "Магазин Ромашка");
  const { items, unambiguousCount } = await listed(s.space);
  expect(items).toHaveLength(1);
  expect(items[0]!.purchases?.map((p) => p.transactionId)).toEqual([newer, older]);
  expect(unambiguousCount).toBe(0);
  return { ...s, older, newer, refund, id: items[0]!.id };
}

/** `n` clear pairs, a week apart, written straight to the table. */
async function many(n: number) {
  const s = await setup();
  const [pair] = await pairs(s, ["11.00"]);
  for (const id of [pair!.out, pair!.into])
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on)
       SELECT household_id, gen_random_uuid(), account_id, subaccount_id, amount, currency, date '2000-01-01' + n * 7
         FROM transactions.transactions, generate_series(1, $3::int) n
        WHERE household_id = $1 AND id = $2`,
      [s.space.householdId, id, n - 1],
    );
  return s;
}

/** 320 debits and 320 credits of one day, 2026-06-02: 102 400 candidate pairs, above TOTAL_MAX. */
async function overflow(s: Awaited<ReturnType<typeof setup>>) {
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
     SELECT $1, gen_random_uuid(), s.account, gen_random_uuid(), s.amount, 'EUR', DATE '2026-06-02',
            'Олена Синтетична'
       FROM generate_series(1, 320) n,
            (VALUES ($2::uuid, -10.00), ($3::uuid, 10.00)) AS s(account, amount)`,
    [s.space.householdId, s.current, s.savings],
  );
}

describe("IMP-03@PoC FR 32, FR 33: the list of «Пропозиції»", () => {
  beforeEach(() => {
    flagOn = true;
  });
  const idsOf = (items: readonly Listed[]) => items.map((p) => p.id).sort();

  it("IMP-03@PoC FR 33: a proposal keeps its id between reads; a transfer and a refund of one credit have different ids", async () => {
    const s = await setup();
    await add(s.space, s.current, "-25.00", "2026-09-10", "Крамниця Липа");
    const credit = await add(s.space, s.current, "25.00", "2026-09-12", "Крамниця Липа");
    await add(s.space, s.savings, "-25.00", "2026-09-12");
    const { items, unambiguousCount } = await listed(s.space);
    expect(items.map((p) => [p.pairKind, p.inflow.transactionId]).sort()).toEqual([
      ["refund", credit],
      ["transfer", credit],
    ]);
    expect(new Set(idsOf(items)).size).toBe(2);
    expect(idsOf((await listed(s.space)).items)).toEqual(idsOf(items));
    // The two share the credit: the transfer, which scores more than 5 points less, is the doubted one.
    expect(items.filter((p) => p.unambiguous).map((p) => p.pairKind)).toEqual(["refund"]);
    expect(unambiguousCount).toBe(1);
  });

  it("IMP-03@PoC FR 32: a pair with another candidate as good is not unambiguous", async () => {
    const t = await three();
    expect(t.items.filter((p) => !p.unambiguous).map((p) => p.id)).toEqual([t.doubted.id]);
    expect((await listed(t.space)).unambiguousCount).toBe(2);
  });

  it("IMP-03@PoC FR 32: a refund card with a list of purchases is not unambiguous", async () => {
    const t = await refundCard();
    expect((await listed(t.space)).items).toMatchObject([{ id: t.id, unambiguous: false }]);
  });

  it("IMP-03@PoC FR 32: `unambiguousCount` counts the whole space when the list leaves some out", async () => {
    const s = await many(501);
    const list = await listed(s.space);
    expect(list.more).toBe(true);
    expect(list.count).toBeLessThan(501);
    expect(list.unambiguousCount).toBe(501);
  }, 180_000);

  it("IMP-03@PoC FR 33 (security): another space counts none of these proposals; a scoped member gets no list", async () => {
    const t = await three();
    const other = await setup();
    const [theirs] = await pairs(other, ["44.00"]);
    const list = await listed(other.space);
    expect(list).toMatchObject({ count: 1, unambiguousCount: 1 });
    expect(list.items.map((p) => p.outflow.transactionId)).toEqual([theirs!.out]);
    expect(t.ids).not.toContain(list.items[0]!.id);
    for (const role of ["editor", "viewer"]) {
      const res = await call(t.space, "GET", "/v1/transfer-proposals", undefined, { role, scoped: true });
      expect(res.statusCode, role).toBe(404);
      expect(leakText(res.body)).not.toContain('"unambiguousCount"');
      expect(leakText(res.body)).not.toContain(t.out);
    }
  });

  it("IMP-03@PoC FR 32: a pair whose other candidate is past the list's limit is not unambiguous", async () => {
    const s = await many(499);
    const out = await add(s.space, s.current, "-33.00", "1999-12-01");
    await add(s.space, s.savings, "33.00", "1999-12-01");
    await add(s.space, s.savings, "33.00", "1999-12-01");
    const list = await listed(s.space);
    expect(list.more).toBe(true);
    expect(list.unambiguousCount).toBe(499);
    const doubted = list.items.find((p) => p.outflow.transactionId === out)!;
    expect(doubted.unambiguous).toBe(false);
  }, 180_000);

  it("IMP-03@PoC FR 32: without «Очевидна пара» a refund several purchases fit has no list, and is not unambiguous either", async () => {
    flagOn = false;
    const s = await setup();
    await add(s.space, s.current, "-40.00", "2026-09-01", "Магазин Ромашка");
    await add(s.space, s.current, "-40.00", "2026-09-15", "Магазин Ромашка");
    await add(s.space, s.current, "40.00", "2026-09-20", "Магазин Ромашка");
    const list = await listed(s.space);
    expect(list).toMatchObject({ count: 1, unambiguousCount: 0, items: [{ unambiguous: false }] });
    expect(list.items[0]!.purchases).toBeUndefined();
  });

  it("IMP-03@PoC FR 33: after «Не пара» the next proposal of the same debit has another id; the others keep theirs", async () => {
    const t = await three();
    const res = await call(t.space, "POST", `/v1/transactions/${t.out}/not-transfer`, {
      counterpartId: t.doubted.inflow.transactionId,
    });
    expect(res.statusCode, res.body).toBe(200);
    const { items } = await listed(t.space);
    const next = items.find((p) => p.outflow.transactionId === t.out)!;
    expect(next.inflow.transactionId).not.toBe(t.doubted.inflow.transactionId);
    expect(t.ids).not.toContain(next.id);
    expect(items.filter((p) => t.ids.includes(p.id))).toHaveLength(2);
    // Its other candidate was rejected, so nothing competes with it any more.
    expect(next.unambiguous).toBe(true);
  });

  it("IMP-03@PoC FR 33: after «Не пара» the next proposal of the same credit has another id", async () => {
    const s = await setup();
    await add(s.space, s.current, "-33.00", "2026-05-10");
    await add(s.space, s.current, "-33.00", "2026-05-10");
    await add(s.space, s.savings, "33.00", "2026-05-10");
    const [first] = (await listed(s.space)).items;
    const res = await call(s.space, "POST", `/v1/transactions/${first!.outflow.transactionId}/not-transfer`, {
      counterpartId: first!.inflow.transactionId,
    });
    expect(res.statusCode, res.body).toBe(200);
    const [next] = (await listed(s.space)).items;
    expect(next!.inflow.transactionId).toBe(first!.inflow.transactionId);
    expect(next!.id).not.toBe(first!.id);
  });

  it("IMP-03@PoC FR 32: when even the whole-space read stops at its limit, no proposal is unambiguous", async () => {
    const s = await setup();
    // The refund (partial, 40 days later) is doubted by a transfer of the same credit.
    await add(s.space, s.current, "-80.00", "2026-01-05", "Крамниця Липа");
    const credit = await add(s.space, s.current, "25.00", "2026-02-14", "Крамниця Липа");
    await add(s.space, s.savings, "-25.00", "2026-02-14");
    const refundOf = (items: readonly Listed[]) =>
      items.find((p) => p.pairKind === "refund" && p.inflow.transactionId === credit)!;
    expect(refundOf((await listed(s.space)).items).unambiguous).toBe(false);
    // Newer than the doubting transfer, so the read's limit pushes that one out.
    await overflow(s);
    const list = await listed(s.space);
    expect(list.more).toBe(true);
    expect(refundOf(list.items).unambiguous).toBe(false);
    expect(list.unambiguousCount).toBe(0);
  }, 120_000);

  it("IMP-03@PoC FR 32: a transfer and a refund of one debit compete too", async () => {
    const s = await setup();
    const debit = await add(s.space, s.current, "-25.00", "2026-09-10", "Крамниця Липа");
    await add(s.space, s.current, "25.00", "2026-09-12", "Крамниця Липа");
    await add(s.space, s.savings, "25.00", "2026-09-12");
    const { items, unambiguousCount } = await listed(s.space);
    expect(items.map((p) => [p.pairKind, p.outflow.transactionId]).sort()).toEqual([
      ["refund", debit],
      ["transfer", debit],
    ]);
    expect(items.filter((p) => p.unambiguous).map((p) => p.pairKind)).toEqual(["refund"]);
    expect(unambiguousCount).toBe(1);
  });
});

const CONFIRM = "proposals.confirm";
const REJECT = "proposals.not-pair";
const every = (action: string, excluded: readonly string[] = []) => ({
  action,
  selection: { kind: "filter", filter: ["unambiguous.eq:true"], excluded },
});

/** `debit:credit` of every open proposal, sorted. */
const openSides = async (space: Space) =>
  (await listed(space)).items.map((p) => `${p.outflow.transactionId}:${p.inflow.transactionId}`).sort();
const idOf = (items: readonly Listed[], inflow: string) => {
  const found = items.find((p) => p.inflow.transactionId === inflow);
  expect(found, inflow).toBeDefined();
  return found!.id;
};

const preview = async (space: Space, body: unknown) => {
  const res = await call(space, "POST", "/v1/bulk-actions/preview", body);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    count: number;
    changes: number;
    skipped: Record<string, number>;
    examples: unknown[];
  };
};
const marking = () => portsOver(db.databases).marking;

describe("IMP-03@PoC FR 32, FR 33: bulk actions on «Пропозиції»", () => {
  beforeEach(() => {
    flagOn = true;
  });

  it("IMP-03@PoC AC41: «Підтвердити всі» confirms the two unambiguous pairs; undo returns them and the system joins neither", async () => {
    const t = await three();
    const before = await openSides(t.space);
    const list = await listed(t.space);
    expect(list.unambiguousCount).toBe(2);
    expect(
      list.items
        .filter((p) => p.unambiguous)
        .map((p) => p.id)
        .sort(),
    ).toEqual(
      list.items
        .filter((p) => p.id !== t.doubted.id)
        .map((p) => p.id)
        .sort(),
    );
    expect(await preview(t.space, every(CONFIRM))).toMatchObject({ count: 2, changes: 2 });
    const done = await run(t.space, every(CONFIRM));
    expect(done).toMatchObject({ count: 2, changed: 2 });
    expect((await confirmed(t.space)).map((p) => p.outflow.transactionId).sort()).toEqual(
      t.clear.map((p) => p.out).sort(),
    );
    expect((await listed(t.space)).items.map((p) => p.id)).toEqual([t.doubted.id]);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 2, notRestored: 0 });
    expect(await openSides(t.space)).toEqual(before);
    await search(t.space);
    expect(await confirmed(t.space)).toEqual([]);
    for (const p of t.clear)
      expect(await marking().mark(t.space.householdId, t.space.accountId, p.out, p.into)).toBe(false);
  });

  it("IMP-03@PoC AC42: «Підтвердити» skips the ambiguous pair; «Не пара» rejects all three and undo returns them", async () => {
    const t = await three();
    const before = await openSides(t.space);
    expect(await preview(t.space, byIds(CONFIRM, t.ids))).toMatchObject({
      count: 3,
      changes: 2,
      skipped: { invalid: 1 },
      examples: [{ id: t.doubted.id, reason: "invalid", issue: "proposal.ambiguous" }],
    });
    const rejected = await run(t.space, byIds(REJECT, t.ids));
    expect(rejected).toMatchObject({ changed: 3 });
    // The other credit of the ambiguous debit is its next proposal; the three rejected pairs are not listed.
    expect((await openSides(t.space)).filter((p) => before.includes(p))).toEqual([]);
    expect((await undo(t.space, rejected.id)).undo).toMatchObject({ restored: 3, notRestored: 0 });
    expect(await openSides(t.space)).toEqual(before);
    await search(t.space);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 33: without the bulk undo the system joins the pair; after «Не пара» and undo it does not", async () => {
    const s = await setup();
    const [control] = await pairs(s, ["11.00"], OWN);
    await search(s.space);
    expect((await confirmed(s.space)).map((p) => p.outflow.transactionId)).toEqual([control!.out]);
    const t = await setup();
    const [pair] = await pairs(t, ["11.00"], OWN);
    const done = await run(t.space, every(REJECT));
    await undo(t.space, done.id);
    await search(t.space);
    expect(await confirmed(t.space)).toEqual([]);
    expect(await marking().mark(t.space.householdId, t.space.accountId, pair!.out, pair!.into)).toBe(false);
    // A person still confirms it.
    const byHand = await run(t.space, every(CONFIRM));
    expect(byHand.changed).toBe(1);
  });

  it("IMP-03@PoC AC60: bulk «Не пара» of a refund card rejects the refund with every purchase of its list", async () => {
    const t = await refundCard();
    expect(await preview(t.space, byIds(CONFIRM, [t.id]))).toMatchObject({
      changes: 0,
      examples: [{ reason: "invalid", issue: "proposal.ambiguous" }],
    });
    const done = await run(t.space, byIds(REJECT, [t.id]));
    expect(done.changed).toBe(1);
    await search(t.space);
    expect(await confirmed(t.space)).toEqual([]);
    expect((await listed(t.space)).items).toEqual([]);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 1 });
    const back = (await listed(t.space)).items;
    expect(back[0]!.purchases?.map((p) => p.transactionId)).toEqual([t.newer, t.older]);
    await search(t.space);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 33: a purchase a person rejected stays rejected after bulk «Не пара» of the card and its undo", async () => {
    const s = await setup();
    const rejected = await add(s.space, s.current, "-40.00", "2026-09-01", "Магазин Ромашка");
    const middle = await add(s.space, s.current, "-40.00", "2026-09-10", "Магазин Ромашка");
    const newer = await add(s.space, s.current, "-40.00", "2026-09-15", "Магазин Ромашка");
    const refund = await add(s.space, s.current, "40.00", "2026-09-20", "Магазин Ромашка");
    const byHand = await call(s.space, "POST", "/v1/refund-pairs/dismiss", {
      purchaseId: rejected,
      refundId: refund,
    });
    expect(byHand.statusCode, byHand.body).toBe(200);
    const card = async () => {
      const { items } = await listed(s.space);
      expect(items).toHaveLength(1);
      expect(items[0]!.purchases?.map((p) => p.transactionId)).toEqual([newer, middle]);
      return items[0]!.id;
    };
    const done = await run(s.space, byIds(REJECT, [await card()]));
    expect(done.changed).toBe(1);
    expect((await listed(s.space)).items).toEqual([]);
    expect((await undo(s.space, done.id)).undo).toMatchObject({ restored: 1 });
    await card();
    const { rows } = await db.owner.query<{ first_id: string }>(
      `SELECT first_id::text FROM transfer_matching.pair_dismissals WHERE household_id = $1`,
      [s.space.householdId],
    );
    expect(rows.map((r) => r.first_id)).toEqual([rejected]);
  });

  /** A purchase and its refund, and a pending hold with its charge: one proposal of each other kind. */
  async function refundAndHold() {
    const s = await setup();
    const bought = await add(s.space, s.current, "-15.00", "2026-09-01", "Кав'ярня Зерно");
    const refund = await add(s.space, s.current, "15.00", "2026-09-05", "Кав'ярня Зерно");
    const hold = await add(s.space, s.savings, "-60.00", "2026-10-01", "Готель Тиса", "pending");
    const charge = await add(s.space, s.savings, "-60.00", "2026-10-03", "Готель Тиса");
    const { items } = await listed(s.space);
    expect(items.map((p) => p.pairKind).sort()).toEqual(["hold", "refund"]);
    return { ...s, bought, refund, hold, charge, ids: items.map((p) => p.id) };
  }
  const hidden = async (space: Space, id: string) =>
    (
      await db.owner.query<{ hidden: boolean }>(
        `SELECT hidden FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
        [space.householdId, id],
      )
    ).rows[0]!.hidden;

  it("IMP-03@PoC FR 33: refund and hold pairs are confirmed and undone; the refund is not joined again", async () => {
    const t = await refundAndHold();
    const before = await openSides(t.space);
    const done = await run(t.space, byIds(CONFIRM, t.ids));
    expect(done).toMatchObject({ changed: 2 });
    expect((await confirmed(t.space)).map((p) => p.pairKind).sort()).toEqual(["hold", "refund"]);
    expect(await hidden(t.space, t.hold)).toBe(true);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 2, notRestored: 0 });
    expect(await hidden(t.space, t.hold)).toBe(false);
    expect(await openSides(t.space)).toEqual(before);
    await search(t.space);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 33: refund and hold pairs are rejected and returned; the refund is not joined again", async () => {
    const t = await refundAndHold();
    const before = await openSides(t.space);
    const done = await run(t.space, byIds(REJECT, t.ids));
    expect(done).toMatchObject({ changed: 2 });
    expect((await listed(t.space)).items).toEqual([]);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 2, notRestored: 0 });
    expect(await openSides(t.space)).toEqual(before);
    await search(t.space);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 33: a refund pair a person took apart and confirmed again is not undone", async () => {
    const t = await refundAndHold();
    const done = await run(t.space, byIds(CONFIRM, t.ids));
    const apart = await call(t.space, "DELETE", `/v1/refund-pairs/${t.refund}`);
    expect(apart.statusCode, apart.body).toBe(200);
    const again = await call(t.space, "POST", "/v1/refund-pairs", {
      purchaseId: t.bought,
      refundId: t.refund,
    });
    expect(again.statusCode, again.body).toBe(201);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 1, notRestored: 1 });
    expect((await confirmed(t.space)).map((p) => p.pairKind)).toEqual(["refund"]);
  });

  it("IMP-03@PoC FR 33: a transfer and a refund proposal of one credit are two records of their own", async () => {
    const s = await setup();
    await add(s.space, s.current, "-25.00", "2026-09-10", "Крамниця Липа");
    const credit = await add(s.space, s.current, "25.00", "2026-09-12", "Крамниця Липа");
    await add(s.space, s.savings, "-25.00", "2026-09-12");
    const { items, unambiguousCount } = await listed(s.space);
    expect(items.map((p) => [p.pairKind, p.inflow.transactionId]).sort()).toEqual([
      ["refund", credit],
      ["transfer", credit],
    ]);
    expect(new Set(items.map((p) => p.id)).size).toBe(2);
    // The two share the credit: the transfer, which scores more than 5 points less, is the doubted one.
    expect(items.filter((p) => p.unambiguous).map((p) => p.pairKind)).toEqual(["refund"]);
    expect(unambiguousCount).toBe(1);
    const done = await run(
      s.space,
      byIds(
        REJECT,
        items.map((p) => p.id),
      ),
    );
    expect(done.changed).toBe(2);
    expect((await undo(s.space, done.id)).undo).toMatchObject({ restored: 2 });
    expect((await listed(s.space)).items).toHaveLength(2);
  });

  it("IMP-03@PoC FR 32: «Підтвердити» skips a pair whose other candidate is past the list's limit", async () => {
    const s = await many(499);
    const out = await add(s.space, s.current, "-33.00", "1999-12-01");
    await add(s.space, s.savings, "33.00", "1999-12-01");
    await add(s.space, s.savings, "33.00", "1999-12-01");
    const doubted = (await listed(s.space)).items.find((p) => p.outflow.transactionId === out)!;
    expect(await preview(s.space, byIds(CONFIRM, [doubted.id]))).toMatchObject({
      count: 1,
      changes: 0,
      examples: [{ id: doubted.id, reason: "invalid", issue: "proposal.ambiguous" }],
    });
    expect(await run(s.space, byIds(CONFIRM, [doubted.id]))).toMatchObject({ changed: 0 });
    expect(await confirmed(s.space)).toEqual([]);
  }, 180_000);

  it("IMP-03@PoC FR 32: when even the whole-space read stops at its limit, «Підтвердити всі» takes nothing", async () => {
    const s = await setup();
    await overflow(s);
    // A clear pair, newer than the rest, so it is read and listed.
    const out = await add(s.space, s.current, "-11.00", "2026-07-10");
    await add(s.space, s.savings, "11.00", "2026-07-10");
    const list = await listed(s.space);
    expect(list).toMatchObject({ more: true, unambiguousCount: 0 });
    const clear = list.items.find((p) => p.outflow.transactionId === out)!;
    const all = await call(s.space, "POST", "/v1/bulk-actions", every(CONFIRM));
    expect(all.statusCode, all.body).toBe(404);
    expect(await preview(s.space, byIds(CONFIRM, [clear.id]))).toMatchObject({
      changes: 0,
      examples: [{ id: clear.id, reason: "invalid", issue: "proposal.ambiguous" }],
    });
    expect(await confirmed(s.space)).toEqual([]);
  }, 180_000);

  it("IMP-03@PoC FR 32: without an unambiguous proposal the count is 0 and «Підтвердити всі» does nothing", async () => {
    const t = await refundCard();
    const res = await call(t.space, "POST", "/v1/bulk-actions", every(CONFIRM));
    expect(res.statusCode, res.body).toBe(404);
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 32: «Підтвердити всі» leaves out the excluded cards", async () => {
    const s = await setup();
    const [a, b] = await pairs(s, ["11.00", "22.00"]);
    const { items } = await listed(s.space);
    const done = await run(s.space, every(CONFIRM, [idOf(items, a!.into)]));
    expect(done).toMatchObject({ count: 1, changed: 1 });
    expect((await confirmed(s.space)).map((p) => p.outflow.transactionId)).toEqual([b!.out]);
  });

  const pairCount = async (space: Space) =>
    (
      await db.owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM transactions.transfers WHERE household_id = $1`,
        [space.householdId],
      )
    ).rows[0]!.n;

  it("IMP-03@PoC FR 32, FR 33: 51 pairs are confirmed and undone by the worker", async () => {
    const s = await many(51);
    expect((await listed(s.space)).unambiguousCount).toBe(51);
    const started = await run(s.space, every(CONFIRM));
    expect(started).toMatchObject({ count: 51, status: "running" });
    await drain(s.space);
    expect(await report(s.space, started.id)).toMatchObject({ status: "completed", changed: 51 });
    expect(await pairCount(s.space)).toBe(51);
    await undo(s.space, started.id);
    await drain(s.space);
    expect((await report(s.space, started.id)).undo).toMatchObject({ restored: 51, notRestored: 0 });
    expect(await pairCount(s.space)).toBe(0);
  }, 180_000);

  it("IMP-03@PoC AC44: «Підтвердити всі» of 501 pairs is refused with the limit and no pair changes", async () => {
    const s = await many(501);
    expect((await listed(s.space)).unambiguousCount).toBe(501);
    for (const url of ["/v1/bulk-actions/preview", "/v1/bulk-actions"]) {
      const res = await call(s.space, "POST", url, every(CONFIRM));
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ code: "LIMIT_REACHED", limit: 500 });
    }
    expect(await pairCount(s.space)).toBe(0);
  }, 180_000);

  it("IMP-03@PoC FR 33: a pair changed after the action is not restored; the audit has one group entry", async () => {
    const s = await setup();
    const [a, b] = await pairs(s, ["11.00", "22.00"]);
    const done = await run(s.space, every(CONFIRM));
    await drain(s.space);
    const [entry] = await audited(s.space, "bulk-actions.action", done.id);
    expect(entry).toBeDefined();
    expect(await audited(s.space, "transactions.transaction", a!.out)).toHaveLength(1);
    // As an edit of a side does.
    await db.owner.query(
      `UPDATE transactions.transactions SET version = version + 1 WHERE household_id = $1 AND id = $2`,
      [s.space.householdId, a!.out],
    );
    expect((await undo(s.space, done.id)).undo).toMatchObject({ restored: 1, notRestored: 1 });
    expect((await confirmed(s.space)).map((p) => p.outflow.transactionId)).toEqual([a!.out]);
    expect(await openSides(s.space)).toEqual([`${b!.out}:${b!.into}`]);
  });

  it("IMP-03@PoC FR 33 (security): ids of another space are skipped as missing ones, with none of their data", async () => {
    const mine = await setup();
    const [a] = await pairs(mine, ["11.00"]);
    const other = await setup();
    const [theirs] = await pairs(other, ["22.00"]);
    const foreign = (await listed(other.space)).items[0]!.id;
    const own = idOf((await listed(mine.space)).items, a!.into);
    const done = await run(mine.space, byIds(CONFIRM, [own, foreign, randomUUID()]));
    expect(done).toMatchObject({ changed: 1, skipped: { unavailable: 2 } });
    expect(await confirmed(other.space)).toEqual([]);
    await drain(mine.space);
    const trail = JSON.stringify(await audited(mine.space, "bulk-actions.action", done.id));
    expect(trail).toContain(a!.out);
    expect(trail).not.toContain(theirs!.out);
    expect(trail).not.toContain(theirs!.into);
    const none = await call(mine.space, "POST", "/v1/bulk-actions", byIds(REJECT, [foreign]));
    expect(none.statusCode, none.body).toBe(404);
  });

  it("IMP-03@PoC FR 33: the same Idempotency-Key confirms once", async () => {
    const s = await setup();
    await pairs(s, ["11.00"]);
    const key = { "idempotency-key": randomUUID() };
    const first = await call(s.space, "POST", "/v1/bulk-actions", every(CONFIRM), {}, key);
    const again = await call(s.space, "POST", "/v1/bulk-actions", every(CONFIRM), {}, key);
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.json().id).toBe(first.json().id);
    expect(await pairCount(s.space)).toBe(1);
  });

  it.each(["owner", "admin", "editor"])(
    "IMP-03@PoC FR 33: «%s» confirms, rejects and undoes proposals",
    async (role) => {
      const s = await setup();
      await pairs(s, ["11.00"]);
      for (const action of [CONFIRM, REJECT]) {
        const res = await call(s.space, "POST", "/v1/bulk-actions", every(action), { role });
        expect(res.statusCode, res.body).toBe(201);
        expect(res.json().changed).toBe(1);
        const back = await call(s.space, "POST", `/v1/bulk-actions/${res.json().id}/undo`, undefined, {
          role,
        });
        expect(back.statusCode, back.body).toBeLessThan(300);
      }
      expect((await listed(s.space)).items).toHaveLength(1);
    },
  );

  it.each([
    ["viewer", { role: "viewer" }],
    ["advisor", { role: "advisor" }],
    ["a scoped editor", { role: "editor", scoped: true }],
    ["a scoped viewer", { role: "viewer", scoped: true }],
  ])("IMP-03@PoC FR 33: %s runs, previews and undoes no proposal action", async (_n, principal) => {
    const s = await setup();
    await pairs(s, ["11.00", "22.00"]);
    const { items } = await listed(s.space);
    const done = await run(s.space, byIds(CONFIRM, [items[0]!.id]));
    for (const action of [CONFIRM, REJECT])
      for (const url of ["/v1/bulk-actions/preview", "/v1/bulk-actions"])
        for (const body of [byIds(action, [items[1]!.id]), every(action)]) {
          const res = await call(s.space, "POST", url, body, principal);
          expect(res.statusCode, res.body).toBe(403);
        }
    const back = await call(s.space, "POST", `/v1/bulk-actions/${done.id}/undo`, undefined, principal);
    expect(back.statusCode, back.body).toBe(403);
    expect(await pairCount(s.space)).toBe(1);
  });

  it("IMP-03@PoC FR 33: without the release flag of transfers the proposal actions do not exist", async () => {
    const s = await setup();
    await pairs(s, ["11.00"]);
    transfersOn = false;
    const res = await call(s.space, "POST", "/v1/bulk-actions", every(CONFIRM));
    transfersOn = true;
    expect(res.statusCode, res.body).toBe(400);
    expect(await pairCount(s.space)).toBe(0);
  });

  /** The target of the actions, as the worker and the routes get it. */
  const proposalsTarget = () =>
    bulkActionsServicesFor(
      audit,
      db.databases,
      { now: () => bulkNow },
      { isEnabled: async () => true },
    ).deps.registry.targets.get("transfer-proposals")!;
  const callerOf = (space: Space) => ({
    householdId: space.householdId,
    actorId: space.accountId,
    scoped: false,
  });
  const blockedIds = async (space: Space) =>
    (
      await db.owner.query<{ id: string }>(
        `SELECT transaction_id::text AS id FROM transactions.auto_join_blocks WHERE household_id = $1`,
        [space.householdId],
      )
    ).rows
      .map((r) => r.id)
      .sort();
  /** Every write of the kind into `table` fails while `work` runs, as in a crash. */
  async function broken<T>(table: string, on: string, work: () => Promise<T>): Promise<T> {
    await db.owner.query(`CREATE OR REPLACE FUNCTION public.test_crash() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'test crash'; END $$`);
    await db.owner.query(
      `CREATE TRIGGER test_crash BEFORE ${on.replace("|", `ON ${table} FOR EACH ROW`)} EXECUTE FUNCTION public.test_crash()`,
    );
    try {
      return await work();
    } finally {
      await db.owner.query(`DROP TRIGGER test_crash ON ${table}`);
    }
  }

  it("IMP-03@PoC FR 33 (security): the target checks the scope, the version and the pair's state itself", async () => {
    const s = await setup();
    await pairs(s, ["11.00", "22.00"]);
    const ids = (await listed(s.space)).items.map((p) => p.id);
    const [id] = ids;
    const target = proposalsTarget();
    const caller = callerOf(s.space);
    const scoped = { ...caller, scoped: true };
    const open = (await target.read(caller, [id!])).get(id!)!;
    const confirm = { ...open.values, state: "pair" };
    expect(await target.select(scoped, ["unambiguous.eq:true"], [], 500)).toEqual({ ids: [], count: 0 });
    expect((await target.read(scoped, ids)).size).toBe(0);
    expect(await target.write(scoped, id!, open.version, confirm)).toEqual({ kind: "unavailable" });
    expect(await target.write(caller, id!, open.version + 1, confirm)).toEqual({ kind: "conflict" });
    expect(await pairCount(s.space)).toBe(0);
    const done = await target.write(caller, id!, open.version, confirm);
    expect(done.kind).toBe("changed");
    const version = done.kind === "changed" ? done.version : 0;
    const reject = { ...open.values, state: "dismissed" };
    expect(await target.write(caller, id!, version, reject)).toEqual({ kind: "conflict" });
    expect(await target.write(scoped, id!, version, open.values)).toEqual({ kind: "unavailable" });
    expect(await target.write(caller, id!, version + 1, open.values)).toEqual({ kind: "conflict" });
    expect(await pairCount(s.space)).toBe(1);
    expect(await blockedIds(s.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 32: a pair that became ambiguous before its part of the background action is not confirmed", async () => {
    const s = await many(51);
    const started = await run(s.space, every(CONFIRM));
    const { rows } = await db.owner.query<{ id: string }>(
      `SELECT id::text FROM transactions.transactions
        WHERE household_id = $1 AND amount < 0 AND occurred_on = DATE '2000-01-08'`,
      [s.space.householdId],
    );
    // A day later: the first pair stays the proposed one, now with a rival.
    await add(s.space, s.savings, "11.00", "2000-01-09");
    await drain(s.space);
    expect(await report(s.space, started.id)).toMatchObject({ changed: 50, skipped: { conflict: 1 } });
    const { rowCount } = await db.owner.query(
      `SELECT 1 FROM transactions.transfers WHERE household_id = $1 AND outflow_id = $2`,
      [s.space.householdId, rows[0]!.id],
    );
    expect(rowCount).toBe(0);
  }, 180_000);

  it("IMP-03@PoC FR 33: a transfer dismissed after its card was read is not joined", async () => {
    const s = await setup();
    const [p] = await pairs(s, ["11.00"]);
    const h = s.space.householdId;
    const pairing = createTransactionPairing(db.databases.for("transactions"), {
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger: createLedger(db.databases.for("ledger")),
      audit,
      newId: randomUUID,
      rates: async () => [],
      inRefundPair: async () => new Set(),
    });
    expect(await pairing.dismiss(h, s.space.accountId, p!.out, p!.into)).toBe(true);
    expect(await pairing.join(h, s.space.accountId, p!.out, p!.into)).toBe(false);
    expect(await pairCount(s.space)).toBe(0);
  });

  it("IMP-03@PoC FR 33 (concurrency): a refund dismissed while its confirmation waits for the rows is not confirmed", async () => {
    const t = await refundAndHold();
    const h = t.space.householdId;
    const id = (await listed(t.space)).items.find((p) => p.pairKind === "refund")!.id;
    const target = proposalsTarget();
    const card = (await target.read(callerOf(t.space), [id])).get(id)!;
    let writing!: ReturnType<typeof target.write>;
    await db.databases.for("transactions").inHousehold(h, async (q) => {
      await q.query(`SELECT 1 FROM transactions WHERE household_id = $1 AND id = $2 FOR UPDATE`, [
        h,
        t.refund,
      ]);
      const { rows } = await q.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
      writing = target.write(callerOf(t.space), id, card.version, { ...card.values, state: "pair" });
      await expect
        .poll(
          async () =>
            (
              await db.owner.query(
                `SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))`,
                [rows[0]!.pid],
              )
            ).rowCount,
          { timeout: 5000 },
        )
        .toBe(1);
      await db.owner.query(
        `INSERT INTO transfer_matching.pair_dismissals (household_id, kind, first_id, second_id)
         VALUES ($1, 'refund', $2, $3)`,
        [h, t.bought, t.refund],
      );
    });
    expect(await writing).toEqual({ kind: "invalid", issue: "proposal.refused" });
    expect(await confirmed(t.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 33: undo of «Не пара» of a refund card keeps the system from every purchase of its list", async () => {
    const t = await refundCard();
    const done = await run(t.space, byIds(REJECT, [t.id]));
    await undo(t.space, done.id);
    expect(await blockedIds(t.space)).toEqual([t.older, t.newer, t.refund].sort());
  });

  it("IMP-03@PoC FR 33: the queued jobs of a bulk action write no audit entry of their own", async () => {
    const t = await refundAndHold();
    await pairs(t, ["11.00"]);
    const ids = (await listed(t.space)).items.map((p) => p.id);
    expect(ids).toHaveLength(3);
    const jobs = async () =>
      (
        await db.owner.query<{ id: string; grouped: string | null }>(
          `SELECT id::text, payload ->> 'grouped' AS grouped FROM transactions.jobs WHERE household_id = $1`,
          [t.space.householdId],
        )
      ).rows;
    const before = new Set((await jobs()).map((j) => j.id));
    const done = await run(t.space, byIds(CONFIRM, ids));
    await undo(t.space, done.id);
    const own = (await jobs()).filter((j) => !before.has(j.id));
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((j) => j.grouped !== "true")).toEqual([]);
  });

  it.each([
    ["transfer", "transactions.transfers"],
    ["refund", "transfer_matching.refund_pairs"],
    ["hold", "transfer_matching.hold_pairs"],
  ])(
    "IMP-03@PoC FR 33: undo of a %s that stops between the block and the unpairing is finished by the worker",
    async (kind, table) => {
      const t = await refundAndHold();
      await pairs(t, ["11.00"], OWN);
      const before = await openSides(t.space);
      const ids = (await listed(t.space)).items.filter((p) => p.pairKind === kind).map((p) => p.id);
      const done = await run(t.space, byIds(CONFIRM, ids));
      await broken(table, "DELETE |", () => call(t.space, "POST", `/v1/bulk-actions/${done.id}/undo`));
      expect((await confirmed(t.space)).map((p) => p.pairKind)).toEqual([kind]);
      expect(await blockedIds(t.space)).toHaveLength(2);
      await drain(t.space);
      expect((await report(t.space, done.id)).undo).toMatchObject({ restored: 1, notRestored: 0 });
      expect(await openSides(t.space)).toEqual(before);
      await search(t.space);
      expect((await confirmed(t.space)).map((p) => p.pairKind)).not.toContain(kind);
    },
  );

  it("IMP-03@PoC FR 33: a transfer and a hold pair taken apart and confirmed again are not undone", async () => {
    const t = await refundAndHold();
    const [p] = await pairs(t, ["11.00"]);
    const ids = (await listed(t.space)).items.filter((i) => i.pairKind !== "refund").map((i) => i.id);
    const done = await run(t.space, byIds(CONFIRM, ids));
    expect(done.changed).toBe(2);
    const steps = [
      ["DELETE", `/v1/transactions/${p!.out}/transfer`, undefined],
      ["POST", `/v1/transactions/${p!.out}/transfer`, { counterpartId: p!.into }],
      ["DELETE", `/v1/hold-pairs/${t.hold}`, undefined],
      ["POST", "/v1/hold-pairs", { holdId: t.hold, chargeId: t.charge }],
    ] as const;
    for (const [method, url, body] of steps) {
      const res = await call(t.space, method, url, body);
      expect(res.statusCode, res.body).toBeLessThan(300);
    }
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 0, notRestored: 2 });
    expect(await confirmed(t.space)).toHaveLength(2);
  });

  it("IMP-03@PoC FR 33: a refund card with 27 purchases is skipped with the reason and nothing changes", async () => {
    const s = await setup();
    for (let day = 1; day <= 27; day++)
      await add(s.space, s.current, "-40.00", `2026-09-${String(day).padStart(2, "0")}`, "Магазин Ромашка");
    await add(s.space, s.current, "40.00", "2026-09-28", "Магазин Ромашка");
    const [card] = (await listed(s.space)).items;
    expect(card!.purchases).toHaveLength(27);
    const skipped = { reason: "invalid", issue: "audit_size" };
    expect(await preview(s.space, byIds(REJECT, [card!.id]))).toMatchObject({ examples: [skipped] });
    const done = await run(s.space, byIds(REJECT, [card!.id]));
    expect(done).toMatchObject({ changed: 0, skippedRecords: [skipped] });
    expect((await listed(s.space)).items[0]!.purchases).toHaveLength(27);
  }, 120_000);

  it("IMP-03@PoC FR 33: «Не пара» of more than 50 cards rejects the ambiguous ones too", async () => {
    const s = await setup();
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
       SELECT $1, gen_random_uuid(), s.account, gen_random_uuid(), s.amount, 'EUR',
              DATE '2024-01-01' + n * 30 + s.days, s.who || ' ' || n
         FROM generate_series(1, 30) n,
              (VALUES ($2::uuid, -25.00, 0, 'Крамниця Липа'), ($2::uuid, 25.00, 2, 'Крамниця Липа'),
                      ($3::uuid, -25.00, 2, 'Крамниця Тест')) AS s(account, amount, days, who)`,
      [s.space.householdId, s.current, s.savings],
    );
    const items = [...(await listed(s.space)).items].sort((a, b) => +b.unambiguous - +a.unambiguous);
    const started = await run(
      s.space,
      byIds(
        REJECT,
        items.map((p) => p.id),
      ),
    );
    await drain(s.space);
    expect(await report(s.space, started.id)).toMatchObject({ count: 60, changed: 60 });
    await undo(s.space, started.id);
    await drain(s.space);
    expect((await report(s.space, started.id)).undo).toMatchObject({ restored: 60, notRestored: 0 });
  }, 180_000);

  const actionId = async (space: Space) =>
    (
      await db.owner.query<{ id: string }>(
        `SELECT id::text FROM bulk_actions.actions WHERE household_id = $1`,
        [space.householdId],
      )
    ).rows[0]!.id;

  /**
   * The part fails in the request and in its job's first try; the second try is the retry of an interrupted action.
   * `flags`: the worker reads the cards as the request did, with the purchase lists (main.ts wires it without).
   */
  async function stopped(space: Space, table: string, on: string, body: unknown) {
    const flags = { isEnabled: async () => true };
    await broken(table, on, () => call(space, "POST", "/v1/bulk-actions", body));
    await broken(table, on, async () => {
      const worker = createWorker({
        queues: [
          createBulkActionsWorkerQueue(
            db.databases.for("bulk-actions"),
            bulkActionsServicesFor(audit, db.databases, { now: () => bulkNow }, flags),
          ),
        ],
        households: async () => [space.householdId],
        retryDelayMs: () => 0,
      });
      try {
        await worker.tick();
        await worker.idle();
      } finally {
        await worker.stop();
      }
    });
  }

  it("IMP-03@PoC FR 33: an interrupted «Не пара» does not reject a neighbour only because it is no longer ambiguous", async () => {
    const s = await setup();
    await add(s.space, s.current, "-25.00", "2026-09-10", "Крамниця Липа");
    await add(s.space, s.current, "25.00", "2026-09-12", "Крамниця Липа");
    await add(s.space, s.savings, "-25.00", "2026-09-12");
    const items = [...(await listed(s.space)).items].sort((a, b) => +b.unambiguous - +a.unambiguous);
    expect(items.map((p) => p.unambiguous)).toEqual([true, false]);
    const ids = items.map((p) => p.id);
    // The first card is rejected, then the part is rolled back; the second is not begun, but has lost its rival.
    await stopped(
      s.space,
      "bulk_actions.items",
      "UPDATE | WHEN (NEW.outcome = 'changed')",
      byIds(REJECT, ids),
    );
    await drain(s.space);
    expect(await report(s.space, await actionId(s.space))).toMatchObject({
      status: "interrupted",
      changed: 1,
      processed: 1,
    });
    expect((await listed(s.space)).items).toMatchObject([{ id: ids[1], unambiguous: true }]);
  });

  it("IMP-03@PoC FR 33: an interrupted «Підтвердити» does not confirm a refund card that got a list meanwhile", async () => {
    const s = await setup();
    await add(s.space, s.current, "-40.00", "2026-09-15", "Магазин Ромашка");
    await add(s.space, s.current, "40.00", "2026-09-20", "Магазин Ромашка");
    const [card] = (await listed(s.space)).items;
    expect(card!.unambiguous).toBe(true);
    await stopped(s.space, "transfer_matching.refund_pairs", "INSERT |", byIds(CONFIRM, [card!.id]));
    await add(s.space, s.current, "-40.00", "2026-09-01", "Магазин Ромашка");
    expect((await listed(s.space)).items).toMatchObject([{ id: card!.id, unambiguous: false }]);
    await drain(s.space, { isEnabled: async () => true });
    const id = await actionId(s.space);
    expect(await report(s.space, id)).toMatchObject({ status: "interrupted", changed: 0 });
    expect(await confirmed(s.space)).toEqual([]);
    await call(s.space, "POST", `/v1/bulk-actions/${id}/resume`);
    await drain(s.space);
    expect(await report(s.space, id)).toMatchObject({ status: "completed", skipped: { conflict: 1 } });
    expect(await confirmed(s.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 33: «Не пара» stored before the ambiguity left the version is undone", async () => {
    const t = await three();
    const before = await openSides(t.space);
    const done = await run(t.space, byIds(REJECT, [t.doubted.id]));
    // What the earlier code stored: the state «ambiguous» and the version of the text below.
    const { rows } = await db.owner.query<{ text: string }>(
      `SELECT concat_ws('|', 'transfer', 'ambiguous', o.id, i.id, o.amount || '@' || o.occurred_on,
                        i.amount || '@' || i.occurred_on, '') AS text
         FROM transactions.transactions o, transactions.transactions i WHERE o.id = $1 AND i.id = $2`,
      [t.doubted.outflow.transactionId, t.doubted.inflow.transactionId],
    );
    const version = 1 + parseInt(createHash("sha256").update(rows[0]!.text).digest("hex").slice(0, 7), 16);
    await db.owner.query(
      `UPDATE bulk_actions.items SET before = jsonb_set(before, '{state}', '"ambiguous"'), version_after = $2
        WHERE household_id = $1`,
      [t.space.householdId, version],
    );
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 1, notRestored: 0 });
    expect(await openSides(t.space)).toEqual(before);
  });

  it("IMP-03@PoC FR 33: «Підтвердити» skips a card dismissed before its turn as a conflict", async () => {
    const s = await setup();
    await pairs(s, ["11.00"]);
    const [card] = (await listed(s.space)).items;
    await broken("transactions.transfers", "INSERT |", () =>
      call(s.space, "POST", "/v1/bulk-actions", byIds(CONFIRM, [card!.id])),
    );
    const target = proposalsTarget();
    const caller = callerOf(s.space);
    const open = (await target.read(caller, [card!.id])).get(card!.id)!;
    const dismissed = { ...open.values, state: "dismissed" };
    expect((await target.write(caller, card!.id, open.version, dismissed)).kind).toBe("changed");
    await drain(s.space);
    expect(await report(s.space, await actionId(s.space))).toMatchObject({
      changed: 0,
      skipped: { conflict: 1 },
    });
    expect(await pairCount(s.space)).toBe(0);
  });

  // The part is rolled back after the card's first purchase was rejected, or after the whole list was.
  it.each(["middle", "end"])(
    "IMP-03@PoC FR 33: «Не пара» of a refund card stopped at the %s of its list is finished, audited and undone",
    async (at) => {
      const t = await refundCard();
      const [table, on] =
        at === "end"
          ? ["bulk_actions.items", "UPDATE | WHEN (NEW.outcome = 'changed')"]
          : ["transfer_matching.pair_dismissals", `INSERT | WHEN (NEW.first_id = '${t.older}')`];
      await broken(table!, on!, () => call(t.space, "POST", "/v1/bulk-actions", byIds(REJECT, [t.id])));
      const { rows } = await db.owner.query<{ id: string }>(
        `SELECT id::text FROM bulk_actions.actions WHERE household_id = $1`,
        [t.space.householdId],
      );
      const id = rows[0]!.id;
      await drain(t.space);
      expect(await report(t.space, id)).toMatchObject({ status: "completed", changed: 1 });
      expect((await listed(t.space)).items).toEqual([]);
      expect(JSON.stringify(await audited(t.space, "bulk-actions.action", id))).toContain(t.older);
      // «Відмінити» stopped after its writes too.
      await broken("bulk_actions.items", "UPDATE | WHEN (NEW.undo IS NOT NULL)", () =>
        call(t.space, "POST", `/v1/bulk-actions/${id}/undo`),
      );
      await drain(t.space);
      expect((await report(t.space, id)).undo).toMatchObject({ restored: 1, notRestored: 0 });
      expect((await listed(t.space)).items[0]!.purchases).toHaveLength(2);
    },
  );

  // The worker's first try of the part stops after the card's writes; its second try closes the action as «interrupted».
  it.each([
    ["transfer", "after its write"],
    ["hold", "after its write"],
    ["refund", "after its writes"],
    ["refund", "in the middle of its list"],
  ])(
    "IMP-03@PoC FR 33: a background «Не пара» of an ambiguous %s card, stopped %s, is audited and undone",
    async (kind, at) => {
      const s = await many(50);
      if (kind === "transfer") await add(s.space, s.savings, "11.00", "2000-01-09");
      if (kind === "refund") {
        for (const day of ["01", "15"])
          await add(s.space, s.current, "-40.00", `2026-09-${day}`, "Магазин Ромашка");
        await add(s.space, s.current, "40.00", "2026-09-20", "Магазин Ромашка");
      }
      if (kind === "hold") {
        await add(s.space, s.current, "-80.00", "2026-09-10", "Готель Тест", "pending");
        for (const day of ["11", "12"])
          await add(s.space, s.current, "-80.00", `2026-09-${day}`, "Готель Тест");
      }
      const { items } = await listed(s.space);
      const card = items.find((p) => p.pairKind === kind && !p.unambiguous)!;
      const others = items.filter((p) => p.id !== card.id && p.unambiguous).map((p) => p.id);
      for (let i = others.length; i < 50; i++) others.push(randomUUID());
      const started = await run(s.space, byIds(REJECT, [card.id, ...others]));
      expect(started.status).toBe("running");
      const older = card.purchases?.at(-1)?.transactionId;
      const [table, on] = at.includes("middle")
        ? ["transfer_matching.pair_dismissals", `INSERT|NEW.first_id = '${older}'`]
        : ["bulk_actions.items", "UPDATE|NEW.outcome = 'changed'"];
      const [event, when] = on!.split("|");
      await db.owner.query(`CREATE SEQUENCE public.test_once;
        GRANT USAGE ON SEQUENCE public.test_once TO PUBLIC;
        CREATE FUNCTION public.test_crash_once() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN IF nextval('public.test_once') = 1 THEN RAISE EXCEPTION 'test crash'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER test_crash_once BEFORE ${event} ON ${table} FOR EACH ROW
          WHEN (${when}) EXECUTE FUNCTION public.test_crash_once()`);
      try {
        await drain(s.space);
      } finally {
        await db.owner.query(`DROP TRIGGER test_crash_once ON ${table};
          DROP FUNCTION public.test_crash_once(); DROP SEQUENCE public.test_once`);
      }
      const left = (await listed(s.space)).items.map((p) => p.inflow.transactionId);
      if (kind === "refund") expect(left).not.toContain(card.inflow.transactionId);
      expect(await report(s.space, started.id)).toMatchObject({ status: "interrupted", changed: 1 });
      const entry = JSON.stringify(await audited(s.space, "bulk-actions.action", started.id));
      for (const id of [card.outflow.transactionId, older ?? ""]) expect(entry).toContain(id);
      expect((await undo(s.space, started.id)).undo).toMatchObject({ restored: 1, notRestored: 0 });
      const back = (await listed(s.space)).items.find((p) => p.id === card.id);
      expect(back).toBeDefined();
      expect(back!.purchases?.length).toBe(card.purchases?.length);
    },
    180_000,
  );
});

describe("IMP-03@PoC FR 33: the stored state of one transfer", () => {
  it("IMP-03@PoC FR 33: is read for its own two sides and its own space, a pair before a dismissal", async () => {
    const s = await setup();
    const outs: string[] = [];
    for (let i = 0; i < 3; i++) outs.push(await add(s.space, s.current, "-12.00", "2026-03-01"));
    const [rejected, joined, neither] = outs as [string, string, string];
    const credit = await add(s.space, s.savings, "12.00", "2026-03-01");
    const pairing = createTransactionPairing(db.databases.for("transactions"), {
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger: createLedger(db.databases.for("ledger")),
      audit,
      newId: randomUUID,
      rates: () => Promise.reject(new Error("one currency reads no rate")),
      inRefundPair: createRefundPairLookup(db.databases.for("transfer-matching")).inPair,
    });
    const { householdId, accountId } = s.space;
    expect(await pairing.dismiss(householdId, accountId, rejected, credit)).toBe(true);
    expect(await pairing.join(householdId, accountId, joined, credit)).toBe(true);
    await db.owner.query(
      `INSERT INTO transactions.transfer_dismissals (household_id, outflow_id, inflow_id) VALUES ($1, $2, $3)`,
      [householdId, joined, credit],
    );
    expect((await pairing.transferPair(householdId, rejected, credit))?.state).toBe("dismissed");
    expect((await pairing.transferPair(householdId, joined, credit))?.state).toBe("pair");
    expect(await pairing.transferPair(householdId, neither, credit)).toBeNull();
    const other = await setup();
    expect(await pairing.transferPair(other.space.householdId, joined, credit)).toBeNull();
    expect(await pairing.transferPairs(other.space.householdId)).toEqual([]);
  });
});
