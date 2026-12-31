import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { schedulerDailyTasks, workerQueues } from "../src/wiring.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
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
import { leakNumber, leakText } from "./leak-text.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { writePlacesBase } from "./places-base.ts";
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

const HEADER =
  "Дата i час операції;Контрагент;MCC;Категорія банку;Сума в валюті картки (UAH);Залишок після операції";

async function applied(
  space: Space,
  name: string,
  bytes: Buffer,
): Promise<{ batchId: string; fileId: string }> {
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
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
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
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return { batchId, fileId };
}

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
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      apply: {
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

/** The statement of one space: rows `[date, merchant, mcc, bank category, amount]`, as a card statement prints them. */
const statement = (rows: readonly (readonly [string, string, string, string, string])[]) => {
  // The balance after each row, so the file's own figures add up (the batch is ready to apply).
  let balance = 10000;
  return csv([
    HEADER,
    ...rows.map((r) => {
      balance += Number(r[4].replace(",", "."));
      return [...r, balance.toFixed(2).replace(".", ",")].join(";");
    }),
  ]);
};

/** Passes of the worker as main.ts wires it until the space's events are dispatched and its jobs have ended. */
async function runWorker(householdId: string, placesDir?: string): Promise<void> {
  for (let pass = 0; pass < 50; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0].n) === 0) return;
    const worker = createWorker({
      ...workerQueues(
        db.databases,
        { isEnabled },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        placesDir,
      ),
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
  const list = (await listed(space)).find((t) => t["counterparty"] === merchant && t["date"] === date);
  expect(list, `${merchant} ${date}`).toBeDefined();
  const res = await call(space, "GET", `/v1/transactions/${list!["id"] as string}/category`);
  expect(res.statusCode, res.body).toBe(200);
  expect(leakText(res.body)).not.toContain("Супермаркети");
  return { id: list!["id"] as string, ...(res.json() as { categoryId: string | null; source: string }) };
}

async function importedMore(space: Space, rows: Parameters<typeof statement>[0]) {
  await applied(space, "card.csv", statement(rows));
  await runWorker(space.householdId);
}

describe("BUD-01@poc AC1: an imported transaction gets its category by the rules, the bank's category, the dictionary", () => {
  it("FIN-03@poc categorization priority (only the priority part of the item on autocategorization; the «Зберегти як правило» flag is not built, so that item stays open): manual, the user's rule, the merchant's last manual category in the space, the provider's category, the dictionary, else «Без категорії» (BUD-11@poc FR 6)", async () => {
    const space = await newSpace("UAH");
    const row = (
      day: string,
      name: string,
      mcc: string,
      bank: string,
    ): [string, string, string, string, string] => [`${day}.03.2026 10:00:00`, name, mcc, bank, "-50,00"];
    // Provider's category and MCC only: the provider's category outranks the dictionary.
    await importedMore(space, [row("13", "Silpo 1234", "5814", "Супермаркети")]);
    const first = await categorized(space, "Silpo 1234", "2026-03-13");
    expect(first).toMatchObject({ categoryId: await categoryId(space, "Продукти"), source: "bank" });
    // The user's manual category, then the merchant's last manual category outranks the provider's.
    const cafes = await categoryId(space, "Кафе і ресторани");
    expect(
      (await call(space, "PUT", `/v1/transactions/${first.id}/category`, { categoryId: cafes })).statusCode,
    ).toBe(200);
    await importedMore(space, [row("14", "SILPO 1234", "5814", "Супермаркети")]);
    expect(await categorized(space, "SILPO 1234", "2026-03-14")).toMatchObject({
      categoryId: cafes,
      source: "merchant",
    });
    // The user's rule outranks the merchant's last manual category.
    const gifts = await categoryId(space, "Подарунки");
    const rule = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "contains", value: "Silpo" }],
      categoryId: gifts,
    });
    expect(rule.statusCode, rule.body).toBe(201);
    // Run on the existing rows: the rule replaces the merchant's «як раніше», never the category set by hand.
    const ruleId = (rule.json() as { id: string }).id;
    const run = await call(space, "POST", `/v1/category-rules/${ruleId}/apply`, {});
    expect(run.statusCode, run.body).toBe(201);
    expect(run.json()).toMatchObject({ changed: 1, skipped: { manual: 1 } });
    await runWorker(space.householdId);
    expect(await categorized(space, "SILPO 1234", "2026-03-14")).toMatchObject({
      categoryId: gifts,
      source: "rule",
    });
    expect(await categorized(space, "Silpo 1234", "2026-03-13")).toMatchObject({
      categoryId: cafes,
      source: "manual",
    });
    await importedMore(space, [row("15", "Silpo 5678", "5814", "Супермаркети")]);
    expect(await categorized(space, "Silpo 5678", "2026-03-15")).toMatchObject({
      categoryId: gifts,
      source: "rule",
    });
    // A manual category outranks them all: it stays after the job runs again.
    await runWorker(space.householdId);
    expect(await categorized(space, "Silpo 1234", "2026-03-13")).toMatchObject({
      categoryId: cafes,
      source: "manual",
    });
    // Another merchant: the dictionary, and nothing at all.
    await importedMore(space, [row("16", "Магазин Тест", "5411", ""), row("17", "Невідомий платіж", "", "")]);
    expect(await categorized(space, "Магазин Тест", "2026-03-16")).toMatchObject({
      categoryId: await categoryId(space, "Продукти"),
      source: "dictionary",
    });
    expect(await categorized(space, "Невідомий платіж", "2026-03-17")).toMatchObject({
      categoryId: null,
      source: "none",
    });
  });

  it("BUD-01@poc AC1: the bank's category and the MCC of the file are kept; each row gets the category of the first source that has one, with its source, else «Без категорії»", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [
      ["13.03.2026 10:00:00", "Кав'ярня Синтетик", "5814", "Супермаркети", "-85,00"],
      ["14.03.2026 11:00:00", "Магазин Тест", "5411", "", "-120,00"],
      ["15.03.2026 12:00:00", "Невідомий платіж", "", "", "-10,00"],
      ["16.03.2026 13:00:00", "Ательє Приклад", "9999", "Кав'ярня", "-30,00"],
    ]);
    // The bank's category outranks the MCC: «Супермаркети» → «Продукти», not «Кафе і ресторани» of 5814.
    const bank = await categorized(space, "Кав'ярня Синтетик", "2026-03-13");
    expect(bank).toMatchObject({ categoryId: await categoryId(space, "Продукти"), source: "bank" });
    const dictionary = await categorized(space, "Магазин Тест", "2026-03-14");
    expect(dictionary).toMatchObject({
      categoryId: await categoryId(space, "Продукти"),
      source: "dictionary",
    });
    const none = await categorized(space, "Невідомий платіж", "2026-03-15");
    expect(none).toMatchObject({ categoryId: null, source: "none" });
    // A bank label and a code the dictionary does not know: no guess.
    const unknown = await categorized(space, "Ательє Приклад", "2026-03-16");
    expect(unknown).toMatchObject({ categoryId: null, source: "none" });
    const kept = await db.owner.query(
      `SELECT counterparty, bank_category, mcc FROM transactions.transactions WHERE household_id = $1 ORDER BY occurred_on`,
      [space.householdId],
    );
    expect(kept.rows).toEqual([
      { counterparty: "Кав'ярня Синтетик", bank_category: "Супермаркети", mcc: "5814" },
      { counterparty: "Магазин Тест", bank_category: null, mcc: "5411" },
      { counterparty: "Невідомий платіж", bank_category: null, mcc: null },
      { counterparty: "Ательє Приклад", bank_category: "Кав'ярня", mcc: "9999" },
    ]);
  });

  it("FLW-19@poc AC3: an imported «Кафе і ресторани» changed by hand to «Подарунки» stays «Подарунки» with the mark «вручну» when the same statement is imported again; no row is added", async () => {
    const space = await newSpace("UAH");
    const rows = [["23.03.2026 12:00:00", "Кав'ярня Синтетик", "5814", "", "-85,00"]] as const;
    await importedMore(space, rows);
    const before = await categorized(space, "Кав'ярня Синтетик", "2026-03-23");
    expect(before).toMatchObject({ categoryId: await categoryId(space, "Кафе і ресторани") });
    const gifts = await categoryId(space, "Подарунки");
    const set = await call(space, "PUT", `/v1/transactions/${before.id}/category`, { categoryId: gifts });
    expect(set.statusCode, set.body).toBe(200);
    await runWorker(space.householdId);
    const count = (await listed(space)).length;
    // The same statement again: the row is a duplicate of the imported one and is skipped (IMP-04).
    await importedMore(space, rows);
    expect(await listed(space)).toHaveLength(count);
    const after = await categorized(space, "Кав'ярня Синтетик", "2026-03-23");
    expect(after).toMatchObject({ id: before.id, categoryId: gifts, source: "manual" });
  });

  it("BUD-01@poc AC9: a user's rule wins over the last manual category of the merchant and the bank's category — «за правилом»", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [["13.03.2026 10:00:00", "Silpo 1234", "", "", "-50,00"]]);
    const first = await categorized(space, "Silpo 1234", "2026-03-13");
    const cafes = await categoryId(space, "Кафе і ресторани");
    expect(
      (await call(space, "PUT", `/v1/transactions/${first.id}/category`, { categoryId: cafes })).statusCode,
    ).toBe(200);
    const rule = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "contains", value: "Silpo" }],
      categoryId: await categoryId(space, "Продукти"),
    });
    expect(rule.statusCode, rule.body).toBe(201);
    await importedMore(space, [["20.03.2026 10:00:00", "SILPO 1234", "5411", "Супермаркети", "-70,00"]]);
    const next = await categorized(space, "SILPO 1234", "2026-03-20");
    expect(next).toMatchObject({ categoryId: await categoryId(space, "Продукти"), source: "rule" });
  });

  it("BUD-01@poc AC10: without a rule the last manual category of the merchant wins over the bank's category — «як раніше»; another space's history is not used", async () => {
    const space = await newSpace("UAH");
    const other = await newSpace("UAH");
    await importedMore(other, [["13.03.2026 10:00:00", "Silpo 1234", "", "", "-50,00"]]);
    await importedMore(space, [["13.03.2026 10:00:00", "Silpo 1234", "", "", "-50,00"]]);
    const first = await categorized(space, "Silpo 1234", "2026-03-13");
    const cafes = await categoryId(space, "Кафе і ресторани");
    expect(
      (await call(space, "PUT", `/v1/transactions/${first.id}/category`, { categoryId: cafes })).statusCode,
    ).toBe(200);
    await importedMore(space, [["20.03.2026 10:00:00", "Silpo 1234", "", "Супермаркети", "-70,00"]]);
    expect(await categorized(space, "Silpo 1234", "2026-03-20")).toMatchObject({
      categoryId: cafes,
      source: "merchant",
    });
    // The other space's merchant with the same description has no manual history of its own: nothing «як раніше».
    await importedMore(other, [["20.03.2026 10:00:00", "Silpo 1234", "", "Супермаркети", "-70,00"]]);
    expect(await categorized(other, "Silpo 1234", "2026-03-20")).toMatchObject({
      categoryId: await categoryId(other, "Продукти"),
      source: "bank",
    });
  });

  it("BUD-01@poc AC11: no rule, no manual history, no bank category, MCC 5411 — «Продукти» «за словником»; a category set by hand is not replaced", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [
      ["13.03.2026 10:00:00", "Магазин Нікому", "5411", "", "-50,00"],
      ["14.03.2026 10:00:00", "Магазин Вручну", "5411", "", "-60,00"],
    ]);
    const groceries = await categoryId(space, "Продукти");
    expect(await categorized(space, "Магазин Нікому", "2026-03-13")).toMatchObject({
      categoryId: groceries,
      source: "dictionary",
    });
    const manual = await categorized(space, "Магазин Вручну", "2026-03-14");
    const gifts = await categoryId(space, "Подарунки");
    expect(
      (await call(space, "PUT", `/v1/transactions/${manual.id}/category`, { categoryId: gifts })).statusCode,
    ).toBe(200);
    await runWorker(space.householdId);
    expect(await categorized(space, "Магазин Вручну", "2026-03-14")).toMatchObject({
      categoryId: gifts,
      source: "manual",
    });
  });

  it("BUD-01@poc AC1: with the release flag off an imported row stays «Без категорії» — nothing is read from the bank's category or the dictionary", async () => {
    const space = await newSpace("UAH");
    off.add("categorization.import-categories");
    try {
      await importedMore(space, [["13.03.2026 10:00:00", "Магазин Тест", "5411", "Супермаркети", "-50,00"]]);
      expect(await categorized(space, "Магазин Тест", "2026-03-13")).toMatchObject({
        categoryId: null,
        source: "none",
      });
    } finally {
      off.delete("categorization.import-categories");
    }
  });
});

describe("ARC-04@poc FR 2–4: the job of a new transaction that dies and the daily recovery (#249)", () => {
  it("ARC-04@poc FR 4: the job of `transactions.created` is dead — the imported row stays «Без категорії» until the daily recovery puts it back, then it gets its category once", async () => {
    const space = await newSpace("UAH");
    await applied(
      space,
      "card.csv",
      statement([["13.03.2026 10:00:00", "Магазин Тест", "5411", "", "-50,00"]]),
    );
    // The categorization queue fails on the job every time (8 attempts): the job is dead-lettered (ADR-0014).
    const wired = workerQueues(db.databases, { isEnabled });
    const failing = createWorker({
      ...wired,
      queues: wired.queues.map((q) => ({
        ...q,
        handlers: q.handlers.map((h) =>
          h.job.name === "categorization.transaction-created"
            ? { ...h, run: async () => Promise.reject(new Error("synthetic failure")) }
            : h,
        ),
      })),
      households: async () => [space.householdId],
      retryDelayMs: () => 0,
    });
    try {
      for (let i = 0; i < 12; i++) {
        await failing.tick();
        await failing.idle();
      }
    } finally {
      await failing.stop();
    }
    const dead = await db.owner.query(
      `SELECT count(*) AS n FROM categorization.jobs WHERE household_id = $1 AND state = 'dead'`,
      [space.householdId],
    );
    expect(Number(dead.rows[0].n)).toBe(1);
    expect(await categorized(space, "Магазин Тест", "2026-03-13")).toMatchObject({ categoryId: null });

    const tasks = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: () => now,
    });
    await tasks.find((task) => task.name === "categorization.recovery")!.run();
    await runWorker(space.householdId);
    expect(await categorized(space, "Магазин Тест", "2026-03-13")).toMatchObject({
      categoryId: await categoryId(space, "Продукти"),
      source: "dictionary",
    });
    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.transaction-category",
      id: (await categorized(space, "Магазин Тест", "2026-03-13")).id,
    });
    expect(entries).toHaveLength(1);
  });
});

describe("BUD-01@poc FR 4 (security review #788): the bank's category text, isolation and a repeated job", () => {
  it("IMP-05@poc «Бізнес-правила»: a card number in the bank's category is kept masked, whatever separates its groups", async () => {
    const space = await newSpace("UAH");
    const sep = String.fromCodePoint(0x200b);
    const pan = ["4111", "1111", "1111", "1234"].join(sep);
    await importedMore(space, [["13.03.2026 10:00:00", "Магазин Тест", "5411", `Картка ${pan}`, "-50,00"]]);
    const kept = await db.owner.query(
      `SELECT bank_category FROM transactions.transactions WHERE household_id = $1`,
      [space.householdId],
    );
    expect(kept.rows).toHaveLength(1);
    const text = String(kept.rows[0].bank_category ?? "");
    expect(text.replace(/\D/gu, "")).not.toContain("411111111111");
    // «4111» as a whole number, not inside a uuid or a hex run (a random uuid holds it by chance, #881), and the
    // run of the first three groups, which no random id holds.
    const listed = leakText((await call(space, "GET", "/v1/transactions?sort=date")).body);
    expect(listed).not.toMatch(leakNumber("4111"));
    expect(listed.replace(/\D/gu, "")).not.toContain("411111111111");
  });

  it("BUD-01@poc AC10: another space's newer manual category of the same merchant is never used «як раніше»", async () => {
    const space = await newSpace("UAH");
    const other = await newSpace("UAH");
    await importedMore(space, [["13.03.2026 10:00:00", "Сільпо 77", "", "", "-50,00"]]);
    await importedMore(other, [["13.03.2026 10:00:00", "Сільпо 77", "", "", "-50,00"]]);
    const theirs = await categorized(other, "Сільпо 77", "2026-03-13");
    const theirGifts = await categoryId(other, "Подарунки");
    expect(
      (await call(other, "PUT", `/v1/transactions/${theirs.id}/category`, { categoryId: theirGifts }))
        .statusCode,
    ).toBe(200);
    await importedMore(space, [["20.03.2026 10:00:00", "Сільпо 77", "", "", "-70,00"]]);
    const next = await categorized(space, "Сільпо 77", "2026-03-20");
    expect(next).toMatchObject({ categoryId: await categoryId(space, "Продукти"), source: "dictionary" });
    expect(next.categoryId).not.toBe(theirGifts);
  });

  it("ARC-04@poc FR 3: the job of `transactions.created` run again changes nothing and writes no second audit entry", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [["13.03.2026 10:00:00", "Магазин Тест", "5411", "", "-50,00"]]);
    const first = await categorized(space, "Магазин Тест", "2026-03-13");
    expect(first).toMatchObject({ source: "dictionary" });
    await db.owner.query(
      `UPDATE categorization.jobs SET state = 'queued', attempts = 0, run_after = now(), finished_at = NULL
        WHERE household_id = $1 AND name = 'categorization.transaction-created'`,
      [space.householdId],
    );
    await runWorker(space.householdId);
    expect(await categorized(space, "Магазин Тест", "2026-03-13")).toMatchObject({
      categoryId: first.categoryId,
      source: "dictionary",
    });
    const entries = await audit.entriesFor(space.householdId, {
      type: "categorization.transaction-category",
      id: first.id,
    });
    expect(entries).toHaveLength(1);
  });
  it("BUD-01@poc AC10: «як раніше» takes only the same merchant's manual category, not another merchant's of the space", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [["13.03.2026 10:00:00", "Ательє Приклад", "", "", "-50,00"]]);
    const before = await categorized(space, "Ательє Приклад", "2026-03-13");
    const gifts = await categoryId(space, "Подарунки");
    expect(
      (await call(space, "PUT", `/v1/transactions/${before.id}/category`, { categoryId: gifts })).statusCode,
    ).toBe(200);
    await importedMore(space, [["20.03.2026 10:00:00", "Магазин Інший", "5411", "", "-70,00"]]);
    expect(await categorized(space, "Магазин Інший", "2026-03-20")).toMatchObject({
      categoryId: await categoryId(space, "Продукти"),
      source: "dictionary",
    });
  });

  it("ARC-04@poc FR 4: a category set by hand while the job was dead stays after the daily recovery runs the job", async () => {
    const space = await newSpace("UAH");
    await applied(
      space,
      "card.csv",
      statement([["13.03.2026 10:00:00", "Магазин Тест", "5411", "", "-50,00"]]),
    );
    const wired = workerQueues(db.databases, { isEnabled });
    const failing = createWorker({
      ...wired,
      queues: wired.queues.map((q) => ({
        ...q,
        handlers: q.handlers.map((h) =>
          h.job.name === "categorization.transaction-created"
            ? { ...h, run: async () => Promise.reject(new Error("synthetic failure")) }
            : h,
        ),
      })),
      households: async () => [space.householdId],
      retryDelayMs: () => 0,
    });
    try {
      for (let i = 0; i < 12; i++) {
        await failing.tick();
        await failing.idle();
      }
    } finally {
      await failing.stop();
    }
    const row = await categorized(space, "Магазин Тест", "2026-03-13");
    const gifts = await categoryId(space, "Подарунки");
    expect(
      (await call(space, "PUT", `/v1/transactions/${row.id}/category`, { categoryId: gifts })).statusCode,
    ).toBe(200);
    const tasks = schedulerDailyTasks({
      databases: db.databases,
      audit,
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: () => now,
    });
    await tasks.find((task) => task.name === "categorization.recovery")!.run();
    await runWorker(space.householdId);
    expect(await categorized(space, "Магазин Тест", "2026-03-13")).toMatchObject({
      categoryId: gifts,
      source: "manual",
    });
  });

  it("BUD-01@poc FR 4: a transaction entered by hand takes nothing from the dictionary — only an imported row does", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [["13.03.2026 10:00:00", "Магазин Тест", "5411", "", "-50,00"]]);
    const created = await call(space, "POST", "/v1/transactions", {
      accountId: space.account,
      amount: { amount: "-20.00", currency: "UAH" },
      date: "2026-03-14",
      counterparty: "Сільпо Ручне",
    });
    expect(created.statusCode, created.body).toBe(201);
    await runWorker(space.householdId);
    const res = await call(space, "GET", `/v1/transactions/${created.json().id as string}/category`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ categoryId: null, source: "none" });
  });
});

describe("BUD-01@poc AC10: «як раніше» is found by merchant", () => {
  it("BUD-01@poc AC10: the merchant's last manual category is older than 520 other manual changes of the space and is still used «як раніше»", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [["13.03.2026 10:00:00", "Silpo 1234", "", "", "-50,00"]]);
    const first = await categorized(space, "Silpo 1234", "2026-03-13");
    const cafes = await categoryId(space, "Кафе і ресторани");
    expect(
      (await call(space, "PUT", `/v1/transactions/${first.id}/category`, { categoryId: cafes })).statusCode,
    ).toBe(200);
    // 520 newer manual rows of other transactions (straight in the schema): the merchant's is beyond any short window.
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source, updated_at)
       SELECT $1, gen_random_uuid(), $2, 'manual', now() + (g || ' seconds')::interval FROM generate_series(1, 520) AS g`,
      [space.householdId, await categoryId(space, "Подарунки")],
    );
    await importedMore(space, [["20.03.2026 10:00:00", "Silpo 1234", "", "Супермаркети", "-70,00"]]);
    expect(await categorized(space, "Silpo 1234", "2026-03-20")).toMatchObject({
      categoryId: cafes,
      source: "merchant",
    });
  });
});

describe("IMP-01@poc FR 17: the bank's interest operations of a loan statement", () => {
  it("IMP-01@poc FR 17: an interest charge from the bank is imported as an expense in «Відсотки за кредитами»; a credited interest and a payment are not", async () => {
    const space = await newSpace("UAH", "loan");
    await importedMore(space, [
      ["13.03.2026 10:00:00", "Нараховані відсотки за кредитом", "", "", "-420,00"],
      ["14.03.2026 10:00:00", "Платіж за кредитом Тест", "", "", "-650,00"],
      ["15.03.2026 10:00:00", "Відсотки на залишок", "", "", "3,10"],
    ]);
    const interest = await categorized(space, "Нараховані відсотки за кредитом", "2026-03-13");
    expect(interest).toMatchObject({
      categoryId: await categoryId(space, "Відсотки за кредитами"),
      source: "dictionary",
    });
    expect(await categorized(space, "Платіж за кредитом Тест", "2026-03-14")).toMatchObject({
      categoryId: null,
    });
    expect(await categorized(space, "Відсотки на залишок", "2026-03-15")).toMatchObject({ categoryId: null });
    const row = (await listed(space)).find((t) => t["counterparty"] === "Нараховані відсотки за кредитом");
    expect(row!["amount"]).toMatchObject({ amount: "-420", currency: "UAH" });
  });

  it("IMP-01@poc FR 17: the same interest text on an account that is not a loan (a current account, a card) gets no interest category", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [
      ["13.03.2026 10:00:00", "Нараховані відсотки за кредитом", "", "", "-420,00"],
    ]);
    expect(await categorized(space, "Нараховані відсотки за кредитом", "2026-03-13")).toMatchObject({
      categoryId: null,
    });
  });
});
// Append at the end of the file. Kills the mutant: in
// apps/api/src/modules/categorization/adapters/db/store.ts, `manualAmong`,
// `source IN ('manual', 'file')` -> `source = 'manual'`.

describe("BUD-01@main-flows FR 2 (G6): «як раніше» takes a category «з файлу»", () => {
  it("BUD-01@main-flows FR 2, AC3: the merchant's last category «з файлу» is used «як раніше» for its next imported transaction, over the bank's category", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [["13.03.2026 10:00:00", "Silpo 1234", "", "", "-50,00"]]);
    const first = await categorized(space, "Silpo 1234", "2026-03-13");
    const cafes = await categoryId(space, "Кафе і ресторани");
    // As the import of a table with a category column writes it (G6 part 2).
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'file')
       ON CONFLICT (household_id, transaction_id)
       DO UPDATE SET category_id = $3, source = 'file', version = transaction_categories.version + 1`,
      [space.householdId, first.id, cafes],
    );
    await importedMore(space, [["20.03.2026 10:00:00", "Silpo 1234", "", "Супермаркети", "-70,00"]]);
    expect(await categorized(space, "Silpo 1234", "2026-03-20")).toMatchObject({
      categoryId: cafes,
      source: "merchant",
    });
    expect(await categorized(space, "Silpo 1234", "2026-03-13")).toMatchObject({
      categoryId: cafes,
      source: "file",
    });
  });
});

describe("BUD-01@main-flows AC5 (main-flows PR 2): a later manual change of the merchant is the one «як раніше»", () => {
  it("BUD-01@main-flows AC5: after the merchant's earlier manual category and a later category «з файлу», a newer manual change of the merchant is taken by the next imported row", async () => {
    const space = await newSpace("UAH");
    await importedMore(space, [
      ["03.03.2026 10:00:00", "Silpo 1234", "", "", "-50,00"],
      ["11.03.2026 10:00:00", "Silpo 1234", "", "", "-60,00"],
    ]);
    const first = await categorized(space, "Silpo 1234", "2026-03-03");
    const second = await categorized(space, "Silpo 1234", "2026-03-11");
    const cafes = await categoryId(space, "Кафе і ресторани");
    const groceries = await categoryId(space, "Продукти");
    const gifts = await categoryId(space, "Подарунки");
    // The earlier manual change, then the table's category on another row of the merchant (later in time).
    expect(
      (await call(space, "PUT", `/v1/transactions/${first.id}/category`, { categoryId: cafes })).statusCode,
    ).toBe(200);
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'file')
       ON CONFLICT (household_id, transaction_id)
       DO UPDATE SET category_id = $3, source = 'file', version = transaction_categories.version + 1, updated_at = now()`,
      [space.householdId, second.id, groceries],
    );
    await importedMore(space, [["12.03.2026 10:00:00", "Silpo 1234", "", "Супермаркети", "-70,00"]]);
    expect(await categorized(space, "Silpo 1234", "2026-03-12")).toMatchObject({
      categoryId: groceries,
      source: "merchant",
    });
    // The user changes the merchant's category by hand later: the next row takes it.
    expect(
      (await call(space, "PUT", `/v1/transactions/${first.id}/category`, { categoryId: gifts })).statusCode,
    ).toBe(200);
    await runWorker(space.householdId);
    await importedMore(space, [["13.03.2026 10:00:00", "Silpo 1234", "", "Супермаркети", "-80,00"]]);
    expect(await categorized(space, "Silpo 1234", "2026-03-13")).toMatchObject({
      categoryId: gifts,
      source: "merchant",
    });
  });
});

describe("BUD-14@main-flows: the directory of known shops at import", () => {
  const day = (n: number) => `${String(n).padStart(2, "0")}.04.2026 10:00:00`;

  it("BUD-14@main-flows AC14, AC15, AC16, AC17, AC18: rows without the bank's category and MCC get the category of a known shop «за словником»; banks, marketplaces, people and income get none; the MCC and the bank's category win", async () => {
    const space = await newSpace("UAH");
    const known = [
      ["Mercadona", "Продукти"],
      ["LIDL 123", "Продукти"],
      ["OKKO", "Пальне"],
      ["Аптека 911", "Аптека"],
      ["UBER *EATS", "Доставка їжі"],
      ["Восторг", "Продукти"],
      // Only the directory knows these (no keyword).
      ["Biedronka 4471", "Продукти"],
      ["Petroprix", "Пальне"],
    ] as const;
    const none = ["ПриватБанк", "Rozetka", "Eva Kovalenko", "Amazon Coffee"] as const;
    await importedMore(space, [
      ...known.map(([name], i) => [day(i + 1), name, "", "", "-50,00"] as const),
      ...none.map((name, i) => [day(i + 11), name, "", "", "-50,00"] as const),
      [day(20), "Biedronka", "", "", "75,00"],
      [day(21), "Mercadona Centro", "5814", "", "-50,00"],
      [day(22), "OKKO Market", "", "Супермаркети", "-50,00"],
    ]);
    for (const [i, [name, category]] of known.entries())
      expect(await categorized(space, name, `2026-04-${String(i + 1).padStart(2, "0")}`), name).toMatchObject(
        {
          categoryId: await categoryId(space, category),
          source: "dictionary",
        },
      );
    for (const [i, name] of none.entries())
      expect(await categorized(space, name, `2026-04-${i + 11}`), name).toMatchObject({
        categoryId: null,
        source: "none",
      });
    expect(await categorized(space, "Biedronka", "2026-04-20")).toMatchObject({ source: "none" });
    expect(await categorized(space, "Mercadona Centro", "2026-04-21")).toMatchObject({
      categoryId: await categoryId(space, "Кафе і ресторани"),
      source: "dictionary",
    });
    expect(await categorized(space, "OKKO Market", "2026-04-22")).toMatchObject({
      categoryId: await categoryId(space, "Продукти"),
      source: "bank",
    });
  });

  it("BUD-14@main-flows AC18: a user's rule, the merchant's manual category and a category «з файлу» win over the directory", async () => {
    const space = await newSpace("UAH");
    // Only the directory knows these three (no keyword).
    const names = ["Biedronka 4471", "Petroprix", "Lewiatan"] as const;
    await importedMore(
      space,
      names.map((name, i) => [day(i + 1), name, "", "", "-50,00"] as const),
    );
    const first = [];
    for (const [i, name] of names.entries()) {
      first.push(await categorized(space, name, `2026-04-0${i + 1}`));
      expect(first[i], name).toMatchObject({ source: "dictionary" });
    }
    const gifts = await categoryId(space, "Подарунки");
    const rule = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "contains", value: "Biedronka" }],
      categoryId: gifts,
    });
    expect(rule.statusCode, rule.body).toBe(201);
    expect(
      (await call(space, "PUT", `/v1/transactions/${first[1]!.id}/category`, { categoryId: gifts }))
        .statusCode,
    ).toBe(200);
    // As the import of a table with a category column writes it.
    await db.owner.query(
      `UPDATE categorization.transaction_categories SET category_id = $3, source = 'file', version = version + 1
       WHERE household_id = $1 AND transaction_id = $2`,
      [space.householdId, first[2]!.id, gifts],
    );
    await importedMore(
      space,
      names.map((name, i) => [day(i + 11), name, "", "", "-70,00"] as const),
    );
    for (const [i, source] of (["rule", "merchant", "merchant"] as const).entries())
      expect(await categorized(space, names[i]!, `2026-04-${i + 11}`), names[i]).toMatchObject({
        categoryId: gifts,
        source,
      });
  });
});

describe("BUD-14@main-flows: the base of places at import", () => {
  const day = (n: number) => `${String(n).padStart(2, "0")}.05.2026 10:00:00`;
  const HEADER_OWN =
    "Дата i час операції;Контрагент;MCC;Категорія банку;Сума в валюті картки (UAH);Сума в валюті операції;Валюта операції;Залишок після операції";
  /** `[merchant, amount, purchase currency or "", mcc, bank category]`, the n-th row on the n-th of May. */
  type Row = readonly [string, string, string, string?, string?];
  async function imported(space: Space, dir: string, rows: readonly Row[], first = 1) {
    let balance = 10000;
    const lines = rows.map(([name, amount, currency, mcc = "", bank = ""], i) => {
      balance += Number(amount.replace(",", "."));
      const own = currency ? [amount, currency] : ["", ""];
      return [day(first + i), name, mcc, bank, amount, ...own, balance.toFixed(2).replace(".", ",")].join(
        ";",
      );
    });
    await applied(space, "card.csv", csv([HEADER_OWN, ...lines]));
    await runWorker(space.householdId, dir);
  }
  const at = (space: Space, name: string, n: number) =>
    categorized(space, name, `2026-05-${String(n).padStart(2, "0")}`);
  const none = { categoryId: null, source: "none" };

  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "ws-places-it-"));
    await writePlacesBase(dir, {
      PL: {
        "Zielony Koszyk": ["cafes", "cafes"],
        "Pietruszka Bis": ["cafes", "groceries"],
        "Kwiaciarnia Test": [...Array<"cafes">(9).fill("cafes"), "other"],
        Rozetka: ["cafes"],
        Express: ["cafes"],
        Mercadona: ["cafes"],
        "Kantyna Testowa": ["cafes"],
      },
      UA: { "Zielony Koszyk": ["cafes"] },
    });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("BUD-14@main-flows AC19, AC20, AC21: an expense with its own purchase currency gets the one category all places of the name there have, «за словником»; anything less gets none", async () => {
    const space = await newSpace("UAH");
    const rows: readonly Row[] = [
      ["Zielony Koszyk", "-50,00", "PLN"],
      ["Pietruszka Bis", "-50,00", "PLN"],
      ["Kwiaciarnia Test", "-50,00", "PLN"],
      ["Nieznany Sklep", "-50,00", "PLN"],
      // No currency of its own: the account's currency proves no place (the name is in Ukraine's file).
      ["Zielony Koszyk", "-50,00", ""],
      // Another country's currency; income; known to the directory and given nothing; a generic word.
      ["Zielony Koszyk", "-50,00", "CZK"],
      ["Zielony Koszyk", "75,00", "PLN"],
      ["Rozetka", "-50,00", "PLN"],
      ["Express", "-50,00", "PLN"],
      // Money sent to a person, not a purchase in a place.
      ["Zielony Koszyk", "-50,00", "PLN", "4829"],
      // The statement names the currency of the operation; that it is the account's own too changes nothing.
      ["Zielony Koszyk", "-50,00", "UAH"],
    ];
    await imported(space, dir, rows);
    expect(await at(space, "Zielony Koszyk", 1)).toMatchObject({
      categoryId: await categoryId(space, "Кафе і ресторани"),
      source: "dictionary",
    });
    const last = rows.length - 1;
    for (const [i, [name]] of rows.entries())
      if (i > 0 && i < last) expect(await at(space, name, i + 1), `${i} ${name}`).toMatchObject(none);
    expect(await at(space, "Zielony Koszyk", last + 1)).toMatchObject({ source: "dictionary" });
  });

  it("BUD-14@main-flows AC22: the MCC, the bank's category, the directory, a keyword and the user's rule win over the base", async () => {
    const space = await newSpace("UAH");
    const gifts = await categoryId(space, "Подарунки");
    const rule = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "contains", value: "Kantyna" }],
      categoryId: gifts,
    });
    expect(rule.statusCode, rule.body).toBe(201);
    await imported(space, dir, [
      ["Zielony Koszyk", "-50,00", "PLN", "5411"],
      ["Zielony Koszyk", "-50,00", "PLN", "", "Супермаркети"],
      ["Mercadona", "-50,00", "PLN"],
      ["Kantyna Testowa", "-50,00", "PLN"],
    ]);
    const groceries = await categoryId(space, "Продукти");
    expect(await at(space, "Zielony Koszyk", 1)).toMatchObject({
      categoryId: groceries,
      source: "dictionary",
    });
    expect(await at(space, "Zielony Koszyk", 2)).toMatchObject({ categoryId: groceries, source: "bank" });
    expect(await at(space, "Mercadona", 3)).toMatchObject({ categoryId: groceries, source: "dictionary" });
    expect(await at(space, "Kantyna Testowa", 4)).toMatchObject({ categoryId: gifts, source: "rule" });
  });

  describe("BUD-14@main-flows: the city of the purchase", () => {
    const MADRID = 1304 * 3600 + 1762;
    const VALENCIA = 1294 * 3600 + 1796;
    /** `[date, merchant]`: an expense of the account with no currency of its own, no MCC and no bank category. */
    async function spent(space: Space, where: string, rows: readonly (readonly [string, string])[]) {
      let balance = 10000;
      const lines = rows.map(([date, name]) => {
        balance -= 50;
        return [`${date} 10:00:00`, name, "", "", "-50,00", "", "", `${balance},00`].join(";");
      });
      await applied(space, "card.csv", csv([HEADER_OWN, ...lines]));
      await runWorker(space.householdId, where);
    }
    let cityDir: string;
    beforeAll(async () => {
      cityDir = mkdtempSync(path.join(tmpdir(), "ws-places-city-"));
      await writePlacesBase(cityDir, {
        ES: {
          "Zielony Koszyk": [
            ["cafes", MADRID],
            ["groceries", VALENCIA],
          ],
          "Tylko Tam": [["cafes", VALENCIA]],
        },
      });
    });
    afterAll(() => rmSync(cityDir, { recursive: true, force: true }));
    const on = async (space: Space, name: string, date: string) => categorized(space, name, date);

    it("BUD-14@main-flows AC25: the city the row names decides, among its places only", async () => {
      const space = await newSpace("UAH");
      await spent(space, cityDir, [
        ["01.05.2026", "Zielony Koszyk MADRID ES"],
        ["02.05.2026", "Zielony Koszyk VALENCIA ES"],
        ["03.05.2026", "Tylko Tam MADRID ES"],
      ]);
      expect(await on(space, "Zielony Koszyk MADRID ES", "2026-05-01")).toMatchObject({
        categoryId: await categoryId(space, "Кафе і ресторани"),
        source: "dictionary",
      });
      expect(await on(space, "Zielony Koszyk VALENCIA ES", "2026-05-02")).toMatchObject({
        categoryId: await categoryId(space, "Продукти"),
      });
      expect(await on(space, "Tylko Tam MADRID ES", "2026-05-03")).toMatchObject(none);
    });

    it("BUD-14@main-flows AC27: a row with no city takes the city of the same account's expenses around it, not another account's", async () => {
      const space = await newSpace("UAH");
      const other: Space = { ...space, account: randomUUID() };
      const posting: PostingAccount = {
        accountId: other.account,
        kind: "current",
        status: "active",
        subaccounts: [{ subaccountId: randomUUID(), currency: "UAH", ledgerAccountId: randomUUID() }],
      };
      accountsOf.set(`${space.householdId}/${other.account}`, posting);
      await seedPostingAccount(db.owner, space.householdId, posting);
      const sub = posting.subaccounts[0]!;
      await ledger.openAccount(
        space.householdId,
        { module: "accounts", id: sub.subaccountId },
        { type: "asset", currency: "UAH", id: sub.ledgerAccountId },
      );
      // June: the other account was in Valencia on the day; only its own rows speak for a row.
      await spent(other, cityDir, [["11.06.2026", "Sklep Obcy VALENCIA ES"]]);
      await spent(space, cityDir, [
        ["11.06.2026", "Zielony Koszyk"],
        // Later in the file and in time: the order of the rows changes nothing.
        ["13.06.2026", "Sklep Inny MADRID ES"],
        // Three in Madrid, then a row far from them: the usual city.
        ["01.08.2026", "Sklep A MADRID ES"],
        ["02.08.2026", "Sklep B MADRID ES"],
        ["03.08.2026", "Sklep C MADRID ES"],
        ["20.08.2026", "Zielony Koszyk"],
        // No city around: the account's currency proves no place.
        ["01.12.2026", "Zielony Koszyk"],
      ]);
      const cafes = { categoryId: await categoryId(space, "Кафе і ресторани"), source: "dictionary" };
      expect(await on(space, "Zielony Koszyk", "2026-06-11")).toMatchObject(cafes);
      expect(await on(space, "Zielony Koszyk", "2026-08-20")).toMatchObject(cafes);
      expect(await on(space, "Zielony Koszyk", "2026-12-01")).toMatchObject(none);
    });

    it("BUD-14@main-flows AC27: a manual, hidden or merged row and a side of a transfer prove no city, nor does another space", async () => {
      const space = await newSpace("UAH");
      // The first imported row is hidden and lives on as a copy entered by hand.
      const excluded = ["hidden = true", "hidden = true", "merged_into = $3", "transfer_id = $3"];
      await spent(
        space,
        cityDir,
        excluded.map((_, i) => [`1${i}.10.2026`, `Sklep ${"ABCD"[i]} MADRID ES`] as const),
      );
      const inputs = createTransactionRuleInputs(db.databases.for("transactions"));
      const at = { id: randomUUID(), date: "2026-10-11" };
      const around = async (householdId: string) =>
        (await inputs.around(householdId, [{ ...at, accountId: space.account }], 45, 100)).get(at.id) ?? [];
      expect(await around(space.householdId)).toHaveLength(4);
      expect(await around((await newSpace("UAH")).householdId)).toEqual([]);
      await db.owner.query(
        `INSERT INTO transactions.transactions
           (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, source)
         SELECT household_id, $3, account_id, subaccount_id, amount, currency, occurred_on, counterparty, 'manual'
           FROM transactions.transactions WHERE household_id = $1 AND account_id = $2 AND counterparty = $4`,
        [space.householdId, space.account, randomUUID(), "Sklep A MADRID ES"],
      );
      for (const [i, change] of excluded.entries()) {
        const { rowCount } = await db.owner.query(
          `UPDATE transactions.transactions SET ${change}
            WHERE household_id = $1 AND account_id = $2 AND counterparty = $4 AND source = 'imported' AND $3::uuid IS NOT NULL`,
          [space.householdId, space.account, randomUUID(), `Sklep ${"ABCD"[i]} MADRID ES`],
        );
        expect(rowCount).toBe(1);
      }
      expect(await around(space.householdId)).toEqual([]);
      await spent(space, cityDir, [["11.10.2026", "Zielony Koszyk"]]);
      expect(await on(space, "Zielony Koszyk", "2026-10-11")).toMatchObject(none);
    });
  });

  it("BUD-14@main-flows AC23: without a base, or with a broken one, the import is applied and the row stays «Без категорії»", async () => {
    const broken = mkdtempSync(path.join(tmpdir(), "ws-places-broken-"));
    try {
      writeFileSync(path.join(broken, "index.json"), "{");
      for (const [i, where] of [path.join(broken, "absent"), broken].entries()) {
        const space = await newSpace("UAH");
        await imported(space, where, [["Zielony Koszyk", "-50,00", "PLN"]], 10 + i);
        expect(await at(space, "Zielony Koszyk", 10 + i)).toMatchObject(none);
      }
    } finally {
      rmSync(broken, { recursive: true, force: true });
    }
  });
});
