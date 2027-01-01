import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createCategoryDirectory, createFileCategoryCreation } from "../src/modules/categories/index.ts";
import { createCategoryCreationGate } from "../src/account-creation-gate.ts";
import {
  categorizationRulePorts,
  createCategorizationCategoryUsage,
} from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createImportedTransactions,
  createTransactionCategoryUsage,
  createTransactionLookup,
  createTransactionRuleInputs,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * BUD-01@poc AC1, AC9, AC10, AC11 (FR 4; wave 2 row 20, import part) on a real PostgreSQL through the real API, the real
 * parse worker, module transactions and the worker of the categorization queue: the statement's MCC and bank category
 * are kept on the imported transaction and the job of `transactions.created` gives it a category by the priority
 * «правило > як раніше > з банку > за словником > немає», keeping the source; a dead job comes back with the daily
 * recovery. Synthetic data only; the clock is the test's.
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
    now: () => new Date(clock.now()),
  });
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const parts = testParts(db, {
    clock,
    ledger,
    audit,
    transactionLookup: lookup,
    categoryDirectory: directory,
  });
  app = testServer(db, {
    flags: { ...fakeFlags(), isEnabled },
    transactions: parts.transactions({
      accounts: accounts as AccountDirectory,
      categories: directory,
      flags: { isEnabled },
    }),
    categories: parts.categories({
      usage: [
        createTransactionCategoryUsage(db.databases.for("transactions")),
        createCategorizationCategoryUsage(db.databases.for("categorization"), lookup),
      ],
    }),
    categorization: parts.categorization({
      rules: categorizationRulePorts({
        accounts: accounts as AccountDirectory,
        merchants: createMerchantDirectory(db.databases.for("merchants")),
        inputs: createTransactionRuleInputs(db.databases.for("transactions")),
      }),
      scanMax: 2000,
      clock,
    }),
    importSessions: parts.importSessions({
      files,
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

/** The transaction rows of the space with their review state, by the description. */
async function stored(space: Space) {
  const { rows } = await db.owner.query<{ description: string | null; review: string | null }>(
    `SELECT bank_description AS description, review FROM transactions.transactions
      WHERE household_id = $1 ORDER BY occurred_on, id`,
    [space.householdId],
  );
  return rows;
}

describe("BUD-01@main-flows AC1 (G6 part 2): the category of the file", () => {
  it("BUD-14@main-flows AC18: the row's own category of the file wins over the directory of known shops", async () => {
    // Each row in a space of its own: in one space the row without a category could take the other row's «з файлу»
    // as the merchant's last category (BUD-01 AC4), whichever the worker reaches first.
    const imported = async (category: string) => {
      const space = await newSpace("UAH");
      // The directory reads the counterparty, which the other files of this suite do not have.
      const b = await parsed(
        space,
        csv(["Дата;Контрагент;Сума;Валюта;Категорія", rowOf("13", "Lewiatan", "-50,00", category)]),
      );
      if (category !== "") {
        const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
          id: string;
          kind: string;
        }[];
        const group = groups.find((g) => g.kind === "expense")!.id;
        expect(
          (await decide(space, b.batchId, [make(b.fileId, category, { groupId: group })])).statusCode,
        ).toBe(200);
      }
      expect((await apply(space, b.batchId)).statusCode).toBe(200);
      await runWorker(space.householdId);
      const row = (await listed(space)).find((r) => r["date"] === "2026-03-13")!;
      const shown = await call(space, "GET", `/v1/transactions/${row["id"] as string}/category`);
      return { space, shown: shown.json() };
    };
    const own = await imported("Своя Файлова");
    expect(own.shown).toMatchObject({
      categoryId: await categoryId(own.space, "Своя Файлова"),
      source: "file",
    });
    const without = await imported("");
    expect(without.shown).toMatchObject({
      categoryId: await categoryId(without.space, "Продукти"),
      source: "dictionary",
    });
  });

  it("BUD-01@main-flows AC1, BUD-21@main-flows FR 1, FLW-17@main-flows FR 4: the file's category outranks the user's rule, with the source «з файлу»; BUD-12@main-flows FR 1 (part: a row with a category «з файлу»): the row is not queued; BUD-12@main-flows FR 2: no rule queues it", async () => {
    const space = await newSpace("UAH");
    const cafes = await categoryId(space, "Кафе і ресторани");
    const rule = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "description", operator: "contains", value: "Сільпо" }],
      categoryId: cafes,
    });
    expect(rule.statusCode, rule.body).toBe(201);
    const b = await parsed(
      space,
      csv2([
        rowOf("13", "Сільпо Тест", "-50,00", "Улюблене Файлове"),
        rowOf("14", "Інше Місце", "-20,00", ""),
      ]),
    );
    const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
      id: string;
      kind: string;
    }[];
    const group = groups.find((g) => g.kind === "expense")!.id;
    const decided = await decide(space, b.batchId, [make(b.fileId, "Улюблене Файлове", { groupId: group })]);
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(space, b.batchId);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    const made = await categoryId(space, "Улюблене Файлове");
    const row = await categorized(space, "Сільпо Тест", "2026-03-13");
    expect(row).toMatchObject({ categoryId: made, source: "file" });
    const states = Object.fromEntries((await stored(space)).map((r) => [r.description, r.review]));
    expect(states["Сільпо Тест"]).not.toBe("queued");
    // The job runs again: «з файлу» stays.
    await runWorker(space.householdId);
    expect(await categorized(space, "Сільпо Тест", "2026-03-13")).toMatchObject({
      categoryId: made,
      source: "file",
    });
  });

  it("BUD-01@main-flows AC1: the file's category is given also while the import-categories flag is off; a manual category outranks it", async () => {
    const space = await newSpace("UAH");
    off.add("categorization.import-categories");
    try {
      const b = await parsed(space, csv2([rowOf("13", "Крамниця Файл", "-50,00", "Без Прапора")]));
      const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
        id: string;
        kind: string;
      }[];
      const group = groups.find((g) => g.kind === "expense")!.id;
      expect(
        (await decide(space, b.batchId, [make(b.fileId, "Без Прапора", { groupId: group })])).statusCode,
      ).toBe(200);
      expect((await apply(space, b.batchId)).statusCode).toBe(200);
      await runWorker(space.householdId);
      const made = await categoryId(space, "Без Прапора");
      const row = await categorized(space, "Крамниця Файл", "2026-03-13");
      expect(row).toMatchObject({ categoryId: made, source: "file" });
      const gifts = await categoryId(space, "Подарунки");
      expect(
        (await call(space, "PUT", `/v1/transactions/${row.id}/category`, { categoryId: gifts })).statusCode,
      ).toBe(200);
      await runWorker(space.householdId);
      expect(await categorized(space, "Крамниця Файл", "2026-03-13")).toMatchObject({
        categoryId: gifts,
        source: "manual",
      });
    } finally {
      off.delete("categorization.import-categories");
    }
  });

  it("IMP-08@main-flows AC38: «імпорт без категорій»: every label skipped, or no decision, makes and gives no category; the rows stay queued", async () => {
    const space = await newSpace("UAH");
    const before = (await call(space, "GET", "/v1/categories")).json().groups as { categories: unknown[] }[];
    const b = await parsed(space, csv2([rowOf("13", "Без Категорії А", "-50,00", "Немає Такої")]));
    expect(
      (
        await decide(space, b.batchId, [
          { kind: "file-category", fileId: b.fileId, value: "Немає Такої", action: "skip" },
        ])
      ).statusCode,
    ).toBe(200);
    expect((await apply(space, b.batchId)).statusCode).toBe(200);
    const none = await parsed(space, csv2([rowOf("14", "Без Рішення Б", "-30,00", "Ще Нема")]));
    expect((await apply(space, none.batchId)).statusCode).toBe(200);
    await runWorker(space.householdId);
    const after = (await call(space, "GET", "/v1/categories")).json().groups as { categories: unknown[] }[];
    expect(after.flatMap((g) => g.categories).length).toBe(before.flatMap((g) => g.categories).length);
    for (const [merchant, date] of [
      ["Без Категорії А", "2026-03-13"],
      ["Без Рішення Б", "2026-03-14"],
    ] as const) {
      expect((await categorized(space, merchant, date)).source).not.toBe("file");
    }
    // Whether these rows are queued is BUD-12@main-flows FR 1 «зокрема без категорії» — open (PR body, part 3 / G15): not pinned here.
  });

  it("BUD-01@main-flows AC1: a row already imported is not replaced by a later file with another category (file over file)", async () => {
    const space = await newSpace("UAH");
    const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
      id: string;
      kind: string;
    }[];
    const group = groups.find((g) => g.kind === "expense")!.id;
    const first = await parsed(space, csv2([rowOf("13", "Двічі Файл", "-50,00", "Перша Категорія")]));
    await decide(space, first.batchId, [make(first.fileId, "Перша Категорія", { groupId: group })]);
    {
      const r = await apply(space, first.batchId);
      expect(r.statusCode, r.body).toBe(200);
    }
    await runWorker(space.householdId);
    const second = await parsed(space, csv2([rowOf("13", "Двічі Файл", "-50,00", "Друга Категорія")]));
    await decide(space, second.batchId, [make(second.fileId, "Друга Категорія", { groupId: group })]);
    expect((await apply(space, second.batchId)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categorized(space, "Двічі Файл", "2026-03-13")).toMatchObject({
      categoryId: await categoryId(space, "Перша Категорія"),
      source: "file",
    });
    expect((await stored(space)).length).toBe(1);
  });

  it("BUD-01@main-flows AC1: another space's batch is «not found»; two applies at once give one category and one row", async () => {
    const space = await newSpace("UAH");
    const other = await newSpace("UAH");
    const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
      id: string;
      kind: string;
    }[];
    const group = groups.find((g) => g.kind === "expense")!.id;
    const b = await parsed(space, csv2([rowOf("13", "Паралельно Файл", "-50,00", "Паралельна")]));
    expect(
      (
        await decide(other, b.batchId, [
          { kind: "file-category", fileId: b.fileId, value: "Паралельна", action: "skip" },
        ])
      ).statusCode,
    ).toBe(404);
    expect((await apply(other, b.batchId)).statusCode).toBe(404);
    await decide(space, b.batchId, [make(b.fileId, "Паралельна", { groupId: group })]);
    const both = await Promise.all([apply(space, b.batchId), apply(space, b.batchId)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    await runWorker(space.householdId);
    expect((await stored(space)).length).toBe(1);
    expect(await categorized(space, "Паралельно Файл", "2026-03-13")).toMatchObject({
      categoryId: await categoryId(space, "Паралельна"),
      source: "file",
    });
  });
});

/** A batch with two files parsed for the space's account; the apply is the caller's. */
async function parsedTwo(
  space: Space,
  a: Buffer,
  b: Buffer,
): Promise<{ batchId: string; fileIds: string[] }> {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const part = (name: string, bytes: Buffer) =>
    Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from("\r\n"),
    ]);
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    remoteAddress: space.ip,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([part("g6-a.csv", a), part("g6-b.csv", b), Buffer.from(`--${boundary}--\r\n`)]),
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const fileIds = (uploaded.json().files as { id: string }[]).map((f) => f.id);
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId) => ({ fileId, accountId: space.account })),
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
    for (let i = 0; i < 16; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
  return { batchId, fileIds };
}

describe("BUD-01@main-flows AC1, IMP-08@main-flows AC38 (G6 part 2, security review): the decision is the file's own", () => {
  it("IMP-08@main-flows AC38: one label created in one file and skipped in another of the same batch — only the first file's row gets the category", async () => {
    const space = await newSpace("UAH");
    const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
      id: string;
      kind: string;
    }[];
    const group = groups.find((g) => g.kind === "expense")!.id;
    const b = await parsedTwo(
      space,
      csv2([rowOf("13", "Файл Перший", "-50,00", "Спільна Мітка")]),
      csv2([rowOf("14", "Файл Другий", "-30,00", "Спільна Мітка")]),
    );
    expect(b.fileIds).toHaveLength(2);
    const decided = await decide(space, b.batchId, [
      make(b.fileIds[0]!, "Спільна Мітка", { groupId: group }),
      { kind: "file-category", fileId: b.fileIds[1]!, value: "Спільна Мітка", action: "skip" },
    ]);
    expect(decided.statusCode, decided.body).toBe(200);
    const res = await apply(space, b.batchId);
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect(await categorized(space, "Файл Перший", "2026-03-13")).toMatchObject({
      categoryId: await categoryId(space, "Спільна Мітка"),
      source: "file",
    });
    expect((await categorized(space, "Файл Другий", "2026-03-14")).source).not.toBe("file");
  });

  it("BUD-01@main-flows AC1: with the import-categories flag off, a file's category gone before the job gives no other imported category", async () => {
    const space = await newSpace("UAH");
    off.add("categorization.import-categories");
    try {
      // The counterparty «Сільпо» is a keyword of the dictionary: with the flag on it gives a category «за словником».
      const b = await parsed(
        space,
        csv([
          "Дата;Опис;Контрагент;Сума;Валюта;Категорія",
          "13.03.2026;Зникла Покупка;Сільпо;-50,00;UAH;Зникла Категорія",
        ]),
      );
      const groups = (await call(space, "GET", "/v1/categories")).json().groups as {
        id: string;
        kind: string;
      }[];
      const group = groups.find((g) => g.kind === "expense")!.id;
      expect(
        (await decide(space, b.batchId, [make(b.fileId, "Зникла Категорія", { groupId: group })])).statusCode,
      ).toBe(200);
      expect((await apply(space, b.batchId)).statusCode).toBe(200);
      const made = await categoryId(space, "Зникла Категорія");
      // Gone before the job: merged away into another category of the space (written directly, so no merge job runs).
      const gifts = await categoryId(space, "Подарунки");
      await db.owner.query(
        `UPDATE categories.categories SET state = 'retired', merged_into = $3 WHERE household_id = $1 AND id = $2`,
        [space.householdId, made, gifts],
      );
      await runWorker(space.householdId);
      expect(await categorized(space, "Зникла Покупка", "2026-03-13")).toMatchObject({ categoryId: null });
    } finally {
      off.delete("categorization.import-categories");
    }
    // Control: the flag on, the same row without a decision takes the dictionary's category.
    const control = await parsed(
      space,
      csv([
        "Дата;Опис;Контрагент;Сума;Валюта;Категорія",
        "14.03.2026;Контрольна Покупка;Сільпо;-50,00;UAH;Зникла Категорія",
      ]),
    );
    expect((await apply(space, control.batchId)).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect(await categorized(space, "Контрольна Покупка", "2026-03-14")).toMatchObject({
      source: "dictionary",
    });
  });
});
