import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { xlsx } from "../src/modules/file-storage/synthetic-files.ts";
import {
  createFileStorage,
  linkKey,
  testVirusScanner,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-04@import EC1, EC2 and IMP-18@import FR 4, AC6 on a real PostgreSQL through the real API, the real parse worker and
 * module transactions. No reader of this release gives an operation identifier, so the test's parser stands in for one:
 * it hands the file's «Референс» cell over as the identifier (the product never does). Synthetic data only.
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

/** The stand-in for a reader of a format with identifiers (see the top). */
function identifyingParser(): ReturnType<typeof isolatedStatementParser> {
  const real = isolatedStatementParser();
  return {
    ...real,
    parse: async (...args) => {
      const parsed = await real.parse(...args);
      return {
        ...parsed,
        events: {
          ...parsed.events,
          events: parsed.events.events.map((e) =>
            e.reference?.startsWith("FITID-") ? { ...e, operationId: e.reference } : e,
          ),
        },
      };
    },
  };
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
          parser: identifyingParser(),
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
    scanner: testVirusScanner(),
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
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/** A statement of the EUR account applied: the counts of its rows' outcomes. */
async function applied(space: Space, name: string, bytes: Buffer) {
  const batch = await parsedBatch(space, [{ name, bytes }]);
  const done = await apply(space, batch.batchId);
  expect(done.statusCode, done.body).toBe(200);
  return done.json().result.counts as Record<string, number>;
}

const HEADER = ["Дата", "Сума", "Опис"];
const csvOf = (rows: readonly (readonly string[])[], header = HEADER) =>
  text([header, ...rows].map((cells) => cells.join(";")));

/** An XLSX with numeric amount cells, as a bank's export has them (the CSV prints «-1284,60», the cell holds -1284.6). */
const xlsxOf = (rows: readonly (readonly string[])[]) => {
  const inline = (v: string) => `<c t="inlineStr"><is><t>${v}</t></is></c>`;
  const sheetData = [HEADER, ...rows]
    .map((cells, r) => {
      const [date, amount, description] = cells;
      const money = r === 0 ? inline(amount!) : `<c><v>${Number(amount!.replace(",", "."))}</v></c>`;
      return `<row r="${r + 1}">${inline(date!)}${money}${inline(description!)}</row>`;
    })
    .join("");
  return xlsx({ sheetData });
};

/** The account's transactions a person sees: «date amount description», sorted. */
async function shown(space: Space) {
  const { rows } = await db.owner.query<{ line: string }>(
    `SELECT occurred_on::text || ' ' || trim_scale(amount)::text || ' ' || description AS line
       FROM transactions.transactions
      WHERE household_id = $1 AND account_id = $2 AND NOT hidden AND merged_into IS NULL`,
    [space.householdId, space.eur],
  );
  return rows.map((r) => r.line).sort();
}

const MARCH = [
  ["10.03.2026", "-1284,60", "SILPO KYIV"],
  ["20.03.2026", "-45,00", "AROMA KAVA"],
  ["20.03.2026", "-45,00", "AROMA KAVA"],
  ["28.03.2026", "-312,00", "APTEKA"],
];
/** Rows of April, and rows of March that only look like MARCH's: another text, another day, another cent. */
const NEW = [
  ["10.03.2026", "-1284,60", "NOVUS KYIV"],
  ["11.03.2026", "-1284,60", "SILPO KYIV"],
  ["28.03.2026", "-312,01", "APTEKA"],
  ["02.04.2026", "-312,00", "APTEKA"],
];
const BOTH = [
  "2026-03-10 -1284.6 NOVUS KYIV",
  "2026-03-10 -1284.6 SILPO KYIV",
  "2026-03-11 -1284.6 SILPO KYIV",
  "2026-03-20 -45 AROMA KAVA",
  "2026-03-20 -45 AROMA KAVA",
  "2026-03-28 -312 APTEKA",
  "2026-03-28 -312.01 APTEKA",
  "2026-04-02 -312 APTEKA",
];

describe("IMP-04@import EC1: overlapping statement periods", () => {
  it("IMP-04@import EC1: the shared rows are duplicates; the look-alike ones and a third equal coffee are kept", async () => {
    const space = await newSpace();
    expect(await applied(space, "march.csv", csvOf(MARCH))).toMatchObject({ import: 3, repeat: 1 });
    const counts = await applied(
      space,
      "overlap.csv",
      csvOf([...MARCH, ["20.03.2026", "-45,00", "AROMA KAVA"], ...NEW]),
    );
    expect(counts.duplicate).toBe(4);
    expect(await shown(space)).toEqual([...BOTH, "2026-03-20 -45 AROMA KAVA"].sort());
  });
});

describe("IMP-04@import EC2: the same account in CSV and in XLSX", () => {
  it("IMP-04@import EC2: XLSX after CSV — March is duplicates by the key, the look-alike rows are imported", async () => {
    const space = await newSpace();
    await applied(space, "march.csv", csvOf(MARCH));
    const counts = await applied(space, "march-april.xlsx", xlsxOf([...MARCH, ...NEW]));
    expect(counts.duplicate).toBe(4);
    expect(await shown(space)).toEqual(BOTH);
  });

  it("IMP-04@import EC2: CSV after XLSX — the same in the other order", async () => {
    const space = await newSpace();
    await applied(space, "march.xlsx", xlsxOf(MARCH));
    const counts = await applied(space, "march-april.csv", csvOf([...MARCH, ...NEW]));
    expect(counts.duplicate).toBe(4);
    expect(await shown(space)).toEqual(BOTH);
  });
});

describe("IMP-18@import FR 4: the operation identifier through the apply and the books", () => {
  const WITH_ID = [...HEADER, "Референс"];

  it("IMP-18@import AC6: an identifier the account holds, with another description — the row is a duplicate at the parse and nothing is written", async () => {
    const space = await newSpace();
    await applied(space, "one.csv", csvOf([["12.06.2026", "-3,50", "Coffee", "FITID-1"]], WITH_ID));
    const counts = await applied(
      space,
      "two.csv",
      csvOf([["13.06.2026", "-3,50", "COFFEE POINT 4411", "FITID-1"]], WITH_ID),
    );
    expect(counts).toMatchObject({ duplicate: 1, import: 0 });
    expect(await shown(space)).toEqual(["2026-06-12 -3.5 Coffee"]);
    const { rows } = await db.owner.query<{ operation_key: string }>(
      `SELECT operation_key FROM transactions.transactions WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows).toEqual([{ operation_key: createHash("sha256").update("FITID-1").digest("hex") }]);
  });

  it("IMP-18@import FR 4: another identifier with the same key is kept; the same identifier with another amount is kept and waits", async () => {
    const space = await newSpace();
    await applied(space, "one.csv", csvOf([["12.06.2026", "-3,50", "Coffee", "FITID-1"]], WITH_ID));
    const counts = await applied(
      space,
      "two.csv",
      csvOf(
        [
          ["12.06.2026", "-3,50", "Coffee", "FITID-2"],
          ["12.06.2026", "-35,00", "Coffee", "FITID-1"],
        ],
        WITH_ID,
      ),
    );
    expect(counts.duplicate).toBe(0);
    expect(await shown(space)).toEqual([
      "2026-06-12 -3.5 Coffee",
      "2026-06-12 -3.5 Coffee",
      "2026-06-12 -35 Coffee",
    ]);
    const { rows } = await db.owner.query<{ reason: string }>(
      `SELECT reason FROM transactions.doubtful_pairs WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows.map((r) => r.reason)).toEqual(["amount"]);
  });

  it("IMP-18@import FR 4: the identifiers of another space are never read", async () => {
    const first = await newSpace();
    const second = await newSpace();
    const file = csvOf([["12.06.2026", "-3,50", "Coffee", "FITID-1"]], WITH_ID);
    await applied(first, "one.csv", file);
    expect(await applied(second, "one.csv", file)).toMatchObject({ import: 1, duplicate: 0 });
  });

  it("IMP-18@import AC6: two rows of an identifier the account holds, with other texts — both duplicates, nothing written", async () => {
    const space = await newSpace();
    await applied(space, "one.csv", csvOf([["12.06.2026", "-3,50", "Coffee", "FITID-1"]], WITH_ID));
    const counts = await applied(
      space,
      "two.csv",
      csvOf(
        [
          ["12.06.2026", "-3,50", "COFFEE POINT", "FITID-1"],
          ["13.06.2026", "-3,50", "COFFEE POINT 4411", "FITID-1"],
        ],
        WITH_ID,
      ),
    );
    expect(await shown(space)).toEqual(["2026-06-12 -3.5 Coffee"]);
    expect(counts).toMatchObject({ duplicate: 2, import: 0 });
  });
});
