import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationCategoryUsage,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";

import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createImportedTransactions,
  createOneSidedFlagging,
  createTransactionCategoryUsage,
  createTransactionLookup,
  createTransactionRuleInputs,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * Security review of #3018, round 1. Harness as in bud12-review-release.it.test.ts.
 * BUD-12 (owner, 2027-01-01): which imported rows leave «До розбору» by themselves, on a real PostgreSQL through the real
 * API, the parse worker, module transactions and the worker as src/wiring.ts wires it. That worker reads the system
 * clock, so the statements are dated from the real today. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const now = Date.now();
const clock = { now: () => now };
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly account: string;
  /** The space's own client address: the upload limit (NFR-14 FR 5, 30 a minute per address) counts per space, not per file. */
  readonly ip: string;
}

let ips = 0;

async function newSpace(currency = "EUR", kind: "current" | "loan" = "current"): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const account = randomUUID();
  const sub = { subaccountId: randomUUID(), currency, ledgerAccountId: randomUUID() };
  const posting: PostingAccount = { accountId: account, kind, status: "active", subaccounts: [sub] };
  accountsOf.set(`${householdId}/${account}`, posting);
  // The worker as src/wiring.ts wires it reads module accounts' own tables: the account's kind for the categorization
  // queue (IMP-01 FR 17) and its subaccounts for the transactions hand-off (#1026).
  await seedPostingAccount(db.owner, householdId, posting);
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency, id: sub.ledgerAccountId },
  );
  return { accountId, householdId, account, ip: `198.51.100.${(++ips % 250) + 1}` };
}

function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    remoteAddress: space.ip,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(scoped ? { role: "editor", scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(url === "/v1/bulk-actions" ? { "idempotency-key": randomUUID() } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const csv = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

const HEADER =
  "Дата i час операції;Контрагент;MCC;Категорія банку;Сума в валюті картки (EUR);Залишок після операції";

async function applied(
  space: Space,
  name: string,
  bytes: Buffer,
): Promise<{ batchId: string; fileId: string }> {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    remoteAddress: space.ip,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const fileId = (uploaded.json().files as { id: string }[])[0]!.id;
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: [{ fileId, accountId: space.account }],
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
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return { batchId, fileId };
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
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const parts = testParts(db, {
    clock,
    ledger,
    audit,
    transactionLookup: lookup,
    categoryDirectory: directory,
  });
  app = testServer(db, {
    flags: { ...fakeFlags(), isEnabled },
    transactions: parts.transactions({
      accounts: accounts as AccountDirectory,
      categories: directory,
      flags: { isEnabled },
    }),
    categories: parts.categories({
      usage: [
        createTransactionCategoryUsage(db.databases.for("transactions")),
        createCategorizationCategoryUsage(db.databases.for("categorization"), lookup),
      ],
    }),
    recurring: parts.recurring({ accounts: accounts as AccountDirectory, categories: directory }),
    bulkActions: parts.bulkActions(undefined, { isEnabled }),
    categorization: parts.categorization({
      rules: categorizationRulePorts({
        accounts: accounts as AccountDirectory,
        merchants: createMerchantDirectory(db.databases.for("merchants")),
        inputs: createTransactionRuleInputs(db.databases.for("transactions")),
      }),
      scanMax: 2000,
      clock,
    }),
    importSessions: parts.importSessions({
      files,
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      apply: {
        transactions: createImportedTransactions(db.databases.for("transactions"), {
          accounts,
          ledger,
          audit,
          newId: randomUUID,
          now: clock.now,
        }),
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/** A day `n` days before today, as a statement prints it. */
const ago = (n: number) => new Date(now - n * 86_400_000).toISOString().slice(0, 10);
const printed = (n: number) => `${ago(n).slice(8)}.${ago(n).slice(5, 7)}.${ago(n).slice(0, 4)} 10:00:00`;

interface Op {
  readonly day: number;
  readonly name: string;
  readonly amount: string;
  readonly mcc?: string;
  readonly bank?: string;
}

/** One statement file; the running balance makes its own figures add up. */
const statement = (rows: readonly Op[], currency = "EUR") => {
  let balance = 100_000_00;
  return csv([
    HEADER.replace("(EUR)", `(${currency})`),
    ...rows.map((r) => {
      balance += Math.round(Number(r.amount.replace(",", ".")) * 100);
      const left = (balance / 100).toFixed(2).replace(".", ",");
      return [printed(r.day), r.name, r.mcc ?? "", r.bank ?? "", r.amount, left].join(";");
    }),
  ]);
};

/** `count` everyday expenses of 50 with no reliable category: the sample of «звичайна». */
const everyday = (count: number): Op[] =>
  Array.from({ length: count }, (_, i) => ({ day: 20 + (i % 30), name: `Zapas ${i}`, amount: "-50,00" }));

async function runWorker(householdId: string, placesDir?: string, concurrency = 20): Promise<void> {
  for (let pass = 0; pass < 100; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0].n) === 0) break;
    const worker = createWorker({
      ...workerQueues(
        db.databases,
        { isEnabled },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        placesDir,
      ),
      households: async () => [householdId],
      concurrency,
    });
    try {
      await worker.tick();
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
  const { rows } = await db.owner.query(
    `SELECT name, state FROM categorization.jobs WHERE household_id = $1 AND state <> 'done'`,
    [householdId],
  );
  expect(rows).toEqual([]);
}

async function imported(space: Space, rows: readonly Op[], placesDir?: string): Promise<void> {
  await applied(space, `card-${randomUUID()}.csv`, statement(rows));
  await runWorker(space.householdId, placesDir);
}

interface Row {
  readonly id: string;
  readonly counterparty: string;
  readonly review: string | null;
  readonly version: number;
}

/** The space's rows by merchant. */
async function rowsOf(space: Space): Promise<Map<string, Row>> {
  const items: Row[] = [];
  let cursor: string | null = null;
  do {
    const res = await call(
      space,
      "GET",
      `/v1/transactions?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    expect(res.statusCode, res.body).toBe(200);
    items.push(...(res.json().items as Row[]));
    cursor = (res.json().nextCursor as string | null | undefined) ?? null;
  } while (cursor);
  return new Map(items.map((r) => [r.counterparty, r]));
}

const inQueue = (rows: Map<string, Row>, ...names: string[]) =>
  Object.fromEntries(names.map((n) => [n, rows.get(n)?.review]));
const all = (review: string | null, ...names: string[]) => Object.fromEntries(names.map((n) => [n, review]));

const CAFE: Op = { day: 3, name: "Kiosk Zeta", amount: "-12,00", mcc: "5814" };

/** The space's rows by merchant as stored: the list shows the latest period only. */
async function stored(space: Space): Promise<Map<string, Row>> {
  const { rows } = await db.owner.query<Row>(
    `SELECT id, counterparty, review, version FROM transactions.transactions WHERE household_id = $1`,
    [space.householdId],
  );
  return new Map(rows.map((r) => [r.counterparty, r]));
}

/** Copies of the row `id` as money received on another account, written past the API: the other sides of transfers. */
async function received(space: Space, id: string, account: string, count: number): Promise<void> {
  // Every column but the generated ones.
  const { rows } = await db.owner.query<{ cols: string }>(
    `SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) AS cols FROM pg_attribute
      WHERE attrelid = 'transactions.transactions'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''`,
  );
  const { cols } = rows[0]!;
  await db.owner.query(
    `INSERT INTO transactions.transactions (${cols})
     SELECT ${cols} FROM (SELECT (jsonb_populate_record(t, jsonb_build_object(
              'id', gen_random_uuid(), 'account_id', $3::text, 'subaccount_id', gen_random_uuid(),
              'amount', -t.amount, 'import_row', NULL, 'import_batch_id', NULL, 'import_file_id', NULL,
              'counterparty', 'Zarakhuvannia ' || n, 'review', NULL))).*
       FROM transactions.transactions t, generate_series(1, $4::int) AS n
      WHERE t.household_id = $1 AND t.id = $2) AS copies`,
    [space.householdId, id, account, count],
  );
}

describe("BUD-12@PoC security: what the release must never take out of «До розбору»", () => {
  for (const [title, others] of [
    ["a few", 2],
    ["more than 500", 25],
  ] as const)
    it(`BUD-12@PoC AC16: a side of a proposed transfer stays with ${title} newer candidate pairs in the space`, async () => {
      const space = await newSpace();
      const sample: Op[] = Array.from({ length: 25 }, (_, i) => ({
        day: 5,
        name: `Zapas ${i}`,
        amount: "-50,00",
      }));
      // The usual expense comes from rows with no pair: without them every row stays (fewer than 20), whatever is read.
      const usual = everyday(25).map((op) => ({ ...op, name: `Usual ${op.name}`, amount: "-51,50" }));
      await applied(space, "pairs.csv", statement([...sample, ...usual, { ...CAFE, day: 15 }]));
      const rows = await stored(space);
      const other = randomUUID();
      await received(space, rows.get("Kiosk Zeta")!.id, other, 1);
      await received(space, rows.get("Zapas 0")!.id, other, others);
      await runWorker(space.householdId);
      expect(inQueue(await stored(space), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
    });

  // One worker slot: the release jobs of both rows are claimed as one batch, so one read asks about both.
  it("BUD-12@PoC AC16: both rows that may be the side of one proposed transfer stay", async () => {
    const space = await newSpace();
    const rival = { ...CAFE, name: "Kiosk Eta" };
    await applied(space, "rivals.csv", statement([...everyday(20), CAFE, rival]));
    await received(space, (await stored(space)).get("Kiosk Zeta")!.id, randomUUID(), 1);
    await runWorker(space.householdId, undefined, 1);
    const names = ["Kiosk Zeta", "Kiosk Eta"];
    expect(inQueue(await stored(space), ...names)).toEqual(all("queued", ...names));
  });

  // #3025: the release may run before the pairing after an import flags a row as a possible one-sided transfer.
  for (const [title, prepare, review] of [
    ["goes back to «До розбору»", "none", "queued"],
    ["goes back when only the log still tells the release", "jobs-purged", "queued"],
    ["stays out when the person has set its category since", "by-hand", null],
  ] as const)
    it(`BUD-12@PoC FR 17: a released row flagged as a transfer afterwards ${title}`, async () => {
      const space = await newSpace();
      await imported(space, [...everyday(20), CAFE]);
      const released = (await rowsOf(space)).get("Kiosk Zeta")!;
      expect(released.review).toBeNull();
      if (prepare === "jobs-purged")
        await db.owner.query(`DELETE FROM transactions.jobs WHERE household_id = $1`, [space.householdId]);
      if (prepare === "by-hand") {
        const url = `/v1/transactions/${released.id}/category`;
        const { categoryId } = (await call(space, "GET", url)).json() as { categoryId: string };
        const set = await call(space, "PUT", url, { categoryId });
        expect(set.statusCode, set.body).toBe(200);
      }
      const done = await createOneSidedFlagging(db.databases.for("transactions"), {
        accounts,
        ledger,
        audit,
        categorizedByHand: (householdId, ids) =>
          createTransactionCategories(db.databases.for("categorization")).categorizedByHand(householdId, ids),
      }).flag(space.householdId, space.accountId, [
        { transactionId: released.id, evidence: ["transfer-word"] },
      ]);
      expect(done).toBe(1);
      // The flagged row is not released again.
      await runWorker(space.householdId);
      expect((await stored(space)).get("Kiosk Zeta")).toMatchObject({ review });
      const { rows: entries } = await db.owner.query(
        `SELECT 1 FROM audit.entries WHERE entity_id = $1
           AND changes @> '[{"field":"oneSidedTransfer"}]'::jsonb
           AND changes @> '[{"field":"review","before":null,"after":"queued"}]'::jsonb`,
        [released.id],
      );
      expect(entries).toHaveLength(review === "queued" ? 1 : 0);
    });

  it("BUD-12@PoC AC22: a job of one space that names a row of another changes nothing there", async () => {
    const [victim, other] = [await newSpace(), await newSpace()];
    await applied(victim, "v.csv", statement([...everyday(20), CAFE]));
    await imported(other, everyday(20));
    const row = (await rowsOf(victim)).get("Kiosk Zeta")!;
    await db.owner.query(
      `INSERT INTO categorization.jobs (id, household_id, name, dedupe_key, payload)
       VALUES (gen_random_uuid(), $1, 'categorization.review-release', $2, $3)`,
      [
        other.householdId,
        `${row.id}:1`,
        JSON.stringify({ transactionId: row.id, categoryId: randomUUID(), version: 1 }),
      ],
    );
    await runWorker(other.householdId);
    expect((await rowsOf(victim)).get("Kiosk Zeta")).toMatchObject({
      review: "queued",
      version: row.version,
    });
  });

  it("BUD-12@PoC AC21: the audit entry of a release is the system's and names the review state only; the job holds ids only", async () => {
    const space = await newSpace();
    await imported(space, [...everyday(20), CAFE]);
    const { id } = (await rowsOf(space)).get("Kiosk Zeta")!;
    const entries = await db.owner.query(
      `SELECT to_jsonb(e) AS e FROM audit.entries e WHERE entity_id = $1 AND entity_type = 'transactions.transaction' AND action = 'update'`,
      [id],
    );
    expect(entries.rows).toHaveLength(1);
    expect(entries.rows[0].e).toMatchObject({
      actor_id: null,
      actor_kind: "system",
      household_id: space.householdId,
      changes: [{ field: "review", before: "queued", after: null, masked: false }],
    });
    const jobs = await db.owner.query(
      `SELECT payload FROM categorization.jobs WHERE household_id = $1 AND name = 'categorization.review-release'`,
      [space.householdId],
    );
    expect(jobs.rows.map((j) => Object.keys(j.payload as object).sort())).toEqual([
      ["categoryId", "transactionId", "version"],
    ]);
  });

  it("BUD-12@PoC AC20: a row the person confirmed and put back before the job stays", async () => {
    const space = await newSpace();
    await applied(space, "c.csv", statement([...everyday(20), CAFE]));
    const row = (await rowsOf(space)).get("Kiosk Zeta")!;
    const confirm = await call(space, "POST", `/v1/transactions/${row.id}/review/confirm`, {
      version: row.version,
    });
    expect(confirm.statusCode, confirm.body).toBe(200);
    const reopen = await call(space, "POST", `/v1/transactions/${row.id}/review/reopen`, {
      version: row.version + 1,
    });
    expect(reopen.statusCode, reopen.body).toBe(200);
    await runWorker(space.householdId);
    expect(inQueue(await rowsOf(space), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
  });

  it("BUD-12@PoC AC20: a row confirmed from the selection panel and put back by «Відмінити» before the job stays", async () => {
    const space = await newSpace();
    await applied(space, "b.csv", statement([...everyday(20), CAFE]));
    const row = (await rowsOf(space)).get("Kiosk Zeta")!;
    const started = await call(space, "POST", "/v1/bulk-actions", {
      action: "transactions.confirm-category",
      selection: { kind: "ids", ids: [row.id] },
    });
    expect(started.statusCode, started.body).toBe(201);
    expect(inQueue(await rowsOf(space), "Kiosk Zeta")).toEqual(all("confirmed", "Kiosk Zeta"));
    const undo = await call(space, "POST", `/v1/bulk-actions/${started.json().id}/undo`);
    expect(undo.statusCode, undo.body).toBe(200);
    expect(inQueue(await rowsOf(space), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
    await runWorker(space.householdId);
    expect(inQueue(await rowsOf(space), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
  });

  // With 20 expenses the cafe leaves the queue (EC4): one that must not count leaves 19, and the cafe stays.
  for (const [title, change, review] of [
    ["dated 89 days ago (counts)", `occurred_on = '${ago(89)}'`, null],
    ["dated 90 days ago", `occurred_on = '${ago(90)}'`, "queued"],
    ["hidden", "hidden = true", "queued"],
    [
      "merged",
      "hidden = true, merged_into = (SELECT id FROM transactions.transactions WHERE household_id = $1 AND counterparty = 'Zapas 1')",
      "queued",
    ],
    ["rolled back", "rolled_back_at = now()", "queued"],
    ["a one-sided transfer proposed", "one_sided = 'flagged'", "queued"],
    ["a one-sided transfer dismissed (counts)", "one_sided = 'dismissed'", null],
    ["a side of a transfer", "transfer_id = gen_random_uuid()", "queued"],
  ] as const)
    it(`BUD-12@PoC FR 17: the usual expense and an expense ${title}`, async () => {
      const space = await newSpace();
      await applied(space, "u.csv", statement([...everyday(19), CAFE]));
      const changed = await db.owner.query(
        `UPDATE transactions.transactions SET ${change} WHERE household_id = $1 AND counterparty = 'Zapas 0'`,
        [space.householdId],
      );
      expect(changed.rowCount).toBe(1);
      await runWorker(space.householdId);
      expect(inQueue(await stored(space), "Kiosk Zeta")).toEqual(all(review, "Kiosk Zeta"));
    });

  it("BUD-12@PoC FR 17: large proposed transfers do not raise the usual expense", async () => {
    const space = await newSpace();
    const transfers: Op[] = Array.from({ length: 6 }, (_, i) => ({
      day: 5 + i,
      name: `Perekaz ${i}`,
      amount: "-2000,00",
    }));
    // Large against the usual 50,00; not against a usual one the six transfers had raised.
    const purchase: Op = { ...CAFE, amount: "-1000,00" };
    await applied(space, "t.csv", statement([...everyday(30), ...transfers, purchase]));
    const rows = await stored(space);
    const other = randomUUID();
    for (const { name } of transfers) await received(space, rows.get(name)!.id, other, 1);
    await runWorker(space.householdId);
    expect(inQueue(await stored(space), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
  });

  it("BUD-12@PoC FR 17: one proposed transfer leaves out its own side only of the usual expense", async () => {
    const space = await newSpace();
    const coffees: Op[] = Array.from({ length: 40 }, (_, i) => ({
      day: 5,
      name: `Kava ${i}`,
      amount: "-2,00",
    }));
    // With 39 × 2,00, 20 × 50,00 and itself the usual one is 17,00: 140,00 is large (85,00 and more). With every
    // 2,00 left out it would be 50,00 and the purchase would leave.
    const purchase: Op = { ...CAFE, amount: "-140,00" };
    await applied(space, "k.csv", statement([...coffees, ...everyday(20), purchase]));
    await received(space, (await stored(space)).get("Kava 0")!.id, randomUUID(), 1);
    await runWorker(space.householdId);
    expect(inQueue(await stored(space), "Kiosk Zeta", "Kava 1")).toEqual(
      all("queued", "Kiosk Zeta", "Kava 1"),
    );
  });

  it("BUD-12@PoC AC17: a side of a stored doubtful pair stays", async () => {
    const space = await newSpace();
    await applied(space, "d.csv", statement([...everyday(20), CAFE]));
    const rows = await stored(space);
    // Other amounts and days: only the stored pair says they may be one operation.
    await db.owner.query(
      `INSERT INTO transactions.doubtful_pairs (household_id, first_id, second_id, reason, import_batch_id)
       VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), 'date', gen_random_uuid())`,
      [space.householdId, rows.get("Kiosk Zeta")!.id, rows.get("Zapas 0")!.id],
    );
    await runWorker(space.householdId);
    expect(inQueue(await stored(space), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
  });
});
