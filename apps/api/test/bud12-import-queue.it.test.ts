import { randomBytes, randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createImportCategoryCarry } from "../src/modules/categorization/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { normalizeDescription } from "../src/modules/merchants/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-12@poc AC4, EC1, EC3 on a real PostgreSQL through the real API and the real parse worker: what the apply of a
 * statement puts into «До розбору» — every imported row; the posted row that replaces a pending one is the only one of
 * the two in the queue, and takes the split of the pending one marked «потребує перегляду» when the bank changed the
 * amount. The queue is read as the list reads it (`review = queued`, not hidden). Synthetic data only; the clock is
 * the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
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
  // The account's journal account exists (as module accounts opens it), so the rows' entries are posted.
  await createLedger(db.databases.for("ledger")).openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
  );
  return { accountId, householdId, eur, subaccountId: sub.subaccountId };
}

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown) {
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

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/**
 * A statement whose figures agree: 1 000,00 EUR, the row, then a refund of 10,00 on 20.04 (its day past 12 fixes the
 * order of day and month, so the batch needs no clarification).
 */
function statement(date: string, amount: string, description: string): Buffer {
  const closing = new Decimal("1000.00").plus(amount).plus("10.00");
  return text([
    "Вхідний залишок:;1000.00 EUR",
    "Дата;Сума;Опис",
    `${date};${amount};${description}`,
    "20.04.2026;10.00;Повернення",
    `Кінцевий залишок:;${closing.toFixed(2)} EUR`,
  ]);
}

async function batchWith(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((p) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: text/csv\r\n\r\n`,
        ),
        p.bytes,
        Buffer.from("\r\n"),
      ]),
    ),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileIds: (res.json().files as { id: string }[]).map((f) => f.id) };
}

/** Runs the space's import queue until nothing is due (the parse jobs, then their audit hand-offs). */
async function work(householdId: string): Promise<void> {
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

async function parsedBatch(space: Space, name: string, bytes: Buffer) {
  const batch = await batchWith(space, [{ name, bytes }]);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

const apply = (space: Space, batchId: string) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined);

interface Row {
  id: string;
  amount: string;
  occurred_on: string;
  source: string;
  status: string;
  hidden: boolean;
  merged_into: string | null;
  review: string | null;
  note: string | null;
  version: number;
  bank_description: string | null;
}

async function rows(householdId: string): Promise<Row[]> {
  const { rows: found } = await db.owner.query<Row>(
    `SELECT id, trim_scale(amount)::text AS amount, occurred_on::text AS occurred_on, source, status, hidden,
            merged_into, review, note, version, bank_description
       FROM transactions.transactions WHERE household_id = $1 ORDER BY source, occurred_on, id`,
    [householdId],
  );
  return found;
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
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
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
              merged: createImportCategoryCarry(db.databases.for("categorization")),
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

/** «До розбору» as the list reads it (`review.eq:queued`, not hidden), oldest first; the counter is its length. */
async function queueOf(
  space: Space,
): Promise<{ count: number; items: { id: string; amount: { amount: string } }[] }> {
  const { rows: found } = await db.owner.query<{ id: string; amount: string }>(
    `SELECT id, trim_scale(amount)::text AS amount FROM transactions.transactions
      WHERE household_id = $1 AND review = 'queued' AND NOT hidden ORDER BY occurred_on, id`,
    [space.householdId],
  );
  return { count: found.length, items: found.map((r) => ({ id: r.id, amount: { amount: r.amount } })) };
}

const counter = async (space: Space) => (await queueOf(space)).count;

async function splitOf(householdId: string, id: string) {
  const { rows: found } = await db.owner.query<{
    split_mode: string | null;
    split_needs_review: boolean;
    review: string;
  }>(
    `SELECT split_mode, split_needs_review, review FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
    [householdId, id],
  );
  const { rows: parts } = await db.owner.query<{ category_id: string }>(
    `SELECT category_id FROM transactions.transaction_parts WHERE household_id = $1 AND transaction_id = $2 ORDER BY position`,
    [householdId, id],
  );
  return { ...found[0]!, parts: parts.map((p) => p.category_id) };
}

describe("BUD-12@poc: what the import puts into «До розбору»", () => {
  it("BUD-12@poc AC4: an import of −5,00, −250,00 and −40,00 EUR — all 3 in the queue, oldest first, the counter 3; nothing is asked of the user", async () => {
    const space = await newSpace();
    const bytes = text([
      "Вхідний залишок:;1000.00 EUR",
      "Дата;Сума;Опис",
      "14.04.2026;-5.00;KAVA",
      "15.04.2026;-250.00;MEBLI",
      "16.04.2026;-40.00;SHOP",
      "Кінцевий залишок:;705.00 EUR",
    ]);
    const batch = await parsedBatch(space, "kviten.csv", bytes);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const queue = await queueOf(space);
    expect(queue.count).toBe(3);
    expect(queue.items.map((i) => i.amount.amount)).toEqual(["-5", "-250", "-40"]);
    expect(await counter(space)).toBe(3);
    expect((await rows(space.householdId)).map((r) => r.review)).toEqual(["queued", "queued", "queued"]);
  });

  it("BUD-12@poc FR 14: the merchant is determined at import and stored on the transaction — before any read of the queue; a row with nothing to take it from is stored as none", async () => {
    const space = await newSpace();
    const bytes = text([
      "Вхідний залишок:;1000.00 EUR",
      "Дата;Сума;Опис",
      "14.04.2026;-5.00;POS SILPO 1234",
      "15.04.2026;-250.00;SILPO 0042 KYIV",
      "16.04.2026;-40.00;***",
      "Кінцевий залишок:;705.00 EUR",
    ]);
    const batch = await parsedBatch(space, "merchant.csv", bytes);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const { rows: stored } = await db.owner.query<{
      amount: string;
      merchant_key: string | null;
      merchant_source: string | null;
    }>(
      `SELECT trim_scale(amount)::text AS amount, merchant_key, merchant_source FROM transactions.transactions
        WHERE household_id = $1 ORDER BY occurred_on`,
      [space.householdId],
    );
    expect(stored.map((r) => r.merchant_source)).not.toContain(null);
    expect(stored[0]!.merchant_key).toBe(normalizeDescription("POS SILPO 1234")!.key);
    expect(stored[1]!.merchant_key).toBe(normalizeDescription("SILPO 0042 KYIV")!.key);
    expect(stored[2]).toMatchObject({ merchant_key: null, merchant_source: "none" });
  });

  async function pendingWith(space: Space, amount: string, parts: readonly [string, string][]) {
    const id = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, status, source, import_batch_id, import_file_id, import_row,
                                              bank_description, review, split_mode)
       VALUES ($1, $2, $3, $4, $5, 'EUR', '2026-04-08', 'HOLD SHOP', 'pending', 'imported', $6, $7, 3, 'HOLD SHOP',
               'queued', $8)`,
      [
        space.householdId,
        id,
        space.eur,
        space.subaccountId,
        amount,
        randomUUID(),
        randomUUID(),
        parts.length > 0 ? "categories" : null,
      ],
    );
    for (const [i, [categoryId, part]] of parts.entries())
      await db.owner.query(
        `INSERT INTO transactions.transaction_parts (household_id, transaction_id, position, category_id, amount, currency)
         VALUES ($1, $2, $3, $4, $5, 'EUR')`,
        [space.householdId, id, i, categoryId, part],
      );
    return id;
  }

  it("BUD-12@poc EC1: the bank replaces a pending −30,00 with a posted −30,10 — the queue keeps only the posted one, the pending one is gone without a status", async () => {
    const space = await newSpace();
    const pendingId = await pendingWith(space, "-30.00", []);
    expect(await counter(space)).toBe(1);
    const batch = await parsedBatch(space, "kviten.csv", statement("11.04.2026", "-30.10", "SHOP"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const queue = await queueOf(space);
    const posted = (await rows(space.householdId)).find((r) => r.amount === "-30.1")!;
    expect(queue.items.map((i) => i.id)).toContain(posted.id);
    expect(queue.items.map((i) => i.id)).not.toContain(pendingId);
    expect(queue.count).toBe(2); // the posted row and the statement's refund
    expect(await counter(space)).toBe(2);
    // No status of its own: the pending row is hidden and merged, it is not «confirmed».
    expect((await rows(space.householdId)).find((r) => r.id === pendingId)).toMatchObject({
      hidden: true,
      merged_into: posted.id,
      review: "queued",
    });
  });

  it("BUD-12@poc EC3: a split pending −30,00 posted by the bank as −30,10 — the posted row is in the queue with the split «потребує перегляду»; the same amount keeps the split without the mark", async () => {
    const space = await newSpace();
    const [a, b] = [randomUUID(), randomUUID()];
    await pendingWith(space, "-30.00", [
      [a, "-10.00"],
      [b, "-20.00"],
    ]);
    const batch = await parsedBatch(space, "kviten.csv", statement("11.04.2026", "-30.10", "SHOP"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const posted = (await rows(space.householdId)).find((r) => r.amount === "-30.1")!;
    const t = await splitOf(space.householdId, posted.id);
    expect(t).toMatchObject({
      review: "queued",
      split_mode: "categories",
      split_needs_review: true,
      parts: [a, b],
    });
    // The parts are kept as they were (−10,00 and −20,00 on −30,10), not rescaled; the mark says to look again.
    const { rows: amounts } = await db.owner.query<{ amount: string }>(
      `SELECT trim_scale(amount)::text AS amount FROM transactions.transaction_parts
        WHERE household_id = $1 AND transaction_id = $2 ORDER BY position`,
      [space.householdId, posted.id],
    );
    expect(amounts.map((p) => p.amount)).toEqual(["-10", "-20"]);
    expect((await queueOf(space)).items.map((i) => i.id)).toContain(posted.id);

    const same = await newSpace();
    await pendingWith(same, "-30.00", [[a, "-30.00"]]);
    const batch2 = await parsedBatch(same, "kviten.csv", statement("11.04.2026", "-30.00", "SHOP"));
    expect((await apply(same, batch2.batchId)).statusCode).toBe(200);
    const postedSame = (await rows(same.householdId)).find(
      (r) => r.amount === "-30" && r.status === "posted",
    )!;
    expect(await splitOf(same.householdId, postedSame.id)).toMatchObject({
      split_mode: "categories",
      split_needs_review: false,
      parts: [a],
    });
  });
});

describe("BUD-12@poc EC3 (security review): the split taken over keeps its money exactly, once, and is audited", () => {
  async function pendingSplit(
    space: Space,
    amount: string,
    mode: "categories" | "months",
    needsReview: boolean,
    parts: readonly { categoryId: string; amount: string; month: string | null }[],
  ) {
    const id = randomUUID();
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              description, status, source, import_batch_id, import_file_id, import_row,
                                              bank_description, review, split_mode, split_needs_review)
       VALUES ($1, $2, $3, $4, $5, 'EUR', '2026-04-08', 'HOLD SHOP', 'pending', 'imported', $6, $7, 3, 'HOLD SHOP',
               'queued', $8, $9)`,
      [
        space.householdId,
        id,
        space.eur,
        space.subaccountId,
        amount,
        randomUUID(),
        randomUUID(),
        mode,
        needsReview,
      ],
    );
    for (const [i, p] of parts.entries())
      await db.owner.query(
        `INSERT INTO transactions.transaction_parts (household_id, transaction_id, position, category_id, month, amount,
                                                     currency)
         VALUES ($1, $2, $3, $4, $5, $6, 'EUR')`,
        [space.householdId, id, i, p.categoryId, p.month, p.amount],
      );
    return id;
  }

  const partsOf = async (householdId: string, id: string) =>
    (
      await db.owner.query<{
        household_id: string;
        category_id: string;
        month: string | null;
        amount: string;
        currency: string;
      }>(
        `SELECT household_id, category_id, to_char(month, 'YYYY-MM-DD') AS month, trim_scale(amount)::text AS amount,
                currency
           FROM transactions.transaction_parts WHERE household_id = $1 AND transaction_id = $2 ORDER BY position`,
        [householdId, id],
      )
    ).rows;

  it("BUD-12@poc EC3: the posted row gets the same parts — amounts, currency, months, order, space — and only the live row counts them", async () => {
    const space = await newSpace();
    const a = randomUUID();
    const pendingId = await pendingSplit(space, "-30.00", "months", false, [
      { categoryId: a, amount: "-10.01", month: "2026-04-01" },
      { categoryId: a, amount: "-19.99", month: "2026-05-01" },
    ]);
    const batch = await parsedBatch(space, "kviten.csv", statement("11.04.2026", "-30.10", "SHOP"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const posted = (await rows(space.householdId)).find((r) => r.amount === "-30.1")!;
    expect(await splitOf(space.householdId, posted.id)).toMatchObject({
      split_mode: "months",
      split_needs_review: true,
    });
    const expected = [
      {
        household_id: space.householdId,
        category_id: a,
        month: "2026-04-01",
        amount: "-10.01",
        currency: "EUR",
      },
      {
        household_id: space.householdId,
        category_id: a,
        month: "2026-05-01",
        amount: "-19.99",
        currency: "EUR",
      },
    ];
    expect(await partsOf(space.householdId, posted.id)).toEqual(expected);
    // Not doubled: the pending one is out of every count (hidden, merged), so the parts of live rows sum to −30,00 once.
    expect((await rows(space.householdId)).find((r) => r.id === pendingId)).toMatchObject({
      hidden: true,
      merged_into: posted.id,
    });
    const { rows: live } = await db.owner.query<{ sum: string }>(
      `SELECT trim_scale(sum(p.amount))::text AS sum FROM transactions.transaction_parts p
         JOIN transactions.transactions t ON t.household_id = p.household_id AND t.id = p.transaction_id
        WHERE p.household_id = $1 AND NOT t.hidden AND t.merged_into IS NULL AND p.category_id = $2`,
      [space.householdId, a],
    );
    expect(live[0]!.sum).toBe("-30");
  });

  it("BUD-12@poc EC3: a pending split already «потребує перегляду» keeps the mark when the bank posts the same amount", async () => {
    const space = await newSpace();
    const a = randomUUID();
    await pendingSplit(space, "-30.00", "categories", true, [
      { categoryId: a, amount: "-29.00", month: null },
    ]);
    const batch = await parsedBatch(space, "kviten.csv", statement("11.04.2026", "-30.00", "SHOP"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const posted = (await rows(space.householdId)).find((r) => r.amount === "-30" && r.status === "posted")!;
    expect(await splitOf(space.householdId, posted.id)).toMatchObject({
      split_needs_review: true,
      parts: [a],
    });
  });

  it("BUD-12@poc EC3: the audit entry of the posted row's creation names the split it took over", async () => {
    const space = await newSpace();
    const [a, b] = [randomUUID(), randomUUID()];
    await pendingSplit(space, "-30.00", "categories", false, [
      { categoryId: a, amount: "-10.00", month: null },
      { categoryId: b, amount: "-20.00", month: null },
    ]);
    const batch = await parsedBatch(space, "kviten.csv", statement("11.04.2026", "-30.10", "SHOP"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const posted = (await rows(space.householdId)).find((r) => r.amount === "-30.1")!;
    const { rows: jobs } = await db.owner.query<{
      payload: { audit: { field: string; after: string | null }[] };
    }>(
      `SELECT payload FROM transactions.jobs
        WHERE household_id = $1 AND name = 'transactions.hand-off' AND payload->>'transactionId' = $2
          AND payload->>'action' = 'create'`,
      [space.householdId, posted.id],
    );
    expect(jobs).toHaveLength(1);
    const audit = new Map(jobs[0]!.payload.audit.map((v) => [v.field, v.after]));
    expect(audit.get("split.mode")).toBe("categories");
    expect(audit.get("split.needsReview")).toBe("true");
    expect(audit.get("split.part.1")).toBe(`${a} -10`);
    expect(audit.get("split.part.2")).toBe(`${b} -20`);
  });
});
