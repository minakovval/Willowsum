import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesAccountMemory,
  createImportRecipesReader,
  type ImportRecipesAccountMemory,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
  type RememberedTable,
} from "../src/modules/import-sessions/index.ts";
import { parsePurpose } from "../src/modules/import-sessions/application/parse.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { exportedText, testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ENG-09: account memory written by «Застосувати» and offered for the open fields of a later file, on a real PostgreSQL
 * through the real API, workers and key. The engine's flag is the test's port. Every file here is invented.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-12-28T10:00:00Z");
const clock = { now: () => now };

const telemetry = testTelemetryForFile();
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let memory: ImportRecipesAccountMemory;
let app: ReturnType<typeof buildServer>;
/** The port of the new engine's flag, and whether the parse is wired to account memory at all. */
let on = true;
/** What the memory fails with after «Застосувати»; null — it works. */
let broken: Error | null = null;
const wired = true;
const searches: string[] = [];
const remembered: string[] = [];
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};
const parser = isolatedStatementParser();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
}

function addAccount(householdId: string): string {
  const id = randomUUID();
  accountsOf.set(`${householdId}/${id}`, {
    accountId: id,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return id;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId, eur: addAccount(householdId) };
}

const call = (space: Space, method: "GET" | "POST", url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

type EnginePort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readEngine"]>;
type BothPort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readBoth"]>;

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser,
  newEngine: () => Promise.resolve(on),
  ...(wired
    ? {
        accountMemory: {
          find: (...[householdId, accountId, table]: Parameters<ImportRecipesAccountMemory["find"]>) => {
            searches.push(accountId);
            return memory.find(householdId, accountId, table);
          },
        },
      }
    : {}),
  readEngine: (...[bytes, input, answers]: Parameters<EnginePort>) =>
    parser.readEngine(() => Promise.resolve(bytes), input, answers),
  readBoth: (...[bytes, statement, input, answers]: Parameters<BothPort>) =>
    parser.readBoth(() => Promise.resolve(bytes), statement, input, answers),
});

async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: parseModules(),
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

/** Dates that read two ways, so the order is asked; `state` adds a column of words no engine knows. */
const csv = (header: string, rows: readonly string[]) => Buffer.from([header, ...rows, ""].join("\r\n"));
const FIRST = csv("Date;Description;Amount", [
  "03.04.2026;Secretshop;-10.00",
  "05.04.2026;B;-5.00",
  "07.04.2026;C;100.00",
]);
const SECOND = csv("Date;Description;Amount", [
  "02.05.2026;D;-11.00",
  "04.05.2026;E;-6.00",
  "06.05.2026;F;90.00",
]);

interface Batch {
  readonly batchId: string;
  readonly fileId: string;
}

async function parsed(space: Space, bytes: Buffer, account = space.eur): Promise<Batch> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="invented.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  const fileId = (res.json().files as { id: string }[])[0]!.id;
  const parse = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: [{ fileId, accountId: account }],
  });
  expect(parse.statusCode, parse.body).toBe(200);
  await work(space.householdId);
  return { batchId, fileId };
}

const reading = (b: Batch) => `/v1/import/batches/${b.batchId}/files/${b.fileId}/reading`;

async function shown(space: Space, b: Batch) {
  const res = await call(space, "GET", reading(b));
  expect(res.statusCode, res.body).toBe(200);
  return res.json().reading as { parseId: string; open: { field: string; blocks: boolean }[] };
}

/** The sealed parse as stored, opened with the space's key. */
async function sealed(space: Space, b: Batch) {
  const { rows } = await db.owner.query<{ parse_id: string; rows_sealed: Buffer }>(
    `SELECT parse_id, rows_sealed FROM import_sessions.file_parses WHERE batch_file_id = $1`,
    [b.fileId],
  );
  const purpose = parsePurpose(b.fileId, rows[0]!.parse_id);
  const plain = (await keys.openBytes(space.householdId, purpose, rows[0]!.rows_sealed)).toString("utf8");
  return { plain, remembered: (JSON.parse(plain) as { remembered?: RememberedTable[] }).remembered };
}

async function answer(space: Space, b: Batch, set: unknown) {
  const { parseId } = await shown(space, b);
  const res = await call(space, "POST", `${reading(b)}/answers`, { parseId, set });
  expect(res.statusCode, res.body).toBe(200);
}

const apply = (space: Space, b: Batch) => call(space, "POST", `/v1/import/batches/${b.batchId}/apply`);

const formats = async (space: Space) =>
  (
    await db.owner.query(`SELECT * FROM import_recipes.account_formats WHERE household_id = $1`, [
      space.householdId,
    ])
  ).rows.length;

/** ENG-07@engine AC 16: these files print no balance, so the look is given before «Застосувати». */
async function look(space: Space, b: Batch) {
  const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/decisions`, {
    decisions: [{ fileId: b.fileId, kind: "rows-reviewed", parseId: (await shown(space, b)).parseId }],
  });
  expect(res.statusCode, res.body).toBe(200);
}

/** The first file answered and applied: the account now has a memory of it. */
async function taught(space: Space, bytes: Buffer, set: unknown) {
  const b = await parsed(space, bytes);
  await answer(space, b, set);
  await look(space, b);
  const res = await apply(space, b);
  expect(res.statusCode, res.body).toBe(200);
}

const ANSWER = {
  tables: {
    "1": {
      dateOrder: "dmy",
      roles: { amount: 2, balance: null },
      direction: [{ field: "table", value: "as-marked" }],
    },
  },
};

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  memory = createImportRecipesAccountMemory({
    db: db.databases.for("import-recipes"),
    keys,
    audit,
    clock,
    newId: randomUUID,
  });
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
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
            reparse: createImportParsePorts(parseModules()),
          },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
            newEngine: () => Promise.resolve(on),
            accountMemory: {
              remember: (...args: Parameters<ImportRecipesAccountMemory["remember"]>) => {
                remembered.push(args[1]);
                if (broken) return Promise.reject(broken);
                return memory.remember(...args);
              },
            },
          },
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ENG-09 account memory: isolation", () => {
  it("ENG-09 requirement EC-2: the same account id in another space is offered nothing, and its apply writes only its own", async () => {
    const a = await newSpace();
    await taught(a, FIRST, ANSWER);
    const b = await newSpace();
    accountsOf.set(`${b.householdId}/${a.eur}`, accountsOf.get(`${a.householdId}/${a.eur}`)!);
    const batch = await parsed(b, SECOND, a.eur);
    expect((await sealed(b, batch)).remembered).toBeUndefined();
    await answer(b, batch, ANSWER);
    await look(b, batch);
    expect((await apply(b, batch)).statusCode).toBe(200);
    expect([await formats(a), await formats(b)]).toEqual([1, 1]);
  });

  it("ENG-09 requirement EC-6: a file moved to another account keeps no hint of the first, and memory is written to the second", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    const other = addAccount(space.householdId);
    const b = await parsed(space, SECOND);
    expect((await sealed(space, b)).remembered).toBeDefined();
    const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/parse`, {
      files: [{ fileId: b.fileId, accountId: other }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    expect((await sealed(space, b)).remembered).toBeUndefined();
    await answer(space, b, ANSWER);
    expect((await sealed(space, b)).remembered).toBeUndefined();
    await look(space, b);
    const done = await apply(space, b);
    expect(done.statusCode, done.body).toBe(200);
    const { rows } = await db.owner.query(
      `SELECT account_id FROM import_recipes.account_formats WHERE household_id = $1 ORDER BY confirmed_at, id`,
      [space.householdId],
    );
    expect(rows.map((r) => r.account_id).sort()).toEqual([space.eur, other].sort());
  });

  it("ENG-09 requirement FR-14: no word, name or answer of the file is in the open columns, the queue or the audit", async () => {
    const space = await newSpace();
    const header = "Date;Description;Amount;Zzcolumn";
    const row = (d: string, i: number) => `${d};Shop ${i};-${i}.00;Zetta`;
    const b = await parsed(space, csv(header, [row("03.04.2026", 1), row("05.04.2026", 2)]));
    await answer(space, b, {
      tables: { "1": { ...ANSWER.tables["1"], states: [{ value: "Zetta", meaning: "passed" }] } },
    });
    await look(space, b);
    expect((await apply(space, b)).statusCode).toBe(200);
    expect(await formats(space)).toBe(1);
    const { rows: tables } = await db.owner.query<{ t: string }>(
      `SELECT format('%I.%I', table_schema, table_name) AS t FROM information_schema.tables
        WHERE table_type = 'BASE TABLE' AND table_schema IN ('import_recipes', 'import_sessions', 'audit')`,
    );
    const hits: string[] = [];
    for (const { t } of tables) {
      const { rows } = await db.owner.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM (SELECT (to_jsonb(r) - 'format_signature')::text AS x FROM ${t} r) q WHERE x ILIKE '%zzcolumn%' OR x ILIKE '%zetta%'
            OR x ILIKE '%' || encode('zzcolumn', 'hex') || '%' OR x ILIKE '%' || encode('Zetta', 'hex') || '%'`,
      );
      if (rows[0]!.n !== "0") hits.push(t);
    }
    expect(hits).toEqual([]);
  });

  it("ENG-09 requirement FR-1: with the flag gone off since the reading «Застосувати» tells memory nothing", async () => {
    const space = await newSpace();
    const b = await parsed(space, FIRST);
    await answer(space, b, ANSWER);
    remembered.length = 0;
    on = false;
    try {
      // ENG-08@engine AC 22: what the new engine read is not applied once the space is off it.
      const res = await apply(space, b);
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({
        code: "IMPORT_NOT_READY",
        errors: [{ path: "batchId", issue: "read-again" }],
      });
    } finally {
      on = true;
    }
    expect(remembered).toEqual([]);
    expect(await formats(space)).toBe(0);
  });

  it("ENG-09 requirement FR-1 and FR-14: a failing memory leaves the file applied, and the log has no word of it", async () => {
    const space = await newSpace();
    const b = await parsed(space, FIRST);
    await answer(space, b, ANSWER);
    remembered.length = 0;
    await look(space, b);
    broken = new Error("Zzword of the file");
    try {
      const res = await apply(space, b);
      expect(res.statusCode, res.body).toBe(200);
    } finally {
      broken = null;
    }
    expect(remembered).toEqual([space.eur]);
    const text = await exportedText(telemetry);
    expect(text).toContain("import_sessions.account_memory_write_failed");
    expect(text).not.toContain("Zzword");
  });
});
