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
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { planImport } from "../src/modules/duplicate-matching/index.ts";
import { applyTx } from "../src/modules/import-sessions/adapters/db/store.ts";
import { applyBatch, type ApplyPorts } from "../src/modules/import-sessions/application/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of #2331: «Прибрати файл» (IMP-01@main-flows FR 10) on a real PostgreSQL — another member's draft and
 * another origin, the order of the commit and the original's removal, only that file's original, and the races with the
 * apply, the cancel and the deletion of the batch. Synthetic data only; the clock is the test's.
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
/** Runs before file-storage removes an original (a failure, or a look at what is committed by then). */
let beforeRemove: ((householdId: string, fileId: string) => Promise<void>) | null = null;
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

function call(
  space: Space,
  method: "GET" | "POST" | "DELETE",
  url: string,
  body?: unknown,
  scoped = false,
  origin = WEB,
) {
  return app.inject({
    method,
    url,
    headers: {
      origin,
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

/** 1 000,00 → 1 440,00 EUR, its figures agree: nothing to review with its account. */
const CLEAN = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
  `20.03.2026;-60.00;Переказ на ${OTHER_IBAN}`,
  "Кінцевий залишок:;1440.00 EUR",
]);

async function batchWith(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const created = await call(space, "POST", "/v1/import/batches", {});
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

/** A batch of these files parsed for the space's EUR account (or for none). */
async function parsedBatch(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[] = [{ name: "berezen.csv", bytes: CLEAN }],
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

async function imported(householdId: string, accountId?: string) {
  const { rows } = await db.owner.query<{
    amount: string;
    description: string | null;
    bank_description: string | null;
    source: string;
    import_batch_id: string;
    import_file_id: string;
    import_row: number;
    review: string | null;
    status: string;
  }>(
    `SELECT trim_scale(amount)::text AS amount, description, bank_description, source, import_batch_id, import_file_id,
            import_row, review, status
       FROM transactions.transactions WHERE household_id = $1 AND ($2::uuid IS NULL OR account_id = $2)
      ORDER BY import_batch_id, import_file_id, import_row`,
    [householdId, accountId ?? null],
  );
  return rows;
}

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
          files: {
            ...files,
            remove: async (householdId, fileId, actorId) => {
              await beforeRemove?.(householdId, fileId);
              return files.remove(householdId, fileId, actorId);
            },
          },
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

/** The apply's ports as the route wires them, with a gate before a chosen step. */
function portsOf(
  space: Space,
  gate: { open?: Promise<void>; write?: Promise<void>; reached?: () => void },
): ApplyPorts {
  const transactions = createImportedTransactions(db.databases.for("transactions"), {
    accounts,
    ledger: createLedger(db.databases.for("ledger")),
    audit,
    newId: randomUUID,
    now: clock.now,
  });
  return {
    run: (work) =>
      db.databases.for("import-sessions").inHousehold(space.householdId, (q) => work(applyTx(q))),
    open: async (purpose, sealed) => {
      if (gate.open) {
        gate.reached?.();
        await gate.open;
      }
      return keys.openBytes(space.householdId, purpose, sealed);
    },
    write: async (input, plan) => {
      if (gate.write) {
        gate.reached?.();
        await gate.write;
      }
      return transactions.write(space.householdId, input, plan);
    },
    settle: (input) => transactions.settle(space.householdId, input),
    plan: (planDeps, request) => planImport(planDeps, space.householdId, request),
  };
}

function gated() {
  let release!: () => void;
  let reached!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  const at = new Promise<void>((r) => (reached = r));
  return { wait, at, release, reached };
}

const deps = { newId: randomUUID, now: () => new Date(now) };

const remove = (space: Space, batchId: string, fileId: string, origin = WEB) =>
  call(space, "DELETE", `/v1/import/batches/${batchId}/files/${fileId}`, undefined, false, origin);

const originals = async (space: Space) =>
  (
    await db.owner.query<{ id: string }>(`SELECT id FROM file_storage.files WHERE household_id = $1`, [
      space.householdId,
    ])
  ).rows.map((r) => r.id);

const originalOfFile = async (fileId: string) =>
  (
    await db.owner.query<{ file_id: string }>(
      `SELECT file_id FROM import_sessions.batch_files WHERE id = $1`,
      [fileId],
    )
  ).rows[0]?.file_id;

const SECOND = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  "16.03.2026;700.00;Премія",
  "Кінцевий залишок:;1700.00 EUR",
]);
const TWO = [
  { name: "tayemna-nazva.csv", bytes: CLEAN },
  { name: "druha.csv", bytes: SECOND },
];

describe("sec2331: «Прибрати файл» — who may and what goes", () => {
  it("another member of the space (owner role) gets 404 for a draft that is not theirs; nothing changes", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, TWO);
    const res = await remove({ ...space, accountId: randomUUID() }, batch.batchId, batch.fileIds[0]!);
    expect(res.statusCode, res.body).toBe(404);
    expect(await originals(space)).toHaveLength(2);
  });

  it("another origin is refused (403) and nothing changes", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, TWO);
    const res = await remove(space, batch.batchId, batch.fileIds[0]!, "https://evil.example");
    expect(res.statusCode, res.body).toBe(403);
    expect(await originals(space)).toHaveLength(2);
  });

  it("a file of another batch of the same space is 404; both keep their files and versions", async () => {
    const space = await newSpace();
    const closed = await parsedBatch(space, TWO);
    expect((await call(space, "POST", `/v1/import/batches/${closed.batchId}/cancel`)).statusCode).toBe(200);
    const open = await parsedBatch(space, TWO);
    const versions = async () =>
      (
        await db.owner.query(
          `SELECT id, version, state FROM import_sessions.batches WHERE household_id = $1 ORDER BY id`,
          [space.householdId],
        )
      ).rows;
    const before = await versions();
    expect((await remove(space, open.batchId, closed.fileIds[0]!)).statusCode).toBe(404);
    expect(await versions()).toEqual(before);
    expect(await originals(space)).toHaveLength(4);
  });

  it("only that file's original goes, after the commit; the signed link to it is dead; no name in the answer", async () => {
    const space = await newSpace();
    // The same bytes twice: two originals of their own.
    const batch = await parsedBatch(space, [TWO[0]!, { name: "kopiya.csv", bytes: CLEAN }]);
    const [first, second] = [
      await originalOfFile(batch.fileIds[0]!),
      await originalOfFile(batch.fileIds[1]!),
    ];
    expect(first).not.toBe(second);
    const link = await call(
      space,
      "POST",
      `/v1/import/batches/${batch.batchId}/files/${batch.fileIds[0]}/link`,
    );
    expect(link.statusCode, link.body).toBe(200);
    const { token, url } = link.json() as { token?: string; url?: string };
    const opened = token ? `/v1/import/originals/${token}` : new URL(url!, WEB).pathname;
    expect((await call(space, "GET", opened)).statusCode).toBe(200);
    let rowAtRemoval: string | undefined = "not called";
    beforeRemove = async () => {
      rowAtRemoval = await originalOfFile(batch.fileIds[0]!);
    };
    try {
      const res = await remove(space, batch.batchId, batch.fileIds[0]!);
      expect(res.statusCode, res.body).toBe(200);
      expect(leakText(res.body)).not.toContain("tayemna");
    } finally {
      beforeRemove = null;
    }
    // Another connection already sees the row gone: the transaction was committed first.
    expect(rowAtRemoval).toBeUndefined();
    expect(await originals(space)).toEqual([second]);
    expect((await call(space, "GET", opened)).statusCode).toBe(404);
  });

  it("the original's removal fails after the commit: 500 without the name, the audit entry is not lost", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, TWO);
    beforeRemove = async () => {
      throw new Error("storage down: tayemna-nazva.csv");
    };
    try {
      const res = await remove(space, batch.batchId, batch.fileIds[0]!);
      expect(res.statusCode).toBe(500);
      expect(leakText(res.body)).not.toContain("tayemna");
    } finally {
      beforeRemove = null;
    }
    await work(space.householdId);
    const { rows } = await db.owner.query(
      `SELECT 1 FROM audit.entries WHERE household_id = $1 AND entity_id = $2 AND changes::text LIKE '%files.removed%'`,
      [space.householdId, batch.batchId],
    );
    expect(rows).toHaveLength(1);
  });

  // Defect (non-blocking, #2342): nothing finishes the removal later, not even the deletion of the batch.
  it.fails("an original whose removal failed goes with a retry or with the batch's deletion", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, TWO);
    beforeRemove = async () => {
      throw new Error("storage down");
    };
    try {
      await remove(space, batch.batchId, batch.fileIds[0]!);
    } finally {
      beforeRemove = null;
    }
    await remove(space, batch.batchId, batch.fileIds[0]!);
    await call(space, "DELETE", `/v1/import/batches/${batch.batchId}`);
    await work(space.householdId);
    expect(await originals(space)).toEqual([]);
  });
});

describe("sec2331: «Прибрати файл» against the other steps of the batch", () => {
  it("a removal between an apply's checks and its start refuses that apply: no transaction of the removed file", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, TWO);
    const g = gated();
    const stale = applyBatch(
      deps,
      portsOf(space, { open: g.wait, reached: g.reached }),
      space.accountId,
      batch.batchId,
    ).then(
      () => "applied",
      (e: Error) => e.name,
    );
    await g.at;
    const removed = await remove(space, batch.batchId, batch.fileIds[0]!);
    g.release();
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await stale).toBe("BatchStateErrorFor");
    expect(await imported(space.householdId)).toEqual([]);
    expect((await apply(space, batch.batchId)).statusCode).toBe(200);
    expect((await imported(space.householdId)).map((r) => r.import_file_id)).toEqual([batch.fileIds[1]]);
  });

  it("a removal during an apply that has started is refused (409); the original of the written rows stays", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, TWO);
    const g = gated();
    const running = applyBatch(
      deps,
      portsOf(space, { write: g.wait, reached: g.reached }),
      space.accountId,
      batch.batchId,
    );
    await g.at;
    const removed = await remove(space, batch.batchId, batch.fileIds[0]!);
    g.release();
    expect(removed.statusCode, removed.body).toBe(409);
    await running;
    expect(await originals(space)).toHaveLength(2);
    expect(await imported(space.householdId)).toHaveLength(3);
  });

  it("a removal racing the cancel or the deletion of the batch: 200, 404 or 409, never a 500 or a lost original", async () => {
    for (const step of ["cancel", "delete"] as const) {
      for (let i = 0; i < 4; i++) {
        const space = await newSpace();
        const batch = await parsedBatch(space, TWO);
        const [removed, other] = await Promise.all([
          remove(space, batch.batchId, batch.fileIds[0]!),
          step === "cancel"
            ? call(space, "POST", `/v1/import/batches/${batch.batchId}/cancel`)
            : call(space, "DELETE", `/v1/import/batches/${batch.batchId}`),
        ]);
        expect([200, 404, 409], removed.body).toContain(removed.statusCode);
        expect(other.statusCode, other.body).toBe(200);
        const left = step === "delete" ? 0 : removed.statusCode === 200 ? 1 : 2;
        expect(await originals(space)).toHaveLength(left);
      }
    }
  });
});
