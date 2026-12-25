import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker, type WorkerQueue } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoryDirectory, createHistoryLabels } from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationServices,
  createCategorizationWorkerQueue,
  createHistoryDerivations,
} from "../src/modules/categorization/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createHistoryDerivationRows,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import { createTransactionLookup, createTransactionRuleInputs } from "../src/modules/transactions/index.ts";
import { xlsx } from "../src/modules/file-storage/synthetic-files.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-21@poc «Правила з історії розбору» FR 27–29, FR 31 (part A) on a real PostgreSQL: the source of the date and the
 * amount column asked as questions with the engine's choice preselected, the file read again on the user's choice, the
 * confirmation not blocked by an unanswered question, the amount's currency from the column's name only without another
 * sign, empty markers never a label, and the operation-type column. Every file, merchant and amount is synthetic.
 * The harness is the one of bud21-derivation.it.test.ts.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-28T10:00:00Z");
const clock = { now: () => NOW };
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;

/** «Моно» of the space: an active account in UAH. Any other id is not the space's. */
const MONO = randomUUID();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (_householdId, accountId) =>
    accountId === MONO
      ? ({
          accountId: MONO,
          kind: "cash",
          status: "active",
          subaccounts: [{ subaccountId: randomUUID(), currency: "UAH", ledgerAccountId: randomUUID() }],
        } as unknown as PostingAccount)
      : null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST" | "DELETE", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(scoped ? { role: "viewer" as const, scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

function upload(space: Space, bytes: Buffer, name = "istoriya.csv") {
  const boundary = `ws-${randomUUID()}`;
  return app.inject({
    method: "POST",
    url: "/v1/import/history-files",
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: ${name.endsWith(".xlsx") ? "application/vnd.ms-excel" : "text/csv"}\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
}

const transferDirectory = () =>
  createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
const rowsSource = () =>
  createHistoryDerivationRows({ db: db.databases.for("import-sessions"), keys, accounts });
const merchantNames = () =>
  categorizationRulePorts({
    accounts: accounts as AccountDirectory,
    merchants: createMerchantDirectory(db.databases.for("merchants")),
    inputs: createTransactionRuleInputs(db.databases.for("transactions")),
  }).merchants;

function queues(derive = true): WorkerQueue[] {
  const parser = isolatedStatementParser();
  return [
    createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
      modules: {
        files,
        keys,
        recipes: createImportRecipesReader(db.databases.for("import-recipes")),
        accounts,
        parser,
        history: parser,
      },
      now: clock.now,
      newId: randomUUID,
    }),
    createCategorizationWorkerQueue(
      db.databases.for("categorization"),
      audit,
      createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID }),
      categorizationRulePorts({
        accounts: accounts as AccountDirectory,
        merchants: createMerchantDirectory(db.databases.for("merchants")),
        inputs: createTransactionRuleInputs(db.databases.for("transactions")),
      }),
      { isEnabled },
      clock,
      derive ? { source: rowsSource(), newId: randomUUID, transfers: transferDirectory() } : undefined,
    ),
  ];
}

async function work(householdId: string, derive = true): Promise<void> {
  const worker = createWorker({
    queues: queues(derive),
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 12; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

interface Suggestion {
  kind: string;
  conditions: { field: string; operator: string; value: unknown }[];
  categoryId: string;
  matched: number;
  agreeing: number;
  since: string | null;
  tags: string[];
  evidence: { rows: number[]; more: boolean };
  exceptions: {
    items: { row: number; date: string; amount: string; description: string | null }[];
    count: number;
  };
}

async function derivation(space: Space, id: string) {
  const res = await call(space, "GET", `/v1/category-rule-derivations/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    derivation: { status: string; processed: number; count: number };
    suggestions: Suggestion[];
  };
}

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
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled },
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          history: {
            keys,
            accounts,
            labels: createHistoryLabels({
              db: db.databases.for("categories"),
              audit,
              newId: randomUUID,
              clock,
            }),
            derivation: createHistoryDerivations({
              db: db.databases.for("categorization"),
              source: rowsSource(),
              merchants: merchantNames(),
              transfers: transferDirectory(),
              audit,
              newId: randomUUID,
              clock,
            }),
          },
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
          rules: categorizationRulePorts({
            accounts: accounts as AccountDirectory,
            merchants: createMerchantDirectory(db.databases.for("merchants")),
            inputs: createTransactionRuleInputs(db.databases.for("transactions")),
          }),
          clock,
          history: { source: rowsSource(), newId: randomUUID, transfers: transferDirectory() },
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

const two = (n: number) => String(n).padStart(2, "0");
/** The i-th day from 1 January 2025. */
const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 86_400_000);
const iso = (i: number) => day(i).toISOString().slice(0, 10);
const dmy = (i: number) =>
  `${two(day(i).getUTCDate())}.${two(day(i).getUTCMonth() + 1)}.${day(i).getUTCFullYear()}`;
const csv = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** Uploaded and read by the worker: the batch and the step «Перевірка розпізнавання». */
async function uploaded(space: Space, bytes: Buffer, name?: string) {
  const res = await upload(space, bytes, name);
  expect(res.statusCode, res.body).toBe(201);
  const batchId = res.json().batch.id as string;
  await work(space.householdId, false);
  return { batchId, view: await viewOf(space, batchId) };
}

async function viewOf(space: Space, batchId: string) {
  const res = await call(space, "GET", `/v1/import/history-files/${batchId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

/** FR 6: the user's one-click correction; the file is read again by the worker. */
async function reread(space: Space, batchId: string, body: object) {
  const res = await call(space, "POST", `/v1/import/history-files/${batchId}/reading`, body);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().batch.state).toBe("processing");
  await work(space.householdId, false);
  return viewOf(space, batchId);
}

async function confirm(space: Space, batchId: string, parseId: string, extra: object = {}) {
  const res = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, { parseId, ...extra });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

const skippedBy = (view: { recognition: { summary: { skipped: { reason: string; count: number }[] } } }) =>
  Object.fromEntries(view.recognition.summary.skipped.map((s) => [s.reason, s.count]));

/** AC32: 1 000 rows; the date in «День», «Місяць», «Рік» and in «Дата і час», which holds only a time in 300 rows. */
function partsBook(): Buffer {
  const rows: string[][] = [["Дата і час", "День", "Місяць", "Рік", "Сума", "Опис", "Категорія"]];
  for (let i = 0; i < 1000; i++)
    rows.push([
      i % 10 < 3 ? "10:15:00" : `${iso(i)} 10:15:00`,
      String(day(i).getUTCDate()),
      String(day(i).getUTCMonth() + 1),
      String(day(i).getUTCFullYear()),
      `-${100 + (i % 7)}.00`,
      `Синтетична крамниця ${i % 5}`,
      "Продукти",
    ]);
  return xlsx({ rows });
}

/** AC34: «Сума в гривнях» in every row, «Сума у валюті картки» in 600 (else «—»), «Залишок» and «Курс». */
function amountsFile(): Buffer {
  const lines = ["Дата;Залишок;Сума в гривнях;Сума у валюті картки;Курс;Опис;Категорія"];
  for (let i = 0; i < 1000; i++)
    lines.push(
      `${dmy(i)};${5000 + i},00;-${200 + (i % 9)},00;${i < 600 ? `-${5 + (i % 3)},00` : "—"};41,20;Кафе «Вигадка»;Кафе`,
    );
  return csv(lines);
}

describe("BUD-21@poc FR 27: the source of the date, asked with the engine's choice preselected", () => {
  it("BUD-21@poc AC32: an XLSX book of 1 000 rows — the date read in all from «День», «Місяць», «Рік»; the question has two sources, the parts (1 000 rows) and «Дата і час» (700), each with examples; no row skipped for its date", async () => {
    const space = await newSpace();
    const { view } = await uploaded(space, partsBook(), "istoriya.xlsx");
    expect(view.batch.state).toBe("parsed");
    const q = view.recognition.dateSource;
    expect(q.question).toBe(true);
    expect(
      q.variants.map((v: { columns: number[]; headers: string[]; rows: number }) => [
        v.columns,
        v.headers,
        v.rows,
      ]),
    ).toEqual([
      [[2, 3, 4], ["День", "Місяць", "Рік"], 1000],
      [[1], ["Дата і час"], 700],
    ]);
    expect(q.variants[0].examples[0]).toEqual({ cells: ["1", "1", "2025"], reads: "2025-01-01" });
    expect(q.variants[1].examples[0]).toEqual({ cells: ["2025-01-04 10:15:00"], reads: "2025-01-04" });
    expect(q).toMatchObject({ system: [2, 3, 4], chosen: [2, 3, 4], user: false });
    expect(view.recognition.summary).toMatchObject({ rows: 1000, read: 1000, skipped: [] });
    expect(view.recognition.examples[0].date).toBe("2025-01-01");
    expect(view.canConfirm).toBe(true);
  });

  it("BUD-21@poc AC33: the user picks «Дата і час» in one click — the file is read again; 700 rows read and 300 skipped as «дату не прочитано»; the correction audited as a count", async () => {
    const space = await newSpace();
    const { batchId, view: before } = await uploaded(space, partsBook(), "istoriya.xlsx");
    const view = await reread(space, batchId, { dateSource: [1] });
    expect(view.parseId).not.toBe(before.parseId);
    expect(view.recognition.dateSource).toMatchObject({
      system: [2, 3, 4],
      chosen: [1],
      user: true,
      question: true,
    });
    expect(view.recognition.summary.read).toBe(700);
    expect(skippedBy(view)).toEqual({ "date-unreadable": 300 });
    expect(view.recognition.columns[0].role.chosen.value).toBe("date");
    const { rows } = await db.owner.query<{ changes: unknown }>(
      `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_id = $2 AND changes::text LIKE '%history.corrections%'`,
      [space.householdId, batchId],
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]!.changes)).toContain('"after":"1"');
    expect(JSON.stringify(rows)).not.toContain("Дата і час");
  });

  it("BUD-21@poc AC39: «Дата» and a separate «Час» empty in 120 of 500 rows — all 500 read from «Дата», no question, none skipped for the time", async () => {
    const space = await newSpace();
    const lines = ["Дата;Час;Сума;Опис;Категорія"];
    for (let i = 0; i < 500; i++) lines.push(`${dmy(i)};${i < 120 ? "" : "09:30"};-50,00;Пекарня;Хліб`);
    const { view } = await uploaded(space, csv(lines));
    expect(view.recognition.dateSource).toMatchObject({ question: false, chosen: [1] });
    expect(view.recognition.dateSource.variants).toHaveLength(1);
    expect(view.recognition.summary).toMatchObject({ rows: 500, read: 500, skipped: [] });
  });
});

describe("BUD-21@poc FR 28: the amount column, asked with the engine's choice preselected", () => {
  it("BUD-21@poc AC34: «Сума в гривнях» chosen; the question has «Сума в гривнях» (1 000) and «Сума у валюті картки» (600), not «Залишок» nor «Курс»; 1 000 rows read", async () => {
    const space = await newSpace();
    const { view } = await uploaded(space, amountsFile());
    const q = view.recognition.amountColumn;
    expect(q).toMatchObject({ system: 3, chosen: 3, user: false, question: true });
    expect(q.variants).toEqual([
      { column: 3, header: "Сума в гривнях", rows: 1000, currency: null },
      { column: 4, header: "Сума у валюті картки", rows: 600, currency: null },
    ]);
    expect(view.recognition.columns[2].role.chosen.value).toBe("amount");
    expect(view.recognition.summary).toMatchObject({ rows: 1000, read: 1000, skipped: [] });
    expect(view.recognition.examples[0].amount).toBe("-200.00");
  });

  it("BUD-21@poc AC35: the user picks «Сума у валюті картки» — read again; 600 rows read and 400 skipped as «суму не прочитано»", async () => {
    const space = await newSpace();
    const { batchId } = await uploaded(space, amountsFile());
    const view = await reread(space, batchId, { amountColumn: 4 });
    expect(view.recognition.amountColumn).toMatchObject({ system: 3, chosen: 4, user: true });
    expect(view.recognition.columns[3].role.chosen.value).toBe("amount");
    expect(view.recognition.summary.read).toBe(600);
    expect(skippedBy(view)).toEqual({ "amount-unreadable": 400 });
    expect(view.recognition.examples[0].amount).toBe("-5.00");
  });

  it("BUD-21@poc FR 27: a source of two columns is refused before the file is read again; a column that is no source leaves the engine's choice", async () => {
    const space = await newSpace();
    const { batchId } = await uploaded(space, amountsFile());
    const two = await call(space, "POST", `/v1/import/history-files/${batchId}/reading`, {
      dateSource: [1, 2],
    });
    expect(two.statusCode).toBe(400);
    const unknown = await reread(space, batchId, { dateSource: [7] });
    // A column that is no source is no answer: the engine's choice stands.
    expect(unknown.recognition.dateSource).toMatchObject({ chosen: [1], user: false });
  });

  it("BUD-21@poc AC40: several date sources and amount columns, neither question answered — «Підтвердити» is taken and the derivation works with the engine's source and column", async () => {
    const space = await newSpace();
    const rows: string[][] = [
      ["Дата і час", "День", "Місяць", "Рік", "Сума", "Сума у валюті картки", "Опис", "Категорія"],
    ];
    for (let i = 0; i < 12; i++)
      rows.push([
        i < 4 ? "08:00" : `${dmy(i)} 08:00`,
        String(day(i).getUTCDate()),
        String(day(i).getUTCMonth() + 1),
        String(day(i).getUTCFullYear()),
        "-120.00",
        i < 8 ? "-3.00" : "",
        "SILPO",
        "Продукти",
      ]);
    const { batchId, view } = await uploaded(space, xlsx({ rows }), "istoriya.xlsx");
    expect(view.recognition.dateSource.question).toBe(true);
    expect(view.recognition.amountColumn.question).toBe(true);
    expect(view.canConfirm).toBe(true);
    const done = await confirm(space, batchId, view.parseId);
    expect(done.derivation).toMatchObject({ status: "completed", count: 12 });
    const { suggestions } = await derivation(space, done.derivation.id);
    const merchant = suggestions.find(
      (s) => s.conditions.length === 1 && s.conditions[0]!.field === "merchant",
    );
    // With «Дата і час» or «Сума у валюті картки» only 8 rows would be read; the engine's choices read all 12.
    expect(merchant).toMatchObject({ matched: 12, agreeing: 12 });
  });
});

describe("BUD-21@poc FR 28: the amount's currency — the column's name only without another sign", () => {
  /** AC41: 24 «Shell» rows — 16 above 40 «Пальне», 8 up to 15 «Кафе»; `extra` columns after the amount. */
  function shell(header: string, extra: { header: string; value: string } | null = null): Buffer {
    const lines = [`Дата;"${header}";${extra ? `${extra.header};` : ""}Опис;Категорія`];
    for (let i = 0; i < 24; i++) {
      const fuel = i % 3 !== 2;
      const amount = fuel ? `-${41 + i}.50` : `-${8 + (i % 5)}.00`;
      lines.push(`${dmy(i)};${amount};${extra ? `${extra.value};` : ""}SHELL;${fuel ? "Пальне" : "Кафе"}`);
    }
    return csv(lines);
  }
  const thresholds = (suggestions: Suggestion[]) =>
    suggestions.flatMap((s) =>
      s.conditions.filter((c) => c.field === "amount").map((c) => (c.value as { currency: string }).currency),
    );

  it("BUD-21@poc AC41: no currency column, mark or matched account — the thresholds are in EUR from «Сума, EUR»; with a currency column «UAH» in UAH", async () => {
    const space = await newSpace();
    const eur = await confirmedFile(space, shell("Сума, EUR"));
    expect(eur.view.recognition.amountColumn.variants[0]).toMatchObject({
      header: "Сума, EUR",
      currency: "EUR",
    });
    const fromName = thresholds((await derivation(space, eur.done.derivation.id)).suggestions);
    expect(fromName.length).toBeGreaterThan(0);
    expect(new Set(fromName)).toEqual(new Set(["EUR"]));

    const other = await newSpace();
    const uah = await confirmedFile(other, shell("Сума, EUR", { header: "Валюта", value: "UAH" }));
    const fromColumn = thresholds((await derivation(other, uah.done.derivation.id)).suggestions);
    expect(fromColumn.length).toBeGreaterThan(0);
    expect(new Set(fromColumn)).toEqual(new Set(["UAH"]));
  });

  it("BUD-21@poc EC20: the matched account's currency comes before the code in the column's name", async () => {
    const space = await newSpace();
    const { done } = await confirmedFile(space, shell("Сума, EUR", { header: "Рахунок", value: "Моно" }), {
      accounts: [{ value: "Моно", accountId: MONO }],
    });
    const found = thresholds((await derivation(space, done.derivation.id)).suggestions);
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found)).toEqual(new Set(["UAH"]));
  });

  it("BUD-21@PoC FR 28: the purchase's column chosen, with no currency of its own, borrows none from the matched account (#2408)", async () => {
    const space = await newSpace();
    const lines = ["Date;Original amount;Amount;Currency;Account;Description;Category"];
    for (let i = 0; i < 24; i++) {
      const fuel = i % 3 !== 2;
      const sum = fuel ? 41 + i : 8 + (i % 5);
      lines.push(`${dmy(i)};-${sum + 2}.00;-${sum}.50;UAH;Моно;SHELL;${fuel ? "Пальне" : "Кафе"}`);
    }
    const { batchId, view } = await uploaded(space, csv(lines));
    expect(view.recognition.amountColumn.chosen).toBe(3);
    const chosen = await reread(space, batchId, { amountColumn: 2 });
    const done = await confirm(space, batchId, chosen.parseId, {
      accounts: [{ value: "Моно", accountId: MONO }],
    });
    expect(done.derivation.status).toBe("completed");
    expect(thresholds((await derivation(space, done.derivation.id)).suggestions)).not.toContain("UAH");
  });

  it("BUD-21@PoC AC54: the chosen «Original amount (CAD)» stays in CAD beside a matched account in another currency", async () => {
    const space = await newSpace();
    const lines = ["Date;Original amount (CAD);Amount;Currency;Account;Description;Category"];
    for (let i = 0; i < 24; i++) {
      const fuel = i % 3 !== 2;
      const sum = fuel ? 41 + i : 8 + (i % 5);
      lines.push(`${dmy(i)};-${sum + 2}.00;-${sum}.50;UAH;Моно;SHELL;${fuel ? "Пальне" : "Кафе"}`);
    }
    const { batchId } = await uploaded(space, csv(lines));
    const chosen = await reread(space, batchId, { amountColumn: 2 });
    const done = await confirm(space, batchId, chosen.parseId, {
      accounts: [{ value: "Моно", accountId: MONO }],
    });
    expect(done.derivation.status).toBe("completed");
    const found = thresholds((await derivation(space, done.derivation.id)).suggestions);
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found)).toEqual(new Set(["CAD"]));
  });
});

async function confirmedFile(space: Space, bytes: Buffer, extra: object = {}) {
  const { batchId, view } = await uploaded(space, bytes);
  const done = await confirm(space, batchId, view.parseId, extra);
  expect(done.derivation.status).toBe("completed");
  return { batchId, view, done };
}

describe("BUD-21@poc FR 29: empty markers", () => {
  it("BUD-21@poc AC36: 40 rows of «Авто» — 25 «Пальне», 6 «—», 5 «N/A», 4 «TBD»: the labels «Авто · Пальне» (25) and «Авто» (15), none named as a marker, none such created", async () => {
    const space = await newSpace();
    const lines = ["Дата;Сума;Опис;Категорія;Підкатегорія"];
    const subs = [
      ...Array<string>(25).fill("Пальне"),
      ...Array<string>(6).fill("—"),
      ...Array<string>(5).fill("N/A"),
      ...Array<string>(4).fill("TBD"),
    ];
    subs.forEach((s, i) => lines.push(`${dmy(i)};-40,00;АЗС ${i % 3};Авто;${s}`));
    const { batchId, view } = await uploaded(space, csv(lines));
    expect(view.recognition.labels.items).toEqual([
      { category: "Авто", count: 40, subcategories: [{ name: "Пальне", count: 25 }] },
    ]);
    const mapped = view.recognition.mapping.labels.map(
      (l: { category: string; subcategory: string | null; rows: number }) => [
        l.category,
        l.subcategory,
        l.rows,
      ],
    );
    expect(mapped).toEqual(
      expect.arrayContaining([
        ["Авто", "Пальне", 25],
        ["Авто", null, 15],
      ]),
    );
    expect(mapped).toHaveLength(2);
    await confirm(space, batchId, view.parseId);
    const { rows } = await db.owner.query<{ name: string }>(
      `SELECT name FROM categories.categories WHERE household_id = $1 AND name = ANY($2)`,
      [space.householdId, ["—", "N/A", "TBD"]],
    );
    expect(rows).toEqual([]);
  });

  it("BUD-21@poc EC15: an empty marker in the category column and no transfer mark — the row is skipped as having no categorisation", async () => {
    const space = await newSpace();
    const { view } = await uploaded(
      space,
      csv([
        "Дата;Сума;Опис;Категорія",
        "01.03.2026;-10,00;Кава;Кафе",
        "02.03.2026;-12,00;Кава;N/A",
        "03.03.2026;-9,00;Кава;—",
      ]),
    );
    expect(view.recognition.summary.read).toBe(1);
    expect(skippedBy(view)).toEqual({ "no-categorisation": 2 });
  });
});

describe("BUD-21@poc FR 31: the operation-type column", () => {
  /** AC42: amounts without a sign; «Витрата» 400, «Дохід» 60, «Переказ» 40 (the transfers carry a label, not used). */
  function typed(signed: boolean): Buffer {
    const lines = ["Дата;Сума;Опис;Категорія;Тип"];
    const add = (
      n: number,
      amount: string,
      description: (i: number) => string,
      category: string,
      type: string,
    ) => {
      for (let i = 0; i < n; i++)
        lines.push(`${dmy(lines.length)};${amount};${description(i)};${category};${type}`);
    };
    add(400, signed ? "-50,00" : "50,00", (i) => `Крамниця ${i % 4}`, "Крамниці синтетичні", "Витрата");
    add(60, "900,00", () => "ТОВ «Синтетика»", "Підробіток синтетичний", "Дохід");
    add(40, signed ? "-300,00" : "300,00", () => "Своя картка", "Кишенькові", "Переказ");
    return csv(lines);
  }

  it("BUD-21@poc AC42: the three values with their rows and meaning; «Витрата» read negative, «Дохід» positive; the new category of «Дохід» is income; none for the 40 «Переказ» rows, whose suggestions are only in the group «Переказ»", async () => {
    const space = await newSpace();
    const { batchId, view } = await uploaded(space, typed(false));
    expect(view.recognition.operationTypes).toEqual({
      column: 5,
      signed: false,
      values: [
        { value: "Витрата", count: 400, suggested: "expense", kind: "expense", bySign: false },
        { value: "Дохід", count: 60, suggested: "income", kind: "income", bySign: false },
        { value: "Переказ", count: 40, suggested: "transfer", kind: "transfer", bySign: false },
      ],
      more: false,
    });
    expect(view.recognition.examples[0].amount).toBe("-50.00");
    expect(view.recognition.summary).toMatchObject({ read: 500, transfers: 40 });
    const outcome = (category: string) =>
      view.recognition.mapping.labels.find((l: { category: string }) => l.category === category)?.outcome;
    expect(outcome("Підробіток синтетичний")).toMatchObject({ action: "create", kind: "income" });
    expect(outcome("Крамниці синтетичні")).toMatchObject({ action: "create", kind: "expense" });
    expect(outcome("Кишенькові")).toBeUndefined();
    const done = await confirm(space, batchId, view.parseId);
    const { rows } = await db.owner.query<{ name: string; kind: string }>(
      `SELECT name, kind FROM categories.categories WHERE household_id = $1 AND name = ANY($2) ORDER BY name`,
      [space.householdId, ["Підробіток синтетичний", "Кишенькові"]],
    );
    expect(rows).toEqual([{ name: "Підробіток синтетичний", kind: "income" }]);
    const transfer = (await transferDirectory().serviceCategory(space.householdId, "transfer"))!.id;
    const { suggestions } = await derivation(space, done.derivation.id);
    const own = suggestions.filter((s) =>
      s.conditions.some((c) =>
        JSON.stringify(c.value ?? (c as { values?: unknown }).values)
          .toLowerCase()
          .includes("своя"),
      ),
    );
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((s) => s.categoryId === transfer)).toBe(true);
    expect(suggestions.filter((s) => s.categoryId === transfer)).toEqual(own);
  });

  it("BUD-21@poc FR 31: the user gives «Дохід» another meaning in one click at «Підтвердити» — its rows are read as expenses, the category so created", async () => {
    const space = await newSpace();
    const { batchId, view } = await uploaded(space, typed(false));
    const done = await confirm(space, batchId, view.parseId, {
      operationKinds: [{ value: "Дохід", kind: "expense" }],
    });
    expect(done.recognition.operationTypes.values[1]).toEqual({
      value: "Дохід",
      count: 60,
      suggested: "income",
      kind: "expense",
      bySign: false,
    });
    const { rows } = await db.owner.query<{ kind: string }>(
      `SELECT kind FROM categories.categories WHERE household_id = $1 AND name = 'Підробіток синтетичний'`,
      [space.householdId],
    );
    expect(rows).toEqual([{ kind: "expense" }]);
  });

  it("BUD-21@poc FR 31: a value the file's type column does not hold is refused as an answer", async () => {
    const space = await newSpace();
    const { batchId, view } = await uploaded(space, typed(false));
    const res = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
      parseId: view.parseId,
      operationKinds: [{ value: "Інше", kind: "income" }],
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({
      code: "HISTORY_ANSWER_INVALID",
      errors: [{ path: "operationKinds[0]" }],
    });
  });

  it("BUD-21@poc AC43: the amounts have negative values — the sign gives each row's direction, «Витрата» and «Дохід» do not", async () => {
    const space = await newSpace();
    const lines = ["Дата;Сума;Опис;Категорія;Тип"];
    for (let i = 0; i < 6; i++)
      lines.push(`${dmy(i)};${i % 2 ? "-" : ""}${20 + i},00;Крамниця;Продукти;Витрата`);
    lines.push(`${dmy(6)};-5,00;Комісія;Банк;Дохід`);
    const { view } = await uploaded(space, csv(lines));
    expect(view.recognition.operationTypes.signed).toBe(true);
    expect(view.recognition.examples.map((e: { amount: string }) => e.amount)).toEqual([
      "20.00",
      "-21.00",
      "22.00",
      "-23.00",
      "24.00",
    ]);
    const outcome = view.recognition.mapping.labels.find(
      (l: { category: string }) => l.category === "Банк",
    ).outcome;
    expect(outcome).toMatchObject({ action: "create", kind: "expense" });
  });
});

describe("BUD-21@poc FR 27, FR 28, FR 31: the space and the role", () => {
  it("BUD-21@poc FR 27: another space's or a scoped member's choice of the date source or the amount column, and another space's meaning of a type value, are «not found»; nothing of the file leaks", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const { batchId, view } = await uploaded(space, amountsFile());
    const tries = [
      await call(other, "POST", `/v1/import/history-files/${batchId}/reading`, { dateSource: [1] }),
      await call(other, "POST", `/v1/import/history-files/${batchId}/reading`, { amountColumn: 4 }),
      await call(other, "POST", `/v1/import/history-files/${batchId}/confirm`, {
        parseId: view.parseId,
        operationKinds: [{ value: "Витрата", kind: "income" }],
      }),
      await call(space, "GET", `/v1/import/history-files/${batchId}`, undefined, true),
    ];
    // A scoped member is refused before the batch is read: one answer for a known batch and an unknown one.
    const scopedKnown = await call(
      space,
      "POST",
      `/v1/import/history-files/${batchId}/reading`,
      { amountColumn: 4 },
      true,
    );
    const scopedUnknown = await call(
      space,
      "POST",
      `/v1/import/history-files/${randomUUID()}/reading`,
      { amountColumn: 4 },
      true,
    );
    expect([403, 404]).toContain(scopedKnown.statusCode);
    expect(scopedKnown.statusCode).toBe(scopedUnknown.statusCode);
    for (const res of tries) expect(res.statusCode).toBe(404);
    for (const res of [...tries, scopedKnown]) {
      for (const secret of ["Сума у валюті картки", "Залишок", "Кафе «Вигадка»", "1000", "600"])
        expect(leakText(res.body)).not.toContain(secret);
    }
    // Nothing was read again: the owner's read is the one shown before.
    const after = await viewOf(space, batchId);
    expect(after.parseId).toBe(view.parseId);
    expect(after.recognition.amountColumn.chosen).toBe(3);
  });
});

describe("BUD-21@poc FR 24: a deleted history file", () => {
  it("BUD-21@poc FR 24: a deleted history file's choice of the date source or the amount column, and a meaning of a type value, are «not found»; nothing of the file leaks", async () => {
    const space = await newSpace();
    const { batchId, view } = await uploaded(space, amountsFile());
    const del = await call(space, "DELETE", `/v1/import/history-files/${batchId}`);
    expect([200, 204]).toContain(del.statusCode);
    const tries = [
      await call(space, "POST", `/v1/import/history-files/${batchId}/reading`, { dateSource: [1] }),
      await call(space, "POST", `/v1/import/history-files/${batchId}/reading`, { amountColumn: 4 }),
      await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
        parseId: view.parseId,
        operationKinds: [{ value: "Витрата", kind: "income" }],
      }),
      await call(space, "GET", `/v1/import/history-files/${batchId}`),
    ];
    for (const res of tries) {
      expect(res.statusCode, res.body).toBe(404);
      for (const secret of ["Сума у валюті картки", "Залишок", "Кафе «Вигадка»", "1000", "600"])
        expect(leakText(res.body)).not.toContain(secret);
    }
  });
});
