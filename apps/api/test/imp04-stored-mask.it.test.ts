import { randomBytes, randomUUID } from "node:crypto";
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
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import { fingerprintRows } from "../src/modules/duplicate-matching/index.ts";
import { maskNumbers } from "../src/modules/import-sessions/domain/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { Money } from "@willowsum/domain-kernel";
import { principalHeader } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * ENG-05@engine AC 15, IMP-05 «Бізнес-правила», IMP-04@PoC FR 1 on a real PostgreSQL through the real API, the real parse
 * worker and module transactions: what the import stores keeps no full card or account number, and rows stored under the
 * earlier mask (written here as the earlier code did) are still found by a re-import. Every number is synthetic.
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
async function parsedBatch(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[] = [{ name: "berezen.csv", bytes: Buffer.alloc(0) }],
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

/** The space's transactions of the account in file order: what the books show and what was merged away. */
async function written(householdId: string, accountId: string) {
  const { rows } = await db.owner.query<{
    id: string;
    amount: string;
    date: string;
    sheet_fingerprint: string | null;
    hidden: boolean;
    merged_into: string | null;
  }>(
    `SELECT id, trim_scale(amount)::text AS amount, occurred_on::text AS date, sheet_fingerprint, hidden, merged_into
       FROM transactions.transactions WHERE household_id = $1 AND account_id = $2
      ORDER BY import_batch_id, import_file_id, import_row`,
    [householdId, accountId],
  );
  return rows;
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
  app = testServer(db, {
    importSessions: testParts(db, { clock, audit }).importSessions({
      files,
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
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const TABLE = [
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "16.03.2026;Моно;Аптека;-80.00;EUR",
  "18.03.2026;Моно;Ринок;-120.50;EUR",
];

/** The table goes to the space's EUR account through «Рахунки» (IMP-15 FR 3) and is applied. */
async function appliedTable(space: Space, lines: readonly string[], name = "tablytsia.csv") {
  const batch = await parsedBatch(space, [{ name, bytes: text(lines) }], false);
  const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: [
      {
        kind: "file-account",
        fileId: batch.fileIds[0]!,
        account: "a0",
        action: "existing",
        accountId: space.eur,
      },
    ],
  });
  expect(decided.statusCode, decided.body).toBe(200);
  const done = await apply(space, batch.batchId);
  expect(done.statusCode, done.body).toBe(200);
  return done.json().result.counts as Record<string, number>;
}

/** Each form the earlier mask left whole (the card split over two description columns too). */
const FORMS = [
  ["Оплата 4111.1111.2222.3334", "", "Отримувач 4111.1111.2222.3334"],
  ["Переказ 4111 1111", "2222 3334", "Крамниця"],
  ["На рахунок 26001234567", "", "Картка 26001234567"],
] as const;
const ORDINARY = [
  ["Замовлення 100234 від 15.03.2026", "", "Крамниця 24"],
  ["Чек №12345 на суму 1 234,56", "каса 2", "Аптека"],
] as const;

const HEADER = "Дата;Сума;Опис;Деталі;Отримувач";
const line = (i: number, [a, b, c]: readonly [string, string, string]) =>
  `${String(10 + i).padStart(2, "0")}.03.2026;-${10 + i}.00;${a};${b};${c}`;
const FILE = [HEADER, ...[...FORMS, ...ORDINARY].map((f, i) => line(i, f))];

const appliedFile = async (space: Space, lines: readonly string[], name: string) => {
  const batch = await parsedBatch(space, [{ name, bytes: text(lines) }]);
  const done = await apply(space, batch.batchId);
  expect(done.statusCode, done.body).toBe(200);
  return done.json().result.counts as Record<string, number>;
};

/** Every text the books keep of the space's transactions, in file order. */
async function stored(householdId: string) {
  const { rows } = await db.owner.query<{ row: Record<string, unknown> }>(
    `SELECT to_jsonb(t) AS row FROM transactions.transactions t WHERE household_id = $1
      ORDER BY occurred_on, id`,
    [householdId],
  );
  return rows.map((r) => r.row);
}
const textsOf = (rows: readonly Record<string, unknown>[]) =>
  rows.map((r) =>
    Object.entries(r).flatMap(([key, value]) =>
      /description|counterparty|category|reference|search/.test(key) &&
      !key.endsWith("_id") &&
      typeof value === "string"
        ? [value]
        : [],
    ),
  );

describe("ENG-05@engine AC 15: what the import stores", () => {
  it("ENG-05@engine FR 6, AC 15: a fresh import stores no run of a card or account number longer than 4 digits", async () => {
    const space = await newSpace();
    expect(await appliedFile(space, FILE, "berezen.csv")).toMatchObject({ import: 5 });
    const texts = textsOf(await stored(space.householdId));
    for (const row of texts.slice(0, FORMS.length)) {
      expect(row.length).toBeGreaterThanOrEqual(3);
      for (const value of row) {
        expect(value).not.toMatch(/\d{5,}/);
        expect(value).not.toMatch(/\d{4}[^\p{L}\d]{1,3}\d{4}/u);
      }
    }
    // The ordinary texts are stored as the file writes them.
    const rows = await stored(space.householdId);
    expect(rows.slice(FORMS.length).map((r) => [r.description, r.counterparty])).toEqual(
      ORDINARY.map(([a, b, c]) => [b === "" ? a : `${a} · ${b}`, c]),
    );
  });

  it("IMP-04@PoC FR 1: a file imported under the earlier mask, imported again, adds no duplicate and changes nothing", async () => {
    const space = await newSpace();
    await appliedFile(space, FILE, "berezen.csv");
    // The rows as the earlier code stored them: `maskNumbers` alone.
    const forms = [...FORMS, ...ORDINARY];
    for (const [i, row] of (await stored(space.householdId)).entries()) {
      const [a, b, c] = forms[i]!;
      await db.owner.query(
        `UPDATE transactions.transactions SET description = $2, counterparty = $3 WHERE id = $1`,
        [row.id, maskNumbers(b === "" ? a : `${a} · ${b}`), maskNumbers(c)],
      );
    }
    const before = await stored(space.householdId);
    expect(before[0]!.description).toContain("4111.1111.2222.3334");

    const counts = await appliedFile(space, [...FILE, "25.03.2026;-77.00;Хліб;;Пекарня"], "berezen-2.csv");
    expect(counts).toMatchObject({ import: 1, duplicate: 5, "possible-duplicate": 0, merge: 0 });
    const after = await stored(space.householdId);
    expect(after).toHaveLength(6);
    expect(after.slice(0, 5)).toEqual(before);
  });

  it("IMP-04@main-flows FR 3: a table imported under the earlier mask adds only its new row", async () => {
    const space = await newSpace();
    const old = "Оплата 4111.1111.2222.3334";
    const table = [TABLE[0]!, `13.03.2026;Моно;${old};-45.00;EUR`, TABLE[2]!];
    await appliedTable(space, table);
    const first = (await written(space.householdId, space.eur)).find((r) => r.amount === "-45")!;
    expect(first.sheet_fingerprint).not.toBeNull();
    const print = fingerprintRows([
      {
        accountId: space.eur,
        date: "2026-03-13",
        amount: Money.of("-45.00", "EUR"),
        description: old,
        category: null,
      },
    ])[0]!;
    expect(print).not.toBe(first.sheet_fingerprint);
    await db.owner.query(
      `UPDATE transactions.transactions SET description = $2, sheet_fingerprint = $3 WHERE id = $1`,
      [first.id, old, print],
    );

    const counts = await appliedTable(
      space,
      [...table, "20.03.2026;Моно;Хліб;-30.00;EUR"],
      "tablytsia-2.csv",
    );
    expect(counts).toMatchObject({ import: 1, merge: 0, "possible-duplicate": 0 });
    expect(await written(space.householdId, space.eur)).toHaveLength(3);
  });

  it("IMP-04@main-flows FR 3: a changed amount of a row stored under the earlier mask adds no second operation", async () => {
    const space = await newSpace();
    const old = "Оплата 4111.1111.2222.3334";
    await appliedTable(space, [TABLE[0]!, `13.03.2026;Моно;${old};-45.00;EUR`, TABLE[2]!]);
    const first = (await written(space.householdId, space.eur)).find((r) => r.amount === "-45")!;
    const print = fingerprintRows([
      {
        accountId: space.eur,
        date: "2026-03-13",
        amount: Money.of("-45.00", "EUR"),
        description: old,
        category: null,
      },
    ])[0]!;
    await db.owner.query(
      `UPDATE transactions.transactions SET description = $2, sheet_fingerprint = $3 WHERE id = $1`,
      [first.id, old, print],
    );

    const changed = [TABLE[0]!, `13.03.2026;Моно;${old};-47.00;EUR`, TABLE[2]!];
    const counts = await appliedTable(space, changed, "tablytsia-2.csv");
    expect(counts).toMatchObject({ import: 0, duplicate: 2 });
    expect(await written(space.householdId, space.eur)).toHaveLength(2);
  });
});
