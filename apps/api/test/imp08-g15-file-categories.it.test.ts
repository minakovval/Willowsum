import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createFxRates, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createCategoriesServices,
  createCategoryDirectory,
  createFileCategoryCreation,
} from "../src/modules/categories/index.ts";
import { createCategoryCreationGate } from "../src/account-creation-gate.ts";
import {
  categorizationRulePorts,
  createCategorizationCategoryUsage,
  createCategorizationServices,
} from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createImportedTransactions,
  createTransactionCategoryUsage,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-08@main-flows FR 9, FR 10, FR 11 and AC35–AC40 (G15 part 1) on a real PostgreSQL through the real API and the real
 * parse worker: the list of the categories a file's rows name (counts, the system's match with the space's tree, the
 * person's decisions, duplicates, the summary), «зіставити з наявною», «Імпортувати без категорій» and the apply. Synthetic
 * data only; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly account: string;
  /** The space's own client address: the upload limit (NFR-14 FR 5, 30 a minute per address) counts per space, not per file. */
  readonly ip: string;
}

let ips = 0;

async function newSpace(currency: string, kind: "current" | "loan" = "current"): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const account = randomUUID();
  const sub = { subaccountId: randomUUID(), currency, ledgerAccountId: randomUUID() };
  const posting: PostingAccount = { accountId: account, kind, status: "active", subaccounts: [sub] };
  accountsOf.set(`${householdId}/${account}`, posting);
  // The worker as src/wiring.ts wires it reads module accounts' own tables: the account's kind for the categorization
  // queue (IMP-01 FR 17) and its subaccounts for the transactions hand-off (#1026).
  await seedPostingAccount(db.owner, householdId, posting);
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency, id: sub.ledgerAccountId },
  );
  return { accountId, householdId, account, ip: `198.51.100.${(++ips % 250) + 1}` };
}

function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    remoteAddress: space.ip,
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

const csv = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

const HEADER = "Дата;Опис;Сума;Валюта;Категорія";

const rowOf = (day: string, name: string, amount: string, cat: string) =>
  `${day}.03.2026;${name};${amount};UAH;${cat}`;

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const make = (fileId: string, value: string, extra: object = {}) => ({
  kind: "file-category",
  fileId,
  value,
  action: "create",
  ...extra,
});

/** A batch with the file parsed for the space's account; the apply is the caller's. */
async function parsed(space: Space, bytes: Buffer): Promise<{ batchId: string; fileId: string }> {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    remoteAddress: space.ip,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="g6.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const fileId = (uploaded.json().files as { id: string }[])[0]!.id;
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: [{ fileId, accountId: space.account }],
  });
  expect(started.statusCode, started.body).toBe(200);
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
    households: async () => [space.householdId],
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
  return { batchId, fileId };
}

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

/** The space's listed transactions, oldest first. */
async function listed(space: Space) {
  const res = await call(space, "GET", "/v1/transactions?sort=date");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as Record<string, unknown>[];
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled },
        authenticate: testAuthenticate,
        transactions: createTransactionsServices({
          accounts: accounts as AccountDirectory,
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
          categories: directory,
          flags: { isEnabled },
        }),
        categories: createCategoriesServices({
          audit,
          clock,
          newId: randomUUID,
          usage: [
            createTransactionCategoryUsage(db.databases.for("transactions")),
            createCategorizationCategoryUsage(db.databases.for("categorization"), lookup),
          ],
        }),
        categorization: createCategorizationServices({
          transactions: lookup,
          categories: directory,
          audit,
          rules: categorizationRulePorts({
            accounts: accounts as AccountDirectory,
            merchants: createMerchantDirectory(db.databases.for("merchants")),
            inputs: createTransactionRuleInputs(db.databases.for("transactions")),
          }),
          scanMax: 2000,
          clock,
        }),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          categoryCreation: createCategoryCreationGate({
            flags: { isEnabled: async () => true },
            entitlements: { isEnabled: async () => true },
          }),
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            categories: createFileCategoryCreation({
              db: db.databases.for("categories"),
              audit,
              newId: randomUUID,
              clock,
            }),
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger,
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

/** Passes of the worker as main.ts wires it until the space's events are dispatched and its jobs have ended. */
async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 50; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0].n) === 0) return;
    const worker = createWorker({
      ...workerQueues(db.databases, { isEnabled }),
      households: async () => [householdId],
      concurrency: 20,
    });
    try {
      await worker.tick();
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
}

async function categoryId(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

/** The imported transaction of the merchant on the date, with its category and the source shown by the API. */
async function categorized(space: Space, merchant: string, date: string) {
  const list = (await listed(space)).find((t) => t["description"] === merchant && t["date"] === date);
  expect(list, `${merchant} ${date}`).toBeDefined();
  const res = await call(space, "GET", `/v1/transactions/${list!["id"] as string}/category`);
  expect(res.statusCode, res.body).toBe(200);
  expect(leakText(res.body)).not.toContain("Супермаркети");
  return { id: list!["id"] as string, ...(res.json() as { categoryId: string | null; source: string }) };
}

const csv2 = (lines: readonly string[]) => csv([HEADER, ...lines]);

const listUrl = (b: { batchId: string; fileId: string }) =>
  `/v1/import/batches/${b.batchId}/files/${b.fileId}/categories`;
const listOf = async (space: Space, b: { batchId: string; fileId: string }) => {
  const res = await call(space, "GET", listUrl(b));
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    applicable: boolean;
    mode: string;
    summary: Record<string, number>;
    unchanged: { label: string; count: number; category: { name: string } }[];
    items: {
      key: string;
      label: string;
      count: number;
      status: string;
      transfer: boolean;
      suggestion: { action: string; category?: { name: string }; name?: string };
      decision: { action: string; category?: { name: string } | null } | null;
      duplicate: string | null;
    }[];
  };
};
const expenseGroup = async (space: Space) =>
  ((await call(space, "GET", "/v1/categories")).json().groups as { id: string; kind: string }[]).find(
    (g) => g.kind === "expense",
  )!.id;
const groupCount = async (space: Space) =>
  ((await call(space, "GET", "/v1/categories")).json().groups as unknown[]).length;
const map = (fileId: string, value: string, categoryId: string) => ({
  kind: "file-category",
  fileId,
  value,
  action: "map",
  categoryId,
});

describe("IMP-08@main-flows FR 9, FR 11 (G15 part 1): the list of the file's categories", () => {
  it("IMP-08@main-flows AC39: the labels that match the space's names are one line «без змін», the table has the rest, most rows first; the summary counts the rows without a category", async () => {
    const space = await newSpace("UAH");
    const b = await parsed(
      space,
      csv2([
        rowOf("01", "А1", "-10,00", "ПРОДУКТИ"),
        rowOf("02", "А2", "-10,00", "продукти"),
        rowOf("03", "А3", "-10,00", "Подарунки"),
        rowOf("04", "А4", "-10,00", "Рідкісна"),
        rowOf("05", "А5", "-10,00", "Часта"),
        rowOf("06", "А6", "-10,00", "Часта"),
        rowOf("07", "А7", "-10,00", "Часта"),
        rowOf("08", "А8", "-10,00", ""),
      ]),
    );
    const list = await listOf(space, b);
    expect(list.applicable).toBe(true);
    expect(list.mode).toBe("carry");
    expect(list.unchanged.map((u) => [u.label, u.count, u.category.name])).toEqual([
      ["ПРОДУКТИ", 2, "Продукти"],
      ["Подарунки", 1, "Подарунки"],
    ]);
    expect(list.items.map((i) => [i.label, i.count])).toEqual([
      ["Часта", 3],
      ["Рідкісна", 1],
    ]);
    expect(list.summary).toMatchObject({
      transactions: 8,
      withCategory: 7,
      carried: 7,
      withoutCategory: 1,
      fileCategories: 4,
      existing: 2,
      newCategories: 2,
      newGroups: 0,
      transfers: 0,
    });
    expect(list.summary["spaceCategories"]).toBeGreaterThan(10);
  });

  it("IMP-08@main-flows AC35: a sure match, a match to check and a new category; IMP-08@main-flows FR 11: a similar name of the same words, a label of another case and diacritics is sure", async () => {
    const space = await newSpace("UAH");
    const b = await parsed(
      space,
      csv2([
        rowOf("01", "Б1", "-10,00", "Кафе і ресторан"),
        rowOf("02", "Б2", "-10,00", "кафе І РЕСТОРАНИ"),
        rowOf("03", "Б3", "-10,00", "Незрозуміла Річ"),
      ]),
    );
    const list = await listOf(space, b);
    const by = Object.fromEntries(list.items.map((i) => [i.label, i]));
    expect(by["Кафе і ресторан"]).toMatchObject({
      status: "similar",
      suggestion: { action: "map", category: { name: "Кафе і ресторани" } },
      decision: null,
    });
    expect(by["Незрозуміла Річ"]).toMatchObject({
      status: "none",
      suggestion: { action: "create", name: "Незрозуміла Річ" },
    });
    expect(list.unchanged.map((u) => u.label)).toEqual(["кафе І РЕСТОРАНИ"]);
  });

  it("IMP-08@main-flows AC40, FR 10: a label that means a transfer is suggested as the category of transfers, with the mark, and its rows are counted", async () => {
    const space = await newSpace("UAH");
    const b = await parsed(
      space,
      csv2([
        rowOf("01", "В1", "-10,00", "Переказ"),
        rowOf("02", "В2", "-10,00", "Переказ"),
        rowOf("03", "В3", "-5,00", "Хоч"),
      ]),
    );
    const list = await listOf(space, b);
    expect(list.items.find((i) => i.label === "Переказ")).toMatchObject({
      transfer: true,
      suggestion: { action: "map", category: { name: "Переказ" } },
      count: 2,
    });
    expect(list.summary["transfers"]).toBe(2);
  });

  it("IMP-08@main-flows FR 9: a file without the user's category column has no step; another space's batch is not found", async () => {
    const space = await newSpace("UAH");
    const other = await newSpace("UAH");
    const b = await parsed(space, csv(["Дата;Опис;Сума;Валюта", "01.03.2026;Без Колонки;-10,00;UAH"]));
    expect((await listOf(space, b)).applicable).toBe(false);
    expect((await call(other, "GET", listUrl(b))).statusCode).toBe(404);
    const stranger = await newSpace("UAH");
    const mine = await parsed(stranger, csv2([rowOf("01", "Г1", "-10,00", "Чужа")]));
    expect((await call(space, "GET", listUrl(mine))).statusCode).toBe(404);
  });

  it("IMP-08@main-flows FR 9: a label of more than 60 characters, cut where an emoji stands, is never cut inside the emoji and goes back as the decision's value into the same slot", async () => {
    const space = await newSpace("UAH");
    const long = `${"Д".repeat(59)}😀 хвіст`;
    const b = await parsed(
      space,
      csv2([rowOf("01", "Е1", "-10,00", long), rowOf("02", "Е2", "-10,00", long)]),
    );
    const first = await listOf(space, b);
    expect(first.items).toHaveLength(1);
    const item = first.items[0]!;
    const skip = { kind: "file-category", fileId: b.fileId, value: item.label, action: "skip" };
    expect((await decide(space, b.batchId, [skip])).statusCode).toBe(200);
    // The same decision again: idempotent, one slot.
    expect((await decide(space, b.batchId, [skip])).statusCode).toBe(200);
    expect(item.label).toBe("Д".repeat(59));
    const after = await listOf(space, b);
    expect(after.items).toHaveLength(1);
    expect(after.items[0]).toMatchObject({ key: item.key, decision: { action: "skip" } });
    const stored = await call(space, "GET", `/v1/import/batches/${b.batchId}/decisions`);
    expect(
      (stored.json().decisions as { decision: { kind: string } }[]).filter(
        (d) => d.decision.kind === "file-category",
      ),
    ).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 9: a name made twice, or the space's own name, is shown as a duplicate", async () => {
    const space = await newSpace("UAH");
    const group = await expenseGroup(space);
    const b = await parsed(
      space,
      csv2([
        rowOf("01", "Ж1", "-10,00", "Нова А"),
        rowOf("02", "Ж2", "-10,00", "Нова Б"),
        rowOf("03", "Ж3", "-10,00", "Нова В"),
      ]),
    );
    expect(
      (
        await decide(space, b.batchId, [
          make(b.fileId, "Нова А", { groupId: group, name: "Спільна" }),
          make(b.fileId, "Нова Б", { groupId: group, name: "СПІЛЬНА" }),
          make(b.fileId, "Нова В", { groupId: group, name: "Продукти" }),
        ])
      ).statusCode,
    ).toBe(200);
    const list = await listOf(space, b);
    const by = Object.fromEntries(list.items.map((i) => [i.label, i.duplicate]));
    expect(by).toEqual({ "Нова А": "file", "Нова Б": "file", "Нова В": "existing" });
  });
});

describe("IMP-08@main-flows FR 9, FR 10 (G15 part 1): the decisions and the apply", () => {
  it("IMP-08@main-flows FR 9: «зіставити з наявною» gives the rows the space's category with the source «з файлу»; a sure match without a decision gives it too; a match to check without a decision gives none; no new category is made", async () => {
    const space = await newSpace("UAH");
    const gifts = await categoryId(space, "Подарунки");
    const cafes = await categoryId(space, "Кафе і ресторани");
    const b = await parsed(
      space,
      csv2([
        rowOf("01", "З1", "-10,00", "Власна Назва"),
        rowOf("02", "З2", "-10,00", "ПРОДУКТИ"),
        rowOf("03", "З3", "-10,00", "Кафе і ресторан"),
      ]),
    );
    const before = (await call(space, "GET", "/v1/categories")).json().groups as { categories: unknown[] }[];
    const decided = await decide(space, b.batchId, [map(b.fileId, "Власна Назва", gifts)]);
    expect(decided.statusCode, decided.body).toBe(200);
    const list = await listOf(space, b);
    expect(list.items.find((i) => i.label === "Власна Назва")).toMatchObject({
      decision: { action: "map", category: { name: "Подарунки" } },
    });
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categorized(space, "З1", "2026-03-01")).toMatchObject({ categoryId: gifts, source: "file" });
    expect(await categorized(space, "З2", "2026-03-02")).toMatchObject({
      categoryId: await categoryId(space, "Продукти"),
      source: "file",
    });
    const checked = await categorized(space, "З3", "2026-03-03");
    expect(checked.source).not.toBe("file");
    expect(checked.categoryId).not.toBe(cafes);
    const after = (await call(space, "GET", "/v1/categories")).json().groups as { categories: unknown[] }[];
    expect(after.flatMap((g) => g.categories)).toHaveLength(before.flatMap((g) => g.categories).length);
  });

  it("IMP-08@main-flows FR 9: a decision on a match to check, mapped, is the person's: the rows take that category; a decision replaces the earlier one on the label", async () => {
    const space = await newSpace("UAH");
    const cafes = await categoryId(space, "Кафе і ресторани");
    const gifts = await categoryId(space, "Подарунки");
    const b = await parsed(space, csv2([rowOf("01", "И1", "-10,00", "Кафе і ресторан")]));
    expect((await decide(space, b.batchId, [map(b.fileId, "Кафе і ресторан", gifts)])).statusCode).toBe(200);
    expect((await decide(space, b.batchId, [map(b.fileId, "Кафе і ресторан", cafes)])).statusCode).toBe(200);
    expect((await listOf(space, b)).items[0]!.decision).toMatchObject({
      action: "map",
      category: { name: "Кафе і ресторани" },
    });
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categorized(space, "И1", "2026-03-01")).toMatchObject({ categoryId: cafes, source: "file" });
  });

  it("IMP-08@main-flows AC36: a new group whose categories are all mapped is not made", async () => {
    const space = await newSpace("UAH");
    const gifts = await categoryId(space, "Подарунки");
    const b = await parsed(space, csv2([rowOf("01", "К1", "-10,00", "Під Нову Групу")]));
    const groups = await groupCount(space);
    const newGroup = { name: "Група З Файлу", type: "expense" };
    expect(
      (await decide(space, b.batchId, [make(b.fileId, "Під Нову Групу", { newGroup })])).statusCode,
    ).toBe(200);
    expect((await listOf(space, b)).summary["newGroups"]).toBe(1);
    expect((await decide(space, b.batchId, [map(b.fileId, "Під Нову Групу", gifts)])).statusCode).toBe(200);
    expect((await listOf(space, b)).summary).toMatchObject({ newGroups: 0, newCategories: 0 });
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    expect(await groupCount(space)).toBe(groups);
  });

  it("IMP-08@main-flows AC38: «Імпортувати без категорій» — nothing is made, mapped or matched, whatever the labels were decided; «повернути перенесення» brings the decisions back", async () => {
    const space = await newSpace("UAH");
    const gifts = await categoryId(space, "Подарунки");
    const group = await expenseGroup(space);
    const b = await parsed(
      space,
      csv2([
        rowOf("01", "Л1", "-10,00", "Створити Цю"),
        rowOf("02", "Л2", "-10,00", "Мапа"),
        rowOf("03", "Л3", "-10,00", "Продукти"),
        rowOf("04", "Л4", "-10,00", ""),
      ]),
    );
    expect(
      (
        await decide(space, b.batchId, [
          make(b.fileId, "Створити Цю", { groupId: group }),
          map(b.fileId, "Мапа", gifts),
          { kind: "file-categories", fileId: b.fileId, mode: "none" },
        ])
      ).statusCode,
    ).toBe(200);
    const off = await listOf(space, b);
    expect(off.mode).toBe("none");
    expect(off.summary).toMatchObject({
      carried: 0,
      withoutCategory: 4,
      newCategories: 0,
      newGroups: 0,
      existing: 0,
    });
    // Back: the decisions are still there.
    expect(
      (await decide(space, b.batchId, [{ kind: "file-categories", fileId: b.fileId, mode: "carry" }]))
        .statusCode,
    ).toBe(200);
    expect((await listOf(space, b)).summary).toMatchObject({ carried: 3, newCategories: 1, existing: 2 });
    // Again off, applied.
    expect(
      (await decide(space, b.batchId, [{ kind: "file-categories", fileId: b.fileId, mode: "none" }]))
        .statusCode,
    ).toBe(200);
    const before = (await call(space, "GET", "/v1/categories")).json().groups as { categories: unknown[] }[];
    const res = await apply(space, b.batchId);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    const after = (await call(space, "GET", "/v1/categories")).json().groups as { categories: unknown[] }[];
    expect(after.flatMap((g) => g.categories)).toHaveLength(before.flatMap((g) => g.categories).length);
    for (const [m, d] of [
      ["Л1", "01"],
      ["Л2", "02"],
      ["Л3", "03"],
    ] as const)
      expect((await categorized(space, m, `2026-03-${d}`)).source).not.toBe("file");
  });

  it("IMP-08@main-flows FR 9 (security): the category mapped to must be the space's own — another space's, an unknown one and a malformed one are refused, nothing is stored; a scoped member sees no batch", async () => {
    const space = await newSpace("UAH");
    const other = await newSpace("UAH");
    const foreign = await categoryId(other, "Подарунки");
    const b = await parsed(space, csv2([rowOf("01", "М1", "-10,00", "Чужа Мапа")]));
    for (const id of [foreign, randomUUID()]) {
      const res = await decide(space, b.batchId, [map(b.fileId, "Чужа Мапа", id)]);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().code).toBe("IMPORT_DECISION_INVALID");
    }
    const noId = await decide(space, b.batchId, [
      { kind: "file-category", fileId: b.fileId, value: "Чужа Мапа", action: "map" },
    ]);
    expect(noId.statusCode).toBe(422);
    const bad = await decide(space, b.batchId, [map(b.fileId, "Чужа Мапа", "не-ідентифікатор")]);
    expect(bad.statusCode).toBe(400);
    expect(
      (await call(space, "GET", `/v1/import/batches/${b.batchId}/decisions`)).json().decisions,
    ).toHaveLength(0);
    expect((await call(space, "GET", listUrl(b), undefined, true)).statusCode).toBe(404);
    // The category of the other space never reaches the apply: a stored decision cannot name it.
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
  });
});
