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
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * The server part of the rule editor's checks of an unsaved recipe (IMP-09@poc FR 6, FR 7, AC4, EC3) on a real
 * PostgreSQL through the real API and the real isolated parse worker: a window of rows read with the recipe (live
 * preview) and the whole-file check before a save (the re-parse's preview, IMP-07 FR 8). Neither writes; an IBAN keeps
 * its last 4 characters; another space, a scoped member and an invalid recipe are refused. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-29T10:00:00Z");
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

/**
 * 120 rows (file rows 2–121): rows of «Кешбек» every 30th, a counterparty on the first 20. A template that ignores the
 * counterparty column and the «Кешбек» rows changes 20 rows and removes 4.
 */
// A synthetic IBAN built so no real-looking literal sits in the source.
const IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");
const desc = (i: number) => (i % 30 === 0 ? `Кешбек ${i}` : i === 4 ? `Платіж ${IBAN}` : `Покупка ${i}`);
const BIG = text([
  "Дата;Сума;Опис;Контрагент",
  ...Array.from({ length: 120 }, (_, k) => {
    const i = k + 1;
    return `${String((i % 28) + 1).padStart(2, "0")}.03.2026;-${i}.00;${desc(i)};${i <= 20 ? "ТОВ Вигадка" : ""}`;
  }),
]);
const OTHER_TEMPLATE = {
  schemaVersion: 1,
  file: { delimiter: ";" },
  columns: [{ column: 4, role: "ignore" }],
  filters: { ignoreRows: ["Кешбек"] },
} as const;

async function batchWith(space: Space, bytes: Buffer): Promise<{ batchId: string; fileId: string }> {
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
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="berezen.csv"\r\nContent-Type: text/csv\r\n\r\n`,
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

/** BIG uploaded and parsed in the EUR account without a recipe. */
async function parsed(space: Space): Promise<{ batchId: string; fileId: string }> {
  const batch = await batchWith(space, BIG);
  const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: [{ fileId: batch.fileId, accountId: space.eur }],
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
  return batch;
}

const url = (b: { batchId: string; fileId: string }, tail: string) =>
  `/v1/import/batches/${b.batchId}/files/${b.fileId}/${tail}`;

/** What of the batch a preview must leave alone: the parse, the checks, the decisions and the batch's version. */
async function snapshot(batchId: string): Promise<unknown> {
  const q = async (sql: string) => (await db.owner.query(sql, [batchId])).rows;
  return {
    parses: await q(
      `SELECT parse_id, recipe_id, used_recipe_id, row_count, md5(rows_sealed) AS rows FROM import_sessions.file_parses WHERE batch_id = $1`,
    ),
    checks: await q(`SELECT recorded_at FROM import_sessions.file_checks WHERE batch_id = $1`),
    decisions: await q(
      `SELECT slot, decision FROM import_sessions.decisions WHERE batch_id = $1 ORDER BY slot`,
    ),
    batch: await q(`SELECT state, version FROM import_sessions.batches WHERE id = $1`),
  };
}

const exclude = (space: Space, b: { batchId: string; fileId: string }, rows: readonly number[]) =>
  call(space, "POST", `/v1/import/batches/${b.batchId}/decisions`, {
    decisions: rows.map((row) => ({ kind: "row", fileId: b.fileId, row, action: "exclude" })),
  });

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

interface Side {
  row: number;
  amount: string | null;
  description: string | null;
  counterparty: string | null;
  state: string;
}
interface Preview {
  rowsBefore: number;
  rowsAfter: number;
  changed: number;
  added: number;
  removed: number;
  decisionsCarried: number;
  decisionsAtRisk: number;
  changes: { change: string; before: Side | null; after: Side | null }[];
  more: boolean;
  formatChanged: boolean;
}

interface Rows {
  rowCount: number;
  states: Record<string, number>;
  from: number;
  rows: Side[] & { row: number; date: string | null; currency: string | null }[];
  more: boolean;
}
const rowsOf = (space: Space, b: { batchId: string; fileId: string }, body: unknown, scoped = false) =>
  call(space, "POST", url(b, "reparse/rows"), body, scoped);

describe("IMP-09@poc FR 6: the live preview of an unsaved recipe", () => {
  it("IMP-09@poc FR 6: a window of rows is read with the recipe from the request — nothing is saved and the batch is as it was", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const templates = (await call(space, "GET", "/v1/import/recipes")).json();
    const before = await snapshot(b.batchId);
    const res = await rowsOf(space, b, { recipe: OTHER_TEMPLATE, from: 1, rows: 5 });
    expect(res.statusCode, res.body).toBe(200);
    const w = res.json() as Rows;
    expect(w).toMatchObject({ rowCount: 116, from: 1, more: true });
    expect(w.states.ok).toBe(116);
    expect(w.rows.map((r) => r.row)).toEqual([2, 3, 4, 5, 6]);
    expect(w.rows[0]).toMatchObject({
      date: "2026-03-02",
      amount: "-1.00",
      currency: "EUR",
      description: "Покупка 1",
      counterparty: null,
      state: "ok",
    });
    // The first reading keeps the counterparty the recipe ignores here.
    const plain = (
      await rowsOf(space, b, { recipe: { schemaVersion: 1, file: { delimiter: ";" } }, rows: 1 })
    ).json() as Rows;
    expect(plain.rows[0]!.counterparty).toBe("ТОВ Вигадка");
    expect(await snapshot(b.batchId)).toEqual(before);
    expect((await call(space, "GET", "/v1/import/recipes")).json()).toEqual(templates);
  });

  it("IMP-09@poc FR 6: the window goes on from a row, at most 500 rows a request; an IBAN in a description keeps its last 4 characters", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const next = (await rowsOf(space, b, { recipe: OTHER_TEMPLATE, from: 100, rows: 500 })).json() as Rows;
    expect(next.rows[0]!.row).toBeGreaterThanOrEqual(100);
    expect(next.more).toBe(false);
    const masked = (await rowsOf(space, b, { recipe: OTHER_TEMPLATE, from: 5, rows: 1 })).json() as Rows;
    expect(masked.rows[0]!.description).toBe("Платіж …4821");
    expect(JSON.stringify(masked)).not.toContain(IBAN);
    expect((await rowsOf(space, b, { recipe: OTHER_TEMPLATE, rows: 501 })).statusCode).toBe(400);
    expect((await rowsOf(space, b, { recipe: OTHER_TEMPLATE, from: 0 })).statusCode).toBe(400);
  });

  it("IMP-09@poc FR 6: an invalid recipe is 422 RECIPE_INVALID with the field's path; no recipe is refused", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const bad = await rowsOf(space, b, { recipe: { schemaVersion: 1, columns: "x" } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ code: "RECIPE_INVALID" });
    expect((await rowsOf(space, b, {})).statusCode).toBeGreaterThanOrEqual(400);
  });

  it("IMP-09@poc FR 6: another space's batch is «not found», a scoped member is refused, an unparsed file is 409 — without a row's value", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const b = await parsed(space);
    expect((await rowsOf(stranger, b, { recipe: OTHER_TEMPLATE })).statusCode).toBe(404);
    const scoped = await rowsOf(space, b, { recipe: OTHER_TEMPLATE }, true);
    expect([403, 404]).toContain(scoped.statusCode);
    expect(leakText(scoped.body)).not.toContain("Покупка");
    const pending = await batchWith(space, BIG);
    const res = await rowsOf(space, pending, { recipe: OTHER_TEMPLATE });
    expect(res.statusCode).toBe(409);
    expect(leakText(res.body)).not.toContain("Покупка");
  });
});

describe("IMP-09@poc FR 7, AC4, EC3: the check of an edited recipe on the whole file before the save", () => {
  it("IMP-09@poc FR 7, AC4: the counts of changed, added and removed rows and the changes by row — and the batch is not changed", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const before = await snapshot(b.batchId);
    const res = await call(space, "POST", url(b, "reparse/preview"), { recipe: OTHER_TEMPLATE });
    expect(res.statusCode, res.body).toBe(200);
    const p = res.json() as Preview;
    expect(p).toMatchObject({ rowsBefore: 120, rowsAfter: 116, changed: 20, added: 0, removed: 4 });
    expect(p.changes).toHaveLength(24);
    expect(await snapshot(b.batchId)).toEqual(before);
  });

  it("IMP-09@poc EC3: a check that changes rows with decisions shows them as «рішення під загрозою»", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    expect((await exclude(space, b, [5, 31])).statusCode).toBe(200);
    const p = (await call(space, "POST", url(b, "reparse/preview"), { recipe: OTHER_TEMPLATE })).json();
    expect(p).toMatchObject({ decisionsCarried: 1, decisionsAtRisk: 1 });
  });
});

/** IMP-09@poc FR 6 (IMP-05 business rule): the preview masks the counterparty too, after removing invisible characters and before the 200-character cut. */
describe("IMP-09@poc FR 6: the live preview masks every text column", () => {
  // Synthetic IBAN pieces, joined at runtime (no real-looking literal in the source).
  const head = ["UA", "00", "111111"].join("");
  const tail = ["0000000", "222222", "334821"].join("");
  const ZW = String.fromCharCode(0x200b);
  const pad = "Опис ".repeat(38); // 190 characters: the IBAN straddles the 200-character cut
  const padCut = "Опис ".repeat(37) + "Опи"; // 188 characters
  const SEC_FILE = text([
    "Дата;Сума;Опис;Контрагент",
    `01.03.2026;-1.00;Оплата;Отримувач ${head}${tail}`,
    `02.03.2026;-2.00;${pad}${head}${tail};`,
    `03.03.2026;-3.00;Платіж ${["UA00", "111111", "0000000", "222222334821"].join(ZW)};`,
    // The cut falls inside a number that ends in letters: the file's own cut would leave a fragment too short to mask.
    `04.03.2026;-4.00;${padCut}${["UA00", "ABCDEFGH", "0000000", "222222", "334821"].join("")};`,
  ]);

  it("IMP-09@poc FR 6: an IBAN in the counterparty, one split by a zero-width space, and one at the 200-character cut keep only their last 4 characters", async () => {
    const space = await newSpace();
    const b = await batchWith(space, SEC_FILE);
    const res0 = await call(space, "POST", `/v1/import/batches/${b.batchId}/parse`, {
      files: [{ fileId: b.fileId, accountId: space.eur }],
    });
    expect(res0.statusCode, res0.body).toBe(200);
    await work(space.householdId);
    const res = await rowsOf(space, b, {
      recipe: { schemaVersion: 1, file: { delimiter: ";" } },
      from: 1,
      rows: 10,
    });
    expect(res.statusCode, res.body).toBe(200);
    const w = res.json() as Rows;
    expect(w.rows.map((r) => r.row)).toEqual([2, 3, 4, 5]);
    // The counterparty column is masked like the description.
    expect(w.rows[0]!.counterparty).toBe("Отримувач …4821");
    // No start of the number survives the cut (masked first, then cut), and no zero-width split hides it from the mask.
    const flat = leakText(res.body).replace(/[\u200b-\u200f\u2060\ufeff]/g, "");
    expect(flat).not.toContain(`${head}${tail}`);
    expect(flat).not.toContain(head.slice(0, 10));
    expect(flat).not.toContain("0000000");
    expect(w.rows[2]!.description).toBe("Платіж …4821");
    expect(flat).not.toContain("UA00ABCDEFGH");
    expect(w.rows[3]!.description).toBe(`${padCut}…4821`);
  });
});

/**
 * IMP-09@main-flows AC1 (server part): a column given the role «Рахунок» shows the account in the live preview's rows;
 * after the save (the re-parse) the file's accounts are those of the column, so the step «Рахунки» lists them.
 */
describe("IMP-09@main-flows AC1: the account of a row from a column the recipe names", () => {
  const ACCOUNTS = text([
    "Дата;Сума;Опис;Х",
    "13.03.2026;-1.00;Кава;Картка Тест",
    "14.03.2026;-2.00;Хліб;Картка Тест",
    "15.03.2026;-3.00;Книга;Депозит Тест",
    "16.03.2026;-4.00;Лист;",
  ]);
  const WITH_ACCOUNT = {
    schemaVersion: 1,
    file: { delimiter: ";" },
    columns: [{ column: 4, role: "account" }],
  } as const;
  const fresh = async (space: Space) => {
    const batch = await batchWith(space, ACCOUNTS);
    const res = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: [{ fileId: batch.fileId, accountId: space.eur }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    return batch;
  };

  it("IMP-09@main-flows AC1: the live preview's rows carry the account of each row; without the role they carry none", async () => {
    const space = await newSpace();
    const b = await fresh(space);
    const w = (await rowsOf(space, b, { recipe: WITH_ACCOUNT })).json() as {
      rows: { row: number; account: string | null }[];
    };
    expect(w.rows.map((r) => [r.row, r.account])).toEqual([
      [2, "Картка Тест"],
      [3, "Картка Тест"],
      [4, "Депозит Тест"],
      [5, null],
    ]);
    const plain = (
      await rowsOf(space, b, { recipe: { schemaVersion: 1, file: { delimiter: ";" } } })
    ).json() as {
      rows: { account: string | null }[];
    };
    expect(plain.rows.every((r) => r.account === null)).toBe(true);
  });

  it("IMP-09@main-flows AC1: after the save the file's accounts are the column's, and the rows outside any account are counted", async () => {
    const space = await newSpace();
    const b = await fresh(space);
    const res = await call(space, "POST", url(b, "reparse"), { recipe: WITH_ACCOUNT, confirmed: true });
    expect(res.statusCode, res.body).toBe(200);
    const checks = (
      await db.owner.query(
        `SELECT checks FROM import_sessions.file_checks WHERE batch_id = $1 AND batch_file_id = $2`,
        [b.batchId, b.fileId],
      )
    ).rows[0]!.checks as { accounts?: { accounts: { name: string }[]; unassigned: number } };
    expect(checks.accounts!.accounts.map((a) => a.name).sort()).toEqual(["Депозит Тест", "Картка Тест"]);
    expect(checks.accounts!.unassigned).toBe(1);
  });

  it("IMP-09@main-flows AC1: another space and a scoped member get no account of the rows", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const b = await fresh(space);
    expect((await rowsOf(stranger, b, { recipe: WITH_ACCOUNT })).statusCode).toBe(404);
    const scoped = await rowsOf(space, b, { recipe: WITH_ACCOUNT }, true);
    expect([403, 404]).toContain(scoped.statusCode);
    expect(leakText(scoped.body)).not.toContain("Картка Тест");
  });
});

/** Headers the engine knows: the columns are found with no recipe. Synthetic. */
const NAMED = text([
  "Дата;Сума;Опис;Категорія;Підкатегорія;Type",
  "13.03.2026;-120.50;Кава;Їжа;Кафе;Витрата",
  "14.03.2026;-500.00;На картку;Їжа;Кафе;Переказ",
]);

describe("IMP-09@main-flows FR 2: the roles over the columns in the live preview are what is read", () => {
  async function rolesOf(asStatement: boolean, columns: { column: number; role: string }[] = []) {
    const space = await newSpace();
    const b = await batchWith(space, NAMED);
    const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/parse`, {
      files: [{ fileId: b.fileId, accountId: space.eur, ...(asStatement ? { asStatement: true } : {}) }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    const w = await rowsOf(space, b, {
      recipe: { schemaVersion: 1, file: { delimiter: ";" }, ...(columns.length ? { columns } : {}) },
    });
    expect(w.statusCode, w.body).toBe(200);
    const shown = (w.json() as { columns: { column: number; role: string }[] }).columns;
    return [4, 5, 6].map((c) => shown.find((x) => x.column === c)?.role);
  }

  it("IMP-09@main-flows FR 2: a found category, subcategory and transfer mark carry their roles, not «ignore»", async () => {
    expect(await rolesOf(false)).toEqual(["category", "subcategory", "transfer-flag"]);
  });

  it("IMP-09@main-flows FR 2: an explicit «ignore» and another explicit role win over the find", async () => {
    expect(
      await rolesOf(false, [
        { column: 4, role: "description" },
        { column: 5, role: "ignore" },
        { column: 6, role: "ignore" },
      ]),
    ).toEqual(["description", "ignore", "ignore"]);
  });

  it("IMP-09@main-flows FR 2: a file imported as a statement says «ignore» over the found columns", async () => {
    expect(await rolesOf(true)).toEqual(["ignore", "ignore", "ignore"]);
  });
});
