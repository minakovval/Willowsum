import { randomBytes, randomUUID } from "node:crypto";
import { Decimal, Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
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
  createTransactionsHandOffRecovery,
  createTransactionsServices,
  createTransferMarking,
  createTransactionsWorkerQueue,
} from "../src/modules/transactions/index.ts";
import { createRefundPairLookup } from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { leakText } from "./leak-text.ts";

/**
 * «Відкотити» an applied import batch (IMP-04@poc FR 8, FR 10, AC7, AC8, AC12, EC4; IMP-16@poc FR 1–5, FR 9, AC1, AC2,
 * AC4, AC5; wave 2 row 44) on a real PostgreSQL through the real API, the real parse worker, modules transactions,
 * ledger and categorization: a reversal in the journal for each transaction (never a deletion), exact balances before
 * and after, «Залишити змінені» and «Відкотити все», a merged manual one and a replaced pending one back, 7 days, once,
 * another space, and the rollback racing a new apply on the same account. The accounts module is the test's port (an EUR
 * account). Synthetic data only; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const DAY = 24 * 60 * 60 * 1000;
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

function call(space: Space, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) {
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

/** `n` purchases of 30,00 EUR on days 13–28, then 1–12 of April (a day past 12 first fixes the order). */
const purchases = (n: number, prefix = "SHOP"): Line[] =>
  Array.from({ length: n }, (_, i) => ({
    date: `${String(((i + 12) % 28) + 1).padStart(2, "0")}.04.2026`,
    amount: "-30.00",
    description: `${prefix} ${i + 1}`,
  }));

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

/** The journal's balance as the rows say it should be: every posted row still in the books, once. */
async function expectedBalance(householdId: string): Promise<string> {
  const { rows } = await db.owner.query<{ sum: string }>(
    `SELECT trim_scale(coalesce(sum(amount), 0))::text AS sum FROM transactions.transactions
      WHERE household_id = $1 AND status = 'posted' AND merged_into IS NULL AND rolled_back_at IS NULL
        AND NOT (hidden AND source = 'manual')`,
    [householdId],
  );
  return rows[0]!.sum;
}

async function categorize(householdId: string, transactionId: string, categoryId: string): Promise<void> {
  await db.owner.query(
    `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
     VALUES ($1, $2, $3, 'manual')
     ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = $3, source = 'manual', version = 2`,
    [householdId, transactionId, categoryId],
  );
}

/** Module transactions as the app wires it: a crash after its step leaves module import-sessions behind. */
const transactionsPort = () =>
  createImportedTransactions(db.databases.for("transactions"), {
    accounts,
    ledger,
    audit,
    newId: randomUUID,
    now: clock.now,
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
  });

/** The batch's audit entries: their changes (field and value) and their actors. */
async function batchAudit(
  householdId: string,
  batchId: string,
): Promise<{ fields: { field: string; after: string | null }[]; actors: string[] }> {
  const { rows } = await db.owner.query<{
    actor_id: string;
    changes: { field: string; after: string | null }[];
  }>(
    `SELECT actor_id, changes FROM audit.entries
      WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND entity_id = $2
        AND changes::text LIKE '%rollback%' ORDER BY occurred_at`,
    [householdId, batchId],
  );
  return {
    fields: rows.flatMap((r) => r.changes.map((c) => ({ field: c.field, after: c.after }))),
    actors: [...new Set(rows.map((r) => r.actor_id))],
  };
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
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
        transactions: createTransactionsServices({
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
            }),
          },
        }),
        allowedOrigins: new Set([WEB]),
        // The limiter counts real time: this file uploads more statements than one minute allows.
        rateLimits: "off",
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("IMP-16@poc FR 2: the rollback reverses each transaction in the journal", () => {
  it("IMP-16@poc AC1: a batch of 80 transactions for −2 400,00 EUR applied 2 days ago — the balance grows by exactly 2 400,00, 80 reversals, no entry deleted (FLW-10@poc AC4)", async () => {
    nowMs = start;
    const space = await newSpace();
    const before = await balance(space);
    const batchId = await applied(space, "berezen.csv", purchases(80));
    expect(await balance(space)).toBe(new Decimal(before).minus("2400").toFixed(2));
    const posted = await journal(space.householdId);
    expect(posted).toEqual({ entries: 80, reversals: 0 });

    nowMs = start + 2 * DAY;
    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      batch: { state: "rolled-back", rollbackUntil: null },
      rollback: {
        mode: "keep-changed",
        counts: { rolledBack: 80, kept: 0, transfers: 0, restored: 0 },
        kept: [],
      },
      first: true,
    });
    // Exactly the balance before the import; every entry still there, each of the 80 reversed once.
    expect(await balance(space)).toBe(new Decimal(before).toFixed(2));
    expect(await journal(space.householdId)).toEqual({ entries: 160, reversals: 80 });
    // FR 2: the transactions stay (the batch's history), rolled back and hidden.
    const all = await transactions(space.householdId);
    expect(all).toHaveLength(80);
    expect(all.every((t) => t.rolled_back && t.hidden && t.import_batch_id === batchId)).toBe(true);
  });

  it("IMP-16@poc FR 2: a rolled-back transaction is out of the list «Транзакції» — shown and hidden ones — and of a single read", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "berezen.csv", purchases(3));
    const listed = await call(space, "GET", "/v1/transactions");
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().items).toHaveLength(3);
    const one = listed.json().items[0].id as string;
    expect((await rollback(space, batchId)).statusCode).toBe(200);
    for (const url of ["/v1/transactions", "/v1/transactions?filter=hidden.eq:true"]) {
      const res = await call(space, "GET", url);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().items).toEqual([]);
    }
    expect((await call(space, "GET", `/v1/transactions/${one}`)).statusCode).toBe(404);
  });

  it("IMP-16@poc FR 2: the same statement imported again after the rollback writes its transactions again (rolled-back ones are no duplicates)", async () => {
    nowMs = start;
    const space = await newSpace();
    const lines = purchases(3);
    const batchId = await applied(space, "berezen.csv", lines);
    expect((await rollback(space, batchId)).statusCode).toBe(200);
    const again = await parsedBatch(space, "berezen-2.csv", statement(lines));
    const res = await call(space, "POST", `/v1/import/batches/${again}/apply`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 3, duplicate: 0, "already-imported": 0 });
    expect(await balance(space)).toBe("-90.00");
  });
});

describe("IMP-16@poc FR 4: transactions the person changed after the apply", () => {
  it("IMP-16@poc AC2: two transactions of the batch with a category set by hand — the rollback with «Залишити змінені вручну» on (`keep-changed`): 78 rolled back, 2 kept and named (FLW-10@poc AC7, FLW-10@main-flows AC7)", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "berezen.csv", purchases(80));
    const all = await transactions(space.householdId);
    const [a, b] = [all[3]!.id, all[40]!.id];
    await categorize(space.householdId, a, randomUUID());
    await categorize(space.householdId, b, randomUUID());
    nowMs = start + 2 * DAY;
    const res = await rollback(space, batchId, "keep-changed");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toEqual({
      rolledBack: 78,
      kept: 2,
      transfers: 0,
      restored: 0,
      pairs: 0,
    });
    expect([...res.json().rollback.kept].sort()).toEqual([a, b].sort());
    // The two kept ones stay in the balance: −60,00 EUR.
    expect(await balance(space)).toBe("-60.00");
    expect(await journal(space.householdId)).toEqual({ entries: 158, reversals: 78 });
    const after = await transactions(space.householdId);
    expect(
      after
        .filter((t) => !t.rolled_back)
        .map((t) => t.id)
        .sort(),
    ).toEqual([a, b].sort());
  });

  it("IMP-16@poc FR 4: before the rollback the dialog shows how many were changed by hand — 2 of 80; reading it changes nothing, and the rollback then agrees (FLW-10@poc AC7, FLW-10@main-flows AC7)", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "berezen.csv", purchases(80));
    const all = await transactions(space.householdId);
    await categorize(space.householdId, all[3]!.id, randomUUID());
    await db.owner.query(
      `UPDATE transactions.transactions SET note = 'Подарунок' WHERE household_id = $1 AND id = $2`,
      [space.householdId, all[40]!.id],
    );
    nowMs = start + 2 * DAY;
    const preview = await call(space, "GET", `/v1/import/batches/${batchId}/rollback`);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().rollback).toEqual({
      transactions: 78,
      changed: 2,
      transfers: 0,
      skippedLater: 0,
      pairs: 0,
      removal: null,
    });
    expect(preview.json().batch).toMatchObject({ id: batchId, state: "applied" });
    expect(await journal(space.householdId)).toEqual({ entries: 80, reversals: 0 });
    const res = await rollback(space, batchId, "keep-changed");
    expect(res.json().rollback.counts).toMatchObject({ rolledBack: 78, kept: 2 });
    // Rolled back: no dialog any more.
    expect((await call(space, "GET", `/v1/import/batches/${batchId}/rollback`)).json().rollback).toBeNull();
  });

  it("IMP-16@poc FR 4: the dialog's counts — none past the 30 days; another space's batch is 404 like a random id; a scoped member gets 404", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(3));
    nowMs = start + 31 * DAY;
    expect((await call(space, "GET", `/v1/import/batches/${batchId}/rollback`)).json().rollback).toBeNull();
    nowMs = start + DAY;
    const other = await newSpace();
    const foreign = await call(other, "GET", `/v1/import/batches/${batchId}/rollback`);
    const random = await call(other, "GET", `/v1/import/batches/${randomUUID()}/rollback`);
    expect(foreign.statusCode).toBe(404);
    expect([foreign.statusCode, foreign.json().code]).toEqual([random.statusCode, random.json().code]);
    expect(leakText(foreign.body)).not.toContain(batchId);
    // Any role of the space reads the counts (the rollback itself is checked by role and author); a scoped member gets 404.
    const as = (extra: { role?: string; scoped?: boolean }) =>
      app.inject({
        method: "GET",
        url: `/v1/import/batches/${batchId}/rollback`,
        headers: {
          origin: WEB,
          ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...extra }),
        },
      });
    for (const role of ["admin", "editor", "viewer"])
      expect((await as({ role })).json().rollback, role).toEqual({
        transactions: 3,
        changed: 0,
        transfers: 0,
        skippedLater: 0,
        pairs: 0,
        removal: null,
      });
    const scoped = await as({ role: "editor", scoped: true });
    expect(scoped.statusCode).toBe(404);
    expect(leakText(scoped.body)).not.toContain(batchId);
  });

  it("IMP-04@poc AC7, EC4, IMP-04@import EC4: applied 2 days ago, one transaction re-categorized — the others reversed in the journal, none deleted, the changed one kept and named", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", [
      { date: "10.04.2026", amount: "-42.00", description: "CAFE CENTRAL" },
      { date: "20.04.2026", amount: "-17.35", description: "BOOKS" },
      { date: "21.04.2026", amount: "250.00", description: "REFUND" },
    ]);
    const changed = (await transactions(space.householdId)).find((t) => t.amount === "-17.35")!.id;
    await categorize(space.householdId, changed, randomUUID());
    expect(await balance(space)).toBe("190.65");
    nowMs = start + 2 * DAY;
    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback).toMatchObject({ counts: { rolledBack: 2, kept: 1 }, kept: [changed] });
    expect(await balance(space)).toBe("-17.35");
    expect(await journal(space.householdId)).toEqual({ entries: 5, reversals: 2 });
  });

  it("IMP-16@poc FR 4: «Відкотити все» rolls back the changed ones too; a note of the person's own also counts as a change (FLW-10@poc AC7, FLW-10@main-flows AC7)", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(4));
    const all = await transactions(space.householdId);
    await categorize(space.householdId, all[0]!.id, randomUUID());
    await db.owner.query(
      `UPDATE transactions.transactions SET note = 'Подарунок' WHERE household_id = $1 AND id = $2`,
      [space.householdId, all[1]!.id],
    );
    const res = await rollback(space, batchId, "all");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback).toMatchObject({ mode: "all", counts: { rolledBack: 4, kept: 0 }, kept: [] });
    expect(await balance(space)).toBe("0.00");
  });
});

describe("IMP-16@poc FR 5: what was merged into the batch's transactions comes back", () => {
  it("IMP-16@poc FR 5, IMP-16@main-flows FR 5, IMP-16@main-flows AC2: a manual −42,00 («таблиця») merged on apply comes back with its amount, date, description, category, note and own journal event; the balance counts it once (the scale of one row, not 120)", async () => {
    nowMs = start;
    const space = await newSpace();
    const manualId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, note)
       VALUES ($1, $2, $3, $4, -42.00, 'EUR', '2026-04-10', 'Обід', 'Обід з колегами')`,
      [space.householdId, manualId, space.eur, space.subaccountId],
    );
    await ledger.post(space.householdId, {
      source: { module: "transactions", id: manualId },
      idempotencyKey: `transactions.create:${manualId}`,
      operationDate: "2026-04-10",
      event: { type: "transaction", account: space.ledgerAccountId, amount: Money.of("-42.00", "EUR") },
    });
    const categoryId = randomUUID();
    await categorize(space.householdId, manualId, categoryId);
    const batchId = await applied(space, "kviten.csv", [
      { date: "11.04.2026", amount: "-42.00", description: "CAFE CENTRAL" },
      { date: "20.04.2026", amount: "10.00", description: "REFUND" },
    ]);
    // Merged on apply: the bank's row carries the manual one's category (not a change of the person's).
    expect(await balance(space)).toBe("-32.00");
    expect((await transactions(space.householdId)).find((t) => t.id === manualId)).toMatchObject({
      hidden: true,
    });

    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toEqual({
      rolledBack: 2,
      kept: 0,
      transfers: 0,
      restored: 1,
      pairs: 0,
    });
    expect((await transactions(space.householdId)).find((t) => t.id === manualId)).toMatchObject({
      hidden: false,
      merged_into: null,
      note: "Обід з колегами",
      rolled_back: false,
    });
    const { rows: own } = await db.owner.query<{ amount: string; occurred_on: string; description: string }>(
      `SELECT amount::text, occurred_on::text, description FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, manualId],
    );
    expect(own[0]).toMatchObject({ occurred_on: "2026-04-10", description: "Обід" });
    expect(Number(own[0]!.amount)).toBe(-42);
    expect(await balance(space)).toBe("-42.00");
    expect(await balance(space)).toBe(new Decimal(await expectedBalance(space.householdId)).toFixed(2));
    const { rows: category } = await db.owner.query<{ category_id: string }>(
      `SELECT category_id FROM categorization.transaction_categories WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, manualId],
    );
    expect(category).toEqual([{ category_id: categoryId }]);
  });

  it("IMP-04@main-flows AC15: cancelling the import of a statement undoes the merge it made with a table's transaction: the table side is back with its fingerprint, the bank's row gone, the balance counts it once", async () => {
    nowMs = start;
    const space = await newSpace();
    const tableId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, note, source, import_batch_id, import_file_id, import_row,
                                              sheet_fingerprint)
       VALUES ($1, $2, $3, $4, -42.00, 'EUR', '2026-04-10', 'Обід', 'Обід з колегами', 'imported', $5, $6, 1,
               'sheet-fingerprint-0001')`,
      [space.householdId, tableId, space.eur, space.subaccountId, randomUUID(), randomUUID()],
    );
    await ledger.post(space.householdId, {
      source: { module: "transactions", id: tableId },
      idempotencyKey: `transactions.create:${tableId}`,
      operationDate: "2026-04-10",
      event: { type: "transaction", account: space.ledgerAccountId, amount: Money.of("-42.00", "EUR") },
    });
    const batchId = await applied(space, "kviten.csv", [
      { date: "11.04.2026", amount: "-42.00", description: "CAFE CENTRAL" },
      { date: "20.04.2026", amount: "10.00", description: "REFUND" },
    ]);
    const merged = (await transactions(space.householdId)).find((t) => t.id === tableId)!;
    expect(merged.hidden).toBe(true);
    expect(merged.merged_into).not.toBeNull();
    expect(await balance(space)).toBe("-32.00");

    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect((await transactions(space.householdId)).find((t) => t.id === tableId)).toMatchObject({
      hidden: false,
      merged_into: null,
      note: "Обід з колегами",
      rolled_back: false,
    });
    const { rows } = await db.owner.query<{ sheet_fingerprint: string | null }>(
      `SELECT sheet_fingerprint FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, tableId],
    );
    expect(rows[0]!.sheet_fingerprint).toBe("sheet-fingerprint-0001");
    expect(await balance(space)).toBe("-42.00");
    expect(await balance(space)).toBe(new Decimal(await expectedBalance(space.householdId)).toFixed(2));
  });

  it("IMP-04@main-flows FR 8: cancelling the import of a table's row that was merged into another batch's bank transaction takes its fingerprint and note off that transaction", async () => {
    nowMs = start;
    const space = await newSpace();
    const bankId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, note, source, import_batch_id, import_file_id, import_row,
                                              bank_reference, sheet_fingerprint)
       VALUES ($1, $2, $3, $4, -20.00, 'EUR', '2026-04-02', 'BANK CAFE', 'з таблиці', 'imported', $5, $6, 1, 'REF-1',
               'sheet-fingerprint-0002')`,
      [space.householdId, bankId, space.eur, space.subaccountId, randomUUID(), randomUUID()],
    );
    const batchId = await applied(space, "kviten.csv", [
      { date: "11.04.2026", amount: "-30.00", description: "SHOP" },
      { date: "20.04.2026", amount: "10.00", description: "REFUND" },
    ]);
    const { rows: mine } = await db.owner.query<{ id: string }>(
      `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_batch_id = $2 ORDER BY occurred_on LIMIT 1`,
      [space.householdId, batchId],
    );
    // The batch's first row stands for the table row of the bank's transaction: its hidden twin.
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true, merged_into = $2, sheet_fingerprint = 'sheet-fingerprint-0002', note = 'з таблиці'
        WHERE household_id = $1 AND id = $3`,
      [space.householdId, bankId, mine[0]!.id],
    );
    const res = await rollback(space, batchId, "all");
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ sheet_fingerprint: string | null; note: string | null }>(
      `SELECT sheet_fingerprint, note FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, bankId],
    );
    expect(rows[0]).toEqual({ sheet_fingerprint: null, note: null });
  });

  it("IMP-04@main-flows AC15: the cancel racing «Роз'єднати» of the same merged pair ends in one consistent state: the table's transaction shown once, the balance counts it once", async () => {
    nowMs = start;
    const space = await newSpace();
    const tableId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, source, import_batch_id, import_file_id, import_row,
                                              sheet_fingerprint)
       VALUES ($1, $2, $3, $4, -42.00, 'EUR', '2026-04-10', 'Обід', 'imported', $5, $6, 1, 'sheet-fingerprint-0003')`,
      [space.householdId, tableId, space.eur, space.subaccountId, randomUUID(), randomUUID()],
    );
    await ledger.post(space.householdId, {
      source: { module: "transactions", id: tableId },
      idempotencyKey: `transactions.create:${tableId}`,
      operationDate: "2026-04-10",
      event: { type: "transaction", account: space.ledgerAccountId, amount: Money.of("-42.00", "EUR") },
    });
    const batchId = await applied(space, "kviten.csv", [
      { date: "11.04.2026", amount: "-42.00", description: "CAFE CENTRAL" },
      { date: "20.04.2026", amount: "10.00", description: "REFUND" },
    ]);
    const merged = (await transactions(space.householdId)).find((t) => t.id === tableId)!;
    const [cancelled, unmerged] = await Promise.all([
      rollback(space, batchId),
      call(space, "DELETE", `/v1/transactions/${merged.merged_into}/merge`),
    ]);
    expect([200, 409]).toContain(cancelled.statusCode);
    expect([200, 404, 409]).toContain(unmerged.statusCode);
    const after = (await transactions(space.householdId)).find((t) => t.id === tableId)!;
    expect(after).toMatchObject({ hidden: false, merged_into: null });
    expect(await balance(space)).toBe(new Decimal(await expectedBalance(space.householdId)).toFixed(2));
  });

  it("IMP-16@poc FR 5, IMP-16@main-flows FR 5: a pending row the batch's posted one replaced comes back, pending, with no journal event", async () => {
    nowMs = start;
    const space = await newSpace();
    const pendingId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, status, source, import_batch_id, import_file_id, import_row,
                                              bank_description, review)
       VALUES ($1, $2, $3, $4, -30.00, 'EUR', '2026-04-08', 'HOLD SHOP', 'pending', 'imported', $5, $6, 3, 'HOLD SHOP', 'queued')`,
      [space.householdId, pendingId, space.eur, space.subaccountId, randomUUID(), randomUUID()],
    );
    const batchId = await applied(space, "kviten.csv", [
      { date: "11.04.2026", amount: "-30.10", description: "SHOP" },
      { date: "20.04.2026", amount: "10.00", description: "REFUND" },
    ]);
    expect((await transactions(space.householdId)).find((t) => t.id === pendingId)).toMatchObject({
      hidden: true,
    });
    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toMatchObject({ rolledBack: 2, restored: 1 });
    expect((await transactions(space.householdId)).find((t) => t.id === pendingId)).toMatchObject({
      status: "pending",
      hidden: false,
      merged_into: null,
      rolled_back: false,
    });
    expect(await balance(space)).toBe("0.00");
  });
});

describe("IMP-16@poc FR 6: a transfer whose other side is outside the batch is unlinked", () => {
  it("IMP-16@poc FR 6: the batch's outflow was paired with a manual inflow on another account — unlinked, the batch's side rolled back, the manual side back in «До розбору» and in the books", async () => {
    nowMs = start;
    const space = await newSpace();
    const second = randomUUID();
    const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
    accountsOf.set(`${space.householdId}/${second}`, {
      accountId: second,
      kind: "current",
      status: "active",
      subaccounts: [sub],
    });
    await ledger.openAccount(
      space.householdId,
      { module: "accounts", id: sub.subaccountId },
      { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
    );
    const manualId = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, review)
       VALUES ($1, $2, $3, $4, 30.00, 'EUR', '2026-04-12', 'Від себе', NULL)`,
      [space.householdId, manualId, second, sub.subaccountId],
    );
    await ledger.post(space.householdId, {
      source: { module: "transactions", id: manualId },
      idempotencyKey: `transactions.create:${manualId}`,
      operationDate: "2026-04-12",
      event: { type: "transaction", account: sub.ledgerAccountId, amount: Money.of("30.00", "EUR") },
    });
    const batchId = await applied(space, "kviten.csv", [
      { date: "13.04.2026", amount: "-30.00", description: "TO SAVINGS" },
      { date: "20.04.2026", amount: "-10.00", description: "SHOP" },
    ]);
    const own = (await transactions(space.householdId)).find(
      (t) => t.import_batch_id === batchId && t.amount === "-30",
    )!;
    const marked = await createTransferMarking(db.databases.for("transactions"), {
      inRefundPair: createRefundPairLookup(db.databases.for("transfer-matching")).inPair,
      accounts,
      ledger,
      audit,
      newId: randomUUID,
      rates: async (requests) => requests.map(() => null),
    }).mark(space.householdId, space.accountId, own.id, manualId);
    expect(marked).toBe(true);
    const linked = async () =>
      (
        await db.owner.query<{ id: string; transfer_id: string | null; review: string | null }>(
          `SELECT id, transfer_id, review FROM transactions.transactions WHERE household_id = $1 AND id = ANY($2::uuid[])`,
          [space.householdId, [own.id, manualId]],
        )
      ).rows;
    expect((await linked()).every((r) => r.transfer_id !== null)).toBe(true);

    const res = await rollback(space, batchId, "all");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rollback.counts).toEqual({
      rolledBack: 2,
      kept: 0,
      transfers: 0,
      restored: 0,
      pairs: 0,
    });
    const after = await linked();
    expect(after.every((r) => r.transfer_id === null)).toBe(true);
    expect(after.find((r) => r.id === manualId)).toMatchObject({ review: "queued" });
    const { rows: left } = await db.owner.query(
      `SELECT id FROM transactions.transfers WHERE household_id = $1`,
      [space.householdId],
    );
    expect(left).toEqual([]);
    expect((await transactions(space.householdId)).find((t) => t.id === manualId)).toMatchObject({
      hidden: false,
      rolled_back: false,
    });
    // The books: the manual +30,00 stays alone on its account, the first account is back to zero.
    expect(await balance(space)).toBe("0.00");
    const other = await ledger.balanceAt(space.householdId, sub.ledgerAccountId, "2026-12-31");
    expect(new Decimal(other.toDecimalString()).toFixed(2)).toBe("30.00");
  });
});

describe("IMP-16@poc FR 1, FR 3: 30 days, once", () => {
  it("IMP-04@poc AC8, IMP-04@main-flows AC16 (server half: 409 IMPORT_ROLLBACK_EXPIRED, the server's text «Строк відкату минув»; the text «Строк скасування минув» is the web's), IMP-16@poc AC4, IMP-16@import AC9, IMP-04@import FR 8, AC16, NFR-12@import FR 5 (рядок «Скасування імпорту»: 30 днів, далі імпорт остаточний): applied 31 days ago (the older slices say 8: the period is 30 days since release import) — no «Відкотити» in the batch, the request refused, nothing changed (FLW-10@poc AC5)", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(2));
    const read = await call(space, "GET", `/v1/import/batches/${batchId}`);
    expect(read.json().rollbackUntil).toBe(new Date(start + 30 * DAY).toISOString());
    nowMs = start + 31 * DAY;
    // AC4: the batch says until when; past it the client shows no «Відкотити».
    expect(Date.parse(read.json().rollbackUntil)).toBeLessThan(nowMs);
    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe("IMPORT_ROLLBACK_EXPIRED");
    expect(await balance(space)).toBe("-60.00");
    expect(await journal(space.householdId)).toEqual({ entries: 2, reversals: 0 });
    expect((await call(space, "GET", `/v1/import/batches/${batchId}`)).json().state).toBe("applied");
  });

  it("IMP-16@import FR 1: a batch applied 10 days ago, past the old 7 days, is cancelled — the deadline is computed from the apply, never stored", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(2));
    nowMs = start + 10 * DAY;
    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(await balance(space)).toBe("0.00");
  });

  it("IMP-16@import FR 1, AC7, AC10: the author who is an Editor and an Admin cancel; another Editor gets 403 and no action, and an unknown batch answers the same", async () => {
    nowMs = start;
    const space = await newSpace();
    const author = await applied(space, "kviten.csv", purchases(3));
    nowMs = start + 2 * DAY;
    const as = (userId: string, role: string, method: "GET" | "POST", url: string) =>
      app.inject({
        method,
        url,
        headers: {
          origin: WEB,
          ...principalHeader({ userId, householdId: space.householdId, role }),
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST" ? { payload: "{}" } : {}),
      });
    const url = `/v1/import/batches/${author}`;
    const stranger = randomUUID();
    const seen = await as(stranger, "editor", "GET", url);
    expect(seen.json().cancelAllowed).toBe(false);
    const refused = await as(stranger, "editor", "POST", `${url}/rollback`);
    const unknown = await as(stranger, "editor", "POST", `/v1/import/batches/${randomUUID()}/rollback`);
    expect(refused.statusCode, refused.body).toBe(403);
    expect([unknown.statusCode, unknown.json().code]).toEqual([403, refused.json().code]);
    expect(await journal(space.householdId)).toEqual({ entries: 3, reversals: 0 });
    expect((await as(space.accountId, "editor", "GET", url)).json().cancelAllowed).toBe(true);
    const done = await as(space.accountId, "editor", "POST", `${url}/rollback`);
    expect(done.statusCode, done.body).toBe(200);
    expect(await journal(space.householdId)).toEqual({ entries: 6, reversals: 3 });
    expect(await balance(space)).toBe("0.00");
    const second = await applied(space, "traven.csv", purchases(2, "MAY"));
    const byAdmin = await as(randomUUID(), "admin", "POST", `/v1/import/batches/${second}/rollback`);
    expect(byAdmin.statusCode, byAdmin.body).toBe(200);
  });

  it("IMP-16@poc FR 3: rolled back again, and twice at once — the stored result, no second reversal", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(5));
    const [a, b] = await Promise.all([rollback(space, batchId), rollback(space, batchId)]);
    expect(a.statusCode, a.body).toBe(200);
    expect(b.statusCode, b.body).toBe(200);
    expect([a.json().first, b.json().first].sort()).toEqual([false, true]);
    expect(a.json().rollback.counts).toEqual(b.json().rollback.counts);
    const third = await rollback(space, batchId, "all");
    expect(third.json()).toMatchObject({ first: false, rollback: { mode: "keep-changed" } });
    expect(await journal(space.householdId)).toEqual({ entries: 10, reversals: 5 });
    expect(await balance(space)).toBe("0.00");
  });

  it("IMP-16@poc FR 3: a crash after module transactions rolled the batch back — the next «Відкотити» finishes it, past the 30 days too, nothing reversed twice", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(2));
    // Step B alone (the request ended before step C): the transactions are rolled back, the batch still «застосовано».
    const transactionsPort = createImportedTransactions(db.databases.for("transactions"), {
      accounts,
      ledger,
      audit,
      newId: randomUUID,
      now: clock.now,
      categories: createTransactionCategoryRead(db.databases.for("categorization")),
    });
    const done = await transactionsPort.rollback(space.householdId, {
      batchId,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode: "keep-changed",
    });
    expect(done).toMatchObject({ first: true, counts: { rolledBack: 2 } });
    expect((await call(space, "GET", `/v1/import/batches/${batchId}`)).json().state).toBe("applied");
    nowMs = start + 31 * DAY;
    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      batch: { state: "rolled-back" },
      rollback: { counts: { rolledBack: 2 } },
    });
    expect(await journal(space.householdId)).toEqual({ entries: 4, reversals: 2 });
    expect(await balance(space)).toBe("0.00");
  });

  it("IMP-16@poc FR 3, FR 9: a crash after module transactions rolled back with «Відкотити все» — a retry with «Залишити змінені» records and audits «all» and who rolled back", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(3));
    const ids = (await transactions(space.householdId)).map((t) => t.id);
    await categorize(space.householdId, ids[0]!, randomUUID());
    // Step B alone with «all»: the changed one is rolled back too.
    await transactionsPort().rollback(space.householdId, {
      batchId,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode: "all",
    });
    nowMs = start + DAY;
    const res = await rollback(space, batchId, "keep-changed");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      batch: { state: "rolled-back" },
      rollback: { mode: "all", counts: { rolledBack: 3, kept: 0 } },
    });
    const changes = await batchAudit(space.householdId, batchId);
    expect(changes.fields).toEqual(expect.arrayContaining([{ field: "rollback.mode", after: "all" }]));
    expect(changes.actors).toEqual([space.accountId]);
    expect(await journal(space.householdId)).toEqual({ entries: 6, reversals: 3 });
    expect(await balance(space)).toBe("0.00");
  });

  it("IMP-16@poc FR 3, FR 9: a crash after module transactions rolled the batch back and nobody retries — the daily recovery marks it «відкочено» with its audit entry; the money already agreed and stays", async () => {
    nowMs = start;
    const space = await newSpace();
    const other = await applied(space, "berezen.csv", purchases(1, "OTHER"));
    const batchId = await applied(space, "kviten.csv", purchases(2));
    expect(await balance(space)).toBe("-90.00");
    nowMs = start + DAY;
    await transactionsPort().rollback(space.householdId, {
      batchId,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode: "keep-changed",
    });
    expect(await balance(space)).toBe("-30.00");
    const recover = () =>
      createImportSessionsApplyRecovery({
        db: db.databases.for("import-sessions"),
        transactions: transactionsPort(),
        audit,
        households: async () => [space.householdId],
        now: clock.now,
        newId: randomUUID,
      }).run();
    // A request that may still be running is left alone.
    nowMs = start + DAY + 60_000;
    expect(await recover()).toBe(0);
    expect((await call(space, "GET", `/v1/import/batches/${batchId}`)).json().state).toBe("applied");
    nowMs = start + 2 * DAY;
    expect(await recover()).toBe(1);
    const detail = (await call(space, "GET", `/v1/import/batches/${batchId}`)).json();
    expect(detail.state).toBe("rolled-back");
    const changes = await batchAudit(space.householdId, batchId);
    expect(changes.fields).toEqual(
      expect.arrayContaining([
        { field: "state", after: "rolled-back" },
        { field: "rollback.mode", after: "keep-changed" },
        { field: "rollback.rolledBack", after: "2" },
      ]),
    );
    expect(changes.actors).toEqual([space.accountId]);
    // Once: a second run and a later «Відкотити» change nothing; the other batch is untouched.
    expect(await recover()).toBe(0);
    const again = await rollback(space, batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect((await batchAudit(space.householdId, batchId)).fields).toHaveLength(changes.fields.length);
    expect((await call(space, "GET", `/v1/import/batches/${other}`)).json().state).toBe("applied");
    expect(await journal(space.householdId)).toEqual({ entries: 5, reversals: 2 });
    expect(await balance(space)).toBe("-30.00");
    expect(await balance(space)).toBe(new Decimal(await expectedBalance(space.householdId)).toFixed(2));
  });

  it("IMP-16@poc FR 3: reversals of the rollback whose hand-offs failed and went dead are posted once by the daily recovery; the balance then agrees with the rows", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(3));
    expect(await balance(space)).toBe("-90.00");
    nowMs = start + DAY;
    const spy = vi.spyOn(ledger, "reverse").mockRejectedValue(new Error("injected"));
    const res = await rollback(space, batchId, "all");
    spy.mockRestore();
    expect(res.statusCode, res.body).toBe(200);
    expect(await balance(space)).toBe("-90.00");
    const { rows } = await db.owner.query<{ n: number }>(
      `UPDATE transactions.jobs SET state = 'dead', attempts = 8 WHERE household_id = $1 AND state <> 'done' RETURNING 1 AS n`,
      [space.householdId],
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    const requeued = await createTransactionsHandOffRecovery(db.databases.for("transactions"), async () => [
      space.householdId,
    ]).run();
    expect(requeued).toBe(rows.length);
    const worker = createWorker({
      queues: [createTransactionsWorkerQueue(db.databases.for("transactions"), { accounts, ledger, audit })],
      households: async () => [space.householdId],
      retryDelayMs: () => 0,
    });
    try {
      for (let i = 0; i < 5; i++) {
        if ((await worker.tick()) === 0) break;
        await worker.idle();
      }
    } finally {
      await worker.stop();
    }
    expect(await journal(space.householdId)).toEqual({ entries: 6, reversals: 3 });
    expect(await balance(space)).toBe("0.00");
    // Again: nothing more.
    expect(
      await createTransactionsHandOffRecovery(db.databases.for("transactions"), async () => [
        space.householdId,
      ]).run(),
    ).toBe(0);
    expect(await balance(space)).toBe(new Decimal(await expectedBalance(space.householdId)).toFixed(2));
  });

  it("IMP-16@poc FR 1: the account is closed — refused (ACCOUNT_CLOSED), nothing changed", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(2));
    const key = `${space.householdId}/${space.eur}`;
    accountsOf.set(key, { ...accountsOf.get(key)!, status: "closed" });
    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe("ACCOUNT_CLOSED");
    expect(await balance(space)).toBe("-60.00");
    expect((await transactions(space.householdId)).some((t) => t.rolled_back)).toBe(false);
  });

  it("IMP-16@poc FR 1: a batch that is not applied cannot be rolled back (409), nothing changed", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await parsedBatch(space, "kviten.csv", statement(purchases(2)));
    const res = await rollback(space, batchId);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe("BATCH_STATE_CONFLICT");
  });
});

describe("IMP-16@poc FR 8: what the rollback keeps", () => {
  it("IMP-16@poc FR 8: the batch's original is kept after the rollback — its signed link still opens", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(2));
    expect((await rollback(space, batchId)).statusCode).toBe(200);
    const detail = await call(space, "GET", `/v1/import/batches/${batchId}`);
    const fileId = (detail.json().fileList as { id: string }[])[0]!.id;
    const link = await call(space, "POST", `/v1/import/batches/${batchId}/files/${fileId}/link`);
    expect(link.statusCode, link.body).toBe(200);
  });

  it("IMP-16@import FR 10: after the cancel the error file of the import remains too", async () => {
    nowMs = start;
    const space = await newSpace();
    const bytes = Buffer.from(
      [
        "Вхідний залишок:;1000.00 EUR",
        "Дата;Сума;Опис",
        "15.04.2026;-10.5555;SHOP A",
        "16.04.2026;-3.00;SHOP B",
        "Кінцевий залишок:;986.4445 EUR",
      ].join("\r\n") + "\r\n",
      "utf8",
    );
    const batchId = await parsedBatch(space, "kviten.csv", bytes);
    const fileId = (
      (await call(space, "GET", `/v1/import/batches/${batchId}`)).json().fileList as { id: string }[]
    )[0]!.id;
    const decided = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, {
      decisions: [{ kind: "row", fileId, row: 3, action: "exclude" }],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const done = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
    expect(done.statusCode, done.body).toBe(200);
    expect((await rollback(space, batchId)).statusCode).toBe(200);
    const link = await call(space, "POST", `/v1/import/batches/${batchId}/files/${fileId}/errors/link`);
    expect(link.statusCode, link.body).toBe(200);
    expect(link.json().rows).toBe(1);
    const res = await call(space, "GET", `/v1/import/error-files/${link.json().token}`);
    expect(res.statusCode, res.body).toBe(200);
  });
});

describe("IMP-01@poc FR 8: the link «транзакція → файл → рядок» after the rollback", () => {
  it("IMP-01@poc FR 8: each rolled-back and each kept transaction still names the batch's file and its row there", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(3));
    const fileIds = (
      (await call(space, "GET", `/v1/import/batches/${batchId}`)).json().fileList as { id: string }[]
    ).map((f) => f.id);
    const link = async () =>
      (
        await db.owner.query<{
          id: string;
          import_file_id: string;
          import_row: number;
          rolled_back: boolean;
        }>(
          `SELECT id, import_file_id, import_row, rolled_back_at IS NOT NULL AS rolled_back
             FROM transactions.transactions WHERE household_id = $1 AND import_batch_id = $2 ORDER BY import_row`,
          [space.householdId, batchId],
        )
      ).rows;
    const before = await link();
    expect(before).toHaveLength(3);
    await categorize(space.householdId, before[1]!.id, randomUUID());
    expect((await rollback(space, batchId)).statusCode).toBe(200);
    const after = await link();
    expect(after.map((r) => r.rolled_back)).toEqual([true, false, true]);
    expect(after.map(({ id, import_file_id, import_row }) => ({ id, import_file_id, import_row }))).toEqual(
      before.map(({ id, import_file_id, import_row }) => ({ id, import_file_id, import_row })),
    );
    expect(after.every((r) => fileIds.includes(r.import_file_id))).toBe(true);
    expect(new Set(after.map((r) => r.import_row)).size).toBe(3);
  });
});

describe("IMP-04@poc FR 10, IMP-16@poc FR 9: the rollback in the audit log", () => {
  it("IMP-16@poc FR 9: who, the state and how many rolled back, kept and restored; each transaction's reversal is its own entry (FLW-10@poc AC4)", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(3));
    expect((await rollback(space, batchId)).statusCode).toBe(200);
    const { rows: entries } = await db.owner.query<{
      actor_id: string;
      changes: { field: string; after: string | null }[];
    }>(
      `SELECT actor_id, changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND entity_id = $2`,
      [space.householdId, batchId],
    );
    const changes = entries.flatMap((e) => e.changes);
    expect(changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "state", after: "rolled-back" }),
        expect.objectContaining({ field: "rollback.mode", after: "keep-changed" }),
        expect.objectContaining({ field: "rollback.rolledBack", after: "3" }),
        expect.objectContaining({ field: "rollback.kept", after: "0" }),
        expect.objectContaining({ field: "rollback.restored", after: "0" }),
      ]),
    );
    expect(entries.every((e) => e.actor_id === space.accountId)).toBe(true);
    const { rows: own } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.entries WHERE household_id = $1 AND dedupe_key LIKE 'transactions.rollback:%'`,
      [space.householdId],
    );
    expect(own[0]!.n).toBe(3);
  });
});

describe("IMP-04@poc AC12, IMP-16@poc AC5: another space", () => {
  it("IMP-04@poc AC12, IMP-16@poc AC5: a rollback from a user outside the space — «not found», no records, counts or sums; nothing changed", async () => {
    nowMs = start;
    const space = await newSpace();
    const stranger = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(2));
    const res = await rollback(stranger, batchId);
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("NOT_FOUND");
    expect(leakText(res.body)).not.toContain("rollback");
    expect(leakText(res.body)).not.toContain("-60");
    expect(await balance(space)).toBe("-60.00");
    expect((await call(space, "GET", `/v1/import/batches/${batchId}`)).json().state).toBe("applied");
  });
});

describe("IMP-16@poc FR 3: the rollback and a new apply on the same account at once", () => {
  it("IMP-16@poc FR 3: a rollback racing the apply of an overlapping statement — both answer, one after the other under the account's import lock; the journal matches the rows exactly", async () => {
    nowMs = start;
    const space = await newSpace();
    const lines = purchases(4);
    const first = await applied(space, "berezen.csv", lines);
    const second = await parsedBatch(
      space,
      "berezen-kviten.csv",
      statement([...lines, { date: "28.04.2026", amount: "-5.55", description: "LATE" }]),
    );
    const [rolled, apply] = await Promise.all([
      rollback(space, first),
      call(space, "POST", `/v1/import/batches/${second}/apply`),
    ]);
    expect(rolled.statusCode, rolled.body).toBe(200);
    expect(apply.statusCode, apply.body).toBe(200);
    expect(rolled.json().rollback.counts.rolledBack).toBe(4);
    // Whichever went first, every operation the books still hold is in the journal once, never twice.
    expect(await balance(space)).toBe(new Decimal(await expectedBalance(space.householdId)).toFixed(2));
    const counts = apply.json().result.counts as Record<string, number>;
    // The apply after the rollback writes all 5; before it, the 4 shared rows are its duplicates (re-creating them is a later part).
    expect([5, 1]).toContain(counts["import"]);
    expect(await balance(space)).toBe(counts["import"] === 5 ? "-125.55" : "-5.55");
  });
});
