import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import {
  memoryObjectStorage,
  type MemoryObjectStorage,
} from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { schedulerDailyTasks, workerQueues } from "../src/wiring.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { csv } from "../src/modules/file-storage/synthetic-files.ts";
import { STATEMENT_ROWS } from "../src/modules/file-storage/synthetic-files.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import type { AccountDirectory } from "../src/modules/accounts/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createImportSessionsServices } from "../src/modules/import-sessions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-01@main-flows FR 9 (row G1): the import draft — one per space, seen and opened by the user who started it only,
 * reopened by the same file, deleted 30 days after the last opening with a warning in the last 3 days; nothing is
 * written into the books before «Застосувати». The real API on a real PostgreSQL; every file and name is synthetic; the
 * clock is the test's.
 */
const WEB = "http://localhost:5173";
let now = Date.parse("2026-11-19T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let objects: MemoryObjectStorage;
let files: FileStorage;
let flags = fakeFlags();
let app: ReturnType<typeof buildServer>;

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

function call(space: Space, method: "GET" | "POST" | "DELETE", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...who(space, scoped),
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
const batchAudit = (householdId: string, action: string) =>
  n(
    "audit.entries WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND action = $2",
    householdId,
    action,
  );

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

const STATEMENT = csv();
const TSV = csv(STATEMENT_ROWS, "\t");

const accounts: Pick<AccountDirectory, "postingAccount"> = { postingAccount: async () => null };

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  objects = memoryObjectStorage();
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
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
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          // Every step is wired, so that the loop over the routes reaches the handlers, not an unwired service.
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

afterEach(() => {
  vi.restoreAllMocks();
  flags = fakeFlags();
  now = Date.parse("2026-11-19T10:00:00Z");
});

const SHA = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Another user of the same space (an Editor); never the one who started the import. */
const member = (space: Space, role: "editor" | "admin" | "viewer" = "editor"): Space & { role: string } => ({
  accountId: randomUUID(),
  householdId: space.householdId,
  role,
});

function callAs(
  who_: Space & { role?: string },
  method: "GET" | "POST" | "DELETE",
  url: string,
  body?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: who_.accountId,
        householdId: who_.householdId,
        ...(who_.role ? { role: who_.role as "editor" } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const draftOf = async (who_: Space & { role?: string }) =>
  (await callAs(who_, "GET", "/v1/import/draft")).json().draft as {
    batch: { id: string; state: string; files: { accepted: number } };
    deleteAt: string;
    warnsOfDeletion: boolean;
  } | null;

const DAY = 24 * 60 * 60 * 1000;

function dailyTasks(householdId: string) {
  return schedulerDailyTasks({
    databases: db.databases,
    audit,
    spaces: { spaceIds: async () => [householdId], membershipOf: spaces.membershipOf },
    now: clock.now,
    files,
  });
}
const cleanup = (householdId: string) =>
  dailyTasks(householdId)
    .find((t) => t.name === "import-sessions.cleanup")!
    .run();

describe("IMP-01@main-flows FR 9: one draft per space", () => {
  it("IMP-01@main-flows FR 9: a second batch is refused with IMPORT_DRAFT_EXISTS while the space has a draft; a closed draft frees the place", async () => {
    const space = await newSpace();
    const first = await newBatch(space);
    const second = await call(space, "POST", "/v1/import/batches", {});
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe("IMPORT_DRAFT_EXISTS");
    expect(await n("import_sessions.batches WHERE household_id = $1", space.householdId)).toBe(1);
    // «Почати заново» (FR 7): the cancelled draft is closed, a new one may start.
    expect((await call(space, "POST", `/v1/import/batches/${first}/cancel`)).statusCode).toBe(200);
    expect((await call(space, "POST", "/v1/import/batches", {})).statusCode).toBe(201);
  });

  it("IMP-01@main-flows FR 9: two simultaneous creations leave exactly one draft", async () => {
    const space = await newSpace();
    const res = await Promise.all([1, 2, 3, 4].map(() => call(space, "POST", "/v1/import/batches", {})));
    expect(res.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
    expect(await n("import_sessions.batches WHERE household_id = $1", space.householdId)).toBe(1);
  });

  it("IMP-01@main-flows FR 9: applied and rolled-back batches are history, not a draft", async () => {
    const space = await newSpace();
    const done = await newBatch(space);
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'applied' WHERE id = $1`, [done]);
    expect((await call(space, "POST", "/v1/import/batches", {})).statusCode).toBe(201);
  });

  it("IMP-01@main-flows FR 9: another space has its own draft", async () => {
    const one = await newSpace();
    const two = await newSpace();
    await newBatch(one);
    expect((await call(two, "POST", "/v1/import/batches", {})).statusCode).toBe(201);
    expect((await draftOf(two))?.batch.id).not.toBe((await draftOf(one))?.batch.id);
  });

  it("IMP-01@main-flows FR 9: a member's attempt to start an import while another user has the draft is refused without naming it", async () => {
    const space = await newSpace();
    const draft = await newBatch(space, "Секретна назва");
    const res = await callAs(member(space), "POST", "/v1/import/batches", {});
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("IMPORT_DRAFT_EXISTS");
    expect(res.body).not.toContain(draft);
    expect(res.body).not.toContain(space.accountId);
    expect(res.body).not.toContain("Секретна");
  });
});

describe("IMP-01@main-flows FR 9: the draft is the starter's alone", () => {
  it("IMP-01@main-flows FR 9: GET /v1/import/draft returns the caller's draft with its deletion day and none to another user", async () => {
    const space = await newSpace();
    expect(await draftOf(space)).toBeNull();
    const id = await newBatch(space);
    await upload(space, id, [{ name: "privat.csv", bytes: STATEMENT }]);
    const mine = await draftOf(space);
    expect(mine).toMatchObject({
      batch: { id, state: "uploaded", files: { accepted: 1 } },
      warnsOfDeletion: false,
    });
    expect(Date.parse(mine!.deleteAt)).toBe(now + 30 * DAY);
    expect(await draftOf(member(space))).toBeNull();
    expect(await draftOf(member(space, "admin"))).toBeNull();
  });

  it("IMP-01@main-flows FR 9: the history of imports and the batch read do not show another user's draft", async () => {
    const space = await newSpace();
    const id = await newBatch(space, "Секретна назва");
    const other = member(space);
    const list = await callAs(other, "GET", "/v1/import/batches");
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toEqual([]);
    expect(list.body).not.toContain("Секретна");
    expect((await callAs(other, "GET", `/v1/import/batches/${id}`)).statusCode).toBe(404);
    // The author sees it.
    expect((await call(space, "GET", "/v1/import/batches")).json().items).toHaveLength(1);
    // An applied batch of the author is the space's history, whoever reads it.
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'applied' WHERE id = $1`, [id]);
    expect((await callAs(other, "GET", "/v1/import/batches")).json().items).toHaveLength(1);
  });

  it("IMP-01@main-flows FR 9: every route of a batch refuses another user of the space and shows nothing of the draft", async () => {
    const space = await newSpace();
    const id = await newBatch(space, "Секретна назва");
    const up = await upload(space, id, [{ name: "секретний-файл.csv", bytes: STATEMENT }]);
    const fileId = up.json().files[0].id as string;
    const other = member(space);
    const doc = JSON.parse(
      readFileSync(new URL("../../../packages/api-contract/openapi.json", import.meta.url), "utf8"),
    ) as { paths: Record<string, Record<string, unknown>> };
    const routes = Object.entries(doc.paths)
      .filter(([p]) => p.startsWith("/v1/import/batches/{batchId}"))
      .flatMap(([p, ops]) => Object.keys(ops).map((method) => ({ p, method: method.toUpperCase() })))
      .filter(({ p, method }) => !(method === "POST" && p.endsWith("/files")));
    expect(routes.length).toBeGreaterThan(20);
    const reached: string[] = [];
    const seen: string[] = [];
    for (const { p, method } of routes) {
      const url = p.replace("{batchId}", id).replace("{fileId}", fileId);
      const asOther = await callAs(
        other,
        method as "GET",
        url,
        method === "POST" && !p.endsWith("/apply") ? {} : undefined,
      );
      const asOwner = await callAs(
        space,
        method as "GET",
        url,
        method === "POST" && !p.endsWith("/apply") ? {} : undefined,
      );
      // Never a success, never a datum of the draft.
      expect(asOther.statusCode, `${method} ${p}`).toBeGreaterThanOrEqual(400);
      expect(asOther.body, `${method} ${p}`).not.toContain("Секретна");
      expect(asOther.body, `${method} ${p}`).not.toContain("секретний");
      expect(asOther.body, `${method} ${p}`).not.toContain(fileId);
      // A request the handler reads is answered «not found» (or «forbidden» before the read); the rest fails in the
      // request's own validation, before any batch is read, with the same answer for the author.
      seen.push(`${method} ${p} ${asOther.statusCode}`);
      if ([403, 404].includes(asOther.statusCode)) reached.push(`${method} ${p}`);
      else expect(asOther.statusCode, `${method} ${p}`).toBe(asOwner.statusCode);
    }
    // The paths that matter are all among those that reached the guard. (A route whose optional service this app does not
    // wire — the re-parse, the original, the table, the history file — answers 500 before it reads any batch; each of
    // them reads the batch through the same `inSpace` filter, whose answer the routes above show.)
    for (const must of [
      "GET /v1/import/batches/{batchId}",
      "DELETE /v1/import/batches/{batchId}",
      "POST /v1/import/batches/{batchId}/cancel",
      "POST /v1/import/batches/{batchId}/apply",
      "GET /v1/import/batches/{batchId}/readiness",
      "POST /v1/import/batches/{batchId}/files/{fileId}/link",
      "POST /v1/import/batches/{batchId}/files/{fileId}/errors/link",
    ])
      expect(reached, seen.join("\n")).toContain(must);
  });

  it("IMP-01@main-flows FR 9: another user cannot upload files into, cancel or delete the draft, nor open it; it stays intact", async () => {
    const space = await newSpace();
    const id = await newBatch(space);
    await upload(space, id, [{ name: "privat.csv", bytes: STATEMENT }]);
    const other = member(space);
    const body = multipart([{ name: "x.csv", bytes: STATEMENT }]);
    const up = await app.inject({
      method: "POST",
      url: `/v1/import/batches/${id}/files`,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: other.accountId, householdId: other.householdId, role: "editor" }),
        "content-type": body.type,
      },
      payload: body.payload,
    });
    expect(up.statusCode).toBe(404);
    expect((await callAs(other, "POST", `/v1/import/batches/${id}/cancel`)).statusCode).toBe(404);
    expect((await callAs(other, "DELETE", `/v1/import/batches/${id}`)).statusCode).toBe(404);
    expect((await callAs(other, "POST", "/v1/import/draft/open", {})).statusCode).toBe(404);
    expect(
      (await callAs(other, "POST", "/v1/import/draft/open", { contentSha256: [SHA(STATEMENT)] })).statusCode,
    ).toBe(404);
    expect(await draftOf(space)).toMatchObject({ batch: { id, state: "uploaded", files: { accepted: 1 } } });
    expect(objectsOf(space.householdId)).toHaveLength(1);
  });

  it("IMP-01@main-flows FR 9: a scoped member (no batches) and another space get «not found» for the draft routes", async () => {
    const space = await newSpace();
    await newBatch(space);
    const scoped = await call(space, "GET", "/v1/import/draft", undefined, true);
    expect(scoped.statusCode).toBe(404);
    const stranger = await newSpace();
    expect(await draftOf(stranger)).toBeNull();
    expect((await call(stranger, "POST", "/v1/import/draft/open", {})).statusCode).toBe(404);
  });

  it("IMP-01@main-flows FR 9: a viewer role cannot open the draft (write permission)", async () => {
    const space = await newSpace();
    await newBatch(space);
    const viewer = member(space, "viewer");
    expect((await callAs(viewer, "POST", "/v1/import/draft/open", {})).statusCode).toBe(403);
  });
});

describe("IMP-01@main-flows FR 9: opening the draft", () => {
  it("IMP-01@main-flows FR 9: the same file chosen again opens the draft and starts its 30 days again", async () => {
    const space = await newSpace();
    const id = await newBatch(space);
    await upload(space, id, [{ name: "privat.csv", bytes: STATEMENT }]);
    now += 10 * DAY;
    const res = await call(space, "POST", "/v1/import/draft/open", { contentSha256: [SHA(STATEMENT)] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ matched: true, draft: { batch: { id } } });
    expect(Date.parse(res.json().draft.deleteAt)).toBe(now + 30 * DAY);
  });

  it("IMP-01@main-flows FR 9: another file does not open the draft: nothing changes, `matched` is false", async () => {
    const space = await newSpace();
    const id = await newBatch(space);
    await upload(space, id, [{ name: "privat.csv", bytes: STATEMENT }]);
    const before = await draftOf(space);
    now += 10 * DAY;
    const res = await call(space, "POST", "/v1/import/draft/open", { contentSha256: [SHA(TSV)] });
    expect(res.json()).toMatchObject({ matched: false, draft: { batch: { id } } });
    expect(res.json().draft.deleteAt).toBe(before!.deleteAt);
    const bad = await call(space, "POST", "/v1/import/draft/open", { contentSha256: ["not-a-hash"] });
    expect(bad.statusCode).toBe(400);
  });

  it("IMP-01@main-flows FR 9: «Продовжити імпорт» (no hashes) opens the draft and the opening is audited without a name or content", async () => {
    const space = await newSpace();
    const id = await newBatch(space, "Секретна назва");
    now += 5 * DAY;
    const res = await call(space, "POST", "/v1/import/draft/open", {});
    expect(res.statusCode).toBe(200);
    expect(res.json().matched).toBe(false);
    expect(Date.parse(res.json().draft.deleteAt)).toBe(now + 30 * DAY);
    await runWorker(space.householdId);
    expect(await batchAudit(space.householdId, "update")).toBeGreaterThanOrEqual(1);
    const { rows } = await db.owner.query<{ changes: unknown }>(
      `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_id = $2 AND action = 'update'`,
      [space.householdId, id],
    );
    expect(JSON.stringify(rows)).toContain("opened");
    expect(JSON.stringify(rows)).not.toContain("Секретна");
  });

  it("IMP-01@main-flows AC 4: a draft not opened for 27 days warns of its deletion day, and not before", async () => {
    const space = await newSpace();
    await newBatch(space);
    const created = now;
    now = created + 26 * DAY;
    expect((await draftOf(space))?.warnsOfDeletion).toBe(false);
    now = created + 27 * DAY;
    const warned = await draftOf(space);
    expect(warned?.warnsOfDeletion).toBe(true);
    expect(warned?.deleteAt).toBe(new Date(created + 30 * DAY).toISOString());
    // Opening starts the 30 days again: no warning.
    await call(space, "POST", "/v1/import/draft/open", {});
    expect((await draftOf(space))?.warnsOfDeletion).toBe(false);
  });
});

describe("IMP-01@main-flows FR 9, FR 7: deletion after 30 days and the books before «Застосувати»", () => {
  it("IMP-01@main-flows FR 9, FR 7: a draft not opened for 30 days is deleted with its originals; an opened one stays; the author has none then", async () => {
    const space = await newSpace();
    const id = await newBatch(space);
    await upload(space, id, [{ name: "privat.csv", bytes: STATEMENT }]);
    now += 29 * DAY;
    await call(space, "POST", "/v1/import/draft/open", {});
    now += 29 * DAY;
    await cleanup(space.householdId);
    expect(await draftOf(space)).not.toBeNull();
    now += 2 * DAY;
    await cleanup(space.householdId);
    expect(await draftOf(space)).toBeNull();
    expect(objectsOf(space.householdId)).toHaveLength(0);
    // The place is free again.
    expect((await call(space, "POST", "/v1/import/batches", {})).statusCode).toBe(201);
  });

  it("IMP-01@main-flows FR 7: a closed (cancelled) draft is deleted by the same rule, 30 days after its last action", async () => {
    const space = await newSpace();
    const id = await newBatch(space);
    await upload(space, id, [{ name: "privat.csv", bytes: STATEMENT }]);
    await call(space, "POST", `/v1/import/batches/${id}/cancel`);
    expect(await draftOf(space)).toBeNull();
    now += 30 * DAY + 1;
    await cleanup(space.householdId);
    expect(await n("import_sessions.batches WHERE household_id = $1", space.householdId)).toBe(0);
    expect(objectsOf(space.householdId)).toHaveLength(0);
  });

  it("IMP-01@main-flows FR 9: an applied batch is not deleted by the draft rule", async () => {
    const space = await newSpace();
    const id = await newBatch(space);
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'applied' WHERE id = $1`, [id]);
    now += 60 * DAY;
    await cleanup(space.householdId);
    expect(await n("import_sessions.batches WHERE household_id = $1", space.householdId)).toBe(1);
  });

  it("IMP-01@main-flows FR 6, AC 3: before «Застосувати» a draft with its files writes no account, category or transaction", async () => {
    const space = await newSpace();
    const counts = async () => ({
      accounts: await n("accounts.accounts WHERE household_id = $1", space.householdId),
      categories: await n("categories.categories WHERE household_id = $1", space.householdId),
      transactions: await n("transactions.transactions WHERE household_id = $1", space.householdId),
    });
    const before = await counts();
    const id = await newBatch(space);
    await upload(space, id, [
      { name: "privat.csv", bytes: STATEMENT },
      { name: "mono.tsv", bytes: TSV },
    ]);
    await call(space, "POST", "/v1/import/draft/open", {});
    expect(await counts()).toEqual(before);
    expect((await call(space, "GET", "/v1/accounts")).json().items ?? []).toEqual([]);
  });
});
