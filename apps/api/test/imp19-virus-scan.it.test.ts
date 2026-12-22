import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import {
  memoryObjectStorage,
  type MemoryObjectStorage,
} from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { exportedText, testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import type { AccountDirectory } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  eicarTestString,
  missingVirusScanner,
  type VirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { csv, zip } from "../src/modules/file-storage/synthetic-files.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportSessionsServices } from "../src/modules/import-sessions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-19@import FR 6 (BUD-13@import FR 4): the virus check of uploads through the real API on a real PostgreSQL. Every
 * file and name is synthetic.
 */
const WEB = "http://localhost:5173";
let now = Date.parse("2026-11-19T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let objects: MemoryObjectStorage;
let files: FileStorage;
let keys: SpaceKeys;
let flags = fakeFlags();
let app: ReturnType<typeof buildServer>;
const telemetry = testTelemetryForFile();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

const who = (space: Space, scoped = false) =>
  principalHeader({
    userId: space.accountId,
    householdId: space.householdId,
    ...(scoped ? { role: "viewer", scoped: true } : {}),
  });

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...who(space),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

/** A `multipart/form-data` body of file parts (the web app's upload). */
function multipart(parts: readonly { readonly name: string; readonly bytes: Buffer }[]) {
  const boundary = `ws-${randomUUID()}`;
  const chunks = parts.flatMap((p) => [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ),
    p.bytes,
    Buffer.from("\r\n"),
  ]);
  return {
    payload: Buffer.concat([...chunks, Buffer.from(`--${boundary}--\r\n`)]),
    type: `multipart/form-data; boundary=${boundary}`,
  };
}

function upload(
  space: Space,
  batchId: string,
  parts: readonly { readonly name: string; readonly bytes: Buffer }[],
) {
  const body = multipart(parts);
  return app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: { origin: WEB, ...who(space), "content-type": body.type },
    payload: body.payload,
  });
}

async function newBatch(space: Space, name?: string): Promise<string> {
  const res = await call(space, "POST", "/v1/import/batches", name ? { name } : {});
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function n(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
}

const objectsOf = (householdId: string) => [...objects.objects.keys()].filter((k) => k.includes(householdId));
/** The checker of this file: the test one, or none while `checkerDown`. */
let checkerDown = false;
const switched: VirusScanner = {
  scan: (bytes) => (checkerDown ? missingVirusScanner() : testVirusScanner()).scan(bytes),
};

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  objects = memoryObjectStorage();
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects,
    linkKey: linkKey(randomBytes(32)),
    scanner: switched,
    now: () => new Date(clock.now()),
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: {
          isModuleAvailable: (m) => flags.isModuleAvailable(m),
          moduleState: (m) => flags.moduleState(m),
          isEnabled: (h, f) => flags.isEnabled(h, f),
        },
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          // The history routes need them; a refused upload never reaches the accounts.
          history: { keys, accounts: {} as AccountDirectory },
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

afterEach(() => {
  vi.restoreAllMocks();
  flags = fakeFlags();
  now = Date.parse("2026-11-19T10:00:00Z");
});

describe("IMP-19@import: files refused by the virus check", () => {
  const infected = () => Buffer.concat([csv(), Buffer.from(`${eicarTestString()}\n`)]);

  it("IMP-19@import FR 6 (BUD-13@import FR 4): an infected statement is not stored at all; the clean one beside it is", async () => {
    const space = await newSpace();
    const batchId = await newBatch(space);
    const res = await upload(space, batchId, [
      { name: "bad.csv", bytes: infected() },
      { name: "good.csv", bytes: csv() },
    ]);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().files.map((f: { status: string }) => f.status)).toEqual(["rejected", "accepted"]);
    expect(res.json().files[0].rejection).toMatchObject({
      code: "INFECTED",
      message: { uk: "Файл не пройшов перевірку безпеки" },
    });
    expect(await n("file_storage.files WHERE household_id = $1", space.householdId)).toBe(1);
    expect(objectsOf(space.householdId)).toHaveLength(1);
  });

  it("IMP-19@import FR 6 (NFR-01@accounts FR 19): while the checker is unavailable the upload answers 503 and nothing is stored; a repeat works", async () => {
    const space = await newSpace();
    const batchId = await newBatch(space);
    checkerDown = true;
    try {
      const res = await upload(space, batchId, [{ name: "a.csv", bytes: csv() }]);
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json().code).toBe("FILE_CHECK_UNAVAILABLE");
      // The log has the reason code, never the file's name.
      const logged = await exportedText(telemetry);
      expect(logged).toContain("files.scan_failed");
      expect(logged).toContain("NoChecker");
      expect(logged).not.toContain("a.csv");
      expect(await n("file_storage.files WHERE household_id = $1", space.householdId)).toBe(0);
      expect(await n("import_sessions.batch_files WHERE household_id = $1", space.householdId)).toBe(0);
      expect(objectsOf(space.householdId)).toEqual([]);
    } finally {
      checkerDown = false;
    }
    const again = await upload(space, batchId, [{ name: "a.csv", bytes: csv() }]);
    expect(again.statusCode, again.body).toBe(201);
  });

  it("IMP-19@import FR 6 (IMP-01@import FR 10): every file of an archive is checked; the infected one is not stored", async () => {
    const space = await newSpace();
    const batchId = await newBatch(space);
    const archive = zip([
      { name: "bad.csv", data: infected() },
      { name: "good.csv", data: csv() },
    ]);
    const res = await upload(space, batchId, [{ name: "statements.zip", bytes: archive }]);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().files.map((f: { status: string }) => f.status)).toEqual(["rejected", "accepted"]);
    expect(res.json().files[0].rejection).toMatchObject({ code: "INFECTED" });
    expect(await n("file_storage.files WHERE household_id = $1", space.householdId)).toBe(1);
    expect(objectsOf(space.householdId)).toHaveLength(1);
  });

  it("IMP-19@import FR 6 (BUD-21 FR 3): a history file, uploaded or moved from a statements' batch, is not stored while the checker is unavailable", async () => {
    const space = await newSpace();
    const batchId = await newBatch(space);
    const ok = await upload(space, batchId, [{ name: "a.csv", bytes: csv() }]);
    expect(ok.statusCode, ok.body).toBe(201);
    const fileId = ok.json().files[0].id as string;
    checkerDown = true;
    try {
      const body = multipart([{ name: "history.csv", bytes: csv() }]);
      const uploaded = await app.inject({
        method: "POST",
        url: "/v1/import/history-files",
        headers: { origin: WEB, ...who(space), "content-type": body.type },
        payload: body.payload,
      });
      const moved = await call(space, "POST", `/v1/import/batches/${batchId}/files/${fileId}/history-file`);
      for (const res of [uploaded, moved]) {
        expect(res.statusCode, res.body).toBe(503);
        expect(res.json().code).toBe("FILE_CHECK_UNAVAILABLE");
      }
      expect(await n("file_storage.files WHERE household_id = $1", space.householdId)).toBe(1);
      expect(objectsOf(space.householdId)).toHaveLength(1);
    } finally {
      checkerDown = false;
    }
  });
});
