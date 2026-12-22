import { randomBytes, randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  type AccountDirectory,
  type PostingAccount,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategoryTransactions,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createFxRates, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  createTransactionsErasure,
  createTransactionsServices,
  type ImportedRowInput,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-01@import FR 24–26 on a real PostgreSQL: the counterparty's IBAN and code sealed with the space's key, their keyed
 * hashes, what the API shows, the rollback, the erasure and the known counterparty. The rows of
 * the first part go through module transactions' write (the columns of their own come with the engine's roles, IMP-06@import
 * FR 18); the second part imports a file whose counterparty cell is an identifier. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
const IBAN = "GB82WEST12345698765432";
const EDRPOU = "12345678";
const PERSON = "1234567890";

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

/** A batch of these files parsed for the space's EUR account (or for none). */
async function parsedBatch(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

interface Row {
  readonly counterparty: string | null;
  readonly identifiers?: NonNullable<ImportedRowInput["identifiers"]>;
}

const port = () =>
  createImportedTransactions(db.databases.for("transactions"), {
    accounts,
    keys,
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
    ledger: createLedger(db.databases.for("ledger")),
    audit,
    newId: randomUUID,
    now: clock.now,
  });

/** One batch of one file with these rows, written as the apply writes it. */
async function write(space: Space, rows: readonly Row[]): Promise<{ batchId: string; ids: string[] }> {
  const [batchId, fileId] = [randomUUID(), randomUUID()];
  await port().write(
    space.householdId,
    {
      batchId,
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [space.eur],
      fileIds: [fileId],
    },
    async (context) => {
      await context.create(
        rows.map((r, i) => ({
          fileId,
          row: i + 1,
          accountId: space.eur,
          amount: Money.of(`-${i + 1}.00`, "EUR"),
          date: "2026-03-15",
          description: `SYNTH ${i + 1}`,
          balanceAfter: null,
          ...r,
        })),
      );
      return { imported: rows.length };
    },
  );
  const { rows: written } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_batch_id = $2 ORDER BY import_row`,
    [space.householdId, batchId],
  );
  return { batchId, ids: written.map((r) => r.id) };
}

const edrpou = (value: string) => ({ code: { value, edrpou: true } });
const code = (value: string) => ({ code: { value, edrpou: false } });

interface StoredIds {
  readonly transaction_id: string;
  readonly iban_sealed: string | null;
  readonly iban_tail: string | null;
  readonly iban_hash: Buffer | null;
  readonly code_sealed: string | null;
  readonly code_public: string | null;
  readonly code_tail: string | null;
  readonly code_hash: Buffer | null;
}
const storedIds = async (householdId: string) =>
  (
    await db.owner.query<StoredIds>(
      `SELECT i.* FROM transactions.counterparty_identifiers i
         JOIN transactions.transactions t ON t.household_id = i.household_id AND t.id = i.transaction_id
        WHERE i.household_id = $1 ORDER BY t.created_at, t.import_row`,
      [householdId],
    )
  ).rows;
const names = async (householdId: string, batchId: string) =>
  (
    await db.owner.query<{ counterparty: string | null }>(
      `SELECT counterparty FROM transactions.transactions WHERE household_id = $1 AND import_batch_id = $2 ORDER BY import_row`,
      [householdId, batchId],
    )
  ).rows.map((r) => r.counterparty);
const provenance = (space: Space, id: string, scoped = false) =>
  call(space, "GET", `/v1/transactions/${id}/provenance`, undefined, scoped);

/** Everything the transactions schema, its jobs and the space's log hold of the space, as text. */
async function everythingStored(householdId: string): Promise<string> {
  const { rows: tables } = await db.owner.query<{ name: string }>(
    `SELECT format('%I.%I', table_schema, table_name) AS name FROM information_schema.columns
      WHERE column_name = 'household_id' AND table_schema IN ('transactions', 'audit', 'import_sessions')`,
  );
  const out: string[] = [];
  for (const t of tables) {
    const { rows } = await db.owner.query<{ row: string }>(
      `SELECT row_to_json(t)::text AS row FROM ${t.name} t WHERE t.household_id = $1`,
      [householdId],
    );
    out.push(...rows.map((r) => r.row));
  }
  expect(out.length).toBeGreaterThan(0);
  return out.join("\n");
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
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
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
            transactions: port(),
          },
        }),
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger: createLedger(db.databases.for("ledger")),
          totals: createListTotals({ rates: officialDatedRates(fx), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          categories: createCategoryDirectory({
            db: db.databases.for("categories"),
            audit,
            newId: randomUUID,
          }),
          flags: fakeFlags(),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
          categoryTransactions: createCategoryTransactions(db.databases.for("categorization")),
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

describe("IMP-01@import FR 24: the counterparty's IBAN and code of an imported transaction", () => {
  it("IMP-01@import AC22: the IBAN is sealed with the space's key; the API shows its last 4 characters; no table and no job of the module holds it", async () => {
    const space = await newSpace();
    const { ids } = await write(space, [{ counterparty: "ТОВ Ромашка", identifiers: { iban: IBAN } }]);
    const [row] = await storedIds(space.householdId);
    expect(row).toMatchObject({ transaction_id: ids[0], iban_tail: "5432", code_hash: null });
    expect(await keys.open(space.householdId, "transactions.counterpartyIban", row!.iban_sealed!)).toBe(IBAN);
    const res = await provenance(space, ids[0]!);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ counterpartyIban: "…5432", counterpartyCode: null });
    const stored = await everythingStored(space.householdId);
    expect(stored).not.toContain(IBAN);
    // The log entry waiting for the worker names the field and nothing of the value (nfr05-imported-provenance reads the log).
    expect(stored).toContain('"counterpartyIban"');
  });

  it("IMP-01@import AC23, AC27, AC28, AC30: a ЄДРПОУ is kept and shown in full, every other code sealed and shown by its last 4 or not at all", async () => {
    const space = await newSpace();
    const given = [
      edrpou(EDRPOU),
      edrpou(PERSON),
      edrpou("00000000T"),
      edrpou("12345679"),
      code(EDRPOU),
      code("1234567"),
    ];
    const { ids } = await write(
      space,
      given.map((identifiers, i) => ({ counterparty: `Синтетичний ${i}`, identifiers })),
    );
    const shown: string[] = [];
    for (const id of ids) shown.push((await provenance(space, id)).json().counterpartyCode as string);
    expect(shown).toEqual([EDRPOU, "…7890", "…000T", "…5679", "…5678", "•••"]);
    const rows = await storedIds(space.householdId);
    expect(rows.map((r) => r.code_public)).toEqual([EDRPOU, null, null, null, null, null]);
    expect(rows.map((r) => r.code_tail)).toEqual([null, "7890", "000T", "5679", "5678", null]);
    for (const [i, r] of rows.slice(1).entries())
      expect(await keys.open(space.householdId, "transactions.counterpartyCode", r.code_sealed!)).toBe(
        given[i + 1]!.code.value,
      );
    const stored = await everythingStored(space.householdId);
    for (const value of [PERSON, "00000000T", "12345679"]) expect(stored).not.toContain(value);
  });

  it("IMP-01@import AC29: one IBAN in two spaces has different hashes, in one space the same", async () => {
    const [a, b] = [await newSpace(), await newSpace()];
    const row = { counterparty: "ТОВ Ромашка", identifiers: { iban: IBAN } };
    await write(a, [row]);
    await write(a, [row]);
    await write(b, [row]);
    const [first, second] = await storedIds(a.householdId);
    const [other] = await storedIds(b.householdId);
    expect(first!.iban_hash!.equals(second!.iban_hash!)).toBe(true);
    expect(first!.iban_hash!.equals(other!.iban_hash!)).toBe(false);
  });

  it("IMP-01@import FR 24: another space and a scoped member get «not found» — no tail, no code", async () => {
    const [mine, other] = [await newSpace(), await newSpace()];
    const { ids } = await write(mine, [
      { counterparty: "ТОВ Ромашка", identifiers: { iban: IBAN, ...edrpou(EDRPOU) } },
    ]);
    for (const res of [await provenance(other, ids[0]!), await provenance(mine, ids[0]!, true)]) {
      expect(res.statusCode).toBe(404);
      expect(leakText(res.body)).not.toMatch(/…5432|12345678/);
    }
  });
});

describe("IMP-01@import FR 25: the identifiers go with the transaction", () => {
  const rows = [
    { counterparty: "ТОВ Ромашка", identifiers: { iban: IBAN } },
    { counterparty: "Синтетична Особа", identifiers: code(PERSON) },
  ];
  const rollback = (space: Space, batchId: string, mode: "all" | "keep-changed") =>
    port().rollback(space.householdId, {
      batchId,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode,
    });

  it("IMP-01@import AC24: a rollback that keeps no row erases the IBANs, the codes and their hashes; the transactions stay in the history", async () => {
    const space = await newSpace();
    const kept = await write(space, [rows[0]!]);
    const { batchId, ids } = await write(space, rows);
    await rollback(space, batchId, "all");
    expect((await storedIds(space.householdId)).map((r) => r.transaction_id)).toEqual(kept.ids);
    const { rows: history } = await db.owner.query(
      `SELECT id FROM transactions.transactions WHERE household_id = $1 AND id = ANY($2) AND rolled_back_at IS NOT NULL`,
      [space.householdId, ids],
    );
    expect(history).toHaveLength(2);
  });

  it("IMP-01@import FR 25: «Залишити змінені вручну» — the kept transaction keeps its identifiers, the others lose theirs", async () => {
    const space = await newSpace();
    const { batchId, ids } = await write(space, rows);
    await db.owner.query(
      `UPDATE transactions.transactions SET note = 'Своя нотатка' WHERE household_id = $1 AND id = $2`,
      [space.householdId, ids[1]],
    );
    await rollback(space, batchId, "keep-changed");
    expect((await storedIds(space.householdId)).map((r) => r.transaction_id)).toEqual([ids[1]]);
  });

  it("IMP-01@import FR 25: a deleted transaction takes its identifiers with it", async () => {
    const space = await newSpace();
    const { ids } = await write(space, rows);
    await db.owner.query(`DELETE FROM transactions.transactions WHERE household_id = $1 AND id = $2`, [
      space.householdId,
      ids[0],
    ]);
    expect((await storedIds(space.householdId)).map((r) => r.transaction_id)).toEqual([ids[1]]);
  });

  it("IMP-01@import FR 25: the erasure of the space's data removes them and the hashes' secret; the neighbour keeps its own", async () => {
    const [mine, other] = [await newSpace(), await newSpace()];
    await write(mine, rows);
    await write(other, rows);
    await createTransactionsErasure(db.databases.for("transactions")).eraseHousehold(mine.householdId);
    const secrets = async (householdId: string) =>
      (
        await db.owner.query(`SELECT 1 FROM transactions.counterparty_hash_secrets WHERE household_id = $1`, [
          householdId,
        ])
      ).rowCount;
    expect(await storedIds(mine.householdId)).toEqual([]);
    expect(await secrets(mine.householdId)).toBe(0);
    expect(await storedIds(other.householdId)).toHaveLength(2);
    expect(await secrets(other.householdId)).toBe(1);
    // «Очистити всі дані» leaves the space usable: the next import makes a new secret.
    await write(mine, [rows[0]!]);
    expect(await storedIds(mine.householdId)).toHaveLength(1);
  });
});

describe("IMP-01@import FR 26: the known counterparty of a code or an IBAN", () => {
  it("IMP-01@import AC25: a new row with a known ЄДРПОУ takes the space's name for it; the earlier transactions do not change", async () => {
    const space = await newSpace();
    const before = await write(space, [{ counterparty: "Сільпо", identifiers: edrpou(EDRPOU) }]);
    const next = await write(space, [
      { counterparty: "ТОВ СІЛЬПО-ФУД", identifiers: edrpou(EDRPOU) },
      { counterparty: "ТОВ Інше", identifiers: code(PERSON) },
    ]);
    expect(await names(space.householdId, next.batchId)).toEqual(["Сільпо", "ТОВ Інше"]);
    expect(await names(space.householdId, before.batchId)).toEqual(["Сільпо"]);
  });

  it("IMP-01@import AC26: two counterparties under one IBAN — the name of the file stays", async () => {
    const space = await newSpace();
    const via = (counterparty: string) => ({ counterparty, identifiers: { iban: IBAN } });
    // Both names in one import: neither is folded into the other.
    const first = await write(space, [via("Магазин А"), via("Магазин Б")]);
    expect(await names(space.householdId, first.batchId)).toEqual(["Магазин А", "Магазин Б"]);
    const next = await write(space, [via("Магазин В")]);
    expect(await names(space.householdId, next.batchId)).toEqual(["Магазин В"]);
  });

  it("IMP-01@import FR 26: the code goes before the IBAN, and an ambiguous code never falls back to the IBAN", async () => {
    const space = await newSpace();
    await write(space, [
      { counterparty: "За кодом", identifiers: edrpou(EDRPOU) },
      { counterparty: "За IBAN", identifiers: { iban: IBAN } },
    ]);
    const both = { counterparty: "З файлу", identifiers: { iban: IBAN, ...edrpou(EDRPOU) } };
    expect(await names(space.householdId, (await write(space, [both])).batchId)).toEqual(["За кодом"]);
    const ambiguous = await newSpace();
    await write(ambiguous, [
      { counterparty: "Перший", identifiers: edrpou(EDRPOU) },
      { counterparty: "Другий", identifiers: edrpou(EDRPOU) },
      { counterparty: "За IBAN", identifiers: { iban: IBAN } },
    ]);
    expect(await names(ambiguous.householdId, (await write(ambiguous, [both])).batchId)).toEqual(["З файлу"]);
  });

  it("IMP-01@import FR 26: a masked cell is no name, a rolled-back batch and another space name nobody", async () => {
    const [space, other] = [await newSpace(), await newSpace()];
    const row = (counterparty: string) => ({ counterparty, identifiers: code(PERSON) });
    await write(other, [row("Чужа назва")]);
    await write(space, [row("…7890")]);
    const cancelled = await write(space, [row("Скасована назва")]);
    await port().rollback(space.householdId, {
      batchId: cancelled.batchId,
      actorId: space.accountId,
      accountIds: [space.eur],
      mode: "all",
    });
    const next = await write(space, [row("Синтетична Особа")]);
    expect(await names(space.householdId, next.batchId)).toEqual(["Синтетична Особа"]);
    // And the masked cell of a later file takes the name known by now.
    const later = await write(space, [row("…7890")]);
    expect(await names(space.householdId, later.batchId)).toEqual(["Синтетична Особа"]);
  });
});

describe("IMP-01@import FR 24: a file whose counterparty cell is an identifier", () => {
  it("IMP-01@import AC22, AC23: from the upload to the books the IBAN and a person's code show only their last 4 characters", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [
      {
        name: "berezen.csv",
        bytes: text([
          "Дата;Сума;Контрагент;Опис",
          `15.03.2026;-50.00;${IBAN};Оплата послуг`,
          `16.03.2026;-60.00;${PERSON};Оренда`,
          "17.03.2026;-70.00;ТОВ Ромашка;Квіти",
        ]),
      },
    ]);
    const base = `/v1/import/batches/${batch.batchId}`;
    const file = `${base}/files/${batch.fileIds[0]}`;
    const rows = await call(space, "GET", `${file}/rows`);
    expect(rows.statusCode, rows.body).toBe(200);
    expect(rows.json().items.map((r: { counterparty: string }) => r.counterparty)).toEqual([
      "…5432",
      "…7890",
      "ТОВ Ромашка",
    ]);
    const reviewed = await call(space, "GET", `${file}/review`);
    expect(reviewed.statusCode, reviewed.body).toBe(200);
    for (const res of [rows, reviewed])
      for (const v of [IBAN, PERSON]) expect(leakText(res.body)).not.toContain(v);

    const applied = await call(space, "POST", `${base}/apply`);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await names(space.householdId, batch.batchId)).toEqual(["…5432", "…7890", "ТОВ Ромашка"]);
    const ids = await storedIds(space.householdId);
    expect(ids.map((r) => [r.iban_tail, r.code_tail])).toEqual([
      ["5432", null],
      [null, "7890"],
    ]);
    const stored = await everythingStored(space.householdId);
    for (const v of [IBAN, PERSON]) expect(stored).not.toContain(v);
  });
});
