import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { PLAN_EXISTING_MAX } from "../src/modules/duplicate-matching/index.ts";
import {
  isolatedStatementParser,
  PARSE_ENGINE_VERSION,
  PARSE_PROFILE_SET_VERSION,
} from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  createTransactionsWorkerQueue,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { deleteTransaction, applyHandOff } from "../src/modules/transactions/application/index.ts";
import { transactionsTx } from "../src/modules/transactions/adapters/index.ts";
import { transactionRows } from "../src/modules/transactions/adapters/queue/hand-off.ts";
import { transactionAudit } from "../src/modules/transactions/adapters/http/services.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * «Застосувати» (IMP-01@poc FR 11; IMP-04@poc FR 3, FR 4, FR 7, AC9, AC10; #637) on a real PostgreSQL through the real
 * API, the real parse worker and module transactions: nothing is written before the apply; the apply writes each row
 * once (batch, file, row) under the import lock of the account — also for two applies of one batch, or two batches of
 * one account, at once; a retry after a crash goes on where it stopped and writes nothing twice; another space and a
 * scoped member are «not found». The accounts module is the test's port (an EUR account). Synthetic data only; the
 * clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
// A synthetic IBAN built so no real-looking literal sits in the source.
const OTHER_IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");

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
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = randomUUID();
  accountsOf.set(`${householdId}/${eur}`, {
    accountId: eur,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return { accountId, householdId, eur };
}

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(scoped ? { role: "editor", scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** 1 000,00 → 1 440,00 EUR, its figures agree: nothing to review with its account. */
const CLEAN = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
  `20.03.2026;-60.00;Переказ на ${OTHER_IBAN}`,
  "Кінцевий залишок:;1440.00 EUR",
]);

/** The client address of the uploads: the per-address upload limit (NFR-14 FR 5) counts a describe apart when it sets one. */
let uploadFrom: string | undefined;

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
    ...(uploadFrom ? { remoteAddress: uploadFrom } : {}),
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

/** A batch of these files parsed for the space's EUR account (or for none). */
async function parsedBatch(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[] = [{ name: "berezen.csv", bytes: CLEAN }],
  withAccount = true,
) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, ...(withAccount ? { accountId: space.eur } : {}) })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

const apply = (space: Space, batchId: string, scoped = false) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined, scoped);

async function imported(householdId: string, accountId?: string) {
  const { rows } = await db.owner.query<{
    amount: string;
    description: string | null;
    bank_description: string | null;
    source: string;
    import_batch_id: string;
    import_file_id: string;
    import_row: number;
    review: string | null;
    status: string;
  }>(
    `SELECT trim_scale(amount)::text AS amount, description, bank_description, source, import_batch_id, import_file_id,
            import_row, review, status
       FROM transactions.transactions WHERE household_id = $1 AND ($2::uuid IS NULL OR account_id = $2)
      ORDER BY import_batch_id, import_file_id, import_row`,
    [householdId, accountId ?? null],
  );
  return rows;
}

const stateOf = async (batchId: string) =>
  (
    await db.owner.query<{ state: string }>(`SELECT state FROM import_sessions.batches WHERE id = $1`, [
      batchId,
    ])
  ).rows[0]!.state;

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

describe("IMP-01@poc FR 11: «Застосувати» writes the batch's rows once", () => {
  it("IMP-01@poc FR 11, AC4: nothing is written before the apply; then each row is one imported transaction in «До розбору» with the bank's text kept apart and masked", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    expect(await stateOf(batch.batchId)).toBe("parsed");
    expect(await imported(space.householdId)).toEqual([]);

    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      batch: { id: batch.batchId, state: "applied" },
      result: { counts: { import: 2, duplicate: 0, "already-imported": 0, excluded: 0, files: 1 } },
      first: true,
    });
    const rows = await imported(space.householdId);
    expect(rows).toEqual([
      expect.objectContaining({
        amount: "500",
        source: "imported",
        import_batch_id: batch.batchId,
        import_file_id: batch.fileIds[0],
        import_row: 3,
        review: "queued",
        status: "posted",
      }),
      expect.objectContaining({
        amount: "-60",
        import_row: 4,
        // IMP-05 business rule: an IBAN in a bank's text keeps only its last 4 characters, in the books too.
        description: "Переказ на …4821",
        bank_description: "Переказ на …4821",
      }),
    ]);
    // ARC-04 FR 2: each transaction's journal event and audit entry go by its hand-off job.
    const { rows: jobs } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM transactions.jobs WHERE household_id = $1 AND name = 'transactions.hand-off'`,
      [space.householdId],
    );
    expect(jobs[0]!.n).toBe(2);
  });

  it("IMP-04@poc AC9, IMP-01@poc AC5: a second apply of an applied batch returns the stored result and writes nothing", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    const first = await apply(space, batch.batchId);
    expect(first.statusCode, first.body).toBe(200);
    const again = await apply(space, batch.batchId);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ first: false, result: first.json().result });
    expect(again.json().appliedAt).toBe(first.json().appliedAt);
    expect(await imported(space.householdId)).toHaveLength(2);
  });

  it("IMP-01@poc AC6 (versions per file only): the details of an applied batch show each file's engine version and bank-profile-set version", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const res = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().batch.state).toBe("applied");
    expect(res.json().files).toHaveLength(1);
    expect(res.json().files[0]).toMatchObject({
      engineVersion: PARSE_ENGINE_VERSION,
      profileSetVersion: PARSE_PROFILE_SET_VERSION,
      recipe: null,
    });
  });

  it("IMP-04@poc AC10: the audit entry of the apply holds the engine's version and the counts of rows", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const { rows } = await db.owner.query<{ changes: { field: string; after: string | null }[] }>(
      `SELECT changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND entity_id = $2`,
      [space.householdId, batch.batchId],
    );
    expect(rows.flatMap((r) => r.changes)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "state", before: "parsed", after: "applied" }),
        expect.objectContaining({ field: "engine", after: PARSE_ENGINE_VERSION }),
        expect.objectContaining({ field: "rows.import", after: "2" }),
        expect.objectContaining({ field: "rows.duplicate", after: "0" }),
      ]),
    );
  });
});

describe("IMP-05@poc FR 6: «знак картки» of a credit card (owner decision 2026-11-20 item 6)", () => {
  /** The space with an EUR credit card as the account its files are parsed for. */
  async function cardSpace(): Promise<Space> {
    const space = await newSpace();
    const card = randomUUID();
    accountsOf.set(`${space.householdId}/${card}`, {
      accountId: card,
      kind: "credit-card",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
    });
    return { ...space, eur: card };
  }

  it("IMP-05@main-flows FR 5, FR 6, IMP-01@poc FR 11: an open «знак картки» does not block the apply — the system's reading (amounts as printed) is written", async () => {
    const space = await cardSpace();
    // Purchases printed positive: the printed chain holds, so it confirms no debt basis.
    const batch = await parsedBatch(space, [
      {
        name: "kartka.csv",
        bytes: text([
          "Вхідний залишок:;100,00",
          "Дата;Сума;Залишок;Опис",
          "15.03.2026;50,00;150,00;Магазин",
          "20.03.2026;20,00;170,00;Кафе",
          "25.03.2026;-30,00;140,00;Погашення",
          "Кінцевий залишок:;140,00",
        ]),
      },
    ]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ amount: string }>(
      `SELECT trim_scale(amount)::text AS amount FROM transactions.transactions
        WHERE household_id = $1 ORDER BY import_row`,
      [space.householdId],
    );
    expect(rows).toEqual([{ amount: "50" }, { amount: "20" }, { amount: "-30" }]);
  });

  it("IMP-05@poc FR 6, IMP-01@poc FR 11: a debt basis the chain confirms is applied — amounts as printed, the balance after each row in the inverted (debt) basis readiness showed", async () => {
    const space = await cardSpace();
    const batch = await parsedBatch(space, [
      {
        name: "kartka.csv",
        bytes: text([
          "Вхідний залишок:;100,00",
          "Дата;Сума;Залишок;Опис",
          "15.03.2026;-50,00;150,00;Магазин",
          "20.03.2026;-20,00;170,00;Кафе",
          "25.03.2026;30,00;140,00;Погашення",
          "Кінцевий залишок:;140,00",
        ]),
      },
    ]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ amount: string; balance_after: string }>(
      `SELECT trim_scale(amount)::text AS amount, trim_scale(balance_after)::text AS balance_after
         FROM transactions.transactions WHERE household_id = $1 ORDER BY import_row`,
      [space.householdId],
    );
    expect(rows).toEqual([
      { amount: "-50", balance_after: "-150" },
      { amount: "-20", balance_after: "-170" },
      { amount: "30", balance_after: "-140" },
    ]);
  });
});

describe("IMP-04@poc FR 9: an imported transaction is hidden, never deleted (review #647 B1)", () => {
  /** The live journal entries of the space from module transactions (not reversed). */
  async function liveEntries(householdId: string): Promise<number> {
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ledger.entries e
        WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.reverses_entry_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id
                            AND r.reverses_entry_id = e.id)`,
      [householdId],
    );
    return rows[0]!.n;
  }

  it("FIN-03@poc AC9, IMP-04@poc FR 9, JRN-06 FR 1: «Видалити» of an imported row hides it — the row and its journal entry stay, and the same statement applied again adds nothing", async () => {
    const space = await newSpace();
    // The account's journal account exists (as module accounts opens it), so the rows' entries are posted.
    const sub = accountsOf.get(`${space.householdId}/${space.eur}`)!.subaccounts[0]!;
    await createLedger(db.databases.for("ledger")).openAccount(
      space.householdId,
      { module: "accounts", id: sub.subaccountId },
      { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
    );
    const batch = await parsedBatch(space);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const before = await liveEntries(space.householdId);
    expect(before).toBe(2);
    const { rows: ids } = await db.owner.query<{ id: string }>(
      `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_row = 3`,
      [space.householdId],
    );
    const ledger = createLedger(db.databases.for("ledger"));
    const deps = {
      accounts,
      ledger,
      audit: transactionAudit(audit),
      newId: randomUUID,
      today: async () => "2026-11-20",
      statesEnabled: async () => true,
      duplicates: null,
    };
    const caller = { householdId: space.householdId, accountId: space.accountId };
    const result = await db.databases
      .for("transactions")
      .inHousehold(space.householdId, (q) =>
        deleteTransaction(deps, transactionsTx(q), caller, ids[0]!.id, Date.parse("2026-10-17T10:00:00Z")),
      );
    expect(result).toMatchObject({ kind: "ok", shown: [] });
    if (result.kind !== "ok" || result.handOff === null) throw new Error("expected a hide hand-off");
    expect(result.handOff.action).toBe("hide");
    await applyHandOff(
      deps,
      transactionRows((work) => db.databases.for("transactions").inHousehold(space.householdId, work)),
      space.householdId,
      result.handOff,
    );
    const { rows } = await db.owner.query<{ hidden: boolean }>(
      `SELECT hidden FROM transactions.transactions WHERE household_id = $1 ORDER BY import_row`,
      [space.householdId],
    );
    expect(rows).toEqual([{ hidden: true }, { hidden: false }]);
    expect(await liveEntries(space.householdId)).toBe(before);
    // «Видалити» again: already hidden — nothing changes.
    const again = await db.databases
      .for("transactions")
      .inHousehold(space.householdId, (q) =>
        deleteTransaction(deps, transactionsTx(q), caller, ids[0]!.id, Date.parse("2026-10-17T10:00:00Z")),
      );
    expect(again).toEqual({ kind: "ok", handOff: null, shown: [], restorableUntil: null });
    // The same statement in a new batch finds the hidden row: nothing new is written.
    const next = await parsedBatch(space);
    const res = await apply(space, next.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 0 });
    expect(await imported(space.householdId)).toHaveLength(2);
    const { rows: after } = await db.owner.query<{ hidden: boolean }>(
      `SELECT hidden FROM transactions.transactions WHERE household_id = $1 ORDER BY import_batch_id = $2, import_row`,
      [space.householdId, batch.batchId],
    );
    expect(after.filter((r) => r.hidden)).toHaveLength(1);
  });
});

describe("IMP-04@poc FR 7: two requests at once, and a retry after a crash", () => {
  it("IMP-04@poc FR 7: two applies of one batch at once write each row once and return one result", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    const [a, b] = await Promise.all([apply(space, batch.batchId), apply(space, batch.batchId)]);
    expect(a.statusCode, a.body).toBe(200);
    expect(b.statusCode, b.body).toBe(200);
    expect([a.json().first, b.json().first].sort()).toEqual([false, true]);
    expect(a.json().result).toEqual(b.json().result);
    expect(await imported(space.householdId)).toHaveLength(2);
    const again = await apply(space, batch.batchId);
    expect(again.json()).toMatchObject({ first: false, result: { counts: { import: 2 } } });
  });

  it("IMP-04@poc FR 4: two batches of one account applied at once — the second plans after the first is written, so its rows are duplicates", async () => {
    const space = await newSpace();
    const one = await parsedBatch(space, [{ name: "berezen.csv", bytes: CLEAN }]);
    // The same rows in another format (TSV): another file by content, the same operations.
    const two = await parsedBatch(space, [
      { name: "berezen.tsv", bytes: Buffer.from(CLEAN.toString("utf8").replaceAll(";", "\t")) },
    ]);
    const [a, b] = await Promise.all([apply(space, one.batchId), apply(space, two.batchId)]);
    expect(a.statusCode, a.body).toBe(200);
    expect(b.statusCode, b.body).toBe(200);
    const counts = [a.json().result.counts, b.json().result.counts];
    expect(counts.map((c) => c.import).sort()).toEqual([0, 2]);
    expect(counts.map((c) => c.duplicate).sort()).toEqual([0, 2]);
    expect(await imported(space.householdId)).toHaveLength(2);
  });

  it("IMP-04@poc FR 4: two copies of one statement in one batch — the second file is planned after the first is written", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [
      { name: "berezen.csv", bytes: CLEAN },
      { name: "berezen.tsv", bytes: Buffer.from(CLEAN.toString("utf8").replaceAll(";", "\t")) },
    ]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 2, duplicate: 2, files: 2 });
    expect(await imported(space.householdId)).toHaveLength(2);
  });

  it("IMP-04@poc FR 7: a crash after the result was stored «in progress», before the write — the next apply writes the rows once and finishes it", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    // Step A committed, then the process ended: the batch «застосовано», its result «in progress», nothing written.
    await db.owner.query(
      `INSERT INTO import_sessions.batch_applications
         (household_id, batch_id, result, applied_by, applied_at, in_progress, from_state)
       VALUES ($1, $2, '{"counts":{}}', $3, now(), true, 'parsed')`,
      [space.householdId, batch.batchId, space.accountId],
    );
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'applied' WHERE id = $1`, [
      batch.batchId,
    ]);
    // The batch is closed to every other step meanwhile.
    expect((await call(space, "POST", `/v1/import/batches/${batch.batchId}/cancel`)).statusCode).toBe(409);

    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ first: true, result: { counts: { import: 2 } } });
    expect(await imported(space.householdId)).toHaveLength(2);
    expect((await apply(space, batch.batchId)).json()).toMatchObject({ first: false });
  });

  it("IMP-04@poc FR 7: a crash after the rows were written, before the result's counts — the next apply writes nothing and stores the counts of the write", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    const first = await apply(space, batch.batchId);
    expect(first.statusCode, first.body).toBe(200);
    // As if step C never ran: the result still «in progress».
    await db.owner.query(
      `UPDATE import_sessions.batch_applications SET in_progress = true, result = '{"counts":{}}' WHERE batch_id = $1`,
      [batch.batchId],
    );
    const retried = await apply(space, batch.batchId);
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json().result).toEqual(first.json().result);
    expect(await imported(space.householdId)).toHaveLength(2);
    // The unique key on the transactions' side refuses a second write of the same row outright.
    const row = (await imported(space.householdId))[0]!;
    await expect(
      db.owner.query(
        `INSERT INTO transactions.transactions
           (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, status, source,
            import_batch_id, import_file_id, import_row)
         VALUES ($1, gen_random_uuid(), $2, $2, -1, 'EUR', '2026-03-01', 'posted', 'imported', $3, $4, $5)`,
        [space.householdId, space.eur, row.import_batch_id, row.import_file_id, row.import_row],
      ),
    ).rejects.toThrow(/transactions_import_row/u);
  });
});

describe("IMP-01@poc FR 11: refusals — nothing written, the batch as it was", () => {
  it("IMP-01@poc AC11: a batch of another space is «not found» and nothing is written in either space", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await parsedBatch(other);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(404);
    expect(leakText(res.body)).not.toContain("500.00");
    expect(await stateOf(batch.batchId)).toBe("parsed");
    expect(await imported(other.householdId)).toEqual([]);
    expect(await imported(space.householdId)).toEqual([]);
  });

  it("IMP-01@poc FR 11: a scoped member (who may not see the account) is refused; nothing is written", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    const res = await apply(space, batch.batchId, true);
    // The role's write is refused before the route (403); a scoped one with it is «not found» (the route's owner check).
    expect([403, 404], res.body).toContain(res.statusCode);
    expect(await stateOf(batch.batchId)).toBe("parsed");
    expect(await imported(space.householdId)).toEqual([]);
  });

  it("IMP-01@poc FR 11: a file without an account is never applied — 409 IMPORT_NOT_READY «confirm-account» (#637 item 1)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, undefined, false);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({
      code: "IMPORT_NOT_READY",
      errors: [{ in: "path", path: "batchId", issue: "confirm-account" }],
    });
    expect(await stateOf(batch.batchId)).toBe("needs-review");
    expect(await imported(space.householdId)).toEqual([]);
  });

  it("IMP-01@poc FR 11: a row with more decimals than the currency has is refused by its number, never rounded; excluded, the rest is applied (#637 item 1)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [
      {
        name: "kviten.csv",
        bytes: text([
          "Вхідний залишок:;1000.00 EUR",
          "Дата;Сума;Опис",
          "15.04.2026;-10.5555;Синтетика",
          "20.04.2026;-3.00;Кава",
          "Кінцевий залишок:;986.4445 EUR",
        ]),
      },
    ]);
    const before = await stateOf(batch.batchId);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json()).toMatchObject({
      code: "IMPORT_ROWS_REFUSED",
      errors: [{ path: `files[${batch.fileIds[0]}].rows[3]`, issue: "too-precise" }],
    });
    expect(await stateOf(batch.batchId)).toBe(before);
    expect(await imported(space.householdId)).toEqual([]);

    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [{ kind: "row", fileId: batch.fileIds[0], row: 3, action: "exclude" }],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const ok = await apply(space, batch.batchId);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().result.counts).toMatchObject({ import: 1, excluded: 1 });
    expect((await imported(space.householdId)).map((r) => r.amount)).toEqual(["-3"]);
  });

  it("IMP-01@poc FR 11: a closed account refuses the apply — the batch goes back to its state, its result removed, nothing written", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    const key = `${space.householdId}/${space.eur}`;
    accountsOf.set(key, { ...accountsOf.get(key)!, status: "closed" });
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().code).toBe("ACCOUNT_CLOSED");
    expect(await stateOf(batch.batchId)).toBe("parsed");
    const { rows } = await db.owner.query(
      `SELECT 1 FROM import_sessions.batch_applications WHERE batch_id = $1`,
      [batch.batchId],
    );
    expect(rows).toEqual([]);
    expect(await imported(space.householdId)).toEqual([]);
  });

  it("IMP-04@poc FR 1: an account with more transactions in the batch's dates than one plan reads — 422 IMPORT_PLAN_TOO_LARGE, nothing written (#637 comment item 8)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, status, source)
       SELECT $1, gen_random_uuid(), $2, $2, -1, 'EUR', DATE '2026-03-15' + (i % 5), 'posted', 'manual'
         FROM generate_series(1, $3::int) AS i`,
      [space.householdId, space.eur, PLAN_EXISTING_MAX + 1],
    );
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe("IMPORT_PLAN_TOO_LARGE");
    expect(await stateOf(batch.batchId)).toBe("parsed");
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM transactions.transactions WHERE household_id = $1 AND source = 'imported'`,
      [space.householdId],
    );
    expect(rows[0]!.n).toBe(0);
  });
});

describe("IMP-04@poc FR 4: a credit card's overlapping statements through the apply (#654, #655: `creditCard` from the account's kind)", () => {
  it("IMP-04@poc FR 4, IMP-05@poc FR 6: a card statement in the debt basis, then an overlapping one with its sign flipped — the shared rows are duplicates, only the new row is written", async () => {
    const space = await newSpace();
    const card = randomUUID();
    accountsOf.set(`${space.householdId}/${card}`, {
      accountId: card,
      kind: "credit-card",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
    });
    const onCard = { ...space, eur: card };
    // The first statement: the chain confirms the debt basis, so its balances are stored negative.
    const first = await parsedBatch(onCard, [
      {
        name: "kartka-1.csv",
        bytes: text([
          "Вхідний залишок:;100,00",
          "Дата;Сума;Залишок;Опис",
          "15.03.2026;-50,00;150,00;Магазин",
          "20.03.2026;-20,00;170,00;Кафе",
          "25.03.2026;30,00;140,00;Погашення",
          "Кінцевий залишок:;140,00",
        ]),
      },
    ]);
    expect((await apply(onCard, first.batchId)).statusCode).toBe(200);
    // The next one overlaps by two rows, purchases printed positive: its sign flipped, balances stored as printed.
    const second = await parsedBatch(onCard, [
      {
        name: "kartka-2.csv",
        bytes: text([
          "Вхідний залишок:;150,00",
          "Дата;Сума;Залишок;Опис",
          "20.03.2026;20,00;170,00;Кафе",
          "25.03.2026;-30,00;140,00;Погашення",
          "28.03.2026;5,00;145,00;Автобус",
          "Кінцевий залишок:;145,00",
        ]),
      },
    ]);
    const decided = await call(onCard, "POST", `/v1/import/batches/${second.batchId}/decisions`, {
      decisions: [{ kind: "group", fileId: second.fileIds[0], group: "review", action: "flip-sign" }],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(onCard, second.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ amount: string; balance_after: string }>(
      `SELECT trim_scale(amount)::text AS amount, trim_scale(balance_after)::text AS balance_after
         FROM transactions.transactions WHERE household_id = $1 ORDER BY occurred_on, import_row`,
      [onCard.householdId],
    );
    expect(rows).toEqual([
      { amount: "-50", balance_after: "-150" },
      { amount: "-20", balance_after: "-170" },
      { amount: "30", balance_after: "-140" },
      { amount: "-5", balance_after: "145" },
    ]);
  });
});

/** IMP-01@poc FR 16 (owner decision 2026-11-29), security review of #801: a bank-failed row through the real apply. */
const WITH_STATUS = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис;Статус",
  "15.03.2026;500.00;Зарплата ТОВ «Вигадка»;Виконано",
  "18.03.2026;-25.00;Кава синтетична;Невдала",
  "18.03.2026;-25.00;Кава синтетична;Виконано",
  "20.03.2026;-60.00;Синтетичний переказ;В обробці",
  "Кінцевий залишок:;1415.00 EUR",
]);

describe("IMP-01@poc FR 16: a row the bank marked «Невдала» through the real apply (security review #801)", () => {
  it("IMP-01@poc FR 16, IMP-08@poc AC10: the failed row writes no transaction, its identical retry is written once as a new row, «в обробці» is written; the counts add up and the audit names them", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "status.csv", bytes: WITH_STATUS }]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const counts = res.json().result.counts as Record<string, number>;
    expect(counts).toMatchObject({
      import: 3,
      repeat: 0,
      duplicate: 0,
      excluded: 0,
      zero: 0,
      failed: 1,
      files: 1,
    });
    const rows = await imported(space.householdId);
    expect(rows.map((r) => [r.import_row, r.amount])).toEqual([
      [3, "500"],
      [5, "-25"],
      [6, "-60"],
    ]);
    // Every data row of the file is in exactly one count.
    const outcomes = Object.entries(counts).filter(([k]) => k !== "files");
    expect(outcomes.reduce((n, [, v]) => n + v, 0)).toBe(4);
    const { rows: audits } = await db.owner.query<{ changes: { field: string; after: string | null }[] }>(
      `SELECT changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND entity_id = $2`,
      [space.householdId, batch.batchId],
    );
    expect(audits.flatMap((r) => r.changes)).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "rows.failed", after: "1" })]),
    );
  });

  it("IMP-01@poc FR 16, IMP-04@poc AC9: a second apply returns the same counts with «failed» and writes nothing; the same statement in a new batch writes nothing new and still counts the failed row apart", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "status.csv", bytes: WITH_STATUS }]);
    const first = await apply(space, batch.batchId);
    expect(first.statusCode, first.body).toBe(200);
    const again = await apply(space, batch.batchId);
    expect(again.json()).toMatchObject({ first: false, result: first.json().result });
    expect(await imported(space.householdId)).toHaveLength(3);

    const other = await parsedBatch(space, [{ name: "status-2.csv", bytes: WITH_STATUS }]);
    const res = await apply(space, other.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 0, repeat: 0, failed: 1 });
    expect(await imported(space.householdId)).toHaveLength(3);
  });

  it.each(["accept", "flip-sign", "import-anyway", "include"] as const)(
    "IMP-01@poc FR 16: a review decision «%s» on a failed row does not bring it into the books",
    async (action) => {
      const space = await newSpace();
      const batch = await parsedBatch(space, [{ name: "status.csv", bytes: WITH_STATUS }]);
      const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
        decisions: [{ kind: "row", fileId: batch.fileIds[0], row: 4, action }],
      });
      expect(decided.statusCode, decided.body).toBe(200);
      const res = await apply(space, batch.batchId);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().result.counts).toMatchObject({ import: 3, failed: 1 });
      expect((await imported(space.householdId)).map((r) => r.import_row)).toEqual([3, 5, 6]);
    },
  );

  it("IMP-01@poc FR 16: a failed row the user excluded is counted as excluded, not failed (each row in one count)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "status.csv", bytes: WITH_STATUS }]);
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [{ kind: "row", fileId: batch.fileIds[0], row: 4, action: "exclude" }],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 3, excluded: 1, failed: 0 });
  });
});

describe("IMP-02@PoC FR 9, IMP-05@PoC FR 7: amount columns named by their side reach the books (#2283, #2287)", () => {
  beforeAll(() => {
    uploadFrom = "203.0.113.11";
  });
  afterAll(() => {
    uploadFrom = undefined;
  });
  it.each([
    [
      "net-credit-debit.csv",
      "NET_CREDIT_AMOUNT,NET_DEBIT_AMOUNT",
      ["1900.00,0.00", "3800.00,0.00", "0.00,5000.00"],
      ["1900", "3800", "-5000"],
    ],
    [
      "indian.csv",
      "Deposit Amt.,Withdrawal Amt.",
      ['"1,25,000.00",0.00', '"12,34,567.00",0.00', '0.00,"3,250.00"'],
      ["125000", "1234567", "-3250"],
    ],
  ])("IMP-02@PoC FR 9: %s — every row is in the books with its sign", async (name, sides, cells, sums) => {
    const space = await newSpace();
    const bytes = text([
      `RELEASE_DATE,DESCRIPTION,${sides}`,
      ...cells.map((c, i) => `2026-04-0${i + 1},operation ${i + 1},${c}`),
    ]);
    const batch = await parsedBatch(space, [{ name, bytes }]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.counts).toMatchObject({ import: 3, excluded: 0 });
    expect((await imported(space.householdId)).map((r) => r.amount)).toEqual(sums);
  });
});

describe("IMP-01@poc FR 9: the record of an applied batch in the history of imports", () => {
  beforeAll(() => {
    uploadFrom = "203.0.113.9";
  });
  afterAll(() => {
    uploadFrom = undefined;
  });
  /** Closing balance 1500 instead of 1440: the printed figure does not meet the rows (a control-sum mismatch). */
  const MISMATCH = text([
    "Вхідний залишок:;1000.00 EUR",
    "Дата;Сума;Опис",
    "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
    `20.03.2026;-60.00;Переказ на ${OTHER_IBAN}`,
    "Кінцевий залишок:;1500.00 EUR",
  ]);
  const history = (space: Space, query = "", scoped = false) =>
    call(space, "GET", `/v1/import/history${query}`, undefined, scoped);

  it("IMP-01@poc FR 9: the record holds the date, the author, the file's account, the engine and bank-profile-set versions, the counts and the reconciliation state", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space);
    const applied = await apply(space, batch.batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    const res = await history(space);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().items).toHaveLength(1);
    expect(res.json().items[0]).toMatchObject({
      batch: { id: batch.batchId, state: "applied" },
      appliedAt: applied.json().appliedAt,
      author: "you",
      counts: { import: 2, duplicate: 0, excluded: 0, failed: 0 },
      files: [
        {
          fileId: batch.fileIds[0],
          fileName: "berezen.csv",
          accountId: space.eur,
          recipe: null,
          engineVersion: PARSE_ENGINE_VERSION,
          profileSetVersion: PARSE_PROFILE_SET_VERSION,
          reconciliation: "agrees",
        },
      ],
    });
  });

  it("IMP-01@poc FR 9: the balance choice made for a mismatch is the file's reconciliation state", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "kviten.csv", bytes: MISMATCH }]);
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [{ kind: "balance", fileId: batch.fileIds[0], choice: "keep" }],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    expect((await history(space)).json().items[0].files[0].reconciliation).toBe("mismatch-kept");
  });

  it("IMP-01@poc FR 9: another member's apply reads as «member»; the records come newest first, a page at a time", async () => {
    const space = await newSpace();
    const first = await parsedBatch(space);
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE import_sessions.batch_applications SET applied_by = $2, applied_at = applied_at - interval '1 day'
        WHERE batch_id = $1`,
      [first.batchId, randomUUID()],
    );
    const second = await parsedBatch(space, [
      {
        name: "kviten.csv",
        bytes: text([
          "Вхідний залишок:;1440.00 EUR",
          "Дата;Сума;Опис",
          "15.04.2026;500.00;Зарплата ТОВ «Вигадка»",
          `20.04.2026;-60.00;Переказ на ${OTHER_IBAN}`,
          "Кінцевий залишок:;2000.00 EUR",
        ]),
      },
    ]);
    expect(
      (
        await call(space, "POST", `/v1/import/batches/${second.batchId}/decisions`, {
          decisions: [{ kind: "balance", fileId: second.fileIds[0], choice: "keep" }],
        })
      ).statusCode,
    ).toBe(200);
    const ap2 = await apply(space, second.batchId);
    expect(ap2.statusCode, ap2.body).toBe(200);
    const page1 = (await history(space, "?limit=1")).json();
    expect(page1.items.map((i: { batch: { id: string } }) => i.batch.id)).toEqual([second.batchId]);
    expect(page1.items[0].author).toBe("you");
    expect(page1.items[0].files[0].reconciliation).toBe("mismatch-kept");
    const page2 = (await history(space, `?limit=1&cursor=${encodeURIComponent(page1.nextCursor)}`)).json();
    expect(page2.items.map((i: { batch: { id: string } }) => i.batch.id)).toEqual([first.batchId]);
    expect(page2.items[0].author).toBe("member");
    expect(page2.nextCursor).toBeNull();
  });

  it("IMP-01@poc FR 9: a batch not yet applied is not in the history; another space and a scoped member see none", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const open = await parsedBatch(space);
    expect((await history(space)).json().items).toEqual([]);
    expect((await apply(space, open.batchId)).statusCode).toBe(200);
    expect((await history(other)).json().items).toEqual([]);
    expect((await history(space, "", true)).statusCode).toBe(404);
  });
});

describe("sec-review #829: the history's original links and query validation", () => {
  beforeAll(() => {
    uploadFrom = "203.0.113.29";
  });
  afterAll(() => {
    uploadFrom = undefined;
  });
  it("IMP-01@poc FR 9: a listed file's original opens for its space only; another space and a scoped member get 404", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const batch = await parsedBatch(space);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    const res = await call(space, "GET", "/v1/import/history");
    const item = res.json().items[0];
    expect(leakText(res.body)).not.toContain(space.accountId);
    expect(res.body).not.toMatch(/https?:\/\//);
    const linkUrl = `/v1/import/batches/${item.batch.id}/files/${item.files[0].fileId}/link`;
    const link = await call(space, "POST", linkUrl);
    expect(link.statusCode, link.body).toBe(200);
    expect(link.body).not.toMatch(/https?:\/\//);
    expect((await call(space, "GET", `/v1/import/originals/${link.json().token}`)).statusCode).toBe(200);
    expect((await call(other, "POST", linkUrl)).statusCode).toBe(404);
    expect((await call(other, "GET", `/v1/import/originals/${link.json().token}`)).statusCode).toBe(404);
    expect((await call(space, "POST", linkUrl, undefined, true)).statusCode).toBe(404);
    expect(
      (
        await call(
          other,
          "GET",
          `/v1/import/history?cursor=${encodeURIComponent(
            Buffer.from(JSON.stringify({ a: "2999-01-01T00:00:00.000Z", i: item.batch.id })).toString(
              "base64url",
            ),
          )}`,
        )
      ).json().items,
    ).toEqual([]);
  });
  it("IMP-01@poc FR 9: limit and cursor are validated (400), the page never exceeds 100", async () => {
    const space = await newSpace();
    for (const q of [
      "?limit=0",
      "?limit=101",
      "?limit=abc",
      "?cursor=%27%3B",
      "?cursor=bm90LWpzb24",
      `?cursor=${Buffer.from(JSON.stringify({ a: "x", i: "y" })).toString("base64url")}`,
    ])
      expect((await call(space, "GET", `/v1/import/history${q}`)).statusCode, q).toBe(400);
    expect((await call(space, "GET", "/v1/import/history?limit=100")).statusCode).toBe(200);
  });
});

describe("IMP-05@main-flows AC1: the history of a batch applied with the system's answer", () => {
  beforeAll(() => {
    uploadFrom = "203.0.113.31";
  });
  afterAll(() => {
    uploadFrom = undefined;
  });
  it("IMP-05@main-flows AC1: a batch with an unanswered question applies, and its audit entry says the system answered", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [
      {
        name: "bare.csv",
        bytes: text(["Дата;Сума;Опис", "15.04.2026;-1.00;Синтетика", "20.04.2026;-3.00;Кава"]),
      },
    ]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{ changes: { field: string; after: string | null }[] }>(
      `SELECT changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND entity_id = $2`,
      [space.householdId, batch.batchId],
    );
    expect(rows.flatMap((r) => r.changes)).toContainEqual(
      expect.objectContaining({ field: "answers.system", after: expect.stringMatching(/^flag:\d+/) }),
    );
  });
});

describe("IMP-05@poc FR 7, IMP-02@import FR 13: three decimals from upload to the books (#2278)", () => {
  // Its own client address: the per-address upload limit counts apart.
  beforeAll(() => {
    uploadFrom = "10.22.78.1";
  });
  afterAll(() => {
    uploadFrom = undefined;
  });

  /** The space with a TND account as the account its files are parsed for. */
  async function dinarSpace(): Promise<Space & { ledgerAccountId: string }> {
    const space = await newSpace();
    const dinar = randomUUID();
    const ledgerAccountId = randomUUID();
    accountsOf.set(`${space.householdId}/${dinar}`, {
      accountId: dinar,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "TND", ledgerAccountId }],
    });
    const sub = accountsOf.get(`${space.householdId}/${dinar}`)!.subaccounts[0]!;
    // The account's journal account exists (as module accounts opens it), so the rows' entries are posted.
    await createLedger(db.databases.for("ledger")).openAccount(
      space.householdId,
      { module: "accounts", id: sub.subaccountId },
      { type: "asset", currency: "TND", id: ledgerAccountId },
    );
    return { ...space, eur: dinar, ledgerAccountId };
  }

  /** What the ledger holds for the account: each posting signed as the account sees it (after the hand-off jobs). */
  async function posted(space: Space & { ledgerAccountId: string }) {
    const worker = createWorker({
      queues: [
        createTransactionsWorkerQueue(db.databases.for("transactions"), {
          accounts,
          ledger: createLedger(db.databases.for("ledger")),
          audit,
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
    const { rows } = await db.owner.query<{ amount: string; currency: string }>(
      `SELECT trim_scale(CASE WHEN debit_account_id = $2 THEN amount ELSE -amount END)::text AS amount, currency
         FROM ledger.postings WHERE household_id = $1 AND $2 IN (debit_account_id, credit_account_id)
        ORDER BY 1`,
      [space.householdId, space.ledgerAccountId],
    );
    expect(rows.every((r) => r.currency === "TND")).toBe(true);
    return rows.map((r) => r.amount).sort();
  }

  it("IMP-05@poc FR 7, IMP-01@poc FR 11: amounts the balances settle are written as the balances agree with them", async () => {
    const space = await dinarSpace();
    const batch = await parsedBatch(space, [
      {
        name: "dinar.csv",
        bytes: text([
          "Currency;TND",
          "Date;Description;Amount;Balance",
          "2026-11-13;Synthetic 0;-1,234;5598.766",
          "2026-11-14;Synthetic 1;-203,343;5395.423",
          "2026-11-15;Synthetic 2;633,942;6029.365",
          "2026-11-16;Synthetic 3;-98,495;5930.870",
          "2026-11-17;Synthetic 4;-1,500;5929.370",
        ]),
      },
    ]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const read = ["-1.234", "-203.343", "633.942", "-98.495", "-1.5"];
    expect((await imported(space.householdId)).map((r) => r.amount)).toEqual(read);
    expect(await posted(space)).toEqual([...read].sort());
  });

  it("IMP-05@poc FR 7, FR 10, IMP-01@poc FR 11: an amount nothing settles is asked about, and the chosen reading is written", async () => {
    const space = await dinarSpace();
    const batch = await parsedBatch(space, [
      {
        name: "dinar.csv",
        bytes: text([
          "Date;Description;Amount;Exchange rate",
          "2026-11-13;Synthetic 0;-1,234;3.3750",
          "2026-11-14;Synthetic 1;-2,500;3.3750",
        ]),
      },
    ]);
    const parsed = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
    expect(parsed.statusCode, parsed.body).toBe(200);
    expect(parsed.body).toContain('"-1.234"');
    expect(parsed.body).toContain('"-1234"');
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [{ kind: "reading", fileId: batch.fileIds[0], row: 2, value: "-1.234", applyToFile: true }],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect((await imported(space.householdId)).map((r) => r.amount)).toEqual(["-1.234", "-2.5"]);
    expect(await posted(space)).toEqual(["-1.234", "-2.5"]);
  });

  it("IMP-05@poc FR 7, AC6, AC7: «-13.300» EUR answered 13,30 passes the decision and is written as 13,30 (#2318)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [
      {
        name: "tail.csv",
        bytes: text([
          "Date;Merchant;Amount;Currency",
          "2026-04-16;SAMPLE CAFE;-13.300;EUR",
          "2026-05-08;SAMPLE SHOP;-8.400;EUR",
          "2026-05-06;SAMPLE HOTEL;-156.960;EUR",
        ]),
      },
    ]);
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [{ kind: "reading", fileId: batch.fileIds[0], row: 2, value: "-13.30", applyToFile: true }],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect((await imported(space.householdId)).map((r) => r.amount).sort()).toEqual(
      ["-13.3", "-156.96", "-8.4"].sort(),
    );
  });

  it("IMP-05@poc FR 7: rows read from the operation amount are asked and one answer for the file writes them all (#2391)", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [
      {
        name: "operation.csv",
        bytes: text([
          "Date;Description;Card amount;Operation amount;Operation currency",
          "2026-03-10;SAMPLE CAFE;-13.300;-13.300;EUR",
          "2026-03-11;SAMPLE SHOP;;-8.400;EUR",
          "2026-03-12;SAMPLE HOTEL;-156.960;-156.960;EUR",
        ]),
      },
    ]);
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [{ kind: "reading", fileId: batch.fileIds[0], row: 3, value: "-8.40", applyToFile: true }],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect((await imported(space.householdId)).map((r) => r.amount)).toEqual(["-13.3", "-8.4", "-156.96"]);
  });
});
