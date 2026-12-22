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
  PARSE_FILES_PER_HOUR,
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
 * IMP-07@poc FR 8–12, AC3–AC6 (re-parse with another template or a recipe from the editor) on a real PostgreSQL through
 * the real API and the real isolated parse worker: the preview writes nothing; the re-parse needs its confirmation (and
 * a second one for a changed format), keeps the person's decisions on the rows present in both readings (told by date,
 * amount, currency and description — Рішення власника 2026-11-29), counts the template's use and writes one audit entry
 * of ids and counts; an applied batch is never read again. The accounts module is the test's port. Every name, file
 * and number is synthetic; the clock is the test's.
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
const desc = (i: number) => (i % 30 === 0 ? `Кешбек ${i}` : `Покупка ${i}`);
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

async function template(space: Space, body: Record<string, unknown> = {}): Promise<string> {
  const res = await call(space, "POST", "/v1/import/recipes", {
    name: `Синтетичний банк ${randomUUID().slice(0, 8)}`,
    recipe: OTHER_TEMPLATE,
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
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

describe("IMP-07@poc FR 8: the preview of a re-parse", () => {
  it("IMP-07@poc AC3: an open batch of 120 rows — the preview of another template shows the changed, added and removed rows with each row's change, and nothing of the batch changes", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const id = await template(space);
    const before = await snapshot(b.batchId);
    const res = await call(space, "POST", url(b, "reparse/preview"), { recipeId: id });
    expect(res.statusCode, res.body).toBe(200);
    const p = res.json() as Preview;
    expect(p).toMatchObject({
      rowsBefore: 120,
      rowsAfter: 116,
      changed: 20,
      added: 0,
      removed: 4,
      more: false,
    });
    expect(p.changes).toHaveLength(24);
    expect(p.changes[0]).toMatchObject({
      change: "changed",
      before: { row: 2, amount: "-1.00", description: "Покупка 1", counterparty: "ТОВ Вигадка", state: "ok" },
      after: { row: 2, amount: "-1.00", description: "Покупка 1", counterparty: null, state: "ok" },
    });
    expect(p.changes.filter((c) => c.change === "removed").map((c) => c.before!.description)).toEqual([
      "Кешбек 30",
      "Кешбек 60",
      "Кешбек 90",
      "Кешбек 120",
    ]);
    expect(await snapshot(b.batchId)).toEqual(before);
    // FR 12: a preview is no use of the template.
    expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json()).toMatchObject({ useCount: 0 });
  });

  it("IMP-07@poc FR 8: the file is not uploaded again — the stored original is read; a decision on a row the new reading drops is «під загрозою»", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    expect((await exclude(space, b, [5, 31])).statusCode).toBe(200);
    const p = (
      await call(space, "POST", url(b, "reparse/preview"), { recipeId: await template(space) })
    ).json();
    // Row 31 is «Кешбек 30»: the template drops it, so its exclusion would be lost.
    expect(p).toMatchObject({ decisionsCarried: 1, decisionsAtRisk: 1 });
  });

  it("IMP-07@poc FR 8: another space's batch or template is «not found», a scoped member is refused; an unparsed file is 409; neither or both of recipeId and recipe is refused", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const b = await parsed(space);
    const id = await template(space);
    expect(
      (await call(stranger, "POST", url(b, "reparse/preview"), { recipeId: await template(stranger) }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await call(stranger, "POST", url(b, "reparse"), {
          recipeId: await template(stranger),
          confirmed: true,
        })
      ).statusCode,
    ).toBe(404);
    // A scoped member: refused before the batch is read (the platform's permission or the module's «not found»).
    const scoped = await call(space, "POST", url(b, "reparse/preview"), { recipeId: id }, true);
    expect([403, 404]).toContain(scoped.statusCode);
    expect(leakText(scoped.body)).not.toContain("Покупка");
    const foreign = await call(space, "POST", url(b, "reparse/preview"), {
      recipeId: await template(stranger),
    });
    expect(foreign.statusCode).toBe(422);
    expect(foreign.json()).toMatchObject({ code: "IMPORT_PARSE_INVALID" });
    expect((await call(space, "POST", url(b, "reparse/preview"), {})).statusCode).toBe(422);
    expect(
      (await call(space, "POST", url(b, "reparse/preview"), { recipeId: id, recipe: OTHER_TEMPLATE }))
        .statusCode,
    ).toBe(422);
    const pending = await batchWith(space, BIG);
    expect((await call(space, "POST", url(pending, "reparse/preview"), { recipeId: id })).statusCode).toBe(
      409,
    );
    expect(leakText(foreign.body)).not.toContain("Покупка");
  });
});

describe("IMP-07@poc FR 9: the confirmation", () => {
  it("IMP-07@poc AC5: a re-parse without the confirmation is refused with the confirmation required, and nothing is written", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const id = await template(space);
    const before = await snapshot(b.batchId);
    for (const body of [{ recipeId: id }, { recipeId: id, confirmed: false }]) {
      const res = await call(space, "POST", url(b, "reparse"), body);
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({
        code: "REPARSE_NOT_CONFIRMED",
        errors: [{ in: "body", path: "confirmed", issue: "required" }],
      });
    }
    expect(await snapshot(b.batchId)).toEqual(before);
  });

  it("IMP-07@poc FR 9: a template of another format needs «Я переглянув зміну формату» as well; with both it is applied", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const id = await template(space, { fingerprint: `fp1:${"0".repeat(64)}` });
    const preview = (await call(space, "POST", url(b, "reparse/preview"), { recipeId: id })).json();
    expect(preview).toMatchObject({ formatChanged: true, recipeFormat: "changed" });
    const before = await snapshot(b.batchId);
    const once = await call(space, "POST", url(b, "reparse"), { recipeId: id, confirmed: true });
    expect(once.statusCode).toBe(422);
    expect(once.json()).toMatchObject({
      code: "REPARSE_NOT_CONFIRMED",
      errors: [{ in: "body", path: "formatChangeReviewed", issue: "required" }],
    });
    expect(await snapshot(b.batchId)).toEqual(before);
    const both = await call(space, "POST", url(b, "reparse"), {
      recipeId: id,
      confirmed: true,
      formatChangeReviewed: true,
    });
    expect(both.statusCode, both.body).toBe(200);
    expect(both.json()).toMatchObject({ formatChanged: true, rowsAfter: 116 });
  });
});

describe("IMP-07@poc FR 10: decisions carried, an applied batch never read again", () => {
  it("IMP-07@poc AC4: 3 rows excluded by the person and present in the new reading stay excluded once the template is applied with the confirmation", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    expect((await exclude(space, b, [5, 40, 100])).statusCode).toBe(200);
    const id = await template(space);
    const res = await call(space, "POST", url(b, "reparse"), { recipeId: id, confirmed: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ decisionsCarried: 3, decisionsAtRisk: 0, state: expect.any(String) });
    const rows = (await call(space, "GET", url(b, "review/rows?limit=100&filter=excluded"))).json().items as {
      row: number;
    }[];
    expect(rows.map((r) => r.row)).toEqual([5, 40, 100]);
    // The batch reads the new parse: the template, and the rows it dropped are gone.
    const view = (await call(space, "GET", `/v1/import/batches/${b.batchId}/parse`)).json();
    expect(view.files[0]).toMatchObject({ state: "parsed", rowCount: 116, recipe: { id } });
    expect(["parsed", "needs-review"]).toContain(res.json().state);
  });

  it("IMP-07@poc FR 10: two re-parses of the same file at once — one is written, the other is a state conflict; the decisions are carried once", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    expect((await exclude(space, b, [5, 40, 100])).statusCode).toBe(200);
    const id = await template(space);
    const answers = await Promise.all(
      [0, 1].map(() => call(space, "POST", url(b, "reparse"), { recipeId: id, confirmed: true })),
    );
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const { rows } = await db.owner.query<{ slot: string }>(
      `SELECT slot FROM import_sessions.decisions WHERE batch_id = $1 ORDER BY slot`,
      [b.batchId],
    );
    expect(rows).toHaveLength(3);
    expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json()).toMatchObject({ useCount: 1 });
  });

  it("IMP-07@poc AC6: an applied batch — reading it again with a template is refused «Партію вже застосовано»", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const id = await template(space);
    await db.owner.query(`UPDATE import_sessions.batches SET state = 'applied' WHERE id = $1`, [b.batchId]);
    for (const [tail, body] of [
      ["reparse/preview", { recipeId: id }],
      ["reparse", { recipeId: id, confirmed: true }],
    ] as const) {
      const res = await call(space, "POST", url(b, tail), body);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: "IMPORT_BATCH_APPLIED" });
    }
  });
});

describe("IMP-07@poc FR 11, FR 12: a recipe from the editor; the template's use and the audit", () => {
  it("IMP-07@poc FR 11: the Owner applies a recipe from the editor to the current file without saving a template; an invalid one is RECIPE_INVALID", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const templates = (await call(space, "GET", "/v1/import/recipes")).json();
    const preview = await call(space, "POST", url(b, "reparse/preview"), { recipe: OTHER_TEMPLATE });
    expect(preview.json()).toMatchObject({ changed: 20, removed: 4, formatChanged: false });
    const res = await call(space, "POST", url(b, "reparse"), { recipe: OTHER_TEMPLATE, confirmed: true });
    expect(res.statusCode, res.body).toBe(200);
    expect((await call(space, "GET", `/v1/import/batches/${b.batchId}/parse`)).json().files[0]).toMatchObject(
      {
        rowCount: 116,
        recipe: null,
      },
    );
    expect((await call(space, "GET", "/v1/import/recipes")).json()).toEqual(templates);
    const bad = await call(space, "POST", url(b, "reparse/preview"), {
      recipe: { schemaVersion: 1, columns: "x" },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ code: "RECIPE_INVALID" });
  });

  it("IMP-07@poc FR 12: a re-parse with a template counts its use once and writes one audit entry of ids, versions and counts — no row, no rule", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const id = await template(space);
    expect((await call(space, "POST", url(b, "reparse"), { recipeId: id, confirmed: true })).statusCode).toBe(
      200,
    );
    expect((await call(space, "GET", `/v1/import/recipes/${id}`)).json()).toMatchObject({
      useCount: 1,
      lastUsedAt: new Date(now).toISOString(),
    });
    const { rows } = await db.owner.query<{ changes: { field: string; before: string; after: string }[] }>(
      `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_type = 'import-sessions.batch'
         AND entity_id = $2 AND changes::text LIKE '%files.reparse%'`,
      [space.householdId, b.batchId],
    );
    expect(rows).toHaveLength(1);
    const fields = Object.fromEntries(rows[0]!.changes.map((c) => [c.field, c.after]));
    expect(fields).toMatchObject({
      "files.reparse": `${id}@1`,
      "files.reparse.rows": "116",
      "files.reparse.changes": "changed=20,added=0,removed=4",
    });
    const all = JSON.stringify(rows);
    expect(all).not.toContain("Покупка");
    expect(all).not.toContain("Вигадка");
    expect(all).not.toContain("Кешбек");
  });
});

describe("Security review #803: a re-parse within the space's parse ceiling (#624) and the editor's recipe", () => {
  const asRole = (space: Space, role: string, to: string, body: unknown) =>
    app.inject({
      method: "POST",
      url: to,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: space.accountId, householdId: space.householdId, role }),
        "content-type": "application/json",
      },
      payload: JSON.stringify(body),
    });

  /** The space's parses of the hour raised by `n` (done jobs: the test's worker takes none). */
  const parsesOfTheHour = (space: Space, n: number) =>
    db.owner.query(
      `INSERT INTO import_sessions.jobs (household_id, name, dedupe_key, payload, state)
       SELECT $1, 'import-sessions.parse-file', 'sec803-' || g, '{}'::jsonb, 'done' FROM generate_series(1, $2::int) g`,
      [space.householdId, n],
    );

  it("IMP-07@poc FR 8, #624: a space at the hour's parse ceiling — a re-parse preview and a re-parse are refused 429 RATE_LIMITED, and nothing of the batch changes", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const id = await template(space);
    await parsesOfTheHour(space, PARSE_FILES_PER_HOUR);
    const before = await snapshot(b.batchId);
    for (const [tail, body] of [
      ["reparse/preview", { recipeId: id }],
      ["reparse", { recipeId: id, confirmed: true }],
    ] as const) {
      const res = await call(space, "POST", url(b, tail), body);
      expect(res.statusCode, res.body).toBe(429);
      expect(res.json()).toMatchObject({ code: "RATE_LIMITED" });
    }
    expect(await snapshot(b.batchId)).toEqual(before);
  });

  it("IMP-07@poc FR 8, #624: re-parse previews count toward the hour's parses of the space — with room for two, the third is refused", async () => {
    const space = await newSpace();
    const b = await parsed(space); // one parse of the hour
    const id = await template(space);
    await parsesOfTheHour(space, PARSE_FILES_PER_HOUR - 3);
    const codes: number[] = [];
    for (let i = 0; i < 3; i += 1)
      codes.push((await call(space, "POST", url(b, "reparse/preview"), { recipeId: id })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
  });

  it("IMP-07@import FR 13, AC15: everyone who imports (Admin, Editor) applies a recipe from the editor to the current file without saving a template", async () => {
    for (const role of ["admin", "editor"]) {
      const space = await newSpace();
      const b = await parsed(space);
      for (const [tail, body] of [
        ["reparse/preview", { recipe: OTHER_TEMPLATE }],
        ["reparse/rows", { recipe: OTHER_TEMPLATE }],
        ["reparse", { recipe: OTHER_TEMPLATE, confirmed: true }],
      ] as const) {
        const res = await asRole(space, role, url(b, tail), body);
        expect(res.statusCode, `${role} ${tail} ${res.body}`).toBe(200);
      }
      expect((await call(space, "GET", "/v1/import/recipes")).json().items).toEqual([]);
    }
  });

  it("IMP-07@import FR 13: a Viewer and an Advisor cannot apply a recipe from the editor (403), and nothing of the batch changes", async () => {
    const space = await newSpace();
    const b = await parsed(space);
    const before = await snapshot(b.batchId);
    for (const role of ["viewer", "advisor"]) {
      for (const [tail, body] of [
        ["reparse/preview", { recipe: OTHER_TEMPLATE }],
        ["reparse/rows", { recipe: OTHER_TEMPLATE }],
        ["reparse", { recipe: OTHER_TEMPLATE, confirmed: true }],
      ] as const) {
        const res = await asRole(space, role, url(b, tail), body);
        expect(res.statusCode, res.body).toBe(403);
        expect(leakText(res.body)).not.toContain("Покупка");
      }
    }
    expect(await snapshot(b.batchId)).toEqual(before);
  });
});
