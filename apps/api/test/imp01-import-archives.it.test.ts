import { randomBytes, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import {
  memoryObjectStorage,
  type MemoryObjectStorage,
} from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { csv, XLSM_MAIN, xlsx, zip } from "../src/modules/file-storage/synthetic-files.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createImportSessionsServices } from "../src/modules/import-sessions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { ods } from "./synthetic-ods.ts";

/**
 * IMP-01@import FR 10, FR 16, FR 17 (wave 19 row 17): archives, macro books and ODS through the real API on a real
 * PostgreSQL. Every file and name is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-19T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let objects: MemoryObjectStorage;
let files: FileStorage;
const flags = fakeFlags();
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

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  objects = memoryObjectStorage();
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    objects,
    linkKey: linkKey(randomBytes(32)),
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
        importSessions: createImportSessionsServices({ files, audit, clock, newId: randomUUID }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("IMP-01@import: archives, macro books and ODS in one upload", () => {
  const formats = (body: { files: { format: string; status: string }[] }) =>
    body.files.map((f) => [f.format, f.status]);
  const stored = async (householdId: string) =>
    (
      await db.owner.query<{ format: string }>(
        "SELECT format FROM file_storage.files WHERE household_id = $1 ORDER BY format",
        [householdId],
      )
    ).rows.map((r) => r.format);

  it("IMP-01@import AC6, FR 10: a ZIP with two CSV and one XLSX gives three files, the archive itself not stored", async () => {
    const space = await newSpace();
    const batchId = await newBatch(space);
    const res = await upload(space, batchId, [
      {
        name: "year.zip",
        bytes: zip([
          { name: "january.csv", data: csv() },
          { name: "february.csv.gz", data: gzipSync(csv()) },
          { name: "card.xlsx", data: xlsx() },
        ]),
      },
    ]);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().batch.files).toEqual({ accepted: 3, rejected: 0 });
    expect(formats(res.json())).toEqual([
      ["csv", "accepted"],
      ["csv", "accepted"],
      ["xlsx", "accepted"],
    ]);
    expect(res.json().files.map((f: { fileName: string }) => f.fileName)).toEqual([
      "january.csv",
      "february.csv",
      "card.xlsx",
    ]);
    expect(await stored(space.householdId)).toEqual(["csv", "csv", "xlsx"]);
    const { rows } = await db.owner.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM audit.entries WHERE household_id = $1 AND entity_type = 'file-storage.file'",
      [space.householdId],
    );
    expect(rows[0]!.count).toBeGreaterThanOrEqual(3);
    const logged = JSON.stringify(telemetry.memory.logRecords().map((r) => [r.body, r.attributes]));
    expect(logged).not.toMatch(/january|february|year\.zip|card\.xlsx/);
  });

  it("IMP-01@import AC7, FR 17: .xlsm and CSV are both accepted and stored by content, ODS too; each opens only as a download", async () => {
    const space = await newSpace();
    const batchId = await newBatch(space);
    const res = await upload(space, batchId, [
      { name: "macros.xlsm", bytes: xlsx({ main: XLSM_MAIN, vbaProject: true }) },
      { name: "plain.csv", bytes: csv() },
      { name: "open.ods", bytes: ods() },
      { name: "scripted.ods", bytes: ods({ extraParts: [{ name: "Basic/S/M.xml", data: "<x/>" }] }) },
    ]);
    expect(res.statusCode, res.body).toBe(201);
    expect(formats(res.json())).toEqual([
      ["xlsm", "accepted"],
      ["csv", "accepted"],
      ["ods", "accepted"],
      ["odsm", "accepted"],
    ]);
    expect(await stored(space.householdId)).toEqual(["csv", "ods", "odsm", "xlsm"]);
    // No antivirus yet: XLSM and ODS originals are served as attachments, never shown by the browser.
    for (const file of res.json().files as { id: string }[]) {
      const link = await call(space, "POST", `/v1/import/batches/${batchId}/files/${file.id}/link`);
      const open = await call(space, "GET", `/v1/import/originals/${link.json().token}`);
      expect(open.headers["content-disposition"]).toMatch(/^attachment;/);
      expect(open.headers["x-content-type-options"]).toBe("nosniff");
    }
  });

  it("IMP-01@import AC8, FR 16, FR 18: an archive past a ceiling is «Архів занадто великий», the other file is accepted", async () => {
    const space = await newSpace();
    const batchId = await newBatch(space);
    const res = await upload(space, batchId, [
      { name: "bomb.zip", bytes: zip([{ name: "a.csv", data: Buffer.alloc(8 * 1024 * 1024) }]) },
      { name: "plain.csv", bytes: csv() },
    ]);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().batch.files).toEqual({ accepted: 1, rejected: 1 });
    expect(res.json().files[0]).toMatchObject({
      fileName: "bomb.zip",
      status: "rejected",
      rejection: { code: "ARCHIVE_TOO_LARGE" },
    });
    expect(await stored(space.householdId)).toEqual(["csv"]);
  });

  it("IMP-01@import FR 12: a rejected member of an archive is reported on its own", async () => {
    const space = await newSpace();
    const batchId = await newBatch(space);
    const res = await upload(space, batchId, [
      {
        name: "mixed.zip",
        bytes: zip([
          { name: "good.csv", data: csv() },
          { name: "scan.pdf", data: "%PDF-1.7\n" },
        ]),
      },
    ]);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().files).toMatchObject([
      { fileName: "good.csv", status: "accepted" },
      { fileName: "scan.pdf", status: "rejected", rejection: { code: "UNSUPPORTED_FORMAT" } },
    ]);
  });
});
