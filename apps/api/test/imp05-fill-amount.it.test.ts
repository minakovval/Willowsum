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
import { FILL_COLUMN, fillStatement } from "./fixtures/fill-amount.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { addedWalletsTx } from "../src/modules/import-sessions/adapters/db/added-wallets.ts";
import { applicationsTx } from "../src/modules/import-sessions/adapters/db/applications.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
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
/** Moved on by the tests about the order of decisions. */
let later = 0;
const clock = { now: () => now + later };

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

/** The restore of skipped rows after a rollback, as src/wiring.ts runs it. */
async function restore(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, undefined, {
        keys,
        transactions: createImportedTransactions(db.databases.for("transactions"), {
          accounts,
          wallets,
          ledger: createLedger(db.databases.for("ledger")),
          audit,
          newId: randomUUID,
          now: clock.now,
        }),
        accounts: {
          walletCurrencies: async (h, id) =>
            accountsOf.get(`${h}/${id}`)?.subaccounts.map((x) => x.currency) ?? null,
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
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
            }),
          },
          preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
        }),
        allowedOrigins: new Set([WEB]),
        // More uploads than a minute's limit; the limits have their own tests.
        rateLimits: "off",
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
       FROM transactions.transactions WHERE household_id = $1 ORDER BY import_row, currency, amount`,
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

  it("IMP-05@main-flows FR 11: another column takes back a sign answered for the earlier one", async () => {
    const space = await newSpace();
    // A second spare column with the same figures without a sign: its direction is unconfirmed.
    const lines = STATEMENT.toString("utf8").trimEnd().split("\r\n");
    const wide = lines.map((line, i) => {
      const cells = line.split(";");
      const eur = cells[FILL_COLUMN - 1]!;
      cells.splice(FILL_COLUMN, 0, i === 0 ? "Value two" : eur.replace("-", ""));
      return cells.join(";");
    });
    const b = await parsed(space, Buffer.from(wide.join("\r\n") + "\r\n"), space.uah);
    expect((await decide(space, b.batchId, [fill(b, FILL_COLUMN + 1, "EUR")])).statusCode).toBe(200);
    const flip = { kind: "row", fileId: b.fileId, row: 3, action: "flip-sign" };
    expect((await decide(space, b.batchId, [flip])).statusCode).toBe(200);
    expect((await decide(space, b.batchId, [fill(b, FILL_COLUMN, "EUR"), addEur(space, b)])).statusCode).toBe(
      200,
    );
    const leave = [5, 6].map((row) => ({ kind: "row", fileId: b.fileId, row, action: "exclude" }));
    expect((await decide(space, b.batchId, leave)).statusCode).toBe(200);
    const applied = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(200);
    expect((await written(space)).find((r) => r.row === 3)).toEqual({
      row: 3,
      amount: "-5",
      currency: "EUR",
    });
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

describe("IMP-05@main-flows (sec2482): the choice of a column and the decisions beside it, over HTTP", () => {
  const flip = (b: { fileId: string }, row = 3) => ({
    kind: "row",
    fileId: b.fileId,
    row,
    action: "flip-sign",
  });
  const leave = (b: { fileId: string }) =>
    [5, 6].map((row) => ({ kind: "row", fileId: b.fileId, row, action: "exclude" }));
  /** «SUM in EUR» prints one direction only, so the direction of every filled row is unconfirmed. */
  const ONE_WAY = Buffer.from(STATEMENT.toString("utf8").replace(";7.00;", ";-7.00;"));
  const accept = (b: { fileId: string }, row: number) => ({
    kind: "row",
    fileId: b.fileId,
    row,
    action: "accept",
  });
  const apply = (space: Space, b: { batchId: string }) =>
    call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
  const actionsOf = async (b: { batchId: string }) =>
    (
      await db.owner.query<{ row: number; action: string }>(
        `SELECT (decision->>'row')::int AS row, decision->>'action' AS action
           FROM import_sessions.decisions WHERE batch_id = $1 AND decision->>'kind' = 'row' ORDER BY 1`,
        [b.batchId],
      )
    ).rows.map((r) => `${r.row} ${r.action}`);

  it("IMP-05@main-flows FR 11 (sec2482): «перевернути знак» given to one filled amount does not turn another one; «виключити» stays, the same choice again changes nothing", async () => {
    const space = await newSpace();
    const b = await parsed(space, ONE_WAY, space.uah);
    const ok = async (decisions: unknown[]) => {
      const res = await decide(space, b.batchId, decisions);
      expect(res.statusCode, res.body).toBe(200);
    };
    await ok([fill(b, FILL_COLUMN, "UAH")]);
    await ok([flip(b), accept(b, 4), ...leave(b)]);
    await ok([fill(b, FILL_COLUMN, "UAH")]);
    expect(await actionsOf(b)).toEqual(["3 flip-sign", "4 accept", "5 exclude", "6 exclude"]);
    await ok([fill(b, FILL_COLUMN, "EUR"), addEur(space, b)]);
    expect(await actionsOf(b)).toEqual(["3 include", "4 include", "5 exclude", "6 exclude"]);
    const applied = await apply(space, b);
    expect(applied.statusCode, applied.body).toBe(200);
    expect((await written(space)).slice(1, 3)).toEqual([
      { row: 3, amount: "-5", currency: "EUR" },
      { row: 4, amount: "-7", currency: "EUR" },
    ]);
  });

  it("IMP-05@main-flows FR 11 (sec2482): «виключити» of a filled row stays when another currency is chosen", async () => {
    const space = await newSpace();
    const b = await parsed(space, ONE_WAY, space.uah);
    const leaveOut = { kind: "row", fileId: b.fileId, row: 3, action: "exclude" };
    for (const d of [fill(b, FILL_COLUMN, "UAH"), leaveOut, fill(b, FILL_COLUMN, "EUR")])
      expect((await decide(space, b.batchId, [d])).statusCode).toBe(200);
    expect(await actionsOf(b)).toEqual(["3 exclude"]);
  });

  it("IMP-05@main-flows FR 11 (sec2482): the group's «перевернути знак» turns the filled rows it was asked about, also after the same choice is sent again, and none filled later", async () => {
    const amountsAfter = async (choices: (b: { fileId: string }) => unknown[]) => {
      const space = await newSpace();
      const b = await parsed(space, ONE_WAY, space.uah);
      for (const d of [...choices(b), ...leave(b)]) {
        later += 1_000;
        const res = await decide(space, b.batchId, [d]);
        expect(res.statusCode, res.body).toBe(200);
      }
      const applied = await apply(space, b);
      expect(applied.statusCode, applied.body).toBe(200);
      return (await written(space)).slice(1, 3).map((r) => r.amount);
    };
    const group = (b: { fileId: string }) => ({
      kind: "group",
      fileId: b.fileId,
      group: "review",
      action: "flip-sign",
    });
    const uah = (b: { fileId: string }) => fill(b, FILL_COLUMN, "UAH");
    expect(await amountsAfter((b) => [uah(b), group(b), uah(b)])).toEqual(["5", "7"]);
    expect(await amountsAfter((b) => [uah(b), group(b), fill(b, null, null), uah(b)])).toEqual(["-5", "-7"]);
  });

  it("IMP-05@main-flows FR 10 (sec2482, NFR-08): another space sees no file and stores nothing", async () => {
    const [space, other] = [await newSpace(), await newSpace()];
    const b = await parsed(space, STATEMENT, space.uah);
    const own = await parsed(other, STATEMENT, other.uah);
    const choice = { column: FILL_COLUMN, currency: "EUR" };
    expect((await preview(other, b, choice)).statusCode).toBe(404);
    expect((await decide(other, b.batchId, [fill(b, FILL_COLUMN, "EUR")])).statusCode).toBe(404);
    // Another space's file under one's own batch.
    const mixed = { batchId: own.batchId, fileId: b.fileId };
    expect((await preview(other, mixed, choice)).statusCode).toBe(404);
    expect((await decide(other, own.batchId, [fill(b, FILL_COLUMN, "EUR")])).statusCode).toBe(422);
    const { rows } = await db.owner.query(
      "SELECT 1 FROM import_sessions.decisions WHERE batch_id = ANY($1::uuid[])",
      [[b.batchId, own.batchId]],
    );
    expect(rows).toEqual([]);
  });

  it("IMP-05@main-flows FR 12 (sec2482): an applied batch takes no other choice, and two choices at once leave one whole", async () => {
    const space = await newSpace();
    const b = await parsed(space, STATEMENT, space.uah);
    const both = await Promise.all(
      ["EUR", "UAH"].map((currency) => decide(space, b.batchId, [fill(b, FILL_COLUMN, currency)])),
    );
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    const { rows } = await db.owner.query<{ currency: string }>(
      "SELECT decision->>'currency' AS currency FROM import_sessions.decisions WHERE batch_id = $1",
      [b.batchId],
    );
    expect(rows).toHaveLength(1);
    expect((await decide(space, b.batchId, [fill(b, FILL_COLUMN, "UAH"), ...leave(b)])).statusCode).toBe(200);
    expect((await apply(space, b)).statusCode).toBe(200);
    const before = await written(space);
    expect((await decide(space, b.batchId, [fill(b, FILL_COLUMN, "EUR")])).statusCode).toBe(409);
    expect(await written(space)).toEqual(before);
  });
});

describe("IMP-05@main-flows (#2485): the same rows filled from another column or in another currency", () => {
  /** STATEMENT with one more spare column «Value two», put before «SUM in EUR», its figures doubled. */
  const WIDE = Buffer.from(
    STATEMENT.toString("utf8")
      .trimEnd()
      .split("\r\n")
      .map((line, i) => {
        const cells = line.split(";");
        const eur = cells[FILL_COLUMN - 1]!;
        cells.splice(
          FILL_COLUMN - 1,
          0,
          i === 0 ? "Value two" : eur === "—" ? eur : new Decimal(eur).times(2).toFixed(2),
        );
        return cells.join(";");
      })
      .join("\r\n") + "\r\n",
  );
  /** Other bytes, the same operations. */
  const COPY = Buffer.concat([STATEMENT, Buffer.from("\r\n")]);

  /** The statement into `accountId`, filled in `currency`, the two unreadable rows left out. */
  async function chosen(space: Space, bytes: Buffer, currency: string, accountId = space.uah) {
    const b = await parsed(space, bytes, accountId);
    const account = accountsOf.get(`${space.householdId}/${accountId}`)!;
    const has = account.subaccounts.some((s) => s.currency === currency);
    const sent = await decide(space, b.batchId, [
      fill(b, FILL_COLUMN, currency),
      ...(has ? [] : [{ ...addEur(space, b), accountId, addCurrencies: [currency] }]),
      ...[5, 6].map((row) => ({ kind: "row", fileId: b.fileId, row, action: "exclude" })),
    ]);
    expect(sent.statusCode, sent.body).toBe(200);
    return b;
  }

  async function apply(space: Space, b: { batchId: string }) {
    const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(res.statusCode, res.body).toBe(200);
  }

  async function duplicates(space: Space, b: { batchId: string; fileId: string }) {
    const res = await call(space, "GET", fileUrl(b, "duplicates"));
    expect(res.statusCode, res.body).toBe(200);
    return (res.json().items as { row: number; kind: string }[])
      .filter((r) => r.row === 3 || r.row === 4)
      .map((r) => [r.row, r.kind]);
  }

  /** Which of the rows 3 and 4 in the preview «імпортувати все одно» would really write. */
  async function importable(space: Space, b: { batchId: string; fileId: string }) {
    const res = await call(space, "GET", fileUrl(b, "duplicates"));
    expect(res.statusCode, res.body).toBe(200);
    return (res.json().items as { row: number; importable?: true }[])
      .filter((r) => r.row === 3 || r.row === 4)
      .map((r) => [r.row, r.importable === true]);
  }

  /** The first import: rows 3 and 4 filled from «SUM in EUR» in EUR. */
  async function first(space: Space) {
    const b = await chosen(space, STATEMENT, "EUR");
    await apply(space, b);
    return { b, rows: await written(space) };
  }

  const BOTH = [
    [3, "duplicate"],
    [4, "duplicate"],
  ];

  it.each([
    ["another currency", COPY, "USD"],
    ["another column", WIDE, "EUR"],
  ])(
    "IMP-05@main-flows FR 12, AC13: %s — shown before the apply, nothing written",
    async (_name, bytes, currency) => {
      const space = await newSpace();
      const { rows } = await first(space);
      const again = await chosen(space, bytes, currency);
      expect(await duplicates(space, again)).toEqual(BOTH);
      await apply(space, again);
      expect(await written(space)).toEqual(rows);
    },
  );

  it.each([
    ["a changed copy, another currency", COPY, "USD", true],
    ["a changed copy, the same currency", COPY, "EUR", false],
    ["the very same file, another currency", STATEMENT, "USD", true],
    ["the very same file, the same currency", STATEMENT, "EUR", false],
  ])(
    "IMP-05@main-flows FR 12, AC13 (#2545): %s — the preview says whether «імпортувати все одно» would write the held row",
    async (_name, bytes, currency, would) => {
      const space = await newSpace();
      await first(space);
      const again = await chosen(space, bytes, currency);
      expect(await importable(space, again)).toEqual([
        [3, would],
        [4, would],
      ]);
      // A consented row is held no more; «include» takes the consent back.
      const row = { kind: "row", fileId: again.fileId, row: 3 };
      expect((await decide(space, again.batchId, [{ ...row, action: "import-anyway" }])).statusCode).toBe(
        200,
      );
      expect(await importable(space, again)).toEqual(
        would
          ? [[4, true]]
          : [
              [3, false],
              [4, false],
            ],
      );
      expect((await decide(space, again.batchId, [{ ...row, action: "include" }])).statusCode).toBe(200);
      expect(await importable(space, again)).toEqual([
        [3, would],
        [4, would],
      ]);
    },
  );

  it("IMP-05@main-flows FR 12, AC13 (#2545): of two equal rows of the same file with one transaction recorded neither is offered — one alone would write nothing", async () => {
    const space = await newSpace();
    const b = await chosen(space, TWICE, "USD");
    const out = { kind: "row", fileId: b.fileId, row: 4, action: "exclude" };
    expect((await decide(space, b.batchId, [out])).statusCode).toBe(200);
    await apply(space, b);
    const again = await chosen(space, TWICE, "USD");
    expect(await importable(space, again)).toEqual([
      [3, false],
      [4, false],
    ]);
  });

  it("IMP-05@main-flows FR 12, AC13: «імпортувати все одно» writes that one row; the same choice again stays silent", async () => {
    const space = await newSpace();
    const { rows } = await first(space);
    const again = await chosen(space, COPY, "USD");
    const anyway = { kind: "row", fileId: again.fileId, row: 3, action: "import-anyway" };
    const sent = await decide(space, again.batchId, [anyway]);
    expect(sent.statusCode, sent.body).toBe(200);
    expect(await duplicates(space, again)).toEqual([[4, "duplicate"]]);
    await apply(space, again);
    const after = await written(space);
    expect(after).toHaveLength(rows.length + 1);
    expect(after).toEqual(expect.arrayContaining([...rows, { row: 3, amount: "-5", currency: "USD" }]));

    const same = await chosen(space, Buffer.concat([COPY, Buffer.from("\r\n")]), "EUR");
    expect(await duplicates(space, same)).toEqual(BOTH);
    await apply(space, same);
    expect(await written(space)).toEqual(after);
  });

  it("IMP-05@main-flows FR 12, AC13: the very same file in another currency — «імпортувати все одно» writes that one row, the other stays «уже імпортовано»", async () => {
    const space = await newSpace();
    const { b, rows } = await first(space);
    const again = await chosen(space, STATEMENT, "USD");
    const held = await duplicates(space, again);
    expect(held).toEqual([
      [3, "already-imported"],
      [4, "already-imported"],
    ]);
    const anyway = { kind: "row", fileId: again.fileId, row: 3, action: "import-anyway" };
    expect((await decide(space, again.batchId, [anyway])).statusCode).toBe(200);
    expect(await duplicates(space, again)).toEqual([[4, "already-imported"]]);
    await apply(space, again);
    const after = await written(space);
    expect(after).toHaveLength(rows.length + 1);
    expect(after).toEqual(expect.arrayContaining([...rows, { row: 3, amount: "-5", currency: "USD" }]));

    // The cancel of the first import brings back the other row only: the consented one is written already.
    const undone = await call(space, "POST", `/v1/import/batches/${b.batchId}/rollback`, { mode: "all" });
    expect(undone.statusCode, undone.body).toBe(200);
    await restore(space.householdId);
    const { rows: live } = await db.owner.query<{ row: number; currency: string }>(
      `SELECT import_row AS row, currency FROM transactions.transactions
        WHERE household_id = $1 AND rolled_back_at IS NULL AND import_row IN (3, 4) ORDER BY import_row`,
      [space.householdId],
    );
    expect(live).toEqual([
      { row: 3, currency: "USD" },
      { row: 4, currency: "USD" },
    ]);
  });

  /** STATEMENT whose row 4 is the operation of row 3 once more: the same date, text, balance and filler. */
  const TWICE = Buffer.from(
    STATEMENT.toString("utf8")
      .split("\r\n")
      .map((line, i, all) => (i === 3 ? all[2]! : line))
      .join("\r\n"),
  );
  /** The rows 3 and 4 in the space now (not rolled back). */
  async function live(space: Space) {
    const { rows } = await db.owner.query<{ row: number; currency: string }>(
      `SELECT import_row AS row, currency FROM transactions.transactions
        WHERE household_id = $1 AND rolled_back_at IS NULL AND import_row IN (3, 4) ORDER BY currency, import_row`,
      [space.householdId],
    );
    return rows.map((r) => `${r.row} ${r.currency}`);
  }
  async function undo(space: Space, b: { batchId: string }) {
    const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/rollback`, { mode: "all" });
    expect(res.statusCode, res.body).toBe(200);
    await restore(space.householdId);
  }

  it.each([
    [3, 4],
    [4, 3],
  ])(
    "IMP-05@main-flows FR 12, AC13: of two equal rows of the same file row %i is consented — one more is written, and the cancel of the first import brings row %i back",
    async (yes, no) => {
      const space = await newSpace();
      const b = await chosen(space, TWICE, "EUR");
      await apply(space, b);
      const again = await chosen(space, TWICE, "USD");
      const anyway = { kind: "row", fileId: again.fileId, row: yes, action: "import-anyway" };
      expect((await decide(space, again.batchId, [anyway])).statusCode).toBe(200);
      expect(await duplicates(space, again)).toEqual([[no, "already-imported"]]);
      await apply(space, again);
      expect(await live(space)).toEqual(["3 EUR", "4 EUR", `${yes} USD`]);
      await undo(space, b);
      expect(await live(space)).toEqual(["3 USD", "4 USD"]);
    },
  );

  it.each(["filled", "ordinary"])(
    "IMP-05@main-flows FR 12, AC13, IMP-16 FR 7: the later statement has one more equal operation (%s rows) — the cancel of the first import brings the held one back",
    async (kind) => {
      const space = await newSpace();
      const filled = kind === "filled";
      // No printed balance; the ordinary pair is «Обід» of the row 7.
      const lines = TWICE.toString("utf8")
        .trimEnd()
        .split("\r\n")
        .map((line, i, all) => (!filled && (i === 2 || i === 3) ? all[6]! : line))
        .filter((_, i) => filled || i !== 6)
        .map((line) => line.split(";").toSpliced(6, 1).join(";"));
      const run = async (part: readonly string[], currency: string) => {
        const b = await parsed(space, Buffer.from(part.join("\r\n") + "\r\n"), space.uah);
        const sent = await decide(space, b.batchId, [
          ...(filled
            ? [fill(b, FILL_COLUMN, currency), { ...addEur(space, b), addCurrencies: [currency] }]
            : []),
          ...part.flatMap((line, i) =>
            /Таксі|Кіно/.test(line) ? [{ kind: "row", fileId: b.fileId, row: i + 1, action: "exclude" }] : [],
          ),
        ]);
        expect(sent.statusCode, sent.body).toBe(200);
        await apply(space, b);
        return b;
      };
      const b = await run(
        lines.filter((_, i) => i !== 3),
        "EUR",
      );
      await run(lines, "USD");
      await undo(space, b);
      expect(await live(space)).toEqual(filled ? ["3 USD", "4 USD"] : ["3 UAH", "4 UAH"]);
    },
  );

  it("IMP-05@main-flows FR 12, AC13 (sec2530): the consented row of the very same file is written once — a retry of an interrupted apply and a third import with consent write nothing more", async () => {
    const space = await newSpace();
    const { rows } = await first(space);
    const consented = async () => {
      const b = await chosen(space, STATEMENT, "USD");
      const anyway = { kind: "row", fileId: b.fileId, row: 3, action: "import-anyway" };
      expect((await decide(space, b.batchId, [anyway])).statusCode).toBe(200);
      return b;
    };
    const again = await consented();
    await apply(space, again);
    const all = [...rows, { row: 3, amount: "-5", currency: "USD" }];
    const expectOnce = async () => {
      const now = await written(space);
      expect(now).toHaveLength(all.length);
      expect(now).toEqual(expect.arrayContaining(all));
    };
    await expectOnce();

    // Interrupted after the write: the transactions are in the books, the batch's result is not stored.
    const gone = await db.owner.query(`DELETE FROM import_sessions.batch_applications WHERE batch_id = $1`, [
      again.batchId,
    ]);
    expect(gone.rowCount).toBe(1);
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'needs-review' WHERE id = $1`, [
      again.batchId,
    ]);
    await apply(space, again);
    await expectOnce();

    const third = await consented();
    expect(await duplicates(space, third)).toEqual([
      [3, "duplicate"],
      [4, "already-imported"],
    ]);
    await apply(space, third);
    await expectOnce();
  });

  it("IMP-05@main-flows FR 12, AC13, IMP-16 FR 7 (sec2530): the restore of two equal rows run again writes nothing twice, with the record of one or of both lost", async () => {
    const space = await newSpace();
    const b = await chosen(space, TWICE, "EUR");
    await apply(space, b);
    const again = await chosen(space, TWICE, "USD");
    await apply(space, again);
    await undo(space, b);
    expect(await live(space)).toEqual(["3 USD", "4 USD"]);
    for (const lost of [[], [4], [3], [3, 4]]) {
      // The transactions are committed, the job's own marks are not.
      const { rowCount } = await db.owner.query(
        `UPDATE import_sessions.skipped_rows SET restored_at = NULL WHERE batch_id = $1 AND row_number = ANY($2::int[])`,
        [again.batchId, lost],
      );
      expect(rowCount).toBe(lost.length);
      await db.owner.query(
        `UPDATE import_sessions.jobs SET state = 'queued', attempts = 0
          WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
        [space.householdId],
      );
      await restore(space.householdId);
      expect(await live(space), String(lost)).toEqual(["3 USD", "4 USD"]);
    }
  });

  it("IMP-05@main-flows FR 12, AC13 (#2545): «Перевернути знак» of the group stays with a row imported anyway", async () => {
    const space = await newSpace();
    // A column of one sign only: the direction of its figures is the person's to confirm.
    const oneWay = Buffer.from(STATEMENT.toString("utf8").replace(";7.00;", ";-7.00;"));
    const run = async (bytes: Buffer, currency: string, anyway: readonly number[]) => {
      const b = await chosen(space, bytes, currency);
      const sent = await decide(space, b.batchId, [
        { kind: "group", fileId: b.fileId, group: "review", action: "flip-sign" },
        ...anyway.map((row) => ({ kind: "row", fileId: b.fileId, row, action: "import-anyway" })),
      ]);
      expect(sent.statusCode, sent.body).toBe(200);
      await apply(space, b);
      return written(space);
    };
    const first = await run(oneWay, "EUR", []);
    const flipped = first.filter((r) => r.row === 3 || r.row === 4);
    expect(flipped.map((r) => r.amount)).toEqual(["5", "7"]);
    const after = await run(Buffer.concat([oneWay, Buffer.from("\r\n")]), "USD", [3]);
    expect(after).toHaveLength(first.length + 1);
    expect(after).toContainEqual({ row: 3, amount: "5", currency: "USD" });
  });

  /** Rows 3 and 4: one operation, once with its amount (an ordinary row) and once without (a filled one). */
  const beside = (ordinaryFirst: boolean) => {
    const [header, coffee, book, , , , lunch] = STATEMENT.toString("utf8")
      .split("\r\n")
      .map((line) => line.split(";").toSpliced(6, 1));
    const ordinary = book!.toSpliced(1, 2, "-5.00", "-5.00");
    const pair = ordinaryFirst ? [ordinary, book!] : [book!, ordinary];
    return Buffer.from([header!, coffee!, ...pair, lunch!].map((c) => c.join(";")).join("\r\n") + "\r\n");
  };

  it.each([
    ["the very same file", true],
    ["the very same file", false],
    ["a changed copy", true],
    ["a changed copy", false],
  ])(
    "IMP-05@main-flows FR 12, AC13 (#2545): %s, the ordinary row first: %s — the consented row equal to it is written, and only once",
    async (name, ordinaryFirst) => {
      const space = await newSpace();
      const file = beside(ordinaryFirst);
      const [filledRow, ordinaryRow] = ordinaryFirst ? [4, 3] : [3, 4];
      const run = async (bytes: Buffer, currency: string, consent: boolean) => {
        const b = await parsed(space, bytes, space.uah);
        const sent = await decide(space, b.batchId, [
          fill(b, FILL_COLUMN, currency),
          ...(currency === "EUR" ? [{ ...addEur(space, b), addCurrencies: [currency] }] : []),
          ...(consent ? [{ kind: "row", fileId: b.fileId, row: filledRow, action: "import-anyway" }] : []),
        ]);
        expect(sent.statusCode, sent.body).toBe(200);
        await apply(space, b);
      };
      await run(file, "EUR", false);
      const first = await written(space);
      const copy = (n: number) =>
        name === "a changed copy" ? Buffer.concat([file, Buffer.from("\r\n".repeat(n))]) : file;
      await run(copy(1), "UAH", true);
      const all = [...first, { row: filledRow, amount: "-5", currency: "UAH" }];
      const expectAll = async () => {
        const now = await written(space);
        expect(now).toHaveLength(all.length);
        expect(now).toEqual(expect.arrayContaining(all));
      };
      await expectAll();
      expect(first).toContainEqual({ row: ordinaryRow, amount: "-5", currency: "UAH" });
      await run(copy(2), "UAH", true);
      await expectAll();
    },
  );

  it("IMP-05@main-flows FR 12, AC13 (#2545): a changed copy with two equal filled rows, one recorded — no consent is offered that would only push the other one out", async () => {
    const space = await newSpace();
    const b = await chosen(space, TWICE, "USD");
    const out = { kind: "row", fileId: b.fileId, row: 4, action: "exclude" };
    expect((await decide(space, b.batchId, [out])).statusCode).toBe(200);
    await apply(space, b);
    const again = await chosen(space, Buffer.concat([TWICE, Buffer.from("\r\n")]), "USD");
    const shown = await importable(space, again);
    expect(shown).toContainEqual([3, false]);
    expect(shown).not.toContainEqual([expect.anything(), true]);
    await apply(space, again);
    expect(await live(space)).toEqual(["3 USD", "4 USD"]);
  });

  it.each([true, false])(
    "IMP-05@main-flows FR 12, AC13 (#2545): a changed copy in another currency, the ordinary row first: %s — nothing twice without consent, and the filled row is the one offered",
    async (ordinaryFirst) => {
      const space = await newSpace();
      const file = beside(ordinaryFirst);
      const [filledRow, ordinaryRow] = ordinaryFirst ? [4, 3] : [3, 4];
      const open = async (bytes: Buffer, currency: string) => {
        const b = await parsed(space, bytes, space.uah);
        const sent = await decide(space, b.batchId, [
          fill(b, FILL_COLUMN, currency),
          ...(currency === "EUR" ? [addEur(space, b)] : []),
        ]);
        expect(sent.statusCode, sent.body).toBe(200);
        return b;
      };
      await apply(space, await open(file, "EUR"));
      const first = await written(space);
      const again = await open(Buffer.concat([file, Buffer.from("\r\n")]), "UAH");
      const shown = await importable(space, again);
      expect(shown).toHaveLength(2);
      expect(shown).toEqual(
        expect.arrayContaining([
          [filledRow, true],
          [ordinaryRow, false],
        ]),
      );
      await apply(space, again);
      expect(await written(space)).toEqual(first);
    },
  );

  it("IMP-05@main-flows FR 12, AC13: «імпортувати все одно» is no decision for a row nothing can fill", async () => {
    const space = await newSpace();
    const b = await parsed(space, STATEMENT, space.uah);
    const res = await decide(space, b.batchId, [
      { kind: "row", fileId: b.fileId, row: 6, action: "import-anyway" },
    ]);
    expect(res.statusCode, res.body).toBe(422);
  });

  it("IMP-05@main-flows FR 12, AC13: the cancel of the first import brings the rows back once", async () => {
    const space = await newSpace();
    const { b } = await first(space);
    const again = await chosen(space, COPY, "USD");
    await apply(space, again);
    const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/rollback`, { mode: "all" });
    expect(res.statusCode, res.body).toBe(200);
    const live = async () =>
      (
        await db.owner.query<{ row: number; amount: string; currency: string }>(
          `SELECT import_row AS row, amount::float8::text AS amount, currency FROM transactions.transactions
            WHERE household_id = $1 AND import_batch_id = $2 AND rolled_back_at IS NULL
              AND import_row IN (3, 4) ORDER BY import_row`,
          [space.householdId, again.batchId],
        )
      ).rows;
    expect(await live()).toEqual([]);
    const restored = [
      { row: 3, amount: "-5", currency: "USD" },
      { row: 4, amount: "7", currency: "USD" },
    ];
    await restore(space.householdId);
    expect(await live()).toEqual(restored);
    // #1802: the wallet the restore made is recorded for the later batch, so its own cancel takes it back.
    const made = await db.databases
      .for("import-sessions")
      .inHousehold(space.householdId, (q) => addedWalletsTx(q).addedWallets(again.batchId, 10));
    expect(made.map((w) => w.currency)).toContain("USD");
    await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'queued', attempts = 0
        WHERE household_id = $1 AND name = 'import-sessions.restore-skipped'`,
      [space.householdId],
    );
    await restore(space.householdId);
    expect(await live()).toEqual(restored);
  });

  it("IMP-05@main-flows FR 12, AC13: another account's and another space's choices do not matter", async () => {
    const other = await newSpace();
    await first(other);
    const space = await newSpace();
    const { b } = await first(space);
    const facts = (householdId: string) =>
      db.databases
        .for("import-sessions")
        .inHousehold(householdId, (q) => applicationsTx(q).filledBefore(randomUUID()));
    expect(await facts(space.householdId)).toEqual([{ batchId: b.batchId, currency: "EUR" }]);

    const second = randomUUID();
    accountsOf.set(`${space.householdId}/${second}`, {
      accountId: second,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "UAH", ledgerAccountId: randomUUID() }],
    });
    const again = await chosen(space, COPY, "USD", second);
    expect(await duplicates(space, again)).toEqual([]);
  });

  /** STATEMENT with the bank's status column: `status` for the rows 3 and 4. */
  const withStatus = (status: string, end = "") =>
    Buffer.from(
      STATEMENT.toString("utf8")
        .trimEnd()
        .split("\r\n")
        .map((line, i) => `${line};${i === 0 ? "Статус" : i === 2 || i === 3 ? status : "Виконано"}`)
        .join("\r\n") +
        "\r\n" +
        end,
    );

  it.each(["В обробці", "Виконано"])(
    "IMP-05@main-flows FR 12, AC13 (sec2530): recorded as «В обробці», now «%s» in another currency — shown before the apply, nothing written twice",
    async (status) => {
      const space = await newSpace();
      await apply(space, await chosen(space, withStatus("В обробці"), "EUR"));
      const { rows: origin } = await db.owner.query<{ bank_status: string | null }>(
        "SELECT bank_status FROM transactions.transactions WHERE household_id = $1 AND import_row = 3",
        [space.householdId],
      );
      expect(origin).toEqual([{ bank_status: "processing" }]);
      const rows = await written(space);
      const again = await chosen(space, withStatus(status, "\r\n"), "USD");
      expect(await duplicates(space, again)).toEqual(BOTH);
      await apply(space, again);
      expect(await written(space)).toEqual(rows);
    },
  );

  it("IMP-05@main-flows FR 12, AC13 (sec2530): a filled transaction merged into another one is not written again in another currency", async () => {
    const space = await newSpace();
    const { rows } = await first(space);
    await db.owner.query(
      `UPDATE transactions.transactions t SET hidden = true, merged_into =
         (SELECT id FROM transactions.transactions k WHERE k.household_id = t.household_id AND k.import_row = 7)
        WHERE household_id = $1 AND import_row = 3`,
      [space.householdId],
    );
    const again = await chosen(space, COPY, "USD");
    expect(await duplicates(space, again)).toEqual(BOTH);
    await apply(space, again);
    expect(await written(space)).toEqual(rows);
  });

  it("IMP-05@main-flows FR 12 (sec2530): a typed amount is the person's own, never held by an earlier choice", async () => {
    const space = await newSpace();
    const { rows } = await first(space);
    const again = await chosen(space, COPY, "USD");
    const fields = { amount: "-8.00", currency: "EUR" };
    const sent = await decide(space, again.batchId, [
      { kind: "row-fields", fileId: again.fileId, row: 3, fields },
    ]);
    expect(sent.statusCode, sent.body).toBe(200);
    expect(await duplicates(space, again)).toEqual([[4, "duplicate"]]);
    await apply(space, again);
    const after = await written(space);
    expect(after).toHaveLength(rows.length + 1);
    expect(after).toEqual(expect.arrayContaining([{ row: 3, amount: "-8", currency: "EUR" }]));
  });

  it("IMP-05@main-flows FR 12, AC13 (sec2530): the cancel of the first of three imports brings the rows back in one of the others only; a batch's own and a cancelled choice do not count", async () => {
    const space = await newSpace();
    const { b } = await first(space);
    const filledBefore = (batchId: string) =>
      db.databases
        .for("import-sessions")
        .inHousehold(space.householdId, (q) => applicationsTx(q).filledBefore(batchId));
    expect(await filledBefore(b.batchId)).toEqual([]);
    const second = await chosen(space, COPY, "USD");
    await apply(space, second);
    const third = await chosen(space, Buffer.concat([COPY, Buffer.from("\r\n")]), "PLN");
    await apply(space, third);
    const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/rollback`, { mode: "all" });
    expect(res.statusCode, res.body).toBe(200);
    expect((await filledBefore(randomUUID())).map((f) => f.currency).sort()).toEqual(["PLN", "USD"]);
    await restore(space.householdId);
    const { rows } = await db.owner.query<{ row: number }>(
      `SELECT import_row AS row FROM transactions.transactions
        WHERE household_id = $1 AND rolled_back_at IS NULL AND import_row IN (3, 4) ORDER BY 1`,
      [space.householdId],
    );
    expect(rows.map((r) => r.row)).toEqual([3, 4]);
  });

  it.each([
    ["with", true],
    ["without", false],
  ])(
    "IMP-05@main-flows FR 12 (sec2530): an account left with one wallet — the restore makes another %s the later batch's «+ додати ще валюту» only, and records it",
    async (_name, decided) => {
      const space = await newSpace();
      const { b } = await first(space);
      const again = await chosen(space, COPY, "USD");
      await apply(space, again);
      const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/rollback`, { mode: "all" });
      expect(res.statusCode, res.body).toBe(200);
      if (!decided)
        await db.owner.query(
          "DELETE FROM import_sessions.decisions WHERE batch_id = $1 AND decision->>'kind' = 'file-account'",
          [again.batchId],
        );
      // The cancel took the EUR wallet of the first import back.
      const key = `${space.householdId}/${space.uah}`;
      const account = accountsOf.get(key)!;
      accountsOf.set(key, { ...account, subaccounts: account.subaccounts.slice(0, 1) });
      await restore(space.householdId);
      const { rows } = await db.owner.query<{ row: number }>(
        `SELECT import_row AS row FROM transactions.transactions
          WHERE household_id = $1 AND import_batch_id = $2 AND rolled_back_at IS NULL AND import_row IN (3, 4)
          ORDER BY 1`,
        [space.householdId, again.batchId],
      );
      const made = await db.databases
        .for("import-sessions")
        .inHousehold(space.householdId, (q) => addedWalletsTx(q).addedWallets(again.batchId, 10));
      expect(rows.map((r) => r.row)).toEqual(decided ? [3, 4] : []);
      expect(made.map((w) => w.currency)).toEqual(decided ? ["USD"] : []);
      expect(accountsOf.get(key)!.subaccounts.map((w) => w.currency)).toEqual(
        decided ? ["UAH", "USD"] : ["UAH"],
      );
    },
  );

  it("IMP-05@main-flows FR 12: ordinary rows are judged as before; an apply interrupted after its write still counts", async () => {
    const space = await newSpace();
    const { b, rows } = await first(space);
    // The bank prints an amount of its own for row 3: an ordinary row, never held back by the earlier choice.
    const printed = Buffer.from(
      STATEMENT.toString("utf8").replace("16.03.2026;;;", "16.03.2026;-9.00;-9.00;"),
    );
    const ordinary = await parsed(space, printed, space.uah);
    expect(await duplicates(space, ordinary)).not.toContainEqual([3, "duplicate"]);
    await db.owner.query(
      `UPDATE import_sessions.batch_applications SET in_progress = true WHERE batch_id = $1`,
      [b.batchId],
    );
    const again = await chosen(space, COPY, "USD");
    expect(await duplicates(space, again)).toEqual(BOTH);
    expect(await written(space)).toEqual(rows);
  });

  it.each([true, false])(
    "IMP-05@main-flows FR 12, AC12 (sec2568): the ordinary row left out of the first import (it stands first: %s) — the equal filled row, recorded with the same choice, is not offered and not written again",
    async (ordinaryFirst) => {
      const space = await newSpace();
      const [ordinary, filled] = ordinaryFirst ? [3, 4] : [4, 3];
      const run = async (row: number, action: string) => {
        const b = await parsed(space, beside(ordinaryFirst), space.uah);
        const sent = await decide(space, b.batchId, [
          fill(b, FILL_COLUMN, "UAH"),
          { kind: "row", fileId: b.fileId, row, action },
        ]);
        expect(sent.statusCode, sent.body).toBe(200);
        await apply(space, b);
        return written(space);
      };
      const first = await run(ordinary, "exclude");
      expect(first).toHaveLength(3);
      expect(await run(filled, "import-anyway")).toEqual(first);
    },
  );
});
