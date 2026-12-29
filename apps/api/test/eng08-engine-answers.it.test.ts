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
import { leakText } from "./leak-text.ts";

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
let on = true;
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

const rowsOf = async (table: string, batchId: string) =>
  (await db.owner.query(`SELECT * FROM import_sessions.${table} WHERE batch_id = $1`, [batchId])).rows;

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

describe("ENG-08@engine FR 6: the answers through the API", () => {
  it("ENG-08@engine FR 6: an answer is kept sealed with the file, the file is read with it, and one audit entry names the fields", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const before = await shown(space, b);
    expect(before.open.map((o) => o.field)).toContain("date-order");

    const res = await call(space, "POST", answers(b), { parseId: before.parseId, set: ANSWER });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ rowsBefore: 3, rowsAfter: 3, reopened: [] });
    const after = await shown(space, b);
    expect(after.parseId).toBe(res.json().parseId);
    expect(after.answers).toEqual(ANSWER);
    expect(after.open.map((o) => o.field)).not.toContain("date-order");

    const [stored] = await rowsOf("file_engine_answers", b.batchId);
    expect(stored!["answers_sealed"].toString("utf8")).not.toContain("dateOrder");
    const { rows } = await db.owner.query<{ changes: { field: string }[] }>(
      `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_id = $2
         AND changes::text LIKE '%files.answers%'`,
      [space.householdId, b.batchId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.changes.map((c) => c.field)).toEqual([
      "files.answers.t1.roles",
      "files.answers.t1.dateOrder",
      "files.answers.t1.direction",
    ]);
    expect(JSON.stringify(rows)).not.toContain("Secretshop");

    // The parse it was asked against is gone: a state conflict.
    const stale = await call(space, "POST", answers(b), {
      parseId: before.parseId,
      set: { tables: { "1": { dateOrder: "mdy" } } },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "BATCH_STATE_CONFLICT" });

    // Gone with the file of the batch.
    await db.owner.query(`DELETE FROM import_sessions.batch_files WHERE id = $1`, [b.fileId]);
    expect(await rowsOf("file_engine_answers", b.batchId)).toEqual([]);
  });

  it("ENG-08@engine FR 6: the owner, an admin and an editor may answer; a viewer and a scoped member may not; another space finds nothing", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const b = await parsed(space);
    const { parseId } = await shown(space, b);
    const body = { parseId, set: ANSWER };
    for (const [who, status] of [
      [{ role: "viewer" }, [403]],
      [{ role: "editor", scoped: true }, [403, 404]],
    ] as const) {
      for (const res of [
        await call(space, "GET", reading(b), undefined, who),
        await call(space, "POST", answers(b), body, who),
      ]) {
        // A scoped member is refused before the batch is read (the platform's permission or «not found»).
        expect(status, res.body).toContain(res.statusCode);
        expect(leakText(res.body)).not.toContain("Secretshop");
      }
    }
    expect((await call(stranger, "GET", reading(b))).statusCode).toBe(404);
    expect((await call(stranger, "POST", answers(b), body)).statusCode).toBe(404);
    expect(await rowsOf("file_engine_answers", b.batchId)).toEqual([]);
    for (const role of ["admin", "editor"] as const)
      expect((await call(space, "GET", reading(b), undefined, { role })).statusCode).toBe(200);
    expect((await call(space, "POST", answers(b), body, { role: "editor" })).statusCode).toBe(200);
    const next = (await shown(space, b)).parseId;
    const admin = await call(
      space,
      "POST",
      answers(b),
      { parseId: next, clear: [{ table: 1, field: "dateOrder" }] },
      { role: "admin" },
    );
    expect(admin.statusCode, admin.body).toBe(200);
  });

  it("ENG-08@engine FR 6: a misshaped answer is 422 and an applied batch takes none; nothing is written", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const { parseId } = await shown(space, b);
    for (const [body, status] of [
      [{ parseId, set: { tables: { "1": { feeIncluded: "yes" } } } }, 422],
      // A name the body's own schema does not know is the platform's refusal, before the module is asked.
      [{ parseId, set: { words: "x" } }, 400],
      [{ parseId, clear: [{ table: 1, field: "words" }] }, 400],
    ] as const) {
      const res = await call(space, "POST", answers(b), body);
      expect(res.statusCode, res.body).toBe(status);
    }
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'applied' WHERE id = $1`, [b.batchId]);
    const applied = await call(space, "POST", answers(b), { parseId, set: ANSWER });
    expect(applied.statusCode).toBe(409);
    expect(applied.json()).toMatchObject({ code: "IMPORT_BATCH_APPLIED" });
    expect(await rowsOf("file_engine_answers", b.batchId)).toEqual([]);
  });

  it("ENG-08@engine AC19: flag off — the file is read the old way, no reading is told, no answer is taken, nothing is written", async () => {
    const space = await newSpace();
    on = false;
    try {
      const b = await parsed(space);
      const before = await rowsOf("file_parses", b.batchId);
      expect(before[0]!["engine_version"]).not.toBe("n1");
      expect((await call(space, "GET", reading(b))).json()).toEqual({ reading: null });
      const res = await call(space, "POST", answers(b), { parseId: before[0]!["parse_id"], set: ANSWER });
      expect(res.statusCode, res.body).toBe(409);
      expect(await rowsOf("file_parses", b.batchId)).toEqual(before);
      expect(await rowsOf("file_engine_answers", b.batchId)).toEqual([]);
    } finally {
      on = true;
    }
  });
});

describe("ENG-08@engine FR 6: a file is reached only through its own batch", () => {
  it("ENG-08@engine FR 6: a file id of another batch is 404 to read and to answer, and another member's batch is not found", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const { parseId } = await shown(space, b);
    const other: Space = { ...space, accountId: randomUUID() };
    const own = await parsed(other);
    const crossed = { batchId: own.batchId, fileId: b.fileId };
    for (const [who, at] of [
      [other, crossed],
      [other, b],
      [space, crossed],
    ] as const)
      for (const res of [
        await call(who, "GET", reading(at)),
        await call(who, "POST", answers(at), { parseId, set: ANSWER }),
      ]) {
        expect(res.statusCode, res.body).toBe(404);
        expect(leakText(res.body)).not.toContain("Secretshop");
      }
    expect(await rowsOf("file_engine_answers", own.batchId)).toEqual([]);
    expect(await rowsOf("file_engine_answers", b.batchId)).toEqual([]);
  });
});

describe("ENG-08@engine FR 13: the audit entry itself", () => {
  it("ENG-08@engine AC16: the entry of an answer holds columns, codes, ids and counts, and nothing of the file or typed", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const { parseId } = await shown(space, b);
    const iban = "DE89370400440532013000";
    const set = {
      tables: {
        "1": {
          ...ANSWER.tables["1"],
          states: [{ value: "Secretword", meaning: "void" }],
          debited: [{ record: 3, value: "98765.43" }],
          direction: [...ANSWER.tables["1"].direction, { field: "type", type: iban, value: "as-marked" }],
        },
      },
    };
    const res = await call(space, "POST", answers(b), { parseId, set });
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await db.owner.query<{
      changes: { field: string; before: string | null; after: string | null }[];
    }>(
      `SELECT * FROM audit.entries WHERE household_id = $1 AND entity_id = $2
         AND changes::text LIKE '%files.answers%'`,
      [space.householdId, b.batchId],
    );
    expect(rows).toHaveLength(1);
    const code = /^(?:reopened|amount=2,balance=none|dmy|count=\d+(?:;[a-z:,-]+)?(?:;changed=\d+)?)$/;
    for (const { field, before, after } of rows[0]!.changes) {
      expect(field).toMatch(/^files\.answers\.t1\.(?:roles|dateOrder|direction|states|debited)$/);
      for (const value of [before, after]) if (value !== null) expect(value).toMatch(code);
    }
    const entry = JSON.stringify(rows);
    for (const secret of ["Secretshop", "Secretword", "98765", "10.00", "100.00", "03.04.2026", iban])
      expect(entry).not.toContain(secret);

    // «Розібрати» of the whole batch drops the answers and says how many files had them, nothing more.
    const whole = await call(space, "POST", `/v1/import/batches/${b.batchId}/parse`, {});
    expect(whole.statusCode, whole.body).toBe(200);
    const dropped = await db.owner.query(
      `SELECT 1 FROM audit.entries WHERE household_id = $1 AND entity_id = $2
         AND changes @> '[{"field":"files.answers.dropped","after":"1"}]'`,
      [space.householdId, b.batchId],
    );
    expect(dropped.rows).toHaveLength(1);
  });
});

/** The file's three rows add up to 85.00. */
const TYPED = { closing: "73604.00" };
const ON_TOP = async (space: Space, b: Batch, set: unknown, who: Who = {}) =>
  call(space, "POST", answers(b), { parseId: (await shown(space, b)).parseId, set }, who);
const engineStatus = async (space: Space, b: Batch) =>
  (await shown(space, b)) as unknown as {
    balanceEntry: string | null;
    status: { status: string; groups: { difference: unknown }[] };
  };
const auditOf = async (space: Space) =>
  JSON.stringify(
    (await db.owner.query(`SELECT * FROM audit.entries WHERE household_id = $1`, [space.householdId])).rows,
  ).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "");

describe("ENG-07@engine FR 12: the typed closing balance through the API", () => {
  it("ENG-07@engine AC8, AC20: the computed figure is not told before it is typed; typed, it proves the file, is kept sealed and stays out of the audit; IMP-17@engine FR 2: another figure is a mismatch", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    expect((await ON_TOP(space, b, ANSWER)).statusCode).toBe(200);
    const before = await engineStatus(space, b);
    expect(before.status.status).toBe("unverified");
    expect(before.balanceEntry).toBe("closing");
    for (const url of [reading(b), `/v1/import/batches/${b.batchId}`])
      expect(leakText((await call(space, "GET", url)).body)).not.toContain("73604");

    const kept = await rowsOf("file_engine_answers", b.batchId);
    for (const balance of [{ ...TYPED, opening: "1.00" }, { closing: 73604 }, { closing: "73,604" }]) {
      const res = await ON_TOP(space, b, { balance });
      expect(res.statusCode, res.body).toBe(422);
    }
    expect(await rowsOf("file_engine_answers", b.batchId)).toEqual(kept);

    expect((await ON_TOP(space, b, { balance: TYPED })).statusCode).toBe(200);
    const after = await engineStatus(space, b);
    expect(after.status.status).toBe("verified-by-person");
    expect((await shown(space, b)).answers).toEqual({ ...ANSWER, balance: TYPED });
    const [stored] = await rowsOf("file_engine_answers", b.batchId);
    expect(stored!["answers_sealed"].toString("utf8")).not.toContain("73604");
    expect(await auditOf(space)).toContain("files.answers.file.balance");
    expect(await auditOf(space)).not.toContain("73604");

    // Another answer changes what the rows add up to: the same typed figure is checked again.
    const turned = { tables: { "1": { direction: [{ field: "table", value: "reversed" }] } } };
    expect((await ON_TOP(space, b, turned)).statusCode).toBe(200);
    expect((await engineStatus(space, b)).status).toMatchObject({
      status: "mismatch",
      groups: [{ difference: { kind: "closing-balance", value: "170" } }],
    });
    expect((await ON_TOP(space, b, ANSWER)).statusCode).toBe(200);
    expect((await ON_TOP(space, b, { balance: { closing: "73603.99" } })).statusCode).toBe(200);
    expect((await engineStatus(space, b)).status).toMatchObject({
      status: "mismatch",
      groups: [{ difference: { kind: "closing-balance", value: "-0.01" } }],
    });
  });

  it("ENG-07@engine FR 12: who may answer may type the balance; a viewer, a scoped member and another space may not; flag off takes none", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const b = await parsed(space);
    expect((await ON_TOP(space, b, ANSWER)).statusCode).toBe(200);
    const { parseId } = await shown(space, b);
    const body = { parseId, set: { balance: TYPED } };
    const kept = await rowsOf("file_engine_answers", b.batchId);
    for (const who of [{ role: "viewer" }, { role: "editor", scoped: true }] as const)
      expect([403, 404]).toContain((await call(space, "POST", answers(b), body, who)).statusCode);
    expect((await call(stranger, "POST", answers(b), body)).statusCode).toBe(404);
    on = false;
    try {
      expect((await call(space, "POST", answers(b), body)).statusCode).toBe(409);
    } finally {
      on = true;
    }
    expect(await rowsOf("file_engine_answers", b.batchId)).toEqual(kept);
    for (const role of ["editor", "admin", "owner"] as const) {
      const res = await ON_TOP(space, b, { balance: TYPED }, { role });
      expect(res.statusCode, res.body).toBe(200);
    }
  });
});

describe("SEC-2646 through the API", () => {
  const mark = async (space: Space, b: Batch, d: object) =>
    call(space, "POST", `/v1/import/batches/${b.batchId}/decisions`, {
      decisions: [{ fileId: b.fileId, ...d }],
    });
  const stored = async (space: Space, b: Batch) =>
    (await call(space, "GET", `/v1/import/batches/${b.batchId}/decisions`))
      .json()
      .decisions.map((d: { kind?: string; decision?: { kind: string } }) => d.kind ?? d.decision?.kind);
  it("IMP-17@engine AC1: a balance choice made on one typed figure does not answer another", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    await ON_TOP(space, b, { ...ANSWER, balance: { closing: "73603.99" } });
    const res = await mark(space, b, {
      kind: "balance",
      choice: "update",
      parseId: (await shown(space, b)).parseId,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await ON_TOP(space, b, { balance: { closing: "7360.39" } })).statusCode).toBe(200);
    const look = await mark(space, b, { kind: "rows-reviewed", parseId: (await shown(space, b)).parseId });
    expect(look.statusCode, look.body).toBe(200);
    expect(await stored(space, b)).toEqual(["rows-reviewed"]);
  });
});
