import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createBulkActionsWorkerQueue } from "../src/modules/bulk-actions/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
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
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
  createTransferMarking,
} from "../src/modules/transactions/index.ts";
import {
  createObviousPairs,
  createRefundPairLookup,
  createTransferMatchingServices,
  type ObviousPairs,
} from "../src/modules/transfer-matching/index.ts";
import { bulkActionsServicesFor } from "../src/wiring.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";

/**
 * IMP-03@PoC FR 32–34 (AC41–AC44, AC50, AC61, AC62): the bulk actions of «Пари» through the real API on a real
 * PostgreSQL. Every name and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");
const OWN = "Переказ між своїми рахунками";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
let audit: ReturnType<typeof createAuditLog>;
let obvious: ObviousPairs;
let flagOn = true;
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
  principal: { role?: string; scoped?: boolean } = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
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
  const isEnabled = async (_h: string, flag: string) => flag !== "transactions.obvious-pairs" || flagOn;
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
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled },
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
          { now: () => NOW },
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
async function drain(space: Space): Promise<void> {
  const worker = createWorker({
    queues: [
      createBulkActionsWorkerQueue(
        db.databases.for("bulk-actions"),
        bulkActionsServicesFor(audit, db.databases, { now: () => NOW }),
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
  count: number;
  changed: number;
  skipped: Record<string, number>;
  skippedRecords: { id: string; reason: string; issue: string | null }[];
  status: string;
  processed: number;
  undo: { restored: number; notRestored: number };
}
const byIds = (action: string, ids: readonly string[]) => ({ action, selection: { kind: "ids", ids } });
const all = (action = "proposals.confirm") => ({
  action,
  selection: { kind: "filter", filter: ["unambiguous.eq:true"] },
});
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
const listed = async (space: Space) =>
  (await call(space, "GET", "/v1/transfer-proposals")).json() as {
    items: Proposal[];
    count: number;
    unambiguous: number;
  };

/** A purchase and its full refund 30 days later on one card. */
async function refundPair() {
  const s = await setup();
  const purchase = await add(s.space, s.current, "-80.00", "2026-10-01");
  const refund = await add(s.space, s.current, "80.00", "2026-10-31");
  return { ...s, purchase, refund };
}

/** `n` transfer pairs, each on its own day, of different amounts — no pair is another's candidate. */
async function pairs(s: Awaited<ReturnType<typeof setup>>, amounts: readonly string[]) {
  const made: { out: string; into: string }[] = [];
  for (const [i, amount] of amounts.entries()) {
    const date = `2026-${String(i + 3).padStart(2, "0")}-10`;
    made.push({
      out: await add(s.space, s.current, `-${amount}`, date),
      into: await add(s.space, s.savings, amount, date),
    });
  }
  return made;
}
/** Two clear pairs and one ambiguous (one debit, two credits). */
async function threeProposals() {
  const s = await setup();
  const clear = await pairs(s, ["500.00", "80.00"]);
  const third = await account(s.space);
  const debit = await add(s.space, s.current, "-46.00", "2026-09-10");
  const first = await add(s.space, s.savings, "46.00", "2026-09-10");
  const second = await add(s.space, third, "46.00", "2026-09-10");
  const ambiguous = (await listed(s.space)).items.find((p) => p.outflow.transactionId === debit)!;
  return { ...s, clear, debit, credits: [first, second], ambiguous: ambiguous.inflow.transactionId };
}

describe("IMP-03@PoC FR 32, FR 33: bulk actions on proposals", () => {
  beforeEach(() => {
    flagOn = false;
  });

  it("IMP-03@PoC AC41 FR 33: «Підтвердити всі» takes the unambiguous ones; undo returns them and nothing joins them", async () => {
    const t = await threeProposals();
    expect(await listed(t.space)).toMatchObject({ count: 3, unambiguous: 2 });
    const done = await run(t.space, all());
    expect(done).toMatchObject({ count: 2, changed: 2 });
    expect((await confirmed(t.space)).map((p) => p.inflow.transactionId).sort()).toEqual(
      t.clear.map((p) => p.into).sort(),
    );
    // One group entry, none per transaction (DAT-03 FR 11).
    const rows = await audited(t.space, "transactions.transaction", t.clear[0]!.out);
    expect(rows.filter((e) => e.changes.some((c) => c.field === "transfer.side"))).toEqual([]);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 2, notRestored: 0 });
    expect(await confirmed(t.space)).toEqual([]);
    expect((await listed(t.space)).count).toBe(3);
    flagOn = true;
    expect(await search(t.space)).toMatchObject({ joined: 0 });
  });

  it("IMP-03@PoC AC42 FR 32: the ambiguous one is skipped on confirm, rejected on «Не пара», and undo returns all", async () => {
    const t = await threeProposals();
    const ids = [...t.clear.map((p) => p.into), t.ambiguous];
    const preview = await call(t.space, "POST", "/v1/bulk-actions/preview", byIds("proposals.confirm", ids));
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.body).toContain("pair.ambiguous");
    const done = await run(t.space, byIds("proposals.not-pair", ids));
    expect(done).toMatchObject({ changed: 3 });
    const after = (await listed(t.space)).items.map((p) => p.inflow.transactionId);
    expect(after.filter((id) => ids.includes(id))).toEqual([]);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 3, notRestored: 0 });
    expect((await listed(t.space)).count).toBe(3);
    flagOn = true;
    expect(await search(t.space)).toMatchObject({ joined: 0 });
  });

  it("IMP-03@PoC FR 32: a refund is confirmed and rejected in bulk, both undone", async () => {
    const t = await refundPair();
    for (const action of ["proposals.confirm", "proposals.not-pair"]) {
      const done = await run(t.space, byIds(action, [t.refund]));
      expect(done, action).toMatchObject({ changed: 1 });
      expect((await listed(t.space)).count).toBe(0);
      expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 1, notRestored: 0 });
      expect((await listed(t.space)).count).toBe(1);
    }
  });

  it("IMP-03@PoC FR 32: a hold pair is confirmed and rejected in bulk, both undone", async () => {
    const s = await setup();
    const hold = await add(s.space, s.current, "-45.20", "2026-10-10", "Кавʼярня Тест", "pending");
    const charge = await add(s.space, s.current, "-46.00", "2026-10-11", "Кавʼярня Тест");
    const hidden = async () => (await call(s.space, "GET", `/v1/transactions/${hold}`)).json().hidden;
    const done = await run(s.space, all());
    expect(done).toMatchObject({ count: 1, changed: 1 });
    expect(await confirmed(s.space)).toMatchObject([{ pairKind: "hold" }]);
    expect(await hidden()).toBe(true);
    expect((await undo(s.space, done.id)).undo).toMatchObject({ restored: 1, notRestored: 0 });
    expect(await confirmed(s.space)).toEqual([]);
    expect(await hidden()).toBe(false);
    const rejected = await run(s.space, byIds("proposals.not-pair", [charge]));
    expect(rejected).toMatchObject({ changed: 1 });
    expect((await listed(s.space)).count).toBe(0);
    expect((await undo(s.space, rejected.id)).undo).toMatchObject({ restored: 1, notRestored: 0 });
    expect((await listed(s.space)).items).toMatchObject([{ pairKind: "hold" }]);
  });

  /** Two purchases of one shop and a refund either fits. */
  async function twoPurchases() {
    const s = await setup();
    const first = await add(s.space, s.current, "-80.00", "2026-10-03");
    const second = await add(s.space, s.current, "-80.00", "2026-10-10");
    const refund = await add(s.space, s.current, "80.00", "2026-10-12");
    return { ...s, first, second, refund };
  }

  it("IMP-03@PoC AC60 FR 32: a refund several purchases fit is not confirmed in bulk; «Не пара» rejects every purchase, undo returns them", async () => {
    const t = await twoPurchases();
    expect(await listed(t.space)).toMatchObject({ count: 1, unambiguous: 0 });
    const none = await call(t.space, "POST", "/v1/bulk-actions", all());
    expect(none.statusCode, none.body).toBe(404);
    const skipped = await run(t.space, byIds("proposals.confirm", [t.refund]));
    expect(skipped).toMatchObject({ changed: 0, skippedRecords: [{ issue: "pair.ambiguous" }] });
    expect(await confirmed(t.space)).toEqual([]);
    const done = await run(t.space, byIds("proposals.not-pair", [t.refund]));
    expect(done).toMatchObject({ changed: 1 });
    flagOn = true;
    expect(await search(t.space)).toMatchObject({ joined: 0 });
    expect((await listed(t.space)).count).toBe(0);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 1, notRestored: 0 });
    expect(await search(t.space)).toMatchObject({ joined: 0 });
    expect((await listed(t.space)).items).toMatchObject([
      { pairKind: "refund", purchases: [{ transactionId: t.first }, { transactionId: t.second }] },
    ]);
  });

  it("IMP-03@PoC FR 31, FR 32: «Підтвердити всі» takes no hold pair that the list of purchases keeps off the screen", async () => {
    flagOn = true;
    const s = await setup();
    await add(s.space, s.current, "-80.00", "2026-10-01", "Крамниця Тест", "pending", "Card hold");
    await add(s.space, s.current, "-80.00", "2026-10-02");
    await add(s.space, s.current, "-100.00", "2026-10-05");
    await add(s.space, s.current, "50.00", "2026-11-15");
    // The hold pair scores 85 (the marker), the partial refunds after 30 days 75: not ambiguous by itself.
    const shown = await listed(s.space);
    expect(shown.items.map((p) => p.pairKind)).toEqual(["refund"]);
    expect(shown.unambiguous).toBe(0);
    const res = await call(s.space, "POST", "/v1/bulk-actions", all());
    expect(res.statusCode, res.body).toBe(404);
    expect(await confirmed(s.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 33: more than 50 pairs are confirmed and undone by the worker", async () => {
    const s = await setup();
    const day = (i: number) => new Date(Date.UTC(2026, 0, 2 + i * 5)).toISOString().slice(0, 10);
    for (let i = 0; i < 51; i++) {
      await add(s.space, s.current, `-${100 + i * 20}.00`, day(i));
      await add(s.space, s.savings, `${100 + i * 20}.00`, day(i));
    }
    expect(await listed(s.space)).toMatchObject({ count: 51, unambiguous: 51 });
    const started = await call(s.space, "POST", "/v1/bulk-actions", all());
    expect(started.statusCode, started.body).toBe(201);
    expect(started.json()).toMatchObject({ count: 51, background: true, status: "running", processed: 0 });
    const id = (started.json() as Report).id;
    await drain(s.space);
    const report = async () => (await call(s.space, "GET", `/v1/bulk-actions/${id}`)).json() as Report;
    expect(await report()).toMatchObject({ status: "completed", processed: 51, changed: 51 });
    expect((await confirmed(s.space)).length).toBe(51);
    await undo(s.space, id);
    await drain(s.space);
    expect((await report()).undo).toMatchObject({ restored: 51, notRestored: 0 });
    expect(await confirmed(s.space)).toEqual([]);
    expect((await listed(s.space)).count).toBe(51);
  }, 120_000);

  it("IMP-03@PoC AC44: 501 proposals are refused and no pair changes", async () => {
    const s = await setup();
    const [p] = await pairs(s, ["1000.00"]);
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on)
       SELECT household_id, gen_random_uuid(), account_id, subaccount_id, sign(amount) * n, currency, DATE '2026-10-10'
         FROM transactions.transactions, generate_series(1, 500) n
        WHERE household_id = $1 AND id = ANY($2::uuid[])`,
      [s.space.householdId, [p!.out, p!.into]],
    );
    const res = await call(s.space, "POST", "/v1/bulk-actions", all());
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({ code: "LIMIT_REACHED" });
    expect(await confirmed(s.space)).toEqual([]);
  });

  it("IMP-03@PoC AC50 FR 34: the sum of two ticked proposals of 500, 80 and 46", async () => {
    const s = await setup();
    const made = await pairs(s, ["500.00", "80.00", "46.00"]);
    const res = await call(s.space, "POST", "/v1/pair-totals/selection", {
      part: "proposals",
      ids: [made[0]!.into, made[1]!.into],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().directions[0]).toMatchObject({ amount: { amount: "580", currency: "EUR" }, count: 2 });
  });

  it("IMP-03@PoC FR 33, FR 34: a viewer and an advisor only read the selection's sum; a scoped member gets nothing", async () => {
    const s = await setup();
    const [p] = await pairs(s, ["500.00"]);
    const sum = { part: "proposals", ids: [p!.into] };
    const confirm = byIds("proposals.confirm", [p!.into]);
    for (const role of ["viewer", "advisor"]) {
      expect((await call(s.space, "POST", "/v1/pair-totals/selection", sum, { role })).statusCode).toBe(200);
      expect((await call(s.space, "POST", "/v1/bulk-actions", confirm, { role })).statusCode).toBe(403);
    }
    const scoped = { role: "editor", scoped: true };
    expect((await call(s.space, "POST", "/v1/pair-totals/selection", sum, scoped)).statusCode).toBe(404);
    expect((await call(s.space, "POST", "/v1/bulk-actions", confirm, scoped)).statusCode).toBe(403);
    expect(await confirmed(s.space)).toEqual([]);
  });

  it("IMP-03@PoC AC62: another space's proposal is skipped as a nonexistent one", async () => {
    const s = await setup();
    const [mine] = await pairs(s, ["500.00"]);
    const other = await setup();
    const [theirs] = await pairs(other, ["80.00"]);
    const unknown = randomUUID();
    const done = await run(s.space, byIds("proposals.confirm", [mine!.into, theirs!.into, unknown]));
    expect(done).toMatchObject({ changed: 1, skipped: { unavailable: 2 } });
    expect(await confirmed(other.space)).toEqual([]);
  });

  it("IMP-03@PoC FR 32 (concurrency): two confirmations at once join the pair once", async () => {
    const s = await setup();
    const [p] = await pairs(s, ["500.00"]);
    const both = await Promise.all(
      [0, 1].map(() => call(s.space, "POST", "/v1/bulk-actions", byIds("proposals.confirm", [p!.into]))),
    );
    const changed = both.filter((r) => r.statusCode === 201).map((r) => (r.json() as Report).changed);
    expect(changed.reduce((a, b) => a + b, 0)).toBe(1);
    expect(await confirmed(s.space)).toHaveLength(1);
  });
});

describe("IMP-03@PoC FR 32: bulk actions on one-sided transfers", () => {
  async function two() {
    const s = await setup();
    const debit = await add(s.space, s.current, "-30.00", "2026-10-10", OWN);
    const credit = await add(s.space, s.current, "40.00", "2026-10-20", OWN);
    await search(s.space);
    return { ...s, ids: [debit, credit] };
  }
  const states = async (space: Space, ids: readonly string[]) => {
    const { rows } = await db.owner.query<{ state: string | null }>(
      `SELECT one_sided AS state FROM transactions.transactions
        WHERE household_id = $1 AND id = ANY($2::uuid[]) ORDER BY amount`,
      [space.householdId, [...ids]],
    );
    return rows.map((r) => r.state);
  };

  it.each([
    ["AC43: «Це переказ»", "transactions.mark-transfer", "marked"],
    ["AC61: «Це не переказ»", "transactions.not-a-transfer", "dismissed"],
  ])("IMP-03@PoC %s on two, then undo", async (_name, action, state) => {
    const t = await two();
    const before = await states(t.space, t.ids);
    const done = await run(t.space, byIds(action, t.ids));
    expect(done).toMatchObject({ changed: 2 });
    expect(await states(t.space, t.ids)).toEqual([state, state]);
    expect((await undo(t.space, done.id)).undo).toMatchObject({ restored: 2, notRestored: 0 });
    expect(await states(t.space, t.ids)).toEqual(before);
  });
});
