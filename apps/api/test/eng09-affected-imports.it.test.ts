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
  createImportRecipesServices,
  type ImportRecipesAccountMemory,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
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
 * ENG-09@engine FR 7: the applied imports a corrected rule of an account's memory may have affected, through the real
 * API, workers and key on a real PostgreSQL. The engine's flag is the test's port. Every file here is invented.
 */
const WEB = "http://localhost:5173";
/** Moved only by the test of the apply order, which puts it back. */
let now = Date.parse("2026-12-28T10:00:00Z");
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

const call = (
  space: Space,
  method: "GET" | "POST" | "PUT",
  url: string,
  body?: unknown,
  who: { userId?: string; role?: string; scoped?: boolean } = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...who } as never),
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

const THIRD = csv("Date;Description;Amount", [
  "08.06.2026;G;-12.00",
  "10.06.2026;H;-7.00",
  "11.06.2026;I;80.00",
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

async function answer(space: Space, b: Batch, set: unknown) {
  const shown = await call(space, "GET", reading(b));
  expect(shown.statusCode, shown.body).toBe(200);
  const { parseId } = shown.json().reading as { parseId: string };
  const res = await call(space, "POST", `${reading(b)}/answers`, { parseId, set });
  expect(res.statusCode, res.body).toBe(200);
}

const apply = (space: Space, b: Batch) => call(space, "POST", `/v1/import/batches/${b.batchId}/apply`);

/** A file uploaded to the account, read, answered and applied. */
/** ENG-07@engine AC 16: these files print no balance, so the look is given before «Застосувати». */
async function look(space: Space, b: Batch) {
  const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/decisions`, {
    decisions: [
      {
        fileId: b.fileId,
        kind: "rows-reviewed",
        parseId: (await call(space, "GET", reading(b))).json().reading.parseId,
      },
    ],
  });
  expect(res.statusCode, res.body).toBe(200);
}

async function applied(space: Space, bytes: Buffer, set: unknown = ANSWER, account = space.eur) {
  const b = await parsed(space, bytes, account);
  await answer(space, b, set);
  await look(space, b);
  const res = await apply(space, b);
  expect(res.statusCode, res.body).toBe(200);
  return b;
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
const MONTH_FIRST = { tables: { "1": { ...ANSWER.tables["1"], dateOrder: "mdy" } } };

interface Format {
  id: string;
  version: number;
  fields: { field: string; columns?: number[] }[];
}
async function formatOf(space: Space, account = space.eur): Promise<Format> {
  const res = await call(space, "GET", `/v1/import/accounts/${account}/formats`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().items as Format[])[0]!;
}

/** One remembered field changed in memory; answers the format after the change. */
async function corrected(space: Space, field: string, value: unknown): Promise<Format> {
  const format = await formatOf(space);
  const res = await call(
    space,
    "PUT",
    `/v1/import/accounts/${space.eur}/formats/${format.id}/fields/${field}`,
    {
      expectedVersion: format.version,
      value,
      columns: format.fields.find((f) => f.field === field)!.columns,
    },
  );
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Format;
}

const byFormat = (account: string, format: string, field: string, version: number) =>
  `/v1/import/accounts/${account}/formats/${format}/affected-imports?field=${field}&version=${version}`;
const byBatch = (batchId: string) => `/v1/import/batches/${batchId}/affected-imports`;

interface Item {
  batchId: string;
  fileId: string;
  fileName: string;
  accountId: string;
  appliedAt: string;
  transactions: number;
  cancellable: boolean;
}
async function items(space: Space, url: string): Promise<Item[]> {
  const res = await call(space, "GET", url);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as Item[];
}

/** A refusal without what differs between any two requests. */
async function refusal(space: Space, url: string, who: Parameters<typeof call>[4] = {}) {
  const res = await call(space, "GET", url, undefined, who);
  const body = Object.entries(res.json() as object).filter(
    ([k]) => !["traceId", "requestId", "instance"].includes(k),
  );
  return { status: res.statusCode, body: Object.fromEntries(body) };
}

const rows = async (householdId: string) =>
  (
    await db.owner.query<{ fields: string[]; corrected: string[]; format_version: number }>(
      `SELECT fields, corrected, format_version FROM import_sessions.batch_format_uses
        WHERE household_id = $1 ORDER BY format_version`,
      [householdId],
    )
  ).rows;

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
        importRecipes: createImportRecipesServices({
          keys,
          audit,
          clock,
          newId: randomUUID,
          accounts,
          newEngine: () => Promise.resolve(on),
        }),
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
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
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

describe("ENG-09 affected imports after an edit in memory", () => {
  let space: Space;
  let first: Batch;
  let second: Batch;
  let changed: Format;

  it("ENG-09 requirement AC-11: the rule is edited in memory, the import that used it is listed and unchanged", async () => {
    space = await newSpace();
    first = await applied(space, FIRST);
    const result = async () =>
      (await call(space, "GET", `/v1/import/batches/${first.batchId}/result`)).json();
    const before = await result();
    changed = await corrected(space, "direction", { rule: "reversed" });
    expect(await items(space, byFormat(space.eur, changed.id, "direction", changed.version))).toEqual([
      {
        batchId: first.batchId,
        fileId: first.fileId,
        fileName: "invented.csv",
        accountId: space.eur,
        appliedAt: new Date(now).toISOString(),
        transactions: 3,
        cancellable: true,
      },
    ]);
    expect(await result()).toEqual(before);
    expect(await rows(space.householdId)).toEqual([
      { fields: expect.arrayContaining(["dateOrder", "direction"]), corrected: [], format_version: 1 },
    ]);
  });

  it("ENG-09 requirement FR-7: a field the file did not confirm lists nothing", async () => {
    expect(await items(space, byFormat(space.eur, changed.id, "states", changed.version))).toEqual([]);
  });

  it("ENG-09 requirement EC-3: what the person may not see answers as what does not exist", async () => {
    const url = byFormat(space.eur, changed.id, "direction", changed.version);
    const unknown = await refusal(space, byFormat(space.eur, randomUUID(), "direction", 2));
    expect(unknown.status).toBe(404);
    const stranger = await newSpace();
    expect(await refusal(stranger, url)).toEqual(unknown);
    expect(await refusal(space, url, { scoped: true, role: "viewer" })).toEqual(unknown);
    // Another account of the same space, seen: its address does not reach the first one's format.
    expect(await refusal(space, byFormat(addAccount(space.householdId), changed.id, "direction", 2))).toEqual(
      unknown,
    );
    const key = `${space.householdId}/${space.eur}`;
    const account = accountsOf.get(key)!;
    accountsOf.delete(key);
    try {
      expect(await refusal(space, url)).toEqual(unknown);
      // The batch stays; the account that is not seen adds nothing to its list.
      expect(await items(space, byBatch(first.batchId))).toEqual([]);
    } finally {
      accountsOf.set(key, account);
    }
    const noBatch = await refusal(space, byBatch(randomUUID()));
    expect(noBatch.status).toBe(404);
    expect(await refusal(stranger, byBatch(first.batchId))).toEqual(noBatch);
    expect(await refusal(space, byBatch(first.batchId), { scoped: true, role: "viewer" })).toEqual(noBatch);
  });

  it("ENG-09 requirement EC-1: two applied imports are both listed, a cancelled one no longer", async () => {
    const other = await newSpace();
    const one = await applied(other, FIRST);
    second = await applied(other, SECOND);
    const after = await corrected(other, "direction", { rule: "reversed" });
    const url = byFormat(other.eur, after.id, "direction", after.version);
    const listed = await items(other, url);
    expect(listed.map((i) => i.batchId).sort()).toEqual([one.batchId, second.batchId].sort());
    expect(listed.map((i) => i.cancellable)).toEqual([true, true]);
    const rolled = await call(other, "POST", `/v1/import/batches/${one.batchId}/rollback`, {});
    expect(rolled.statusCode, rolled.body).toBe(200);
    expect((await items(other, url)).map((i) => i.batchId)).toEqual([second.batchId]);
  });
});

describe("ENG-09 affected imports after a correction in a later file's card", () => {
  it("ENG-09 requirement FR-7: the earlier import is listed, never the batch of the correction; names only are stored", async () => {
    const space = await newSpace();
    const first = await applied(space, FIRST);
    const second = await applied(space, SECOND, MONTH_FIRST);
    expect((await items(space, byBatch(second.batchId))).map((i) => i.batchId)).toEqual([first.batchId]);
    expect(await items(space, byBatch(first.batchId))).toEqual([]);
    expect((await rows(space.householdId)).map((r) => r.corrected)).toEqual([[], ["dateOrder"]]);
    // A repeated apply adds nothing.
    await apply(space, second);
    expect(await rows(space.householdId)).toHaveLength(2);
  });
});

describe("ENG-09 affected imports: the order of applies", () => {
  it("ENG-09 requirement FR-13: an import applied later than the batch asked about is not in that batch's list", async () => {
    const space = await newSpace();
    const earlier = await applied(space, FIRST);
    // Applied by the old rule and dated an hour past the correction, as two applies running together can leave it.
    const at = now;
    let later: Batch;
    now = at + 3_600_000;
    try {
      later = await applied(space, THIRD);
    } finally {
      now = at;
    }
    const correction = await applied(space, SECOND, MONTH_FIRST);
    expect((await items(space, byBatch(correction.batchId))).map((i) => i.batchId)).toEqual([
      earlier.batchId,
    ]);
    // By the format itself it is affected: only its time keeps it out of the batch's list.
    const { id, version } = await formatOf(space);
    const all = await items(space, byFormat(space.eur, id, "dateOrder", version));
    expect(all.map((i) => i.batchId)).toEqual([later.batchId, earlier.batchId]);
  });
});

describe("ENG-09 affected imports: the engine off and a failed write", () => {
  it("ENG-09 requirement FR-7: with the engine off both routes answer not found and nothing is written", async () => {
    const space = await newSpace();
    const first = await applied(space, FIRST);
    const { id } = await formatOf(space);
    on = false;
    try {
      expect((await call(space, "GET", byFormat(space.eur, id, "direction", 2))).statusCode).toBe(404);
      expect((await call(space, "GET", byBatch(first.batchId))).statusCode).toBe(404);
      const b = await parsed(space, SECOND);
      expect((await apply(space, b)).statusCode).toBe(200);
      expect(await rows(space.householdId)).toHaveLength(1);
    } finally {
      on = true;
    }
  });

  it("ENG-09 requirement FR-7: a row that cannot be written does not fail the apply", async () => {
    await db.owner.query(
      `ALTER TABLE import_sessions.batch_format_uses ADD CONSTRAINT refuse_all CHECK (false) NOT VALID`,
    );
    try {
      const space = await newSpace();
      await applied(space, FIRST);
      expect((await formatOf(space)).version).toBe(1);
      expect(await rows(space.householdId)).toEqual([]);
    } finally {
      await db.owner.query(`ALTER TABLE import_sessions.batch_format_uses DROP CONSTRAINT refuse_all`);
    }
  });
});

describe("SEC-2709 affected imports show only what the caller sees", () => {
  let space: Space;
  let first: Batch;
  let second: Batch;
  let format: Format;

  beforeAll(async () => {
    space = await newSpace();
    first = await applied(space, FIRST);
    second = await applied(space, SECOND, MONTH_FIRST);
    format = await formatOf(space);
  }, 60_000);

  it("ENG-09 requirement EC-3: a correction in an account that is not seen lists nothing by its batch", async () => {
    expect((await items(space, byBatch(second.batchId))).map((i) => i.batchId)).toEqual([first.batchId]);
    const key = `${space.householdId}/${space.eur}`;
    const account = accountsOf.get(key)!;
    accountsOf.delete(key);
    try {
      const res = await call(space, "GET", byBatch(second.batchId));
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ items: [], more: false });
    } finally {
      accountsOf.set(key, account);
    }
  });

  it("ENG-09 requirement EC-3: another member's draft answers as an unknown batch", async () => {
    const other = await newSpace();
    const draft = await parsed(other, FIRST);
    const member = { userId: randomUUID(), role: "admin" };
    const unknown = await refusal(other, byBatch(randomUUID()), member);
    expect(unknown.status).toBe(404);
    expect(await refusal(other, byBatch(draft.batchId), member)).toEqual(unknown);
    expect((await call(other, "GET", byBatch(draft.batchId))).statusCode).toBe(200);
  });

  it("ENG-09 requirement FR-7: «cancellable» is told for the caller, not for the author", async () => {
    const url = byFormat(space.eur, format.id, "dateOrder", format.version);
    const told = async (who: Parameters<typeof call>[4]) =>
      ((await call(space, "GET", url, undefined, who)).json().items as Item[]).map((i) => i.cancellable);
    expect(await told({})).toEqual([true]);
    expect(await told({ role: "viewer" })).toEqual([false]);
    expect(await told({ userId: randomUUID(), role: "editor" })).toEqual([false]);
  });

  it("ENG-09 requirement FR-7: a stored row holds names of memory fields and nothing of the file", async () => {
    const { ACCOUNT_FORMAT_FIELDS } = await import("../src/modules/import-recipes/index.ts");
    const stored = await rows(space.householdId);
    expect(stored).toHaveLength(2);
    for (const name of stored.flatMap((r) => [...r.fields, ...r.corrected]))
      expect(ACCOUNT_FORMAT_FIELDS).toContain(name);
  });

  it("ENG-09 requirement FR-13: a version past the column's type is refused, not a server error", async () => {
    const url = byFormat(space.eur, format.id, "dateOrder", 2_147_483_648);
    expect((await call(space, "GET", url)).statusCode).toBe(400);
  });
});
