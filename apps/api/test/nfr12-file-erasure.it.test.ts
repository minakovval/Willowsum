import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createDataErasure } from "../src/modules/data-erasure/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  uploadBudget,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { csv } from "../src/modules/file-storage/synthetic-files.ts";
import { createSpaceKeys } from "../src/modules/household/index.ts";
import { localErasureLog } from "../src/platform/adapters/erasure-log/index.ts";
import {
  memoryObjectStorage,
  type MemoryObjectStorage,
  type ObjectStorage,
} from "../src/platform/adapters/object-storage/index.ts";
import { kms, personWithSpace, withTestErasureDatabases } from "./erasure-helpers.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Issue #505 item 2 (NFR-12@poc FR 3, ADR-0013): erasing a space removes its stored files — every row of
 * `file_storage.files` and every object under `spaces/<space>/files/`, orphans included — before the space's key goes;
 * another space's files stay. A failing object store stops the run before the key step. Synthetic files only.
 */
const DAY = 86_400_000;
let db: RealModulesDatabase;
let dir: string;
let objects: MemoryObjectStorage;
let files: FileStorage;
let t = Date.UTC(2027, 0, 4, 10, 0, 0);

beforeAll(async () => {
  db = await setupRealModules(3);
});
afterAll(async () => {
  await db?.close();
});
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ws-file-erasure-"));
  t += 40 * DAY;
  objects = memoryObjectStorage();
  const audit = createAuditLog(db.databases.for("audit"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys: createSpaceKeys(db.databases.for("household"), audit, kms),
    objects,
    linkKey: linkKey(Buffer.alloc(32, 7)),
    scanner: testVirusScanner(),
  });
  return () => rmSync(dir, { recursive: true, force: true });
});

async function upload(householdId: string, actorId: string): Promise<string> {
  const bytes = csv();
  const file = await files.store({
    householdId,
    actorId,
    kind: "statement",
    fileName: "statement.csv",
    budget: uploadBudget(bytes.length),
    body: Readable.from([bytes]),
  });
  return file.id;
}

async function fileRows(householdId: string): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM file_storage.files WHERE household_id = $1",
    [householdId],
  );
  return rows[0]!.n;
}

const prefixed = (householdId: string) =>
  [...objects.objects.keys()].filter((k) => k.startsWith(`spaces/${householdId}/files/`));

async function keyRows(householdId: string): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM household.space_keys WHERE household_id = $1",
    [householdId],
  );
  return rows[0]!.n;
}

function eraseAccount(accountId: string, store: ObjectStorage) {
  return withTestErasureDatabases(db, async (erasureDatabases) => {
    const erasure = createDataErasure({
      databases: db.databases,
      erasureDatabases,
      log: localErasureLog({ dir }),
      objects: store,
      now: () => t,
    });
    const request = await erasure.request({ accountId });
    return erasure.run(request.requestId);
  });
}

describe("#505 item 2: erasing a space erases its stored files", () => {
  it("NFR-12@poc FR 3: no files row and no object under the space's prefix remain, orphans included; another space's files stay", async () => {
    const person = await personWithSpace(db, "files");
    const neighbour = await personWithSpace(db, "files-neighbour");
    await upload(person.householdId, person.accountId);
    const kept = await upload(neighbour.householdId, neighbour.accountId);
    // An orphan object: no row names it (a put whose transaction never committed).
    await objects.put(`spaces/${person.householdId}/files/${randomUUID()}`, Buffer.from("sealed-orphan"));
    expect(await fileRows(person.householdId)).toBe(1);
    expect(prefixed(person.householdId)).toHaveLength(2);
    const neighbourObjects = prefixed(neighbour.householdId).map((k) => [k, objects.objects.get(k)]);

    const done = await eraseAccount(person.accountId, objects);

    expect(done.state).toBe("completed");
    expect(await fileRows(person.householdId)).toBe(0);
    expect(prefixed(person.householdId)).toEqual([]);
    expect(await keyRows(person.householdId)).toBe(0);
    // The neighbour: its row, its object and its bytes are untouched, and the file still reads.
    expect(await fileRows(neighbour.householdId)).toBe(1);
    expect(prefixed(neighbour.householdId).map((k) => [k, objects.objects.get(k)])).toEqual(neighbourObjects);
    expect((await files.read(neighbour.householdId, kept)).equals(csv())).toBe(true);
    // The step is recorded in the platform log before it runs (ids only).
    const audit = createAuditLog(db.databases.for("audit"));
    expect(
      (await audit.platformEntriesFor({ type: "file-storage.files", id: person.householdId })).map((e) => [
        e.action,
        e.changes[0]!.after,
      ]),
    ).toEqual([["delete", "erasure-request"]]);
  });

  it("NFR-12@poc FR 3: more objects than one listing returns (1 000) are all erased", async () => {
    const person = await personWithSpace(db, "files-many");
    for (let i = 0; i < 1_005; i += 1)
      await objects.put(`spaces/${person.householdId}/files/${randomUUID()}`, Buffer.from("x"));
    await eraseAccount(person.accountId, objects);
    expect(prefixed(person.householdId)).toEqual([]);
  });

  it("NFR-12@poc FR 3: a failure of the object store stops the erasure before the key step; a second run finishes it", async () => {
    const person = await personWithSpace(db, "files-failing");
    await upload(person.householdId, person.accountId);
    const failing: ObjectStorage = {
      ...objects,
      delete: async () => {
        throw new Error("object store unavailable");
      },
    };
    await expect(eraseAccount(person.accountId, failing)).rejects.toThrow("object store unavailable");
    // Nothing after the failing step ran: the key, the space's record and the file's row are still there.
    expect(await keyRows(person.householdId)).toBeGreaterThan(0);
    expect(await fileRows(person.householdId)).toBe(1);
    expect(prefixed(person.householdId)).toHaveLength(1);

    const done = await withTestErasureDatabases(db, async (erasureDatabases) => {
      const erasure = createDataErasure({
        databases: db.databases,
        erasureDatabases,
        log: localErasureLog({ dir }),
        objects,
        now: () => t,
      });
      const [pending] = await erasure.status();
      return erasure.run(pending!.requestId);
    });
    expect(done.state).toBe("completed");
    expect(await fileRows(person.householdId)).toBe(0);
    expect(prefixed(person.householdId)).toEqual([]);
    expect(await keyRows(person.householdId)).toBe(0);
  });
});
