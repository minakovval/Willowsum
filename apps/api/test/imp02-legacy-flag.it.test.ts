import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  bankDirectory,
  type AccountCandidates,
  type AccountDirectory,
  type PostingAccount,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  isolatedStatementParser,
  type StatementOptions,
  type StatementParser,
} from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesReader,
  createImportRecipesServices,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-02@import FR 9, FR 10 (#1257, point 1): the parse worker passes the space's flag `import.legacy-currencies` to the
 * parser as `StatementOptions.legacyCurrencies`; off, or no flag port, the option is absent (the PoC reading). Real
 * PostgreSQL, the real queue and parse worker; the parser is recorded. Synthetic file; the clock is the test's.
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
const flags = fakeFlags();
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => {
    const found = accountsOf.get(`${householdId}/${accountId}`);
    return found ?? null;
  },
};

/** The space's accounts as accounts' `AccountCandidates` gives them (institution and last 4 characters). */
const candidatesOf = new Map<
  string,
  { accountId: string; institution: string | null; last4: string | null }[]
>();
const candidates: AccountCandidates = {
  candidates: async (householdId) => candidatesOf.get(householdId) ?? [],
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  /** The space's EUR account (the accounts port). */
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

function call(
  space: Space,
  method: "GET" | "POST",
  url: string,
  body?: unknown,
  options: { scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(options.scoped ? { role: "viewer", scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** A batch with the files uploaded; returns its id and the batch files' ids in order. */
async function batchWith(
  space: Space,
  parts: readonly { name: string; bytes: Buffer; type?: string }[],
): Promise<{ batchId: string; fileIds: string[] }> {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((p) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: ${p.type ?? "text/csv"}\r\n\r\n`,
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

const parse = (space: Space, batchId: string, body: unknown = {}) =>
  call(space, "POST", `/v1/import/batches/${batchId}/parse`, body);

/** Runs the space's queue until nothing is due: the parse jobs, then the audit hand-offs they queued. */
async function work(
  householdId: string,
  parser: StatementParser = isolatedStatementParser(),
  legacyCurrencies?: (householdId: string) => Promise<boolean>,
): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts,
          banks: bankDirectory,
          candidates,
          parser,
          ...(legacyCurrencies ? { legacyCurrencies } : {}),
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
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
          },
        }),
        importRecipes: createImportRecipesServices({ keys, audit, clock, newId: randomUUID }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const FILE = text(["Дата;Сума;Валюта;Опис", "01.03.2024;-75,00;HRK;Kava", "02.03.2024;-5,00;HRK;Kruh"]);

/** A parser that records the options of each statement parse and the first row's flags it returned. */
function recording() {
  const seen: { options: StatementOptions; flags: readonly string[]; currency: string | null }[] = [];
  const parser: StatementParser = {
    parse: async (bytes, options, statement, binding) => {
      const p = await isolatedStatementParser().parse(bytes, options, statement, binding);
      const first = p.events.events[0];
      seen.push({ options: statement ?? {}, flags: first?.flags ?? [], currency: first?.currency ?? null });
      return p;
    },
  };
  return { parser, seen };
}

async function parsedWith(legacy?: (householdId: string) => Promise<boolean>) {
  const space = await newSpace();
  const batch = await batchWith(space, [{ name: "hrk.csv", bytes: FILE }]);
  await parse(space, batch.batchId);
  const { parser, seen } = recording();
  await work(space.householdId, parser, legacy);
  return { space, seen };
}

describe("IMP-02@import FR 10: the parse worker reads the flag import.legacy-currencies", () => {
  it("IMP-02@import FR 10: flag on for the space — the parser gets legacyCurrencies and the withdrawn code is marked", async () => {
    const asked: string[] = [];
    const { space, seen } = await parsedWith(async (householdId) => {
      asked.push(householdId);
      return true;
    });
    expect(asked).toContain(space.householdId);
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) expect(s.options.legacyCurrencies).toBe(true);
    expect(seen[0]).toMatchObject({ currency: "HRK", flags: ["currency-withdrawn"] });
  });

  it("IMP-02@import FR 10: flag off — the option is absent and the code stays «невідома валюта» (the PoC behaviour)", async () => {
    const { seen } = await parsedWith(async () => false);
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) expect(s.options).not.toHaveProperty("legacyCurrencies");
    expect(seen[0]).toMatchObject({ currency: null, flags: ["currency-unknown"] });
  });

  it("IMP-02@import FR 10: no flag port wired — the same as off", async () => {
    const { seen } = await parsedWith();
    for (const s of seen) expect(s.options).not.toHaveProperty("legacyCurrencies");
    expect(seen[0]).toMatchObject({ currency: null, flags: ["currency-unknown"] });
  });

  it("IMP-02@import FR 10: the flag is asked for the file's own space — one space on, another off", async () => {
    const on = await newSpace();
    const off = await newSpace();
    const gate = async (householdId: string) => householdId === on.householdId;
    for (const [space, expected] of [
      [on, true],
      [off, false],
    ] as const) {
      const batch = await batchWith(space, [{ name: "hrk.csv", bytes: FILE }]);
      await parse(space, batch.batchId);
      const { parser, seen } = recording();
      await work(space.householdId, parser, gate);
      expect(seen[0]!.options.legacyCurrencies ?? false).toBe(expected);
    }
  });
});
