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
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ENG-09: what account memory offers, as `GET …/reading` gives it to the card, on a real PostgreSQL through the real API,
 * workers and key. The engine's flag is the test's port. Every file here is invented; each test reads few files.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-12-28T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let memory: ImportRecipesAccountMemory;
let app: ReturnType<typeof buildServer>;
/** The port of the new engine's flag. */
let on = true;
const searches: string[] = [];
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
  accountMemory: {
    find: (...[householdId, accountId, table]: Parameters<ImportRecipesAccountMemory["find"]>) => {
      searches.push(accountId);
      return memory.find(householdId, accountId, table);
    },
  },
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

/** Dates that read two ways, so the order is asked. */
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

interface Offered {
  table: number;
  format: { id: string; version: number; number: number };
  similarity: number;
  changedColumns: number[];
  fields: { field: string; answers: { tables?: Record<string, object> }; mark: string }[];
}

interface Shown {
  parseId: string;
  open: { field: string; table: number | null }[];
  remembered?: Offered[];
}

async function shown(space: Space, b: Batch): Promise<Shown | null> {
  const res = await call(space, "GET", reading(b));
  expect(res.statusCode, res.body).toBe(200);
  return res.json().reading as Shown | null;
}

async function answer(space: Space, b: Batch, set: unknown) {
  const { parseId } = (await shown(space, b))!;
  const res = await call(space, "POST", `${reading(b)}/answers`, { parseId, set });
  expect(res.statusCode, res.body).toBe(200);
}

/** The offered answers of one table as one body of the ordinary answers call. */
const offered = ({ table, fields }: Offered) => ({
  tables: { [table]: Object.assign({}, ...fields.map((f) => f.answers.tables?.[String(table)])) as object },
});

const apply = (space: Space, b: Batch) => call(space, "POST", `/v1/import/batches/${b.batchId}/apply`);

/** The first file answered and applied: the account now has a memory of it. */
/** ENG-07@engine AC 16: these files print no balance, so the look is given before «Застосувати». */
async function look(space: Space, b: Batch) {
  const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/decisions`, {
    decisions: [{ fileId: b.fileId, kind: "rows-reviewed", parseId: (await shown(space, b))!.parseId }],
  });
  expect(res.statusCode, res.body).toBe(200);
}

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
            accountMemory: memory,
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

describe("ENG-09 account memory in the reading", () => {
  let space: Space;
  let second: Batch;

  it("ENG-09 requirement FR-1: the applied answers teach the account's memory", async () => {
    space = await newSpace();
    await taught(space, FIRST, ANSWER);
  });

  it("ENG-09 requirement FR-3: the next file's reading shows the offers and the fields stay open", async () => {
    second = await parsed(space, SECOND);
    const view = (await shown(space, second))!;
    expect(view.remembered).toMatchObject([
      { table: 1, format: { version: 1, number: 1 }, similarity: 1, changedColumns: [] },
    ]);
    const { fields } = view.remembered![0]!;
    expect(fields.map((f) => f.field)).toContain("date-order");
    for (const offer of fields) {
      const later = "afterHints" in offer;
      expect(Object.keys(offer).sort()).toEqual(
        later ? ["afterHints", "answers", "field", "mark"] : ["answers", "field", "mark"],
      );
      expect(offer.mark).toBe("as-previous");
      const asked = view.open.some((o) => o.field === offer.field && o.table === 1);
      expect(asked).toBe(!later);
    }
  });

  it("ENG-09 requirement FR-3: the offered answers, sent as they are, close the fields and the offers go", async () => {
    const before = (await shown(space, second))!;
    // Only the offers of open fields are sent: what comes after them is offered again.
    const now = before.remembered![0]!.fields.filter((f) => !("afterHints" in f));
    const fields = now.map((f) => f.field);
    await answer(space, second, offered({ ...before.remembered![0]!, fields: now }));
    const after = (await shown(space, second))!;
    expect(after.open.filter((o) => fields.includes(o.field))).toEqual([]);
    // The direction opens once the columns are known: memory offers it in the next reading.
    const then = after.remembered![0]!;
    expect(then.fields.map((f) => f.field)).toEqual(["direction"]);
    expect(after.open.map((o) => o.field)).toContain("direction");
    await answer(space, second, offered(then));
    const last = (await shown(space, second))!;
    expect(last.open.map((o) => o.field)).not.toContain("direction");
    expect(last.remembered).toBeUndefined();
  });

  it("ENG-09 requirement FR-4: a renamed amount column is offered as changed, with no answer", async () => {
    const other = await newSpace();
    await taught(other, FIRST, ANSWER);
    const renamed = csv("Date;Description;Sum", ["02.05.2026;D;-11.00", "04.05.2026;E;-6.00"]);
    const view = (await shown(other, await parsed(other, renamed)))!;
    expect(view.remembered![0]!.changedColumns).toEqual([2]);
    expect(view.remembered![0]!.fields.filter((f) => f.field === "amount")).toEqual([
      { field: "amount", answers: {}, mark: "format-changed" },
    ]);
    expect(view.open.map((o) => o.field)).toContain("amount");
  });

  it("ENG-09 requirement EC-2: with the engine off there is no reading and no memory is read", async () => {
    const other = await newSpace();
    await taught(other, FIRST, ANSWER);
    on = false;
    try {
      searches.length = 0;
      const b = await parsed(other, SECOND);
      expect(await shown(other, b)).toBeNull();
      expect(searches).toEqual([]);
    } finally {
      on = true;
    }
  });
});
