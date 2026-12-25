import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountCandidates, AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import {
  createImportCandidates,
  createImportedTransactions,
  createSheetFingerprintAccounts,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createFxRates, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * #1761, acceptance scenario 5 of `main-flows` («Оновлена таблиця через місяць») on a real PostgreSQL through the real
 * API, the real parse worker and module transactions: a table with an account column applied to one of two EUR accounts,
 * uploaded again, has the «Рахунки» row of that column pointing at the same account (IMP-04@main-flows FR 3); another
 * space's table and a rolled-back import point nowhere; also uploaded without its account column. «Перевірка» compares
 * the updated table with the last import («Без змін», «Змінені», «Нові», «Зниклі з таблиці») and «Застосувати» writes
 * only the new rows (IMP-18@main-flows FR 1). The accounts module is the test's port. Synthetic data only.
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

/** The space's open accounts, as the accounts module offers them to the parse worker. */
const spaceAccounts = new Map<string, string[]>();
const candidates: AccountCandidates = {
  candidates: async (householdId) =>
    (spaceAccounts.get(householdId) ?? []).map((accountId) => ({
      accountId,
      institution: null,
      last4: null,
    })),
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
  readonly other: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const [eur, other] = [randomUUID(), randomUUID()];
  for (const id of [eur, other]) {
    accountsOf.set(`${householdId}/${id}`, {
      accountId: id,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
    });
    spaceAccounts.set(householdId, [...(spaceAccounts.get(householdId) ?? []), id]);
  }
  return { accountId, householdId, eur, other };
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
          candidates,
          sheetAccounts: createSheetFingerprintAccounts(db.databases.for("transactions")),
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
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
              // The rollback of a batch reads the categories, as the app wires it.
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
            }),
          },
          // The comparison of a re-imported table reads the rows imported before (#1761 part 2).
          preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
        }),
        // «Взяти» of a changed row (`POST /v1/import/sheet-decisions`) is module transactions'.
        transactions: createTransactionsServices({
          accounts: accounts as AccountDirectory,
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
          flags: { isEnabled: async () => true },
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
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

const TABLE = [
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "16.03.2026;Моно;Аптека;-80.00;EUR",
  "18.03.2026;Моно;Ринок;-120.50;EUR",
];
/** A month later: one amount changed, one row added (the scenario's «Змінені» and «Нові»). */
const UPDATED = [
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "16.03.2026;Моно;Аптека;-82.00;EUR",
  "18.03.2026;Моно;Ринок;-120.50;EUR",
  "20.03.2026;Моно;Хліб;-30.00;EUR",
];

/** A batch of the table parsed with no account chosen: its account column goes through «Рахунки». */
async function parsedTable(space: Space, lines: readonly string[], name: string) {
  const batch = await batchWith(space, [{ name, bytes: text(lines) }]);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

/** The table parsed and sent to the space's first EUR account through «Рахунки» (IMP-15 FR 3); `own` — no column. */
async function decidedTable(space: Space, lines: readonly string[], name: string, account = "a0") {
  const batch = await parsedTable(space, lines, name);
  const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: [
      {
        kind: "file-account",
        fileId: batch.fileIds[0]!,
        account,
        action: "existing",
        accountId: space.eur,
      },
    ],
  });
  expect(decided.statusCode, decided.body).toBe(200);
  return { batchId: batch.batchId, fileId: batch.fileIds[0]! };
}

/** The table goes to the space's first EUR account through «Рахунки» and is applied. */
async function appliedTable(space: Space, lines: readonly string[], name = "tablytsia.csv", account = "a0") {
  const { batchId } = await decidedTable(space, lines, name, account);
  const done = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(done.statusCode, done.body).toBe(200);
  return batchId;
}

/** The «Рахунки» rows of the table uploaded again. */
async function stepRows(space: Space, lines: readonly string[], name = "tablytsia-kviten.csv") {
  const batch = await parsedTable(space, lines, name);
  const res = await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accounts as { name: string; previousAccountId: string | null }[];
}

describe("#1761 scenario 5: the accounts of an updated table", () => {
  it("IMP-04@main-flows FR 3: the updated table's account column points at the account its rows went to last time", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    expect(await stepRows(space, UPDATED)).toMatchObject([{ name: "Моно", previousAccountId: space.eur }]);
    // The same file again points there too.
    expect(await stepRows(space, TABLE, "tablytsia-znovu.csv")).toMatchObject([
      { previousAccountId: space.eur },
    ]);
  });

  it("IMP-04@main-flows FR 3: another space's table is not an earlier import", async () => {
    const other = await newSpace();
    await appliedTable(other, TABLE);
    const space = await newSpace();
    expect(await stepRows(space, TABLE)).toMatchObject([{ name: "Моно", previousAccountId: null }]);
  });

  it("IMP-04@main-flows FR 3: a rolled-back import is not an earlier import", async () => {
    const space = await newSpace();
    const batchId = await appliedTable(space, TABLE);
    const rolled = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
    expect(rolled.statusCode, rolled.body).toBe(200);
    await work(space.householdId);
    expect(await stepRows(space, TABLE)).toMatchObject([{ previousAccountId: null }]);
  });

  it("IMP-04@main-flows FR 3: the fingerprint read answers only the asking space's rows, never another space's account", async () => {
    const owner = await newSpace();
    await appliedTable(owner, TABLE);
    const { rows } = await db.owner.query<{ sheet_fingerprint: string }>(
      "SELECT sheet_fingerprint FROM transactions.transactions WHERE household_id = $1 AND sheet_fingerprint IS NOT NULL",
      [owner.householdId],
    );
    const prints = rows.map((r) => r.sheet_fingerprint);
    expect(prints.length).toBeGreaterThan(0);
    const read = createSheetFingerprintAccounts(db.databases.for("transactions"));
    // The owner's own space holds them, in the account the table was applied to.
    expect([...(await read.accountsOf(owner.householdId, prints)).values()]).toEqual(
      prints.map(() => owner.eur),
    );
    // Another space asking the very same fingerprints learns nothing: no fingerprint, no account id.
    const stranger = await newSpace();
    expect((await read.accountsOf(stranger.householdId, prints)).size).toBe(0);
  });
});

/** The space's visible transactions: description → amount. */
async function booksOf(space: Space) {
  const { rows } = await db.owner.query<{ description: string; amount: string }>(
    `SELECT description, amount::text AS amount FROM transactions.transactions
      WHERE household_id = $1 AND NOT hidden ORDER BY occurred_on, description`,
    [space.householdId],
  );
  return rows.map((r) => `${r.description} ${Number(r.amount).toFixed(2)}`);
}

const comparisonOf = async (space: Space, batch: { batchId: string; fileId: string }) => {
  const res = await call(
    space,
    "GET",
    `/v1/import/batches/${batch.batchId}/files/${batch.fileId}/comparison`,
  );
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    reimport: boolean;
    rows: {
      row: number;
      kind: string;
      of?: string;
      field?: string;
      take?: string;
      fingerprint: string;
      sheet: { amount: { amount: string } };
    }[];
    missing: { transactionId: string }[];
    counts: Record<string, number>;
  };
};

/** A month later: one amount changed, «Ринок» gone, «Хліб» added. */
const LATER = [
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.03.2026;Моно;Кава;-45.00;EUR",
  "16.03.2026;Моно;Аптека;-82.00;EUR",
  "20.03.2026;Моно;Хліб;-30.00;EUR",
];

describe("#1761 scenario 5: «Перевірка» of the updated table and its «Застосувати»", () => {
  it("IMP-04@main-flows FR 3: the updated table is compared with its last import — unchanged, changed, new and vanished rows", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    const out = await comparisonOf(space, await decidedTable(space, LATER, "tablytsia-kviten.csv"));
    expect(out.reimport).toBe(true);
    expect(out.counts).toEqual({ all: 4, changed: 1, new: 1, missing: 1, unchanged: 1 });
    expect(out.rows.map((r) => [r.row, r.kind, r.field ?? null, r.take ?? null])).toEqual([
      [2, "unchanged", null, null],
      [3, "changed", "amount", "sheet"],
      [4, "new", null, null],
    ]);
    expect(out.rows[1]!.sheet.amount.amount).toBe("-82");
    expect(out.missing).toHaveLength(1);
  });

  it("IMP-18@main-flows FR 1: «Застосувати» skips the rows that are there and writes only the new ones — no duplicates", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    const later = await decidedTable(space, LATER, "tablytsia-kviten.csv");
    const done = await call(space, "POST", `/v1/import/batches/${later.batchId}/apply`);
    expect(done.statusCode, done.body).toBe(200);
    // «Хліб» is added; the changed «Аптека» keeps its amount until «Взяти» takes the table's; «Ринок» is kept («Лишити»).
    // IMP-06@main-flows FR 1, IMP-15@main-flows FR 1: «Рахунок» is the account role, so «Моно» is no part of the description.
    expect(await booksOf(space)).toEqual(["Кава -45.00", "Аптека -80.00", "Ринок -120.50", "Хліб -30.00"]);
    // The same table once more: nothing new, nothing written.
    const again = await decidedTable(space, LATER, "tablytsia-znovu.csv");
    expect((await comparisonOf(space, again)).counts).toMatchObject({ new: 0, changed: 1 });
    expect((await call(space, "POST", `/v1/import/batches/${again.batchId}/apply`)).statusCode).toBe(200);
    expect(await booksOf(space)).toHaveLength(4);
  });

  it("IMP-04@main-flows FR 4: «Взяти» «З таблиці» of the changed row before «Застосувати» writes the table's amount once, and the next upload shows no change", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    const later = await decidedTable(space, LATER, "tablytsia-kviten.csv");
    const changed = (await comparisonOf(space, later)).rows.find((r) => r.kind === "changed")!;
    const taken = await call(space, "POST", "/v1/import/sheet-decisions", {
      decisions: [
        {
          kind: "take",
          transactionId: changed.of,
          fingerprint: changed.fingerprint,
          take: "sheet",
          amount: { amount: "-82.00", currency: "EUR" },
        },
      ],
    });
    expect(taken.statusCode, taken.body).toBe(200);
    expect((await call(space, "POST", `/v1/import/batches/${later.batchId}/apply`)).statusCode).toBe(200);
    expect(await booksOf(space)).toEqual(["Кава -45.00", "Аптека -82.00", "Ринок -120.50", "Хліб -30.00"]);
    const again = await decidedTable(space, LATER, "tablytsia-znovu.csv");
    expect((await comparisonOf(space, again)).counts).toEqual({
      all: 4,
      changed: 0,
      new: 0,
      missing: 1,
      unchanged: 3,
    });
  });

  it("IMP-18@main-flows FR 1: the updated table uploaded without its account column gets its account and is compared the same way", async () => {
    const space = await newSpace();
    // The same table without «Рахунок», with the person's «Категорія» (what makes a file of one account a table, not a
    // bank statement).
    const plain = (lines: readonly string[]) =>
      lines.map((l, i) => {
        const cells = l.split(";").filter((_, k) => k !== 1);
        return [...cells, i === 0 ? "Категорія" : "Їжа"].join(";");
      });
    await appliedTable(space, plain(TABLE), "bez-rahunku.csv", "own");
    expect(await stepRows(space, plain(LATER), "bez-rahunku-kviten.csv")).toMatchObject([
      { previousAccountId: space.eur },
    ]);
    const later = await decidedTable(space, plain(LATER), "bez-rahunku-kviten.csv", "own");
    expect((await comparisonOf(space, later)).counts).toEqual({
      all: 4,
      changed: 1,
      new: 1,
      missing: 1,
      unchanged: 1,
    });
    expect((await call(space, "POST", `/v1/import/batches/${later.batchId}/apply`)).statusCode).toBe(200);
    expect(await booksOf(space)).toHaveLength(4);
  });

  it("IMP-04@main-flows FR 3: a table never imported before is no re-import, and another space's batch is not found", async () => {
    const space = await newSpace();
    const first = await decidedTable(space, TABLE, "tablytsia.csv");
    expect(await comparisonOf(space, first)).toMatchObject({ reimport: false, rows: [], missing: [] });
    const stranger = await newSpace();
    const res = await call(
      stranger,
      "GET",
      `/v1/import/batches/${first.batchId}/files/${first.fileId}/comparison`,
    );
    expect(res.statusCode).toBe(404);
  });
});

describe("#1761 scenario 5 (security review): who may see the comparison and whose rows a decision may touch", () => {
  it("IMP-04@main-flows FR 3: a scoped member gets 404 on the comparison, never the file's rows", async () => {
    const space = await newSpace();
    await appliedTable(space, TABLE);
    const later = await decidedTable(space, LATER, "tablytsia-kviten.csv");
    const res = await call(
      space,
      "GET",
      `/v1/import/batches/${later.batchId}/files/${later.fileId}/comparison`,
      undefined,
      true,
    );
    expect(res.statusCode).toBe(404);
    expect(leakText(res.body)).not.toContain("fingerprint");
  });

  it("IMP-04@main-flows FR 4: decisions naming another space's compared transactions change nothing there", async () => {
    const victim = await newSpace();
    await appliedTable(victim, TABLE);
    const later = await decidedTable(victim, LATER, "tablytsia-kviten.csv");
    const c = await comparisonOf(victim, later);
    const changed = c.rows.find((r) => r.kind === "changed")!;
    const before = await booksOf(victim);
    const stranger = await newSpace();
    for (const decisions of [
      [{ kind: "remove", transactionId: c.missing[0]!.transactionId }],
      [
        {
          kind: "take",
          transactionId: changed.of,
          fingerprint: changed.fingerprint,
          take: "sheet",
          amount: { amount: "-1.00", currency: "EUR" },
        },
      ],
    ]) {
      const res = await call(stranger, "POST", "/v1/import/sheet-decisions", { decisions });
      expect(res.statusCode).toBe(404);
    }
    expect(await booksOf(victim)).toEqual(before);
    expect((await comparisonOf(victim, later)).counts).toEqual(c.counts);
  });
});

describe("#2379: a table with an account column and no currency column", () => {
  it("IMP-08@main-flows FR 8: the comparison reads the rows of the existing account in its currency, as «Застосувати» writes them", async () => {
    const space = await newSpace();
    const bare = (lines: readonly string[]) => lines.map((l) => l.slice(0, l.lastIndexOf(";")));
    await appliedTable(space, bare(TABLE));
    const later = await decidedTable(space, bare(LATER), "tablytsia-kviten.csv");
    expect((await comparisonOf(space, later)).counts).toEqual({
      all: 4,
      changed: 1,
      new: 1,
      missing: 1,
      unchanged: 1,
    });
  });
});
