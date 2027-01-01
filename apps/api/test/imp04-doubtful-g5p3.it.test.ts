import { randomBytes, randomUUID } from "node:crypto";
import { Decimal, Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportBatchDirectory,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportCandidates,
  createImportedTransactions,
  createTransactionsErasure,
} from "../src/modules/transactions/index.ts";
import { createDuplicateCheck, fingerprintRows } from "../src/modules/duplicate-matching/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createFxRates } from "../src/modules/fx-rates/index.ts";
import { principalHeader } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { workerQueues } from "../src/wiring.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { testParts, testServer } from "./test-server.ts";

testTelemetryForFile();

/**
 * G5 part 3 (IMP-04@main-flows FR 7, AC12; FIN-03@main-flows FR 5): the doubtful pairs of an import — written by the real
 * apply beside a table's transaction, listed for the batch («Лишилось вирішити»), closed by «Не дубль» and by a merge,
 * gone with a rollback — on a real PostgreSQL through the real API. Synthetic data only; the clock is the test's.
 */
const WEB = "http://localhost:5173";
// IMP-18@main-flows FR 3: the apply compares a transaction's `created_at` (the database clock) with the batch's last action, so the clock is the real one.
let skewMs = 0;
const clock = { now: () => Date.now() + skewMs };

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
  readonly ledgerAccountId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = randomUUID();
  const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
  const posting: PostingAccount = { accountId: eur, kind: "current", status: "active", subaccounts: [sub] };
  accountsOf.set(`${householdId}/${eur}`, posting);
  // The worker as src/wiring.ts wires it reads module accounts' own tables for the transactions hand-off (#1026).
  await seedPostingAccount(db.owner, householdId, posting);
  // The account's journal account exists (as module accounts opens it), so the rows' entries are posted.
  await createLedger(db.databases.for("ledger")).openAccount(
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

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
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
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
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

/** The live (not reversed) journal entries of one transaction. */
async function liveEntries(householdId: string, transactionId: string): Promise<number> {
  const { rows: found } = await db.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ledger.entries e
      WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.source_id = $2
        AND e.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id
                          AND r.reverses_entry_id = e.id)`,
    [householdId, transactionId],
  );
  return found[0]!.n;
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
    now: () => new Date(clock.now()),
  });
  app = buildServerOfTests();
  await app.ready();
});

/** A server of its own has its own counts of the upload limit. */
function buildServerOfTests() {
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  const serverParts = testParts(db, { clock, audit, fxRates: fx });
  return testServer(db, {
    importSessions: serverParts.importSessions({
      files,
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      apply: { transactions: importedTransactions() },
      preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
    }),
    transactions: serverParts.transactions({
      accounts: accounts as AccountDirectory,
      categories: createCategoryDirectory({
        db: db.databases.for("categories"),
        audit,
        newId: randomUUID,
      }),
      flags: { isEnabled: async () => true },
      rates: (requests) => fx.rates(requests),
      duplicates: createDuplicateCheck(),
    }),
    duplicateMatching: serverParts.duplicateMatching(
      {},
      { importCandidates: createImportCandidates(db.databases.for("transactions")) },
      createImportBatchDirectory(db.databases.for("import-sessions")),
    ),
  });
}

afterAll(async () => {
  await app?.close();
  await db?.close();
});

function importedTransactions() {
  return createImportedTransactions(db.databases.for("transactions"), {
    accounts,
    ledger: createLedger(db.databases.for("ledger")),
    audit,
    newId: randomUUID,
    now: clock.now,
    merged: createImportCategoryCarry(db.databases.for("categorization")),
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
  });
}

async function drain(householdId: string): Promise<void> {
  for (let pass = 0; pass < 10; pass++) {
    const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
    try {
      if ((await worker.tick()) === 0) return;
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
}

/** A transaction written by the apply of a table's rows: a fingerprint and no statement behind it. */
async function tableRow(space: Space, amount: string, date: string, fingerprint: string): Promise<string> {
  const fileId = randomUUID();
  await importedTransactions().write(
    space.householdId,
    {
      batchId: randomUUID(),
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [space.eur],
      fileIds: [fileId],
    },
    async (context) => {
      await context.create([
        {
          fileId,
          row: 1,
          accountId: space.eur,
          amount: Money.of(amount, "EUR"),
          date,
          description: "SYNTH TABLE ROW",
          counterparty: null,
          balanceAfter: null,
          sheetFingerprint: fingerprint,
        },
      ]);
      return { imported: 1 };
    },
  );
  await drain(space.householdId);
  const { rows: found } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2`,
    [space.householdId, fileId],
  );
  return found[0]!.id;
}

interface Proposal {
  first: { transactionId: string };
  second: { transactionId: string };
  reason?: string;
  amountDifference?: { amount: string; currency: string };
}
const proposals = async (space: Space, batchId?: string) => {
  const res = await call(space, "GET", `/v1/duplicate-proposals${batchId ? `?batchId=${batchId}` : ""}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { items: Proposal[]; count: number };
};
const sidesOf = (p: Proposal) => [p.first.transactionId, p.second.transactionId].sort();
const storedPairs = async (space: Space) =>
  Number(
    (
      await db.owner.query<{ n: string }>(
        `SELECT count(*) AS n FROM transactions.doubtful_pairs WHERE household_id = $1`,
        [space.householdId],
      )
    ).rows[0]!.n,
  );
/** The bank's row of an apply: the imported, shown row with this amount. */
const bankRow = async (space: Space, amount: string, notId?: string) =>
  (await rows(space.householdId)).find(
    (r) => r.source === "imported" && r.bank_description !== null && r.amount === amount && r.id !== notId,
  )!;

describe("IMP-04@main-flows AC12: doubtful pairs written by the apply", () => {
  it("IMP-04@main-flows AC12: a table's −9,99 EUR and the bank's −10,99 EUR of the same day — two transactions, the pair «Сума ±1,00 €» waits in the batch's «Лишилось вирішити»", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 2, merge: 0 });

    const bank = await bankRow(space, "-10.99");
    expect(bank).toMatchObject({ hidden: false, merged_into: null });
    expect(await rows(space.householdId).then((r) => r.find((x) => x.id === table))).toMatchObject({
      hidden: false,
      merged_into: null,
    });
    const listed = await proposals(space, batch.batchId);
    expect(listed.count).toBe(1);
    expect(sidesOf(listed.items[0]!)).toEqual([bank.id, table].sort());
    expect(listed.items[0]).toMatchObject({ reason: "amount" });
    expect(new Decimal(listed.items[0]!.amountDifference!.amount).abs().toFixed(2)).toBe("1.00");
    expect(listed.items[0]!.amountDifference!.currency).toBe("EUR");
    // The same list without the batch has it too; the books count both rows.
    expect((await proposals(space)).count).toBe(1);
  });

  it("IMP-04@main-flows FR 7: the same amount 5 days from a table's transaction is doubtful by «date»; 2 days apart it merges and nothing is stored", async () => {
    const space = await newSpace();
    const far = await tableRow(space, "-25.00", "2026-04-01", "table:online-2026-04-a");
    const near = await tableRow(space, "-30.00", "2026-04-20", "table:online-2026-04-b");
    const batch = await parsedBatch(space, "kviten.csv", statement("06.04.2026", "-25.00", "SHOP ONLINE"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const listed = await proposals(space, batch.batchId);
    expect(listed.items.map((i) => i.reason)).toEqual(["date"]);
    expect(sidesOf(listed.items[0]!)).toContain(far);

    const second = await parsedBatch(space, "traven.csv", statement("22.04.2026", "-30.00", "SHOP TWO"));
    expect((await apply(space, second.batchId)).json().result.counts).toMatchObject({ merge: 1 });
    expect((await proposals(space, second.batchId)).count).toBe(0);
    expect((await rows(space.householdId)).find((r) => r.id === near)).toMatchObject({ hidden: true });
    expect(await storedPairs(space)).toBe(1);
  });

  it("FIN-03@main-flows FR 5: the counter «Лишилось вирішити» is scoped by `?batchId=` — one batch's pair is not the other's", async () => {
    const space = await newSpace();
    await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    await tableRow(space, "-50.00", "2026-04-12", "table:gym-2026-04");
    const one = await parsedBatch(space, "a.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    const two = await parsedBatch(space, "b.csv", statement("12.04.2026", "-52.00", "GYM"));
    expect((await apply(space, one.batchId)).statusCode).toBe(200);
    expect((await apply(space, two.batchId)).statusCode).toBe(200);
    expect((await proposals(space, one.batchId)).count).toBe(1);
    expect((await proposals(space, two.batchId)).count).toBe(1);
    expect((await proposals(space)).count).toBe(2);
    expect(await storedPairs(space)).toBe(2);
  });

  it("FIN-03@main-flows FR 5: a batch of another space or an unknown one is «not found» (404), a scoped member too; the other space's pairs are not listed", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    await tableRow(theirs, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(theirs, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(theirs, batch.batchId)).statusCode).toBe(200);
    expect((await call(mine, "GET", `/v1/duplicate-proposals?batchId=${batch.batchId}`)).statusCode).toBe(
      404,
    );
    expect((await call(mine, "GET", `/v1/duplicate-proposals?batchId=${randomUUID()}`)).statusCode).toBe(404);
    expect((await proposals(mine)).count).toBe(0);
    expect(
      (
        await call(theirs, "GET", `/v1/duplicate-proposals?batchId=${batch.batchId}`, undefined, {
          role: "editor",
          scoped: true,
        })
      ).statusCode,
    ).toBe(404);
    expect((await proposals(theirs, batch.batchId)).count).toBe(1);
  });

  it("IMP-04@main-flows AC12: «Обидві» — «Не дубль» on a pair with two amounts closes it in the batch and in the whole list; asked again it changes nothing", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const bank = await bankRow(space, "-10.99", table);
    for (const attempt of [1, 2]) {
      const closed = await call(space, "POST", `/v1/transactions/${table}/not-duplicate`, {
        counterpartId: bank.id,
      });
      expect(closed.statusCode, `attempt ${attempt}: ${closed.body}`).toBe(200);
    }
    expect((await proposals(space, batch.batchId)).count).toBe(0);
    expect((await proposals(space)).count).toBe(0);
    // Both stay shown: «Обидві» hides nothing.
    const all = await rows(space.householdId);
    expect(all.filter((r) => r.id === table || r.id === bank.id).map((r) => r.hidden)).toEqual([
      false,
      false,
    ]);
  });

  it("IMP-04@main-flows FR 7: «Не дубль» still refuses two transactions of different amounts when no import stored the pair", async () => {
    const space = await newSpace();
    const a = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const b = await tableRow(space, "-10.99", "2026-04-05", "table:spotify-2026-05");
    const res = await call(space, "POST", `/v1/transactions/${a}/not-duplicate`, { counterpartId: b });
    expect(res.statusCode).toBe(400);
  });

  it("IMP-04@main-flows FR 7: «Одну» — the merge of a pair of one amount closes the pair: one side is hidden, the list is empty", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-25.00", "2026-04-01", "table:online-2026-04-a");
    const batch = await parsedBatch(space, "kviten.csv", statement("06.04.2026", "-25.00", "SHOP ONLINE"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const bank = await bankRow(space, "-25", table);
    const merged = await call(space, "POST", `/v1/transactions/${bank.id}/merge`, { duplicateId: table });
    expect(merged.statusCode, `${table} ${bank.id} ${merged.body}`).toBe(200);
    expect((await proposals(space, batch.batchId)).count).toBe(0);
    expect((await rows(space.householdId)).find((r) => r.id === table)).toMatchObject({
      hidden: true,
      merged_into: bank.id,
    });
  });

  it("IMP-04@main-flows FR 7 (#1706): «Одну» — the merge of a stored pair with two amounts works: the one acted on stays, the other is hidden, the pair leaves the list; a pair no import stored is still refused", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const bank = await bankRow(space, "-10.99", table);
    expect((await proposals(space, batch.batchId)).count).toBe(1);
    const merged = await call(space, "POST", `/v1/transactions/${bank.id}/merge`, { duplicateId: table });
    expect(merged.statusCode, merged.body).toBe(200);
    const after = await rows(space.householdId);
    expect(after.find((r) => r.id === table)).toMatchObject({ hidden: true, merged_into: bank.id });
    expect(after.find((r) => r.id === bank.id)).toMatchObject({ hidden: false, merged_into: null });
    expect(await liveEntries(space.householdId, table)).toBe(0);
    expect((await proposals(space, batch.batchId)).count).toBe(0);
    expect((await proposals(space)).count).toBe(0);
    // A pair of two amounts no import stored stays refused by the merge's own rule.
    const a = await tableRow(space, "-1.00", "2026-05-05", "table:a-2026-05");
    const b = await tableRow(space, "-2.00", "2026-05-05", "table:b-2026-05");
    const refused = await call(space, "POST", `/v1/transactions/${a}/merge`, { duplicateId: b });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().errors ?? refused.body).toBeDefined();
    expect((await rows(space.householdId)).find((r) => r.id === b)).toMatchObject({ hidden: false });
  });

  it("IMP-04@main-flows FR 7 (#1706, security): «Одну» of a stored doubtful pair whose sides are now in two currencies (another subaccount) is refused — only the amount may differ", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-usd-2026-04");
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const bank = await bankRow(space, "-10.99", table);
    expect(await storedPairs(space)).toBe(1);
    // Later the account gets a second currency (a USD subaccount), as a multi-currency card does.
    const usd = { subaccountId: randomUUID(), currency: "USD", ledgerAccountId: randomUUID() };
    const posting = accountsOf.get(`${space.householdId}/${space.eur}`)!;
    accountsOf.set(`${space.householdId}/${space.eur}`, {
      ...posting,
      subaccounts: [...posting.subaccounts, usd],
    });
    await db.owner.query(
      `INSERT INTO accounts.subaccounts (household_id, id, account_id, currency, position, ledger_account_id, balance_date)
       VALUES ($1, $2, $3, 'USD', 1, $4, '2026-01-01')`,
      [space.householdId, usd.subaccountId, space.eur, usd.ledgerAccountId],
    );
    await createLedger(db.databases.for("ledger")).openAccount(
      space.householdId,
      { module: "accounts", id: usd.subaccountId },
      { type: "asset", currency: "USD", id: usd.ledgerAccountId },
    );
    // The person moves the table's row to the USD subaccount; the stored pair stays.
    const moved = await app.inject({
      method: "PATCH",
      url: `/v1/transactions/${table}`,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
        "content-type": "application/json",
      },
      payload: JSON.stringify({ amount: { amount: "-9.99", currency: "USD" } }),
    });
    expect(moved.statusCode, moved.body).toBe(200);
    await drain(space.householdId);
    expect(await storedPairs(space)).toBe(1);
    const merged = await call(space, "POST", `/v1/transactions/${bank.id}/merge`, { duplicateId: table });
    expect(merged.statusCode, merged.body).toBe(400);
    expect((await rows(space.householdId)).find((r) => r.id === table)).toMatchObject({
      hidden: false,
      merged_into: null,
    });
  });

  it("IMP-04@main-flows AC12, IMP-16@main-flows FR 3: rolling the batch back takes its doubtful pairs out of the list; the table's transaction stays shown", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    expect((await proposals(space, batch.batchId)).count).toBe(1);
    const back = await call(space, "POST", `/v1/import/batches/${batch.batchId}/rollback`, {});
    expect(back.statusCode, back.body).toBe(200);
    expect((await proposals(space, batch.batchId)).count).toBe(0);
    expect((await proposals(space)).count).toBe(0);
    expect((await rows(space.householdId)).find((r) => r.id === table)).toMatchObject({ hidden: false });
  });

  it("IMP-04@main-flows AC12: two applies of one batch at once store the pair once and the bank's row counts once in the ledger", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const ledger = createLedger(db.databases.for("ledger"));
    const balance = async () =>
      new Decimal(
        (await ledger.balanceAt(space.householdId, space.ledgerAccountId, "2026-12-31")).toDecimalString(),
      );
    const before = await balance();
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    const both = await Promise.all([apply(space, batch.batchId), apply(space, batch.batchId)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 200]);
    expect(await storedPairs(space)).toBe(1);
    expect((await proposals(space, batch.batchId)).count).toBe(1);
    const bank = await bankRow(space, "-10.99", table);
    expect(await liveEntries(space.householdId, bank.id)).toBe(1);
    // The ledger balance, not a row sum: it moved once by the statement (its −10,99 row and the +10,00 row of the helper) — twice would be −1,98.
    expect((await balance()).minus(before).toFixed(2)).toBe("-0.99");
  });
});

/** A statement of several rows (the figures agree: opening 1 000,00 EUR, the closing balance as the rows say). */
function rowsFile(lines: readonly { date: string; amount: string; description: string }[]): Buffer {
  const closing = lines.reduce((sum, l) => sum.plus(l.amount), new Decimal("1000.00"));
  return text([
    "Вхідний залишок:;1000.00 EUR",
    "Дата;Сума;Опис",
    ...lines.map((l) => `${l.date};${l.amount};${l.description}`),
    `Кінцевий залишок:;${closing.toFixed(2)} EUR`,
  ]);
}

describe("G5 part 3 the criteria that hold on the code of parts 1–2", () => {
  it("IMP-04@main-flows AC3: two equal rows «Кава −3,20 EUR» of one day — a warning «повтор у файлі» (2) in the review that is no error and does not block «Застосувати»; two transactions result", async () => {
    const space = await newSpace();
    const row = { date: "04.05.2026", amount: "-3.20", description: "Кава" };
    const batch = await parsedBatch(
      space,
      "kava.csv",
      rowsFile([row, row, { date: "20.05.2026", amount: "-1.00", description: "Інше" }]),
    );
    const fileId = batch.fileIds[0]!;
    const review = await call(space, "GET", `/v1/import/batches/${batch.batchId}/files/${fileId}/review`);
    expect(review.statusCode, review.body).toBe(200);
    expect(review.json().counts.states.error).toBe(0);
    const preview = await call(
      space,
      "GET",
      `/v1/import/batches/${batch.batchId}/files/${fileId}/duplicates`,
    );
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().items).toMatchObject([{ kind: "repeat", occurrence: 2, transactionIds: [] }]);

    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 2, repeat: 1 });
    const made = (await rows(space.householdId)).filter((r) => r.amount === "-3.2");
    expect(made).toHaveLength(2);
    expect(made.every((r) => !r.hidden)).toBe(true);
  });

  it("IMP-18@main-flows AC1: a table row merged on apply with the bank's row is «без змін» when the same table is imported again — found by the fingerprint, which the bank's row carries; nothing is created", async () => {
    const space = await newSpace();
    const sheet = {
      accountId: space.eur,
      date: "2026-04-03",
      amount: Money.of("-65.00", "EUR"),
      description: "Кава",
      category: "Їжа",
    };
    const print = fingerprintRows([sheet])[0]!;
    const table = await tableRow(space, "-65.00", "2026-04-03", print);
    const batch = await parsedBatch(
      space,
      "kava.csv",
      rowsFile([{ date: "05.04.2026", amount: "-65.00", description: "AROMA KAVA" }]),
    );
    expect((await apply(space, batch.batchId)).json().result.counts).toMatchObject({ merge: 1 });
    const bank = await bankRow(space, "-65", table);
    const all = await rows(space.householdId);
    // Both twins: the table's side is hidden under the bank's, which carries the fingerprint.
    expect(all.find((r) => r.id === table)).toMatchObject({ hidden: true, merged_into: bank.id });
    const count = all.length;

    const again = await call(space, "POST", "/v1/import/sheet-comparison", {
      accountId: space.eur,
      rows: [
        {
          row: 1,
          date: sheet.date,
          amount: { amount: "-65.00", currency: "EUR" },
          description: "Кава",
          category: "Їжа",
        },
      ],
    });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().rows).toEqual([
      { row: 1, fingerprint: expect.any(String), kind: "unchanged", of: bank.id },
    ]);
    expect(again.json().counts).toMatchObject({ unchanged: 1, new: 0, changed: 0 });
    expect((await rows(space.householdId)).length).toBe(count);
  });
});

/** PR #1704 security review: the properties of the new table and the batch counter, each with the guard it kills. */
describe("PR #1704 security: doubtful_pairs isolation, policy, money and the batch's 404", () => {
  it("IMP-04@main-flows AC12: the stored amount difference is exactly the second's amount minus the first's (sign kept, numeric column, no float)", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const res = await call(space, "GET", `/v1/duplicate-proposals?batchId=${batch.batchId}`);
    const item = (
      res.json() as {
        items: {
          first: { transactionId: string; amount: { amount: string } };
          second: { transactionId: string; amount: { amount: string } };
          amountDifference: { amount: string; currency: string };
        }[];
      }
    ).items[0]!;
    expect([item.first.transactionId, item.second.transactionId]).toContain(table);
    const expected = new Decimal(item.second.amount.amount).minus(item.first.amount.amount);
    expect(new Decimal(item.amountDifference.amount).equals(expected)).toBe(true);
    expect(item.amountDifference.currency).toBe("EUR");
    const { rows: type } = await db.owner.query<{ t: string }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS t FROM pg_attribute a
        WHERE a.attrelid = 'transactions.doubtful_pairs'::regclass AND a.attname = 'amount_difference'`,
    );
    expect(type[0]!.t).toBe("numeric(38,18)");
  });

  it("FIN-03@main-flows FR 5: the list of pairs carries the counterparty and the description of both sides, so a pair is told apart by name", async () => {
    const space = await newSpace();
    const table = await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const bank = await bankRow(space, "-10.99");
    const listed = (await call(space, "GET", `/v1/duplicate-proposals?batchId=${batch.batchId}`)).json() as {
      items: {
        first: { transactionId: string; counterparty: string | null; description: string | null };
        second: { transactionId: string; counterparty: string | null; description: string | null };
      }[];
    };
    expect(listed.items).toHaveLength(1);
    const sides = [listed.items[0]!.first, listed.items[0]!.second];
    const tableSide = sides.find((x) => x.transactionId === table)!;
    const bankSide = sides.find((x) => x.transactionId === bank.id)!;
    expect(tableSide).toMatchObject({ counterparty: null, description: "SYNTH TABLE ROW" });
    expect(`${bankSide.counterparty ?? ""} ${bankSide.description ?? ""}`).toContain("SPOTIFY");
  });

  it("ARC-03 FR 2: doubtful_pairs has row security enabled and forced with the one household policy (USING and WITH CHECK on household_id)", async () => {
    const { rows: found } = await db.owner.query<{
      rls: boolean;
      forced: boolean;
      name: string;
      cmd: string;
      permissive: boolean;
      using: string;
      check: string;
    }>(
      `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced, p.polname AS name, p.polcmd::text AS cmd,
              p.polpermissive AS permissive, pg_get_expr(p.polqual, p.polrelid) AS using,
              pg_get_expr(p.polwithcheck, p.polrelid) AS check
         FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
        WHERE c.oid = 'transactions.doubtful_pairs'::regclass`,
    );
    expect(found).toHaveLength(1);
    const p = found[0]!;
    expect(p).toMatchObject({
      rls: true,
      forced: true,
      name: "household_isolation",
      cmd: "*",
      permissive: true,
    });
    for (const expr of [p.using, p.check])
      expect(expr).toMatch(/household_id = \(\s*SELECT platform_context\.current_household\(\)/);
  });

  it("ARC-03 FR 2: the module role in one space reads no doubtful pair of another and cannot write one under the other's household_id", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    await tableRow(theirs, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(theirs, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(theirs, batch.batchId)).statusCode).toBe(200);
    expect(await storedPairs(theirs)).toBe(1);
    const tx = db.databases.for("transactions");
    const seen = await tx.inHousehold(mine.householdId, async (q) => {
      const { rows: r } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM doubtful_pairs`);
      return r[0]!.n;
    });
    expect(seen).toBe(0);
    const { rows: pair } = await db.owner.query<{ first_id: string; second_id: string }>(
      `SELECT first_id, second_id FROM transactions.doubtful_pairs WHERE household_id = $1`,
      [theirs.householdId],
    );
    const write = tx.inHousehold(mine.householdId, (q) =>
      q.query(
        `INSERT INTO doubtful_pairs (household_id, first_id, second_id, reason, import_batch_id)
         VALUES ($1, $2, $3, 'date', $4)`,
        [theirs.householdId, pair[0]!.first_id, pair[0]!.second_id, randomUUID()],
      ),
    );
    await expect(write).rejects.toMatchObject({ code: "42501" });
    const touched = await tx.inHousehold(
      mine.householdId,
      async (q) =>
        (await q.query(`DELETE FROM doubtful_pairs WHERE household_id = $1`, [theirs.householdId])).rowCount,
    );
    expect(touched).toBe(0);
    expect(await storedPairs(theirs)).toBe(1);
  });

  it("FIN-03@main-flows FR 5: another space's batch and an unknown batch give the same 404 body; a scoped member gets 404 without a batch too", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    await tableRow(theirs, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const batch = await parsedBatch(theirs, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    expect((await apply(theirs, batch.batchId)).statusCode).toBe(200);
    const other = await call(mine, "GET", `/v1/duplicate-proposals?batchId=${batch.batchId}`);
    const unknown = await call(mine, "GET", `/v1/duplicate-proposals?batchId=${randomUUID()}`);
    expect([other.statusCode, unknown.statusCode]).toEqual([404, 404]);
    const strip = (b: string) => {
      const j = JSON.parse(b) as Record<string, unknown>;
      delete j.instance;
      delete j.traceId;
      delete j.requestId;
      delete j.supportId;
      return j;
    };
    expect(strip(other.body)).toEqual(strip(unknown.body));
    const scoped = await call(theirs, "GET", "/v1/duplicate-proposals", undefined, {
      role: "editor",
      scoped: true,
    });
    expect(scoped.statusCode).toBe(404);
    expect(leakText(scoped.body)).not.toContain(batch.batchId);
  });
});

describe("PR #1704 security: erasure of doubtful_pairs", () => {
  it("NFR-12@poc FR 3: the space's erasure of transactions leaves no doubtful pair of it and no pair of another space is touched", async () => {
    const gone = await newSpace();
    const kept = await newSpace();
    for (const space of [gone, kept]) {
      await tableRow(space, "-9.99", "2026-04-05", "table:spotify-2026-04");
      const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
      expect((await apply(space, batch.batchId)).statusCode).toBe(200);
      expect(await storedPairs(space)).toBe(1);
    }
    await createTransactionsErasure(db.databases.for("transactions")).eraseHousehold(gone.householdId);
    expect(await storedPairs(gone)).toBe(0);
    expect(await storedPairs(kept)).toBe(1);
  });
});

describe("PR #1704 security: the write of a doubtful pair stores only a pair of the space and of the account, once", () => {
  it("IMP-04@main-flows AC12: links repeated, of another space or unknown store one pair only, and the write does not fail", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const table = await tableRow(mine, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const foreign = await tableRow(theirs, "-9.99", "2026-04-05", "table:spotify-2026-04");
    const fileId = randomUUID();
    await importedTransactions().write(
      mine.householdId,
      {
        batchId: randomUUID(),
        attemptId: randomUUID(),
        actorId: mine.accountId,
        accountIds: [mine.eur],
        fileIds: [fileId],
      },
      async (context) => {
        await context.create([
          {
            fileId,
            row: 1,
            accountId: mine.eur,
            amount: Money.of("-10.99", "EUR"),
            date: "2026-04-05",
            description: "SYNTH BANK ROW",
            counterparty: null,
            balanceAfter: null,
            doubtful: [
              { with: table, reason: "amount" },
              { with: table, reason: "date" },
              { with: foreign, reason: "amount" },
              { with: randomUUID(), reason: "amount" },
            ],
          },
        ]);
        return { imported: 1 };
      },
    );
    expect(await storedPairs(mine)).toBe(1);
    expect(await storedPairs(theirs)).toBe(0);
    const { rows: stored } = await db.owner.query<{ reason: string; d: string }>(
      `SELECT reason, amount_difference::text AS d FROM transactions.doubtful_pairs WHERE household_id = $1`,
      [mine.householdId],
    );
    expect(stored[0]!.reason).toBe("amount");
    expect(new Decimal(stored[0]!.d).abs().toFixed(2)).toBe("1.00");
  });
});

const money = (amount: string) => ({ amount, currency: "EUR" });
const manual = async (space: Space, amount: string, date: string, counterparty: string) => {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId: space.eur,
    amount: money(amount),
    date,
    counterparty,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
};
const batchState = async (space: Space, batchId: string) =>
  (await call(space, "GET", `/v1/import/batches/${batchId}`)).json().state as string;

/** A table of the user's own: a category column makes its rows «таблиця» rows. */
const tableFile = (
  lines: readonly { date: string; amount: string; description: string; category: string }[],
) =>
  text([
    "Дата;Сума;Опис;Категорія",
    ...lines.map((l) => `${l.date};${l.amount};${l.description};${l.category}`),
  ]);

describe("IMP-18@main-flows FR 3: the apply checks again against what appeared after the parse", () => {
  it("IMP-18@main-flows AC3: a table row «Таксі» −146,00 and a manual «Таксі» −146,00 of the same day added before «Застосувати» — one merged transaction, no second «Таксі»", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(
      space,
      "taxi.csv",
      tableFile([{ date: "02.11.2025", amount: "-146.00", description: "Таксі", category: "Транспорт" }]),
    );
    const typed = await manual(space, "-146.00", "2025-11-02", "Таксі");
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ merge: 1 });
    const shown = (await rows(space.householdId)).filter((r) => !r.hidden && r.amount === "-146");
    expect(shown).toHaveLength(1);
    const twin = (await rows(space.householdId)).filter((r) => r.hidden && r.merged_into !== null);
    expect(twin).toHaveLength(1);
    expect([shown[0]!.id, twin[0]!.id]).toContain(typed);
    expect((await proposals(space, batch.batchId)).count).toBe(0);
  });

  it("IMP-18@main-flows FR 3: a doubtful pair with a transaction recorded after the parse goes back to «Перевірка» — nothing is written; asked again after it, the apply stores the pair", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    const typed = await manual(space, "-9.99", "2026-04-05", "Spotify");
    const before = (await rows(space.householdId)).length;

    const first = await apply(space, batch.batchId);
    expect(first.statusCode, first.body).toBe(409);
    expect(first.json().errors).toEqual([
      { in: "path", path: expect.stringMatching(/^files\[[^\]]+\]\.rows\[\d+\]$/), issue: "new-pair" },
    ]);
    expect((await rows(space.householdId)).length).toBe(before);
    expect(await batchState(space, batch.batchId)).not.toBe("applied");

    const again = await apply(space, batch.batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().result.counts).toMatchObject({ import: 2 });
    const listed = await proposals(space, batch.batchId);
    expect(listed.count).toBe(1);
    expect(JSON.stringify(listed.items)).toContain(typed);
  });

  it("IMP-18@main-flows FR 3: a doubtful pair with a transaction that was there before the parse is not «new» — one apply stores it", async () => {
    const space = await newSpace();
    const typed = await manual(space, "-9.99", "2026-04-05", "Spotify");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const listed = await proposals(space, batch.batchId);
    expect(listed.count).toBe(1);
    expect(JSON.stringify(listed.items)).toContain(typed);
  });
});

describe("IMP-18@main-flows FR 3 (#1873): «seen» is told by one clock, and by the space", () => {
  it("IMP-18@main-flows FR 3: a transaction of another space recorded after the parse is no new pair — the apply goes through and names nothing", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
    await manual(other, "-9.99", "2026-04-05", "Spotify");
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 2 });
    expect((await proposals(space, batch.batchId)).count).toBe(0);
  });

  it("IMP-18@main-flows FR 3: a transaction recorded before the parse is not «new» even when the application clock runs an hour behind the database clock", async () => {
    skewMs = -3_600_000;
    try {
      const space = await newSpace();
      await manual(space, "-9.99", "2026-04-05", "Spotify");
      await new Promise((resolve) => setTimeout(resolve, 20));
      const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
      const res = await apply(space, batch.batchId);
      expect(res.statusCode, res.body).toBe(200);
      expect((await proposals(space, batch.batchId)).count).toBe(1);
    } finally {
      skewMs = 0;
    }
  });

  it("IMP-18@main-flows FR 3: a transaction recorded after the parse is «new» even when the application clock runs an hour ahead of the database clock", async () => {
    skewMs = 3_600_000;
    try {
      const space = await newSpace();
      const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SPOTIFY"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      await manual(space, "-9.99", "2026-04-05", "Spotify");
      const res = await apply(space, batch.batchId);
      expect(res.statusCode, res.body).toBe(409);
    } finally {
      skewMs = 0;
    }
  });
});

describe("IMP-04@main-flows AC2: a manual change survives a new statement", () => {
  it("IMP-04@main-flows AC2: a merged transaction whose date the person set to 1 лист. stays on it when a statement with the same bank row is imported again — its row is a duplicate and only the new row is created", async () => {
    const space = await newSpace();
    const sheet = {
      accountId: space.eur,
      date: "2025-11-02",
      amount: Money.of("-65.00", "EUR"),
      description: "Сільпо",
      category: "Їжа",
    };
    const table = await tableRow(space, "-65.00", "2025-11-02", fingerprintRows([sheet])[0]!);
    const first = await parsedBatch(
      space,
      "silpo.csv",
      rowsFile([{ date: "03.11.2025", amount: "-65.00", description: "SILPO KYIV" }]),
    );
    expect((await apply(space, first.batchId)).json().result.counts).toMatchObject({ merge: 1 });
    const merged = (await rows(space.householdId)).find((r) => !r.hidden && r.bank_description !== null)!;
    expect(merged.id).not.toBe(table);

    const edit = await call(space, "PATCH", `/v1/transactions/${merged.id}`, { date: "2025-11-01" });
    expect(edit.statusCode, edit.body).toBe(200);
    const count = (await rows(space.householdId)).length;

    const second = await parsedBatch(
      space,
      "silpo-2.csv",
      rowsFile([
        { date: "03.11.2025", amount: "-65.00", description: "SILPO KYIV" },
        { date: "20.11.2025", amount: "-5.00", description: "OTHER" },
      ]),
    );
    const res = await apply(space, second.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ duplicate: 1, import: 1 });
    const all = await rows(space.householdId);
    expect(all.length).toBe(count + 1);
    expect(all.find((r) => r.id === merged.id)).toMatchObject({ occurred_on: "2025-11-01" });
  });
});

describe("FIN-03@main-flows FR 5: each side of a pair says where it came from", () => {
  type Origin = { kind: "manual" } | { kind: "file"; fileName: string; row: number };
  beforeAll(async () => {
    await app.close();
    app = buildServerOfTests();
    await app.ready();
  });
  const origins = async (space: Space) =>
    (await proposals(space)).items.map((p) =>
      [p.first, p.second].map((s) => (s as { origin?: Origin }).origin),
    );

  /** One import of two statement files with the same row; returns the batch and its file ids. */
  async function twoFiles(space: Space, [a, b]: readonly string[] = ["bank-a.csv", "bank-b.csv"]) {
    const batch = await batchWith(space, [
      { name: a!, bytes: statement("05.04.2026", "-85.00", "SYNTH CAFE") },
      { name: b!, bytes: statement("06.04.2026", "-85.00", "SYNTH BAKERY") },
    ]);
    const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: batch.fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
    });
    expect(started.statusCode, started.body).toBe(200);
    await work(space.householdId);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    return batch;
  }
  /** The file names of the pair that holds the −85,00 rows, sorted. */
  const cafe = async (space: Space) =>
    (await origins(space))
      .map((pair) => pair.map((o) => (o?.kind === "file" ? `${o.fileName}:${o.row}` : o?.kind)).sort())
      .filter((pair) => pair.some((o) => o?.startsWith("bank-")));

  it("FIN-03@main-flows FR 5: two files of one import — each side has its file's name and row", async () => {
    const space = await newSpace();
    await twoFiles(space);
    const found = await cafe(space);
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]![0]).toMatch(/^bank-a\.csv:\d+$/);
    expect(found[0]![1]).toMatch(/^bank-b\.csv:\d+$/);
    const listed = await proposals(space);
    expect(listed.items.map((p) => (p as { sameFile?: boolean }).sameFile)).toContain(false);
  });

  it("FIN-03@main-flows FR 5: two files of one name are not one file — sameFile is false", async () => {
    const space = await newSpace();
    await twoFiles(space, ["statement.csv", "statement.csv"]);
    const listed = await proposals(space);
    const named = listed.items.filter((p) =>
      [p.first, p.second].every((s) => {
        const origin = (s as { origin?: Origin }).origin;
        return origin?.kind === "file" && origin.fileName === "statement.csv";
      }),
    );
    expect(named.length).toBeGreaterThan(0);
    expect(named.map((p) => (p as { sameFile?: boolean }).sameFile)).toEqual(named.map(() => false));
  });

  it("FIN-03@main-flows FR 5: one file's operation shown twice, «В обробці» and done — sameFile is true", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(
      space,
      "hold.csv",
      text([
        "Дата;Сума;Опис;Статус",
        "05.04.2026;-45.00;SYNTH HOLD;В обробці",
        "05.04.2026;-45.00;SYNTH HOLD;Виконано",
        "20.04.2026;10.00;Повернення;Виконано",
      ]),
    );
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const listed = await proposals(space);
    expect(listed.items.map((p) => (p as { sameFile?: boolean }).sameFile)).toEqual([true]);
  });

  it("FIN-03@main-flows FR 5: a manual and a file's record — «manual» beside the file; a stored doubtful pair has origins too", async () => {
    const space = await newSpace();
    const manual = await call(space, "POST", "/v1/transactions", {
      accountId: space.eur,
      amount: { amount: "-25.00", currency: "EUR" },
      date: "2026-04-01",
      counterparty: "SYNTH MANUAL",
    });
    expect(manual.statusCode, manual.body).toBe(201);
    const batch = await parsedBatch(space, "kviten.csv", statement("06.04.2026", "-25.00", "SHOP ONLINE"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const listed = await proposals(space, batch.batchId);
    expect(listed.items.map((i) => i.reason)).toEqual(["date"]);
    const sides = [listed.items[0]!.first, listed.items[0]!.second].map(
      (s) => (s as { origin?: Origin }).origin,
    );
    expect(sides).toContainEqual({ kind: "manual" });
    expect(sides).toContainEqual({ kind: "file", fileName: "kviten.csv", row: expect.any(Number) });
    expect(listed.items[0]).not.toHaveProperty("sameFile");
  });

  it("FIN-03@main-flows FR 5: a record whose file is unknown has no origin", async () => {
    const space = await newSpace();
    await tableRow(space, "-9.99", "2026-04-05", "table:synth-2026-04");
    const batch = await parsedBatch(space, "kviten.csv", statement("05.04.2026", "-10.99", "SYNTH MUSIC"));
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const [sides] = await origins(space);
    expect(sides!.filter((o) => o === undefined)).toHaveLength(1);
    expect((await proposals(space)).items[0]).not.toHaveProperty("sameFile");
  });

  it("FIN-03@main-flows FR 5: another space's file gives no name; a file of a deleted batch gives none", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const own = await twoFiles(mine);
    const other = await twoFiles(theirs);
    const directory = createImportBatchDirectory(db.databases.for("import-sessions"));
    expect((await directory.fileNames(mine.householdId, [...own.fileIds, ...other.fileIds])).size).toBe(2);
    expect((await directory.fileNames(mine.householdId, other.fileIds)).size).toBe(0);

    // A record of mine that names their file (no such write exists): the name stays theirs.
    await db.owner.query(
      `UPDATE transactions.transactions SET import_file_id = $3, import_row = import_row + 1000
        WHERE household_id = $1 AND import_file_id = $2`,
      [mine.householdId, own.fileIds[0], other.fileIds[0]],
    );
    const crossed = await cafe(mine);
    expect(crossed.length).toBeGreaterThan(0);
    expect(crossed.flat().join()).not.toContain("bank-a.csv");

    await db.owner.query(`UPDATE import_sessions.batches SET deleting_at = now() WHERE id = $1`, [
      own.batchId,
    ]);
    expect(await cafe(mine)).toEqual([]);
  });

  it("FIN-03@main-flows FR 5 (sec2993): the directory's own query names only the space's files, without the database policy", async () => {
    const mine = await newSpace();
    const theirs = await newSpace();
    const own = await twoFiles(mine);
    const other = await twoFiles(theirs);
    // The owner's connection is not held by row-level security: only the query's own household filter is left.
    const unguarded = {
      inHousehold: (_: string, run: (q: unknown) => unknown) =>
        run({
          query: (sql: string, params: unknown[]) =>
            db.owner.query(
              sql.replace(/\b(FROM|JOIN) (batch_files|batches)\b/g, "$1 import_sessions.$2"),
              params,
            ),
        }),
    } as unknown as Parameters<typeof createImportBatchDirectory>[0];
    const names = await createImportBatchDirectory(unguarded).fileNames(mine.householdId, [
      ...own.fileIds,
      ...other.fileIds,
    ]);
    expect([...names.keys()].sort()).toEqual([...own.fileIds].sort());
  });
});
