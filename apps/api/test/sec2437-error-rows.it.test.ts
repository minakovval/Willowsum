import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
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
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of #2437 (IMP-01@PoC FR 11): `GET …/error-rows` for every role, a scoped member, another member and
 * another space; one answer for a foreign and an unknown batch; no text of the file in the answer or a refusal.
 * Synthetic data only.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
// A synthetic IBAN built so no real-looking literal sits in the source.
const OTHER_IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");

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
  /** A currency of three decimals: «1.234» reads both ways (IMP-05 FR 7). */
  readonly kwd: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const [eur, kwd] = [randomUUID(), randomUUID()];
  for (const [id, currency] of [
    [eur, "EUR"],
    [kwd, "KWD"],
  ] as const)
    accountsOf.set(`${householdId}/${id}`, {
      accountId: id,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency, ledgerAccountId: randomUUID() }],
    });
  return { accountId, householdId, eur, kwd };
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

const FILE = text([
  "Дата;Сума;Опис",
  "01.04.2026;-10.00;Кава",
  `02.04.2026;;Таємна ${OTHER_IBAN}`,
  ";-2.50;Таємна без дати",
]);

const get = (space: Space, batchId: string, as: Record<string, unknown> = {}) =>
  app.inject({
    method: "GET",
    url: `/v1/import/batches/${batchId}/error-rows`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...as }),
    },
  });

/** The answer without what is new in every request. */
const stable = (body: string) => {
  const fresh = new Set(["requestId", "instance", "traceId"]);
  return Object.fromEntries(
    Object.entries(JSON.parse(body) as Record<string, unknown>).filter(([k]) => !fresh.has(k)),
  );
};

describe("sec #2437: who reads the rows to leave out", () => {
  it("IMP-01@poc FR 11: every unscoped role reads its own draft; a scoped one, another member and another space get the answer of an unknown batch", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const b = await parsed(space, FILE, space.eur);
    const unknown = await get(space, randomUUID());
    // Only an editor and a viewer may be scoped; a scoped owner or admin is refused before any batch is read.
    const scopable = new Set(["editor", "viewer"]);
    expect(unknown.statusCode).toBe(404);
    for (const role of ["owner", "admin", "editor", "viewer"] as const) {
      expect((await get(space, b.batchId, { role })).statusCode, role).toBe(200);
      const refused = [
        ...(scopable.has(role) ? [await get(space, b.batchId, { role, scoped: true })] : []),
        await get(space, b.batchId, { role, userId: randomUUID() }),
        await get(other, b.batchId, { role }),
      ];
      for (const r of refused) {
        expect(r.statusCode, role).toBe(404);
        expect(stable(r.body)).toEqual(stable(unknown.body));
      }
    }
    // A decision on a foreign batch says «not found» whether the row exists in it or not.
    for (const row of [3, 999]) {
      const r = await decide(other, b.batchId, [{ kind: "row", fileId: b.fileId, row, action: "exclude" }]);
      expect(r.statusCode).toBe(404);
    }
  });

  it("IMP-01@poc FR 11: the answer and the refusal carry no text of the file; an applied batch answers a state, another space «not found»", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const b = await parsed(space, FILE, space.eur);
    const summary = await get(space, b.batchId);
    const refused = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(refused.statusCode).toBe(422);
    for (const { body } of [summary, refused]) {
      expect(body).not.toContain("Таємна");
      expect(body).not.toContain(OTHER_IBAN);
    }
    expect(leakText(refused.body)).not.toContain("2.50");
    const rows = summary.json().files[0].rows as number[];
    expect(rows).toEqual([3, 4]);
    await decide(
      space,
      b.batchId,
      rows.map((row) => ({ kind: "row", fileId: b.fileId, row, action: "exclude" })),
    );
    expect((await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {})).statusCode).toBe(200);
    expect((await get(space, b.batchId)).statusCode).toBe(409);
    expect((await get(other, b.batchId)).statusCode).toBe(404);
  });
});
