import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { FILL_COLUMN, fillStatement } from "../src/modules/file-parsers/application/fill-amount.fixture.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportCandidates, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-05@main-flows FR 10–12 on a real PostgreSQL through the real API, the parse worker and module transactions: the
 * empty amounts of a statement filled from a column by the person's choice. Synthetic data only.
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

/** The wallets «+ додати ще валюту» makes at the apply, on the accounts above. */
const wallets = {
  ensureWallets: async (householdId: string, _actor: string, id: string, currencies: readonly string[]) => {
    const account = accountsOf.get(`${householdId}/${id}`)!;
    const more = currencies.map((currency) => ({
      subaccountId: randomUUID(),
      currency,
      ledgerAccountId: randomUUID(),
    }));
    const grown = { ...account, subaccounts: [...account.subaccounts, ...more] };
    accountsOf.set(`${householdId}/${id}`, grown);
    return grown;
  },
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
  /** The hryvnia account of the statement. */
  readonly uah: string;
  /** A currency of three decimals: «1.234» reads both ways (IMP-05 FR 7). */
  readonly kwd: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const [eur, kwd, uah] = [randomUUID(), randomUUID(), randomUUID()];
  for (const [id, currency] of [
    [eur, "EUR"],
    [kwd, "KWD"],
    [uah, "UAH"],
  ] as const)
    accountsOf.set(`${householdId}/${id}`, {
      accountId: id,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency, ledgerAccountId: randomUUID() }],
    });
  return { accountId, householdId, eur, kwd, uah };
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

async function parsed(space: Space, bytes: Buffer, accountId: string) {
  const batch = await batchWith(space, [{ name: "berezen.csv", bytes }]);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return { batchId: batch.batchId, fileId: batch.fileIds[0]! };
}

const fileUrl = (b: { batchId: string; fileId: string }, tail: string) =>
  `/v1/import/batches/${b.batchId}/files/${b.fileId}/${tail}`;

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });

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
          // «+ додати ще валюту» needs the space's accounts.manual, as the accounts route (sec1781): both on here.
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async () => true },
            entitlements: { isEnabled: async () => true },
          }),
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              wallets,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
          },
          preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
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

const STATEMENT = Buffer.from(fillStatement());

const fill = (b: { fileId: string }, column: number | null, currency: string | null) => ({
  kind: "fill-amount",
  fileId: b.fileId,
  column,
  currency,
});

const addEur = (space: Space, b: { fileId: string }) => ({
  kind: "file-account",
  fileId: b.fileId,
  account: "own",
  action: "existing",
  accountId: space.uah,
  addCurrencies: ["EUR"],
});

const preview = (space: Space, b: { batchId: string; fileId: string }, body: object) =>
  call(space, "POST", fileUrl(b, "review/fill-amount/preview"), body);

async function written(space: Space) {
  const { rows } = await db.owner.query<{ row: number; amount: string; currency: string }>(
    `SELECT import_row AS row, amount::float8::text AS amount, currency
       FROM transactions.transactions WHERE household_id = $1 ORDER BY import_row`,
    [space.householdId],
  );
  return rows.filter((r) => r.row <= 7);
}

describe("IMP-05@main-flows: an empty amount filled from a column, over HTTP", () => {
  it("IMP-05@main-flows FR 10, FR 11, AC10, AC11: the choice is shown first, only empty amounts are filled, in the chosen currency; the rows are marked", async () => {
    const space = await newSpace();
    const b = await parsed(space, STATEMENT, space.uah);
    const columns = await preview(space, b, {});
    expect(columns.statusCode, columns.body).toBe(200);
    expect(columns.json()).toEqual({
      columns: [{ column: FILL_COLUMN, header: "SUM in EUR", rows: 2 }],
      preview: null,
    });
    const shown = await preview(space, b, { column: FILL_COLUMN, currency: "EUR" });
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json().preview).toEqual({
      rows: 2,
      stillEmpty: 2,
      unsureSign: 0,
      examples: [
        { row: 3, date: "2026-03-16", description: "Книга", amount: "-5.00", currency: "EUR" },
        { row: 4, date: "2026-03-17", description: "Повернення", amount: "7.00", currency: "EUR" },
      ],
    });
    const before = await call(space, "GET", fileUrl(b, "review/rows"));
    expect(before.json().items.filter((r: { filled?: unknown }) => r.filled)).toEqual([]);

    const sent = await decide(space, b.batchId, [fill(b, FILL_COLUMN, "EUR")]);
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json().decisions[0].decision).toEqual(fill(b, FILL_COLUMN, "EUR"));
    const items = (await call(space, "GET", fileUrl(b, "review/rows"))).json().items;
    expect(items.slice(0, 5).map((r: { row: number; issue: string | null }) => [r.row, r.issue])).toEqual([
      [2, null],
      [3, null],
      [4, null],
      [5, "unreadable"],
      [6, "unreadable"],
    ]);
    expect(items[1].filled).toEqual({
      column: FILL_COLUMN,
      header: "SUM in EUR",
      amount: "-5.00",
      currency: "EUR",
    });
    expect(items[0].filled).toBeUndefined();
    const errors = await call(space, "GET", `/v1/import/batches/${b.batchId}/error-rows`);
    expect(errors.json().rowCount).toBe(2);
  });

  it("IMP-05@main-flows FR 11, FR 12, AC10, AC12: a row in another currency is written in that currency, the balance check stands and the same statement again writes nothing", async () => {
    const space = await newSpace();
    const b = await parsed(space, STATEMENT, space.uah);
    expect((await decide(space, b.batchId, [fill(b, FILL_COLUMN, "EUR")])).statusCode).toBe(200);
    // As for any row in another currency: a single-currency account takes it once the currency is added to it.
    const refused = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(refused.statusCode, refused.body).toBe(422);
    expect((await decide(space, b.batchId, [addEur(space, b)])).statusCode).toBe(200);
    const leave = [5, 6].map((row) => ({ kind: "row", fileId: b.fileId, row, action: "exclude" }));
    expect((await decide(space, b.batchId, leave)).statusCode).toBe(200);
    const applied = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(200);
    const first = await written(space);
    expect(first).toEqual([
      { row: 2, amount: "-600", currency: "UAH" },
      { row: 3, amount: "-5", currency: "EUR" },
      { row: 4, amount: "7", currency: "EUR" },
      { row: 7, amount: "-200", currency: "UAH" },
    ]);

    const again = await parsed(space, Buffer.concat([STATEMENT, Buffer.from("\r\n")]), space.uah);
    const same = [
      fill(again, FILL_COLUMN, "EUR"),
      addEur(space, again),
      ...[5, 6].map((row) => ({ kind: "row", fileId: again.fileId, row, action: "exclude" })),
    ];
    expect((await decide(space, again.batchId, same)).statusCode).toBe(200);
    const second = await call(space, "POST", `/v1/import/batches/${again.batchId}/apply`, {});
    expect(second.statusCode, second.body).toBe(200);
    expect(await written(space)).toEqual(first);
  });

  it("IMP-05@main-flows FR 10, FR 12: a wrong column or currency stores nothing; without a column the amounts are empty again; a viewer and a scoped member are refused", async () => {
    const space = await newSpace();
    const b = await parsed(space, STATEMENT, space.uah);
    for (const bad of [fill(b, 1, "EUR"), fill(b, FILL_COLUMN, "ZZZ"), fill(b, FILL_COLUMN, null)]) {
      const res = await decide(space, b.batchId, [bad]);
      expect(res.statusCode, res.body).toBe(422);
    }
    expect((await preview(space, b, { column: 1, currency: "EUR" })).statusCode).toBe(422);
    const viewer = await app.inject({
      method: "POST",
      url: fileUrl(b, "review/fill-amount/preview"),
      headers: {
        origin: WEB,
        "content-type": "application/json",
        ...principalHeader({ userId: space.accountId, householdId: space.householdId, role: "viewer" }),
      },
      payload: "{}",
    });
    expect(viewer.statusCode).toBe(403);
    const choice = { column: FILL_COLUMN, currency: "EUR" };
    for (const [url, body] of [
      [fileUrl(b, "review/fill-amount/preview"), choice],
      [`/v1/import/batches/${b.batchId}/decisions`, { decisions: [fill(b, FILL_COLUMN, "EUR")] }],
    ] as const)
      expect((await call(space, "POST", url, body, true)).statusCode).toBe(403);

    const rowOf = async () => (await call(space, "GET", fileUrl(b, "review/rows"))).json().items[1];
    await decide(space, b.batchId, [fill(b, FILL_COLUMN, "EUR")]);
    expect((await rowOf()).filled).toBeDefined();
    expect((await decide(space, b.batchId, [fill(b, null, null)])).statusCode).toBe(200);
    expect([(await rowOf()).filled, (await rowOf()).issue]).toEqual([undefined, "unreadable"]);
  });
});
