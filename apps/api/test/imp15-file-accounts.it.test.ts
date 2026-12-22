import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import type { StatementChecks } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { csv } from "../src/modules/file-storage/synthetic-files.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportSessionsReview,
  createImportSessionsServices,
} from "../src/modules/import-sessions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-15@main-flows FR 2, FR 3 (G2 part 2), the module `import-sessions` on a real PostgreSQL through the real API:
 * the «Рахунки» step's rows, the decisions on the accounts of a file with several, and the ownership of every account
 * id the client sends (an account of another space, an unknown one and a closed one are refused alike). The parse step
 * is recorded through `createImportSessionsReview`, as in the IMP-05 test. Every file and name is synthetic.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let app: ReturnType<typeof buildServer>;
let keys: SpaceKeys;
let review: ReturnType<typeof createImportSessionsReview>;
const flags = fakeFlags();

const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};
function openAccount(space: { householdId: string }, status: "active" | "closed" = "active"): string {
  const id = randomUUID();
  accountsOf.set(`${space.householdId}/${id}`, {
    accountId: id,
    kind: "current",
    status,
    subaccounts: [{ subaccountId: randomUUID(), currency: "UAH", ledgerAccountId: randomUUID() }],
  });
  return id;
}

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST" | "DELETE", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(scoped ? { role: "viewer", scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

/** A batch with one accepted synthetic CSV; returns the batch's and the batch file's ids. */
async function batchWithFile(space: Space, count = 1): Promise<{ batchId: string; fileIds: string[] }> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const parts = Array.from({ length: count }, (_, i) =>
    Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="vypyska-${i}.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      csv(),
      Buffer.from("\r\n"),
    ]),
  );
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]),
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileIds: (res.json().files as { id: string }[]).map((f) => f.id) };
}

async function setState(batchId: string, state: string): Promise<void> {
  await db.owner.query(`UPDATE import_sessions.batches SET state = $2 WHERE id = $1`, [batchId, state]);
}

const ACCOUNT = "00000000-0000-4000-8000-00000000ac01";

/** Records each file's checks as the parse step will (the batch «в обробці»), then marks the batch «розібрано». */
async function parsed(
  space: Space,
  batch: { batchId: string; fileIds: string[] },
  checks: StatementChecks | readonly StatementChecks[],
  extra: { accountId?: string | null; currency?: string | null; suggestedAccountId?: string } = {},
): Promise<void> {
  await setState(batch.batchId, "processing");
  for (const [i, fileId] of batch.fileIds.entries())
    await review.record(space.householdId, {
      actorId: space.accountId,
      batchId: batch.batchId,
      batchFileId: fileId,
      account: {
        id: extra.accountId === undefined ? ACCOUNT : extra.accountId,
        currency: extra.currency === undefined ? "EUR" : extra.currency,
      },
      ...(extra.suggestedAccountId ? { suggestedAccountId: extra.suggestedAccountId } : {}),
      checks: Array.isArray(checks) ? checks[i]! : (checks as StatementChecks),
    });
  await setState(batch.batchId, "parsed");
}

function checks(over: Partial<StatementChecks> = {}): StatementChecks {
  return {
    currency: "EUR",
    figures: {
      opening: null,
      closing: null,
      debitTotal: null,
      creditTotal: null,
      operations: null,
      period: null,
      currency: null,
      rows: [],
    },
    controls: [],
    bounds: {
      start: "2026-03-01",
      end: "2026-03-31",
      opening: "1000.00",
      closing: "1440.00",
      currency: "EUR",
    },
    account: { status: "match", reasons: [] },
    signs: {
      rows: [1, 2].map((row) => ({
        row,
        basis: "balance-chain" as const,
        confidence: 0.95,
        confirmed: true,
      })),
      unconfirmed: [],
      card: null,
    },
    clarifications: [],
    flags: [],
    ...over,
  };
}

const readiness = (space: Space, batchId: string) =>
  call(space, "GET", `/v1/import/batches/${batchId}/readiness`);
const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });

async function count(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
}

beforeAll(async () => {
  db = await setupRealModules(6);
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
  review = createImportSessionsReview({
    db: db.databases.for("import-sessions"),
    audit,
    now: clock.now,
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags,
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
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

const several = (source: "column" | "wide" = "column") =>
  checks({
    accounts: {
      source,
      unassigned: 0,
      accounts: ["Моно", "Готівка"].map((name, i) => ({
        key: `a${i}`,
        name,
        source,
        currency: "UAH",
        period: { from: "2026-03-01", to: "2026-03-31" },
        rowCount: 3,
      })),
    },
  });
const choose = (fileId: string, account: string, accountId: string) => ({
  kind: "file-account",
  fileId,
  account,
  action: "existing",
  accountId,
});

describe("IMP-15@main-flows FR 3: every account id of a decision belongs to the space", () => {
  it("IMP-15@main-flows FR 3: an account of another space, an unknown one and a closed one are refused alike, and nothing of the batch is stored", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const batch = await batchWithFile(space);
    await parsed(space, batch, several());
    const theirs = openAccount(stranger);
    const closed = openAccount(space, "closed");
    for (const accountId of [theirs, randomUUID(), closed]) {
      const res = await decide(space, batch.batchId, [choose(batch.fileIds[0]!, "a0", accountId)]);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ code: "IMPORT_DECISION_INVALID", status: 422 });
    }
    expect(await count("import_sessions.decisions WHERE batch_id = $1", batch.batchId)).toBe(0);
    const own = await decide(space, batch.batchId, [choose(batch.fileIds[0]!, "a0", openAccount(space))]);
    expect(own.statusCode, own.body).toBe(200);
  });

  it("IMP-15@main-flows FR 3: a decision of another space's batch is not found, whatever the account", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const batch = await batchWithFile(space);
    await parsed(space, batch, several());
    const res = await decide(stranger, batch.batchId, [
      choose(batch.fileIds[0]!, "a0", openAccount(stranger)),
    ]);
    expect(res.statusCode, res.body).toBe(404);
  });
});

describe("IMP-15@main-flows FR 2, FR 3, AC7: the «Рахунки» step and the readiness", () => {
  it("IMP-15@main-flows FR 3: accounts without a decision keep the apply closed; once decided the file is ready", async () => {
    const space = await newSpace();
    const batch = await batchWithFile(space);
    await parsed(space, batch, several());
    const closed = (await readiness(space, batch.batchId)).json();
    expect(closed).toMatchObject({
      ready: false,
      codes: ["file-accounts"],
      refusals: [
        {
          code: "file-accounts",
          files: [{ fileId: batch.fileIds[0], accounts: ["a0", "a1"], wide: false, flags: [] }],
        },
      ],
    });
    const mine = openAccount(space);
    const res = await decide(space, batch.batchId, [
      choose(batch.fileIds[0]!, "a0", mine),
      { kind: "file-account", fileId: batch.fileIds[0], account: "a1", action: "merge", into: "a0" },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await readiness(space, batch.batchId)).json()).toMatchObject({ ready: true, refusals: [] });
  });

  it("IMP-15@main-flows FR 2: the step lists each account with its source, currency, period, rows and decision", async () => {
    const space = await newSpace();
    const batch = await batchWithFile(space);
    await parsed(space, batch, several());
    const mine = openAccount(space);
    await decide(space, batch.batchId, [choose(batch.fileIds[0]!, "a0", mine)]);
    const res = await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().accounts).toMatchObject([
      {
        name: "Моно",
        source: "column",
        currency: "UAH",
        rowCount: 3,
        decision: "existing",
        accountId: mine,
        awaitsConfirmation: false,
      },
      { name: "Готівка", source: "column", decision: null, accountId: null },
    ]);
  });

  it("IMP-15@main-flows AC8: the wide format's columns read «column» in the step, await confirmation, and a decision before it does not open «Перевірка»", async () => {
    const space = await newSpace();
    const batch = await batchWithFile(space);
    await parsed(space, batch, several("wide"));
    const file = batch.fileIds[0]!;
    const res = await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`);
    expect(
      res
        .json()
        .accounts.map((r: { source: string; awaitsConfirmation: boolean }) => [
          r.source,
          r.awaitsConfirmation,
        ]),
    ).toEqual([
      ["column", true],
      ["column", true],
    ]);
    // Both columns decided, but not confirmed: still closed.
    const stored = await decide(space, batch.batchId, [
      choose(file, "a0", openAccount(space)),
      choose(file, "a1", openAccount(space)),
    ]);
    expect(stored.statusCode, stored.body).toBe(200);
    expect((await readiness(space, batch.batchId)).json()).toMatchObject({
      ready: false,
      codes: ["file-accounts"],
    });
  });

  it("IMP-15@main-flows FR 7, AC9: a column taken out and the accounts confirmed — one row left, the file ready; the confirmation of a file with one account is refused", async () => {
    const space = await newSpace();
    const batch = await batchWithFile(space);
    await parsed(space, batch, several("wide"));
    const file = batch.fileIds[0]!;
    const done = await decide(space, batch.batchId, [
      { ...choose(file, "a0", openAccount(space)), name: "Моно нова" },
      { kind: "file-account", fileId: file, account: "a1", action: "skip" },
      { kind: "file-accounts-confirm", fileId: file },
    ]);
    expect(done.statusCode, done.body).toBe(200);
    const rows = (await call(space, "GET", `/v1/import/batches/${batch.batchId}/accounts`)).json().accounts;
    expect(rows).toMatchObject([{ name: "Моно нова", awaitsConfirmation: false, decision: "existing" }]);
    expect((await readiness(space, batch.batchId)).json()).toMatchObject({ ready: true });

    const one = await newSpace();
    const other = await batchWithFile(one);
    await parsed(one, other, several("column"));
    const refused = await decide(one, other.batchId, [
      { kind: "file-accounts-confirm", fileId: other.fileIds[0]! },
    ]);
    expect(refused.statusCode, refused.body).toBe(422);
  });

  it("IMP-15@main-flows FR 2: another space's batch has no step (404)", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const batch = await batchWithFile(space);
    await parsed(space, batch, several());
    expect((await call(stranger, "GET", `/v1/import/batches/${batch.batchId}/accounts`)).statusCode).toBe(
      404,
    );
  });
});
