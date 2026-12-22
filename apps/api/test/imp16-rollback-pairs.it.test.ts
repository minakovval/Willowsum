import { randomBytes, randomUUID } from "node:crypto";
import { Decimal, Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createCategorizationServices, createRefundCategories } from "../src/modules/categorization/index.ts";
import {
  createTransferMatchingServices,
  createRefundPairLookup,
} from "../src/modules/transfer-matching/index.ts";
import { importedTransactionsFor, rollbackPairRelease, schedulerDailyTasks } from "../src/wiring.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createFxRates, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsApplyRecovery,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  createHoldSettlement,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { leakText } from "./leak-text.ts";

/**
 * IMP-16@poc FR 6 with IMP-03@poc FR 10, FR 11 (lead decision 2026-11-29, docs/decisions/log/2026-11-29-imp16-rollback-pairs.md):
 * the rollback of an import batch takes apart the refund and hold pairs of its rolled-back transactions — on a real
 * PostgreSQL through the real API, modules transactions, transfer-matching, categorization and ledger: which side is
 * rolled back, where the other side is from (the same batch, another batch, a manual one), the balances and the journal,
 * once, a request that ended before the pairs (the daily recovery), the audit, another space. The accounts module is the
 * test's port (an EUR account). Synthetic data only; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const start = Date.parse("2026-11-20T10:00:00Z");
let nowMs = start;
const clock = { now: () => nowMs };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;
let pairs: ReturnType<typeof rollbackPairRelease>;
/** The API's pairs port: it fails while `pairsDown` is set (module transfer-matching or a port of it is down). */
let pairsDown = false;
const apiPairs: ReturnType<typeof rollbackPairRelease> = {
  release: (...args) =>
    pairsDown ? Promise.reject(new Error("transfer-matching is down")) : pairs.release(...args),
};
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
  readonly subaccountId: string;
  readonly ledgerAccountId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = randomUUID();
  const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
  accountsOf.set(`${householdId}/${eur}`, {
    accountId: eur,
    kind: "current",
    status: "active",
    subaccounts: [sub],
  });
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
  );
  return {
    accountId,
    householdId,
    eur,
    subaccountId: sub.subaccountId,
    ledgerAccountId: sub.ledgerAccountId,
  };
}

function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

interface Line {
  readonly date: string;
  readonly amount: string;
  readonly description: string;
}

/** A statement whose figures agree (opening 1 000,00 EUR, its rows, the closing balance); a day past 12 fixes the order. */
function statement(lines: readonly Line[]): Buffer {
  const closing = lines.reduce((sum, l) => sum.plus(l.amount), new Decimal("1000.00"));
  return Buffer.from(
    [
      "Вхідний залишок:;1000.00 EUR",
      "Дата;Сума;Опис",
      ...lines.map((l) => `${l.date};${l.amount};${l.description}`),
      `Кінцевий залишок:;${closing.toFixed(2)} EUR`,
    ].join("\r\n") + "\r\n",
    "utf8",
  );
}

async function parsedBatch(space: Space, name: string, bytes: Buffer): Promise<string> {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const fileIds = (uploaded.json().files as { id: string }[]).map((f) => f.id);
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
  });
  expect(started.statusCode, started.body).toBe(200);
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts,
          parser: isolatedStatementParser(),
        },
        now: clock.now,
        newId: randomUUID,
      }),
    ],
    households: async () => [space.householdId],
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
  return batchId;
}

async function applied(space: Space, name: string, lines: readonly Line[]): Promise<string> {
  const batchId = await parsedBatch(space, name, statement(lines));
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return batchId;
}

const rollback = (space: Space, batchId: string, mode?: "keep-changed" | "all") =>
  call(space, "POST", `/v1/import/batches/${batchId}/rollback`, mode === undefined ? {} : { mode });

/** The account's balance in the journal (all dates). */
async function balance(space: Space): Promise<string> {
  const money = await ledger.balanceAt(space.householdId, space.ledgerAccountId, "2026-12-31");
  return new Decimal(money.toDecimalString()).toFixed(2);
}

/** The space's journal: every entry and the reversals among them. */
async function journal(householdId: string): Promise<{ entries: number; reversals: number }> {
  const { rows } = await db.owner.query<{ entries: number; reversals: number }>(
    `SELECT count(*)::int AS entries, count(reverses_entry_id)::int AS reversals
       FROM ledger.entries WHERE household_id = $1`,
    [householdId],
  );
  return rows[0]!;
}

interface TxRow {
  id: string;
  amount: string;
  source: string;
  status: string;
  hidden: boolean;
  merged_into: string | null;
  note: string | null;
  rolled_back: boolean;
  import_batch_id: string | null;
}

async function transactions(householdId: string): Promise<TxRow[]> {
  const { rows } = await db.owner.query<TxRow>(
    `SELECT id, trim_scale(amount)::text AS amount, source, status, hidden, merged_into, note,
            rolled_back_at IS NOT NULL AS rolled_back, import_batch_id
       FROM transactions.transactions WHERE household_id = $1 ORDER BY occurred_on, id`,
    [householdId],
  );
  return rows;
}

/** Module transactions as the app wires it: a crash after its step leaves module import-sessions behind. */
const transactionsPort = (withPairs = true) =>
  createImportedTransactions(db.databases.for("transactions"), {
    accounts,
    ledger,
    audit,
    newId: randomUUID,
    now: clock.now,
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
    ...(withPairs ? { pairs } : {}),
  });

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  pairs = rollbackPairRelease(audit, db.databases);
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        transferMatching: createTransferMatchingServices({
          candidates,
          rates: async (requests) => requests.map(() => null),
          paired: lookup.pairedIds,
          holds: {
            audit,
            sides: candidates,
            settlement: createHoldSettlement(db.databases.for("transactions"), { accounts, ledger, audit }),
          },
          refunds: {
            audit,
            sides: candidates,
            categories: createRefundCategories(db.databases.for("categorization"), directory),
          },
        }),
        categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
        }),
        transactions: createTransactionsServices({
          inRefundPair: lookup.inPair,
          accounts: accounts as AccountDirectory,
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
        }),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
              merged: createImportCategoryCarry(db.databases.for("categorization")),
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
              pairs: apiPairs,
            }),
          },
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

const MERCHANT = "Синтетична кав'ярня";

interface Manual {
  readonly id: string;
  readonly amount: string;
}

/** A transaction of the person's own on the EUR account, with its journal event unless it is «Очікує». */
async function manual(
  space: Space,
  o: { amount: string; date: string; status?: "posted" | "pending"; counterparty?: string },
): Promise<Manual> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                            description, counterparty, status, review)
     VALUES ($1, $2, $3, $4, $5, 'EUR', $6, 'Своя', $7, $8, NULL)`,
    [
      space.householdId,
      id,
      space.eur,
      space.subaccountId,
      o.amount,
      o.date,
      o.counterparty ?? MERCHANT,
      o.status ?? "posted",
    ],
  );
  if ((o.status ?? "posted") === "posted")
    await ledger.post(space.householdId, {
      source: { module: "transactions", id },
      idempotencyKey: `transactions.create:${id}`,
      operationDate: o.date,
      event: { type: "transaction", account: space.ledgerAccountId, amount: Money.of(o.amount, "EUR") },
    });
  return { id, amount: o.amount };
}

/** The imported rows read as one merchant's (the statement has no counterparty column). */
async function withMerchant(space: Space, batchId: string): Promise<TxRow[]> {
  await db.owner.query(
    `UPDATE transactions.transactions SET counterparty = $3 WHERE household_id = $1 AND import_batch_id = $2`,
    [space.householdId, batchId, MERCHANT],
  );
  return (await transactions(space.householdId)).filter((t) => t.import_batch_id === batchId);
}

const rowOf = async (space: Space, id: string) =>
  (await transactions(space.householdId)).find((t) => t.id === id)!;

const holdPair = (space: Space, holdId: string, chargeId: string) =>
  call(space, "POST", "/v1/hold-pairs", { holdId, chargeId });
const refundPair = (space: Space, purchaseId: string, refundId: string) =>
  call(space, "POST", "/v1/refund-pairs", { purchaseId, refundId });

async function pairCount(householdId: string, table: "hold_pairs" | "refund_pairs"): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM transfer_matching.${table} WHERE household_id = $1`,
    [householdId],
  );
  return rows[0]!.n;
}

/** The pair's audit entries: action and the batch the rollback names. */
async function pairAudits(householdId: string, type: "hold-pair" | "refund-pair") {
  const { rows } = await db.owner.query<{
    action: string;
    actor_id: string;
    changes: { field: string; after: string | null }[];
  }>(
    `SELECT action, actor_id, changes FROM audit.entries
      WHERE household_id = $1 AND entity_type = $2 ORDER BY occurred_at, action DESC`,
    [householdId, `transfer-matching.${type}`],
  );
  return rows.map((r) => ({
    action: r.action,
    actor: r.actor_id,
    batch: r.changes.find((c) => c.field === "rolledBackBatch")?.after ?? null,
  }));
}

const categoryOf = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}/category`)).json() as {
    categoryId: string | null;
    source: string;
  };

async function expenseCategory(space: Space): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  const all = (res.json().groups as { categories: { id: string; kind: string }[] }[]).flatMap(
    (g) => g.categories,
  );
  return all.find((c) => c.kind === "expense")!.id;
}

/** A batch with a purchase on 13.04 and a charge or refund on 20.04, one merchant; the order of rows is the statement's. */
const shopLines = (...amounts: string[]): Line[] =>
  amounts.map((amount, i) => ({ date: `${13 + i * 7}.04.2026`, amount, description: `SHOP ${i + 1}` }));

describe("IMP-16@poc FR 6, IMP-03@poc FR 11: a hold pair whose charge is rolled back", () => {
  it("IMP-16@poc FR 6: the charge is in the batch, the hold is manual — the pair is gone, the hold is shown again, the charge is reversed in the books, the audit names the batch and the person", async () => {
    nowMs = start;
    const space = await newSpace();
    const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
    const batchId = await applied(space, "kviten.csv", shopLines("-4.50", "-10.00"));
    const [charge, other] = await withMerchant(space, batchId);
    const paired = await holdPair(space, hold.id, charge!.id);
    expect(paired.statusCode, paired.body).toBeLessThan(300);
    expect((await rowOf(space, hold.id)).hidden).toBe(true);
    expect(await balance(space)).toBe("-14.50");

    const res = await rollback(space, batchId, "all");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ rolledBack: 2 });
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(0);
    expect(await rowOf(space, hold.id)).toMatchObject({ hidden: false, rolled_back: false });
    expect(await rowOf(space, charge!.id)).toMatchObject({ hidden: true, rolled_back: true });
    expect(await rowOf(space, other!.id)).toMatchObject({ rolled_back: true });
    // The books: nothing of the batch counts, the hold never had an entry; every entry still there, two reversed.
    expect(await balance(space)).toBe("0.00");
    expect(await journal(space.householdId)).toEqual({ entries: 4, reversals: 2 });
    expect(await pairAudits(space.householdId, "hold-pair")).toEqual([
      { action: "create", actor: space.accountId, batch: null },
      { action: "delete", actor: space.accountId, batch: batchId },
    ]);
    // П-10: the pair's entries hold ids only — no amount, merchant or text.
    const raw = await db.owner.query<{ changes: unknown }>(
      `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_type = 'transfer-matching.hold-pair'`,
      [space.householdId],
    );
    expect(leakText(JSON.stringify(raw.rows))).not.toContain(MERCHANT);
    expect(leakText(JSON.stringify(raw.rows))).not.toContain("4.50");
    // The shown hold is no pair of a rolled-back charge: nothing is proposed.
    const proposals = await call(space, "GET", "/v1/transfer-proposals");
    expect(proposals.json().items).toEqual([]);
  });

  it("IMP-16@poc FR 6: «Залишити змінені» keeps the charge the person changed — its pair stays and the hold stays hidden", async () => {
    nowMs = start;
    const space = await newSpace();
    const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
    const batchId = await applied(space, "kviten.csv", shopLines("-4.50"));
    const [charge] = await withMerchant(space, batchId);
    expect((await holdPair(space, hold.id, charge!.id)).statusCode).toBeLessThan(300);
    await db.owner.query(
      `UPDATE transactions.transactions SET note = 'Своя' WHERE household_id = $1 AND id = $2`,
      [space.householdId, charge!.id],
    );
    const res = await rollback(space, batchId, "keep-changed");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ rolledBack: 0, kept: 1 });
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(1);
    expect(await rowOf(space, hold.id)).toMatchObject({ hidden: true });
    expect(await balance(space)).toBe("-4.50");
  });

  it("IMP-16@poc FR 6: once — a repeated «Відкотити» changes nothing and writes no second audit entry", async () => {
    nowMs = start;
    const space = await newSpace();
    const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
    const batchId = await applied(space, "kviten.csv", shopLines("-4.50"));
    const [charge] = await withMerchant(space, batchId);
    expect((await holdPair(space, hold.id, charge!.id)).statusCode).toBeLessThan(300);
    expect((await rollback(space, batchId, "all")).statusCode).toBe(200);
    const again = await rollback(space, batchId, "keep-changed");
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().first).toBe(false);
    expect(await pairAudits(space.householdId, "hold-pair")).toHaveLength(2);
    expect(await rowOf(space, hold.id)).toMatchObject({ hidden: false });
    expect(await journal(space.householdId)).toEqual({ entries: 2, reversals: 1 });
  });
});

describe("IMP-16@poc FR 6, IMP-03@poc FR 10: a refund pair whose side is rolled back", () => {
  it("IMP-16@poc FR 6: the purchase is in the batch, the refund is manual — the pair is gone, the refund is alone in the books and has its category from before the pair", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", shopLines("-30.00"));
    const [purchase] = await withMerchant(space, batchId);
    const refund = await manual(space, { amount: "30.00", date: "2026-04-25" });
    const groceries = await expenseCategory(space);
    const set = await call(space, "PUT", `/v1/transactions/${purchase!.id}/category`, {
      categoryId: groceries,
    });
    expect(set.statusCode, set.body).toBe(200);
    expect((await refundPair(space, purchase!.id, refund.id)).statusCode).toBeLessThan(300);
    expect(await categoryOf(space, refund.id)).toMatchObject({ categoryId: groceries });

    const res = await rollback(space, batchId, "all");
    expect(res.statusCode, res.body).toBe(200);
    expect(await pairCount(space.householdId, "refund_pairs")).toBe(0);
    expect(await categoryOf(space, refund.id)).toMatchObject({ categoryId: null, source: "none" });
    expect(await rowOf(space, refund.id)).toMatchObject({ hidden: false, rolled_back: false });
    expect(await rowOf(space, purchase!.id)).toMatchObject({ hidden: true, rolled_back: true });
    expect(await balance(space)).toBe("30.00");
    expect(await journal(space.householdId)).toEqual({ entries: 3, reversals: 1 });
    expect(await pairAudits(space.householdId, "refund-pair")).toEqual([
      { action: "create", actor: space.accountId, batch: null },
      { action: "delete", actor: space.accountId, batch: batchId },
    ]);
  });

  it("IMP-16@poc FR 6: the purchase is in one batch, the refund in another — rolling back the refund's batch removes the pair and leaves the purchase; then the purchase's batch rolls back cleanly", async () => {
    nowMs = start;
    const space = await newSpace();
    const first = await applied(space, "kviten.csv", shopLines("-30.00"));
    const [purchase] = await withMerchant(space, first);
    const second = await applied(space, "traven.csv", [
      { date: "28.04.2026", amount: "30.00", description: "REFUND" },
    ]);
    const [refund] = await withMerchant(space, second);
    expect((await refundPair(space, purchase!.id, refund!.id)).statusCode).toBeLessThan(300);
    expect(await balance(space)).toBe("0.00");

    expect((await rollback(space, second, "all")).statusCode).toBe(200);
    expect(await pairCount(space.householdId, "refund_pairs")).toBe(0);
    expect(await rowOf(space, purchase!.id)).toMatchObject({ hidden: false, rolled_back: false });
    expect(await rowOf(space, refund!.id)).toMatchObject({ rolled_back: true });
    expect(await balance(space)).toBe("-30.00");
    // The refund's category was not touched on a refund that is itself rolled back.
    expect((await pairAudits(space.householdId, "refund-pair")).at(-1)).toMatchObject({ batch: second });

    expect((await rollback(space, first, "all")).statusCode).toBe(200);
    expect(await balance(space)).toBe("0.00");
    expect(await pairAudits(space.householdId, "refund-pair")).toHaveLength(2);
  });

  it("IMP-16@poc FR 6: both sides are in the batch — both rolled back, one pair removed with one audit entry, the balance back to zero", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", shopLines("-30.00", "30.00"));
    const [purchase, refund] = await withMerchant(space, batchId);
    expect((await refundPair(space, purchase!.id, refund!.id)).statusCode).toBeLessThan(300);
    expect(await balance(space)).toBe("0.00");

    const res = await rollback(space, batchId, "all");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ rolledBack: 2 });
    expect(await pairCount(space.householdId, "refund_pairs")).toBe(0);
    expect(await balance(space)).toBe("0.00");
    expect(await journal(space.householdId)).toEqual({ entries: 4, reversals: 2 });
    expect(await pairAudits(space.householdId, "refund-pair")).toEqual([
      { action: "create", actor: space.accountId, batch: null },
      { action: "delete", actor: space.accountId, batch: batchId },
    ]);
  });

  it("IMP-16@poc FR 6: a dismissal («Не пара») of a rolled-back row stays, as a transfer's does — and the pair is not proposed again", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", shopLines("-30.00", "30.00"));
    const [purchase, refund] = await withMerchant(space, batchId);
    const dismissed = await call(space, "POST", "/v1/refund-pairs/dismiss", {
      purchaseId: purchase!.id,
      refundId: refund!.id,
    });
    expect(dismissed.statusCode, dismissed.body).toBeLessThan(300);
    const count = async () =>
      (
        await db.owner.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM transfer_matching.pair_dismissals WHERE household_id = $1`,
          [space.householdId],
        )
      ).rows[0]!.n;
    expect(await count()).toBe(1);
    expect((await rollback(space, batchId, "all")).statusCode).toBe(200);
    expect(await count()).toBe(1);
    expect((await call(space, "GET", "/v1/transfer-proposals")).json().items).toEqual([]);
  });
});

describe("IMP-16@poc FR 6: a rollback whose request ended before the pairs were released", () => {
  it("IMP-16@poc FR 3, FR 6: module transactions rolled the batch back and the request ended — the daily recovery takes the pair apart as the first request's actor and finishes the batch", async () => {
    nowMs = start;
    const space = await newSpace();
    const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
    const batchId = await applied(space, "kviten.csv", shopLines("-4.50"));
    const [charge] = await withMerchant(space, batchId);
    expect((await holdPair(space, hold.id, charge!.id)).statusCode).toBeLessThan(300);
    // Step B alone, with no pairs port: the crash between module transactions and the pairs.
    await transactionsPort(false).rollback(space.householdId, {
      batchId,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode: "all",
    });
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(1);
    expect((await rowOf(space, hold.id)).hidden).toBe(true);

    nowMs = start + 60 * 60 * 1000;
    const recovered = await createImportSessionsApplyRecovery({
      db: db.databases.for("import-sessions"),
      transactions: transactionsPort(true),
      audit,
      households: async () => [space.householdId],
      now: clock.now,
      newId: randomUUID,
    }).run();
    expect(recovered).toBeGreaterThanOrEqual(1);
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(0);
    expect((await rowOf(space, hold.id)).hidden).toBe(false);
    expect(await pairAudits(space.householdId, "hold-pair")).toEqual([
      { action: "create", actor: space.accountId, batch: null },
      { action: "delete", actor: space.accountId, batch: batchId },
    ]);
    const batch = await call(space, "GET", `/v1/import/batches/${batchId}`);
    expect(batch.json().state ?? batch.json().batch?.state).toBe("rolled-back");
  });
});

describe("IMP-16@poc FR 6: a repeated «Відкотити» heals a rollback that ended before its pairs", () => {
  it("IMP-16@poc FR 6: the same rollback again (first: false) takes the pair apart, with the first request's actor in the audit", async () => {
    nowMs = start;
    const space = await newSpace();
    const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
    const batchId = await applied(space, "kviten.csv", shopLines("-4.50"));
    const [charge] = await withMerchant(space, batchId);
    expect((await holdPair(space, hold.id, charge!.id)).statusCode).toBeLessThan(300);
    // Step B alone, with no pairs port: the request ended between module transactions and the pairs.
    await transactionsPort(false).rollback(space.householdId, {
      batchId,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode: "all",
    });
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(1);
    // The repeat, by another request's actor: it is not the first, and it still releases the pairs.
    const again = await transactionsPort(true).rollback(space.householdId, {
      batchId,
      actorId: randomUUID(),
      accountIds: [space.eur],
      mode: "all",
    });
    expect(again.first).toBe(false);
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(0);
    expect((await rowOf(space, hold.id)).hidden).toBe(false);
    expect(await pairAudits(space.householdId, "hold-pair")).toEqual([
      { action: "create", actor: space.accountId, batch: null },
      { action: "delete", actor: space.accountId, batch: batchId },
    ]);
  });
});

describe("IMP-16@poc FR 6: the pairs port fails during the rollback", () => {
  it("IMP-16@poc FR 6: the rollback finishes — 200, the batch «відкочено», the dialog is not «expired» — and the daily recovery takes the pair apart once, with the audit entry of the first request's actor", async () => {
    nowMs = start;
    const space = await newSpace();
    const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
    const batchId = await applied(space, "kviten.csv", shopLines("-4.50"));
    const [charge] = await withMerchant(space, batchId);
    expect((await holdPair(space, hold.id, charge!.id)).statusCode).toBeLessThan(300);

    pairsDown = true;
    let res;
    try {
      res = await rollback(space, batchId, "all");
    } finally {
      pairsDown = false;
    }
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback).toMatchObject({ counts: { rolledBack: 1 } });
    const batch = await call(space, "GET", `/v1/import/batches/${batchId}`);
    expect(batch.json().state ?? batch.json().batch?.state).toBe("rolled-back");
    // The books agree: the charge is reversed. The pair and the hidden hold wait for the recovery.
    expect(await balance(space)).toBe("0.00");
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(1);
    expect((await rowOf(space, hold.id)).hidden).toBe(true);

    nowMs = start + 60 * 60 * 1000;
    const task = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: clock.now,
    }).find((t) => t.name === "import-sessions.apply-recovery")!;
    await task.run();
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(0);
    expect((await rowOf(space, hold.id)).hidden).toBe(false);
    expect(await pairAudits(space.householdId, "hold-pair")).toEqual([
      { action: "create", actor: space.accountId, batch: null },
      { action: "delete", actor: space.accountId, batch: batchId },
    ]);
    // A second run changes nothing: no second entry.
    await task.run();
    expect(await pairAudits(space.householdId, "hold-pair")).toHaveLength(2);
  });
});

describe("IMP-16@poc FR 6: the pairs port is wired in both processes", () => {
  it("IMP-16@poc FR 6: the API's port of module transactions (importedTransactionsFor, main.ts) takes the pair apart in its rollback", async () => {
    nowMs = start;
    const space = await newSpace();
    const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
    const batchId = await applied(space, "kviten.csv", shopLines("-4.50"));
    const [charge] = await withMerchant(space, batchId);
    expect((await holdPair(space, hold.id, charge!.id)).statusCode).toBeLessThan(300);
    await importedTransactionsFor({ databases: db.databases, audit, now: clock.now, accounts }).rollback(
      space.householdId,
      { batchId, actorId: space.accountId, accountIds: [space.eur], mode: "all" },
    );
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(0);
    expect((await rowOf(space, hold.id)).hidden).toBe(false);
  });

  it("IMP-16@poc FR 6: the worker's daily job «import-sessions.apply-recovery» (wiring.ts) takes the pair apart of a rollback that ended before it", async () => {
    nowMs = start;
    const space = await newSpace();
    const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
    const batchId = await applied(space, "kviten.csv", shopLines("-4.50"));
    const [charge] = await withMerchant(space, batchId);
    expect((await holdPair(space, hold.id, charge!.id)).statusCode).toBeLessThan(300);
    await transactionsPort(false).rollback(space.householdId, {
      batchId,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode: "all",
    });
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(1);
    nowMs = start + 60 * 60 * 1000;
    const tasks = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: clock.now,
    });
    await tasks.find((t) => t.name === "import-sessions.apply-recovery")!.run();
    expect(await pairCount(space.householdId, "hold_pairs")).toBe(0);
    expect((await rowOf(space, hold.id)).hidden).toBe(false);
  });
});

describe("IMP-16@poc FR 6: space isolation", () => {
  it("IMP-16@poc FR 6: another space's pairs are not touched by this space's rollback, nor by a release given this space's ids", async () => {
    nowMs = start;
    const mine = await newSpace();
    const theirs = await newSpace();
    const make = async (space: Space) => {
      const hold = await manual(space, { amount: "-4.50", date: "2026-04-12", status: "pending" });
      const batchId = await applied(space, "kviten.csv", shopLines("-4.50"));
      const [charge] = await withMerchant(space, batchId);
      expect((await holdPair(space, hold.id, charge!.id)).statusCode).toBeLessThan(300);
      return { hold, batchId, charge: charge! };
    };
    const a = await make(mine);
    const b = await make(theirs);
    // A release in the other space with this space's ids finds nothing (the row policy binds the space).
    expect(
      await pairs.release(theirs.householdId, theirs.accountId, a.batchId, [a.hold.id, a.charge.id]),
    ).toEqual({
      holdPairs: 0,
      refundPairs: 0,
    });
    expect((await rollback(mine, a.batchId, "all")).statusCode).toBe(200);
    expect(await pairCount(mine.householdId, "hold_pairs")).toBe(0);
    expect(await pairCount(theirs.householdId, "hold_pairs")).toBe(1);
    expect((await rowOf(theirs, b.hold.id)).hidden).toBe(true);
    expect(await pairAudits(theirs.householdId, "hold-pair")).toHaveLength(1);
    // And the other space cannot roll back this space's batch.
    const foreign = await rollback(theirs, a.batchId, "all");
    expect(foreign.statusCode).toBe(404);
    expect(leakText(foreign.body)).not.toContain(a.batchId);
  });
});
