import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser, PARSE_ENGINE_VERSION } from "../src/modules/file-parsers/index.ts";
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
  createOriginalService,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportOrigins, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { errorFileCsv } from "../src/modules/import-sessions/domain/index.ts";
import { parsePurpose } from "../src/modules/import-sessions/application/parse.ts";
import { workbook } from "./xlsx.test-helper.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * The origin of an imported operation (ENG-07@engine FR 6, AC7) and what a new version of the engine leaves alone
 * (FR 15, AC18, AC19), through the real API on a real PostgreSQL with the real parse worker. «A previous version» is a
 * parse whose stored version is set to an older one, as a batch read before a release holds. Synthetic data only; the
 * clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
// Synthetic numbers built so no real-looking literal sits in the source.
const OTHER_IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");
const SPLIT = ["4111", "2222", "3333", "4444"];
const OLD_VERSION = "1";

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

function call(
  space: Space,
  method: "GET" | "POST" | "PUT",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

const OTHER_TEMPLATE = {
  schemaVersion: 1,
  file: { delimiter: ";" },
  columns: [{ column: 4, role: "ignore" }],
} as const;

/** Rows 2 and 3 are operations; row 3 holds an IBAN in one cell and a card number written over four. */
const FILE = text([
  "Дата;Сума;Опис;Г1;Г2;Г3;Г4",
  "15.03.2026;-12.50;Синтетична кав'ярня;;;;",
  `16.03.2026;-60.00;Переказ на ${OTHER_IBAN};${SPLIT.join(";")}`,
]);

async function batchWith(
  space: Space,
  bytes: Buffer,
  name = "berezen.csv",
): Promise<{ batchId: string; fileId: string }> {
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
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileId: (res.json().files as { id: string }[])[0]!.id };
}

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser: isolatedStatementParser(),
});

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

const url = (b: { batchId: string; fileId: string }, tail: string) =>
  `/v1/import/batches/${b.batchId}/files/${b.fileId}/${tail}`;

async function parsed(space: Space, bytes: Buffer = FILE, recipeId?: string, name?: string) {
  const batch = await batchWith(space, bytes, name);
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: [{ fileId: batch.fileId, accountId: space.eur, ...(recipeId ? { recipeId } : {}) }],
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  return batch;
}

async function applied(space: Space, bytes: Buffer = FILE) {
  return apply(space, await parsed(space, bytes));
}

async function apply(space: Space, batch: { batchId: string; fileId: string }) {
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  const { rows } = await db.owner.query<{ id: string; import_row: number }>(
    `SELECT id, import_row FROM transactions.transactions WHERE household_id = $1 AND import_batch_id = $2
      ORDER BY import_row`,
    [space.householdId, batch.batchId],
  );
  return { ...batch, ids: rows.map((r) => r.id), rows: rows.map((r) => r.import_row) };
}

const originUrl = (id: string) => `/v1/import/transactions/${id}/origin`;
const origin = async (space: Space, id: string) => {
  const res = await call(space, "GET", originUrl(id));
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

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
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
            original: createOriginalService({
              files,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              reader: isolatedStatementParser(),
            }),
            reparse: createImportParsePorts(parseModules()),
          },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
          },
          origin: { transactions: createImportOrigins(db.databases.for("transactions")) },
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

describe("ENG-07@engine AC7, FR 6: the origin of an imported operation", () => {
  it("ENG-07@engine AC7: the file's row, its source cells and the version of the rules; an IBAN and a number over several cells show only the last 4", async () => {
    const space = await newSpace();
    const batch = await applied(space);
    expect(batch.rows).toEqual([2, 3]);
    const first = await origin(space, batch.ids[0]!);
    expect(first).toEqual({
      status: "available",
      reason: null,
      batchId: batch.batchId,
      fileId: batch.fileId,
      row: 2,
      cells: ["15.03.2026", "-12.50", "Синтетична кав'ярня", "", "", "", ""],
      width: 7,
      rules: { engineVersion: PARSE_ENGINE_VERSION, profileSetVersion: expect.any(String), recipe: null },
    });
    const res = await call(space, "GET", originUrl(batch.ids[1]!));
    expect(res.json()).toMatchObject({
      row: 3,
      cells: ["16.03.2026", "-60.00", "Переказ на …4821", "…", "…", "…", "4444"],
    });
    expect(leakText(res.body)).not.toContain(OTHER_IBAN);
    for (const part of SPLIT.slice(0, 3)) expect(leakText(res.body)).not.toContain(part);
    // Sealed at rest: the database holds no cell in the clear.
    const { rows } = await db.owner.query<{ sealed: Buffer }>(
      `SELECT rows_sealed AS sealed FROM import_sessions.file_parses WHERE batch_id = $1`,
      [batch.batchId],
    );
    expect(rows[0]!.sealed.includes(Buffer.from("Синтетична"))).toBe(false);
  });

  it("ENG-07@engine AC7: every role reads it; a scoped member, another space and an unknown id get one and the same 404; a rolled-back operation too", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const batch = await applied(space);
    const id = batch.ids[0]!;
    for (const role of ["owner", "admin", "editor", "viewer", "advisor"])
      expect((await call(space, "GET", originUrl(id), undefined, { role })).statusCode, role).toBe(200);
    const missing = await call(space, "GET", originUrl(randomUUID()));
    expect(missing.statusCode).toBe(404);
    for (const res of [
      await call(space, "GET", originUrl(id), undefined, { role: "editor", scoped: true }),
      await call(stranger, "GET", originUrl(id)),
    ]) {
      expect(res.statusCode).toBe(404);
      expect({ ...res.json(), requestId: undefined }).toEqual({ ...missing.json(), requestId: undefined });
      expect(leakText(res.body)).not.toContain("Синтетична");
    }
    await db.owner.query(`UPDATE transactions.transactions SET rolled_back_at = now() WHERE id = $1`, [id]);
    expect((await call(space, "GET", originUrl(id))).statusCode).toBe(404);
  });

  it("ENG-07@engine FR 6: where there is no source the answer says so — entered by hand, not recorded, original gone, row not found — and carries no empty cells", async () => {
    const space = await newSpace();
    const gone = (reason: string) => ({ status: "unavailable", reason, cells: null, width: null });
    const batch = await applied(space);
    const [a, b] = batch.ids as [string, string];
    const byHand = randomUUID();
    await db.owner.query(`UPDATE transactions.transactions SET import_row = 999 WHERE id = $1`, [a]);
    expect(await origin(space, a)).toMatchObject({ ...gone("row-not-found"), row: 999 });
    await db.owner.query(
      `UPDATE transactions.transactions SET import_file_id = NULL, import_row = NULL WHERE id = $1`,
      [a],
    );
    expect(await origin(space, a)).toMatchObject({ ...gone("not-recorded"), row: null, rules: null });
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency,
                                              occurred_on, status, source)
       SELECT household_id, $2, account_id, subaccount_id, amount, currency, occurred_on, status, 'manual'
         FROM transactions.transactions WHERE id = $1`,
      [a, byHand],
    );
    expect(await origin(space, byHand)).toMatchObject({ ...gone("manual"), batchId: null, rules: null });
    const { rows } = await db.owner.query<{ file_id: string }>(
      `SELECT file_id FROM import_sessions.batch_files WHERE id = $1`,
      [batch.fileId],
    );
    await files.remove(space.householdId, rows[0]!.file_id, space.accountId);
    expect(await origin(space, b)).toMatchObject({
      ...gone("original-gone"),
      row: 3,
      rules: { engineVersion: PARSE_ENGINE_VERSION },
    });
  });

  it("ENG-07@engine AC7: a corrected error file shows the cells of the row as the import read it", async () => {
    const space = await newSpace();
    const csv = errorFileCsv(
      [
        {
          row: 5,
          reason: "date-unreadable",
          date: "17.03.2026",
          amount: "-7.00",
          currency: "EUR",
          description: "Виправлений синтетичний рядок",
          balance: null,
          account: null,
          category: null,
          note: null,
          tags: null,
        },
      ],
      { locale: "uk", batchId: randomUUID() },
    );
    const batch = await applied(space, csv);
    // The reading is a statement rebuilt from the file: its numbers are not the file's, so none is given.
    expect(await origin(space, batch.ids[0]!)).toMatchObject({
      status: "available",
      row: null,
      cells: ["17.03.2026", "-7.00", "EUR", "Виправлений синтетичний рядок", ""],
    });
  });

  it("ENG-07@engine FR 6: the batch's record holds the version and the checks, each passed, failed or impossible", async () => {
    const space = await newSpace();
    const batch = await parsed(
      space,
      text([
        "Вхідний залишок:;100.00 EUR",
        "Дата;Сума;Опис",
        "15.03.2026;5.00;Покупка",
        "Кінцевий залишок:;999.00 EUR",
      ]),
    );
    const chosen = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [{ kind: "balance", fileId: batch.fileId, choice: "keep" }],
    });
    expect(chosen.statusCode, chosen.body).toBe(200);
    const done = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`);
    expect(done.statusCode, done.body).toBe(200);
    const res = await call(space, "GET", "/v1/import/history");
    expect(res.statusCode, res.body).toBe(200);
    const file = res.json().items.find((i: { batch: { id: string } }) => i.batch.id === batch.batchId)
      .files[0];
    expect(file.engineVersion).toBe(PARSE_ENGINE_VERSION);
    expect(file.checks).toContainEqual({ kind: "balance-equation", state: "failed", currency: null });
    expect(file.checks).toContainEqual({ kind: "balance-chain", state: "impossible", currency: null });
    const clean = await applied(
      space,
      text([
        "Вхідний залишок:;200.00 EUR",
        "Дата;Сума;Опис",
        "20.04.2026;7.00;Покупка",
        "Кінцевий залишок:;207.00 EUR",
      ]),
    );
    const again = (await call(space, "GET", "/v1/import/history")).json().items;
    expect(
      again.find((i: { batch: { id: string } }) => i.batch.id === clean.batchId).files[0].checks,
    ).toContainEqual({ kind: "balance-equation", state: "passed", currency: null });
  });
});

describe("ENG-07@engine FR 6: security review of the origin", () => {
  const digits = (n: number) => Array.from({ length: n }, (_, i) => String((i * 7 + 3) % 10)).join("");

  it("ENG-07@engine FR 6: a statement of one account shows neither its account's number nor a 26-digit one whole", async () => {
    const space = await newSpace();
    const [own, other] = [digits(10), digits(26)];
    const batch = await applied(
      space,
      text([
        "Date;Amount;Currency;Description;Account number",
        `15.03.2026;-12.50;EUR;Synthetic ${other};${own}`,
        `16.03.2026;-13.50;EUR;Synthetic shop;${own}`,
      ]),
    );
    const res = await call(space, "GET", originUrl(batch.ids[0]!));
    expect(res.statusCode, res.body).toBe(200);
    expect(leakText(res.body)).not.toContain(other);
    expect(res.json().cells).toEqual([
      "15.03.2026",
      "-12.50",
      "EUR",
      `Synthetic …${other.slice(-4)}`,
      `…${own.slice(-4)}`,
    ]);
  });

  it("ENG-07@engine FR 6: a batch the caller does not see answers «not recorded», nothing of its reading and no 500", async () => {
    const space = await newSpace();
    const batch = await applied(space);
    await db.owner.query(`UPDATE import_sessions.batches SET deleting_at = now() WHERE id = $1`, [
      batch.batchId,
    ]);
    const res = await call(space, "GET", originUrl(batch.ids[0]!));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      status: "unavailable",
      reason: "not-recorded",
      cells: null,
      rules: null,
    });
  });
});

describe("ENG-07@engine FR 15: a new version of the engine", () => {
  const stored = async (batchId: string) => {
    const q = async (sql: string) => (await db.owner.query(sql, [batchId])).rows;
    return {
      batch: await q(`SELECT state, version FROM import_sessions.batches WHERE id = $1`),
      parses: await q(
        `SELECT parse_id, engine_version, md5(rows_sealed) AS rows FROM import_sessions.file_parses WHERE batch_id = $1`,
      ),
      operations: await q(
        `SELECT id, amount, occurred_on, description, import_row, version FROM transactions.transactions
          WHERE import_batch_id = $1 ORDER BY import_row`,
      ),
    };
  };
  const age = (batchId: string) =>
    db.owner.query(`UPDATE import_sessions.file_parses SET engine_version = $2 WHERE batch_id = $1`, [
      batchId,
      OLD_VERSION,
    ]);

  it("ENG-07@engine AC18: a batch applied under a previous version keeps its operations and status; the new engine does not read it again", async () => {
    const space = await newSpace();
    const batch = await applied(space);
    await age(batch.batchId);
    const before = await stored(batch.batchId);
    await work(space.householdId);
    expect((await call(space, "GET", "/v1/import/history")).statusCode).toBe(200);
    expect((await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).statusCode).toBe(200);
    expect((await origin(space, batch.ids[0]!)).rules.engineVersion).toBe(OLD_VERSION);
    expect((await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`)).json().first).toBe(false);
    await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {});
    await work(space.householdId);
    expect(
      (await call(space, "POST", url(batch, "reparse"), { recipe: OTHER_TEMPLATE, confirmed: true }))
        .statusCode,
    ).toBe(409);
    expect(await stored(batch.batchId)).toEqual(before);
  });

  it("ENG-07@engine AC19: an open draft keeps its reading until the person chooses «Перечитати»; then it shows the new reading and version", async () => {
    const space = await newSpace();
    const batch = await parsed(space);
    await age(batch.batchId);
    const view = async () =>
      (await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`)).json().files[0];
    const before = await stored(batch.batchId);
    await work(space.householdId);
    expect((await view()).engineVersion).toBe(OLD_VERSION);
    expect((await call(space, "GET", url(batch, "review/rows"))).statusCode).toBe(200);
    expect(await stored(batch.batchId)).toEqual(before);
    const res = await call(space, "POST", url(batch, "reparse"), { recipe: OTHER_TEMPLATE, confirmed: true });
    expect(res.statusCode, res.body).toBe(200);
    expect((await view()).engineVersion).toBe(PARSE_ENGINE_VERSION);
    expect((await stored(batch.batchId)).parses).not.toEqual(before.parses);
  });
});

describe("ENG-07@engine FR 6, AC7: the row is read as the parse read it", () => {
  /** An unclosed quote in the first row: with the default quote rule rows 2–4 are one cell. */
  const QUOTED = text([
    "Дата;Сума;Опис;Нотатка",
    '15.03.2026;-12.50;Кава;"відкрита',
    "16.03.2026;-60.00;Ринок;б",
    '17.03.2026;-70.00;Книги;"в',
    "18.03.2026;-80.00;Аптека;г",
  ]);
  const NO_QUOTE = { schemaVersion: 1, file: { delimiter: ";", quote: "none" } } as const;
  const MARKET = ["16.03.2026", "-60.00", "Ринок", "б"];

  const template = async (space: Space) => {
    const res = await call(space, "POST", "/v1/import/recipes", {
      name: `Синтетичний банк ${randomUUID().slice(0, 8)}`,
      recipe: NO_QUOTE,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { id: string; name: string };
  };
  const dropQuoteRule = async (space: Space, saved: { id: string; name: string }) => {
    const res = await call(space, "PUT", `/v1/import/recipes/${saved.id}`, {
      name: saved.name,
      recipe: { schemaVersion: 1, file: { delimiter: ";" } },
      expectedVersion: 1,
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const ownRows = async (space: Space, ids: readonly string[]) => {
    const shown = [];
    for (const id of ids) shown.push(await origin(space, id));
    expect(shown.map((o) => [o.row, o.cells?.[0]])).toEqual([
      [2, "15.03.2026"],
      [3, "16.03.2026"],
      [4, "17.03.2026"],
      [5, "18.03.2026"],
    ]);
    expect(shown[1].cells).toEqual(MARKET);
  };

  it("ENG-07@engine AC7: after «Перечитати» with an unsaved recipe the cells and the pane follow that recipe", async () => {
    const space = await newSpace();
    const batch = await parsed(space, QUOTED);
    const res = await call(space, "POST", url(batch, "reparse"), { recipe: NO_QUOTE, confirmed: true });
    expect(res.statusCode, res.body).toBe(200);
    const pane = await call(space, "GET", url(batch, "review/original"));
    expect(pane.statusCode, pane.body).toBe(200);
    expect(pane.json().rows[2].cells).toEqual(MARKET);
    await ownRows(space, (await apply(space, batch)).ids);
  });

  it("ENG-07@engine AC7: a template edited after the import changes nothing of what is shown", async () => {
    const space = await newSpace();
    const saved = await template(space);
    const done = await apply(space, await parsed(space, QUOTED, saved.id));
    await dropQuoteRule(space, saved);
    await ownRows(space, done.ids);
  });

  /** A parse sealed before the read options were kept. */
  const forgetReadOptions = async (space: Space, batch: { batchId: string }) => {
    const { rows } = await db.owner.query<{ file: string; parse: string; sealed: Buffer }>(
      `SELECT batch_file_id AS file, parse_id AS parse, rows_sealed AS sealed
         FROM import_sessions.file_parses WHERE batch_id = $1`,
      [batch.batchId],
    );
    const { file, parse, sealed } = rows[0]!;
    const purpose = parsePurpose(file, parse);
    const value = JSON.parse(
      new TextDecoder().decode(await keys.openBytes(space.householdId, purpose, sealed)),
    ) as { readOptions?: unknown };
    expect(value.readOptions).toBeDefined();
    delete value.readOptions;
    const again = await keys.sealBytes(
      space.householdId,
      purpose,
      new TextEncoder().encode(JSON.stringify(value)),
    );
    await db.owner.query(`UPDATE import_sessions.file_parses SET rows_sealed = $2 WHERE batch_id = $1`, [
      batch.batchId,
      Buffer.from(again),
    ]);
  };

  it("ENG-07@engine AC7: an older parse shows a row only when its date and amount are the event's", async () => {
    const space = await newSpace();
    const saved = await template(space);
    const done = await apply(space, await parsed(space, QUOTED, saved.id));
    await forgetReadOptions(space, done);
    expect(await origin(space, done.ids[1]!)).toMatchObject({ status: "available", cells: MARKET });
    await dropQuoteRule(space, saved);
    // Row 3 of today's reading is the fourth line of the file: another operation.
    expect(await origin(space, done.ids[1]!)).toMatchObject({
      status: "unavailable",
      reason: "row-unverified",
      cells: null,
    });
  });

  it("ENG-07@engine AC7: the wide format shows the file's own row for each account's operation", async () => {
    const space = await newSpace();
    const card = randomUUID();
    accountsOf.set(`${space.householdId}/${card}`, {
      accountId: card,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
    });
    const lines = Array.from({ length: 8 }, (_, i) => {
      const amount = `-${10 + i}.50`;
      return `${10 + i}.03.2026;Покупка ${i};${i % 2 ? `;${amount}` : `${amount};`}`;
    });
    const batch = await batchWith(space, text(["Дата;Опис;Готівка EUR;Картка EUR", ...lines]));
    const read = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: [{ fileId: batch.fileId }],
    });
    expect(read.statusCode, read.body).toBe(200);
    await work(space.householdId);
    const choose = (account: string, accountId: string) => ({
      kind: "file-account",
      fileId: batch.fileId,
      account,
      action: "existing",
      accountId,
    });
    const decided = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
      decisions: [
        choose("a0", space.eur),
        choose("a1", card),
        { kind: "file-accounts-confirm", fileId: batch.fileId },
      ],
    });
    expect(decided.statusCode, decided.body).toBe(200);
    const done = await apply(space, batch);
    expect(done.ids).toHaveLength(8);
    const shown = [];
    for (const id of done.ids) shown.push(await origin(space, id));
    expect(shown.map((o) => o.row).sort()).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    for (const o of shown) expect(o.cells[0]).toBe(`${8 + o.row}.03.2026`);
  });

  it("ENG-07@engine FR 6: the numbers of the account and of the counterparty show only their last 4", async () => {
    const space = await newSpace();
    const numbers = ["26001234567", "26009876543", "12345678"] as const;
    const two = await applied(
      space,
      text([
        "Дата;Рахунок;Опис;Сума;Валюта;Рахунок контрагента",
        `15.03.2026;${numbers[0]};Оплата;-12.50;EUR;${numbers[1]}`,
      ]),
    );
    const uk = await applied(
      space,
      text(["Date;Account Number;Description;Amount", `16.03.2026;${numbers[2]};Shop;-13.50`]),
    );
    expect((await origin(space, two.ids[0]!)).cells).toEqual([
      "15.03.2026",
      "…4567",
      "Оплата",
      "-12.50",
      "EUR",
      "…6543",
    ]);
    expect((await origin(space, uk.ids[0]!)).cells).toEqual(["16.03.2026", "…5678", "Shop", "-13.50"]);
  });

  it("ENG-07@engine AC7: a book of several sheets gives the cells, no row number and no column the file does not have", async () => {
    const space = await newSpace();
    const header = ["Дата", "Сума", "Опис"];
    const book = workbook(
      [header, ["15.03.2026", "-12.50", "перша"], ["", "", ""], ["16.03.2026", "-13.50", "друга"]],
      [header, ["17.03.2026", "-14.50", "третя"]],
    );
    const done = await apply(space, await parsed(space, book, undefined, "kniga.xlsx"));
    expect(done.ids).toHaveLength(3);
    const shown = await origin(space, done.ids[2]!);
    expect(shown).toMatchObject({
      status: "available",
      row: null,
      cells: ["17.03.2026", "-14.50", "третя"],
      width: 3,
    });
  });

  it("ENG-07@engine AC7: a corrected error file read again as uploaded shows the uploaded file's own rows", async () => {
    const space = await newSpace();
    const days = ["17.03.2026", "18.03.2026", "19.03.2026"];
    const csv = Buffer.from(
      errorFileCsv(
        days.map((date, i) => ({
          row: 5 + i,
          reason: "date-unreadable" as const,
          date,
          amount: `${7 + i}.00`,
          currency: "EUR",
          description: `Синтетичний рядок ${i}`,
          balance: null,
          account: null,
          category: null,
          note: null,
          tags: null,
        })),
        { locale: "uk", batchId: randomUUID() },
      ),
    ).toString("utf8");
    // A blank line after the first row: the rebuilt statement has no such row, the uploaded file has.
    const lines = csv.split("\r\n");
    lines.splice(2, 0, "");
    const batch = await parsed(space, Buffer.from(lines.join("\r\n"), "utf8"));
    const res = await call(space, "POST", url(batch, "reparse"), {
      recipe: { schemaVersion: 1, file: { delimiter: "," } },
      confirmed: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    const done = await apply(space, batch);
    const shown = [];
    for (const id of done.ids) shown.push(await origin(space, id));
    expect(shown.map((o) => [o.status, o.row, o.cells?.[4]])).toEqual([
      ["available", 2, days[0]],
      ["available", 4, days[1]],
      ["available", 5, days[2]],
    ]);
  });

  it("ENG-07@engine AC7: a book whose table is on the first sheet, the second empty, gives the sheet's own row", async () => {
    const space = await newSpace();
    const book = workbook([
      ["Звіт"],
      ["Дата", "Сума", "Опис"],
      ["15.03.2026", "-12.50", "перша"],
      ["", "", ""],
      ["16.03.2026", "-13.50", "друга"],
    ]);
    const done = await apply(space, await parsed(space, book, undefined, "kniga.xlsx"));
    const shown = [];
    for (const id of done.ids) shown.push(await origin(space, id));
    expect(shown.map((o) => [o.row, o.cells[2]])).toEqual([
      [3, "перша"],
      [5, "друга"],
    ]);
  });
});
