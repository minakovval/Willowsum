import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesReader,
  createImportRecipesServices,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ENG-08@engine FR 5–7, FR 13, FR 16: the answers to the new engine's open fields on a real PostgreSQL through the real
 * API, the real isolated workers and the space's real key. The flag is the test's port. Every file here is invented.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-12-27T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
/** The port of the new engine's flag. */
const on = true;
/** ENG-07@engine FR 12: the balance the app has before the file's first operation (accounts' port is faked). */
const APP_START = "73519.00";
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

type Who = { readonly role?: "owner" | "admin" | "editor" | "viewer"; readonly scoped?: boolean };

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown, who: Who = {}) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...who }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser,
  newEngine: () => Promise.resolve(on),
  startBalances: { balanceBefore: () => Promise.resolve(APP_START) },
  readEngine: (...[bytes, input, answers]: Parameters<NonNullable<EnginePort>>) =>
    parser.readEngine(() => Promise.resolve(bytes), input, answers),
  readBoth: (...[bytes, statement, input, answers]: Parameters<NonNullable<BothPort>>) =>
    parser.readBoth(() => Promise.resolve(bytes), statement, input, answers),
});
type EnginePort = Parameters<typeof createImportParsePorts>[0]["readEngine"];
type BothPort = Parameters<typeof createImportParsePorts>[0]["readBoth"];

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

const CSV = Buffer.from(
  "Date;Description;Amount\r\n03.04.2026;Secretshop;-10.00\r\n05.04.2026;B;-5.00\r\n07.04.2026;C;100.00\r\n",
);
const roles = { amount: 2, balance: null };
const ANSWER = {
  tables: { "1": { dateOrder: "dmy", roles, direction: [{ field: "table", value: "as-marked" }] } },
};

interface Batch {
  readonly batchId: string;
  readonly fileId: string;
}

async function parsed(space: Space): Promise<Batch> {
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
      CSV,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  const fileId = (res.json().files as { id: string }[])[0]!.id;
  const parse = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: [{ fileId, accountId: space.eur }],
  });
  expect(parse.statusCode, parse.body).toBe(200);
  await work(space.householdId);
  return { batchId, fileId };
}

const reading = (b: Batch) => `/v1/import/batches/${b.batchId}/files/${b.fileId}/reading`;
const answers = (b: Batch) => `${reading(b)}/answers`;

async function shown(space: Space, b: Batch) {
  const res = await call(space, "GET", reading(b));
  expect(res.statusCode, res.body).toBe(200);
  return res.json().reading as {
    parseId: string;
    open: { field: string }[];
    answers: unknown;
  };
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
        }),
        importRecipes: createImportRecipesServices({ keys, audit, clock, newId: randomUUID, accounts }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("IMP-15@engine: «Не імпортувати»", () => {
  it("noted 8: skipping the only account of a new-engine file is saved", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    await call(space, "POST", answers(b), { parseId: (await shown(space, b)).parseId, set: ANSWER });
    await work(space.householdId);
    const view = (await shown(space, b)) as unknown as { parseId: string; blocks: { id: number }[] };
    expect(view.blocks.length, JSON.stringify(view)).toBeGreaterThan(0);
    const res = await call(space, "POST", answers(b), {
      parseId: view.parseId,
      set: { accounts: { owners: { [view.blocks[0]!.id]: "skip" } } },
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    const ready = await call(space, "GET", `/v1/import/batches/${b.batchId}/readiness`);
    expect(ready.statusCode, ready.body).toBe(200);
    const { refusals } = ready.json() as { refusals: unknown[] };
    expect(JSON.stringify(refusals)).not.toContain(b.fileId);
  });
});
