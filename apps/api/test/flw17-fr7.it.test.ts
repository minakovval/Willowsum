import { randomBytes, randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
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
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationCategoryUsage,
  createCategorizationServices,
  createImportCategoryCarry,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createBudgetTransactions,
  createImportedTransactions,
  createTransactionCategoryUsage,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { seedPostingAccount } from "./posting-account-rows.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FLW-17@poc FR 7 and AC7 end to end (wave 2 row 146), on a real PostgreSQL through the real API, the real parse
 * worker and the worker of the categorization queue, wired as bud11-manual-import.it.test.ts: one statement file goes
 * through the import, its rows get their category in the order «вручну > правило користувача > категорія з файлу >
 * Без категорії» and show up in «Транзакції», «До розбору» and what the budget reads; the same file imported again —
 * one after the other or two batches at once — creates no transaction a second time and keeps every category. Synthetic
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
}

async function newSpace(currency: string): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const account = randomUUID();
  const sub = { subaccountId: randomUUID(), currency, ledgerAccountId: randomUUID() };
  const posting: PostingAccount = {
    accountId: account,
    kind: "current",
    status: "active",
    subaccounts: [sub],
  };
  accountsOf.set(`${householdId}/${account}`, posting);
  // The worker as src/wiring.ts wires it reads module accounts' own tables for the transactions hand-off (#1026).
  await seedPostingAccount(db.owner, householdId, posting);
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency, id: sub.ledgerAccountId },
  );
  return { accountId, householdId, account };
}

function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const csv = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

const HEADER =
  "Дата i час операції;Контрагент;MCC;Категорія банку;Сума в валюті картки (UAH);Залишок після операції";

/** A batch with the file uploaded and parsed by the worker, ready to apply. */
async function parsed(
  space: Space,
  name: string,
  bytes: Buffer,
): Promise<{ batchId: string; fileId: string }> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const uploaded = await app.inject({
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

async function apply(space: Space, batchId: string): Promise<Record<string, number>> {
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().result.counts as Record<string, number>;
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
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
              merged: createImportCategoryCarry(db.databases.for("categorization")),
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

/** The statement of one space: rows `[date, merchant, mcc, bank category, amount]`, as a card statement prints them. */
const statement = (rows: readonly (readonly [string, string, string, string, string])[]) => {
  // The balance after each row, so the file's own figures add up (the batch is ready to apply).
  let balance = new Decimal("10000");
  return csv([
    HEADER,
    ...rows.map((r) => {
      balance = balance.plus(r[4].replace(",", "."));
      return [...r, balance.toFixed(2).replace(".", ",")].join(";");
    }),
  ]);
};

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
  const list = (await listed(space)).find((t) => t["counterparty"] === merchant && t["date"] === date);
  expect(list, `${merchant} ${date}`).toBeDefined();
  const res = await call(space, "GET", `/v1/transactions/${list!["id"] as string}/category`);
  expect(res.statusCode, res.body).toBe(200);
  expect(leakText(res.body)).not.toContain("Супермаркети");
  return { id: list!["id"] as string, ...(res.json() as { categoryId: string | null; source: string }) };
}

async function importedMore(space: Space, rows: Parameters<typeof statement>[0]) {
  const counts = await apply(space, (await parsed(space, "card.csv", statement(rows))).batchId);
  await runWorker(space.householdId);
  return counts;
}

/** An expense entered by hand through «Нова транзакція» with its category «вручну». */
async function manual(space: Space, amount: string, date: string, category: string): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId: space.account,
    amount: { amount, currency: "UAH" },
    date,
    counterparty: "Вручну",
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  const set = await call(space, "PUT", `/v1/transactions/${id}/category`, {
    categoryId: await categoryId(space, category),
  });
  expect(set.statusCode, set.body).toBe(200);
  return id;
}

interface Stored {
  id: string;
  amount: string;
  source: string;
  hidden: boolean;
  merged_into: string | null;
  review: string | null;
}

async function stored(householdId: string): Promise<Stored[]> {
  const { rows } = await db.owner.query<Stored>(
    `SELECT id, trim_scale(amount)::text AS amount, source, hidden, merged_into, review
       FROM transactions.transactions WHERE household_id = $1 ORDER BY occurred_on, source, id`,
    [householdId],
  );
  return rows;
}

/** The listed transactions of «До розбору» (`review = queued`, as the list reads the queue) and its counter. */
async function reviewQueue(space: Space): Promise<{ counterparties: string[]; count: number }> {
  const list = await call(space, "GET", "/v1/transactions?filter=review.eq:queued&sort=date&pageSize=100");
  expect(list.statusCode, list.body).toBe(200);
  const counter = await call(space, "GET", "/v1/transaction-review");
  expect(counter.statusCode, counter.body).toBe(200);
  return {
    counterparties: (list.json().items as Record<string, unknown>[]).map((t) => t["counterparty"] as string),
    count: counter.json().count as number,
  };
}

/** What the budget reads for the account's dates: each operation's amount by its category (null — «Без категорії»). */
async function budgetByCategory(space: Space, from: string, to: string): Promise<Map<string | null, string>> {
  const rows = await createBudgetTransactions(db.databases.for("transactions")).inPeriod(
    space.householdId,
    [space.account],
    from,
    to,
  );
  const categories = await createTransactionCategories(db.databases.for("categorization")).categoriesOf(
    space.householdId,
    rows.map((r) => r.id),
  );
  const sums = new Map<string | null, Decimal>();
  for (const r of rows) {
    const key = categories.get(r.id) ?? null;
    sums.set(key, (sums.get(key) ?? new Decimal(0)).plus(r.amount.amount));
  }
  return new Map([...sums].map(([k, v]) => [k, v.toFixed(2)]));
}

const FILE = [
  ["11.04.2026 12:00:00", "CAFE CENTRAL", "", "Супермаркети", "-42,00"],
  ["12.04.2026 09:00:00", "SYNTH SHOP 17", "", "Супермаркети", "-70,00"],
  ["13.04.2026 18:00:00", "SYNTH MARKET", "", "Супермаркети", "-55,00"],
  ["14.04.2026 10:00:00", "SYNTH UNKNOWN", "", "", "-10,00"],
] as const;

/** The space of the flow: a manual «Кафе і ресторани» −42,00 of 10.04 and the user's rule «SYNTH SHOP» → «Подарунки». */
async function flowSpace(): Promise<Space> {
  const space = await newSpace("UAH");
  await manual(space, "-42.00", "2026-04-10", "Кафе і ресторани");
  const rule = await call(space, "POST", "/v1/category-rules", {
    conditions: [{ field: "merchant", operator: "contains", value: "SYNTH SHOP" }],
    categoryId: await categoryId(space, "Подарунки"),
  });
  expect(rule.statusCode, rule.body).toBe(201);
  return space;
}

/** Each row of FILE as the API shows it: the merchant's category and its source. */
async function categoriesOfFile(space: Space) {
  return Promise.all(
    FILE.map(async ([day, merchant]) => {
      const date = `2026-04-${day.slice(0, 2)}`;
      const { categoryId: id, source } = await categorized(space, merchant, date);
      return { merchant, categoryId: id, source };
    }),
  );
}

describe("FLW-17@poc: an imported statement — categories, where its rows show up, and the same file again", () => {
  it("FLW-17@poc FR 7: imported rows get the manual category, else the user's rule, else the file's category, else «Без категорії», and show up in «Транзакції», «До розбору» and the budget", async () => {
    const space = await flowSpace();
    const counts = await importedMore(space, FILE);
    expect(counts).toMatchObject({ import: 3, merge: 1, "possible-duplicate": 0 });

    const cafes = await categoryId(space, "Кафе і ресторани");
    const gifts = await categoryId(space, "Подарунки");
    const groceries = await categoryId(space, "Продукти");
    // Every row carries the file's «Супермаркети» (→ «Продукти») except the last: the stronger source wins each time.
    expect(await categoriesOfFile(space)).toEqual([
      { merchant: "CAFE CENTRAL", categoryId: cafes, source: "manual" },
      { merchant: "SYNTH SHOP 17", categoryId: gifts, source: "rule" },
      { merchant: "SYNTH MARKET", categoryId: groceries, source: "bank" },
      { merchant: "SYNTH UNKNOWN", categoryId: null, source: "none" },
    ]);

    // «Транзакції»: the four operations once each — the manual one merged into the bank's row, not shown twice.
    expect((await listed(space)).map((t) => t["counterparty"])).toEqual(FILE.map((r) => r[1]));
    // «До розбору»: the rows the import added wait there.
    const queue = await reviewQueue(space);
    expect(queue.counterparties).toEqual(
      expect.arrayContaining(["SYNTH SHOP 17", "SYNTH MARKET", "SYNTH UNKNOWN"]),
    );
    expect(queue.count).toBe(queue.counterparties.length);
    // The budget reads each operation once, under the category it got.
    expect(await budgetByCategory(space, "2026-04-01", "2026-04-30")).toEqual(
      new Map<string | null, string>([
        [cafes, "-42.00"],
        [gifts, "-70.00"],
        [groceries, "-55.00"],
        [null, "-10.00"],
      ]),
    );
  });

  it("FLW-17@poc AC7: the same file imported a second time creates no transaction and keeps every category, the one set by hand meanwhile too (FR 7)", async () => {
    const space = await flowSpace();
    await importedMore(space, FILE);
    // A category set by hand after the first import.
    const market = await categorized(space, "SYNTH MARKET", "2026-04-13");
    const clothing = await categoryId(space, "Одяг");
    const set = await call(space, "PUT", `/v1/transactions/${market.id}/category`, { categoryId: clothing });
    expect(set.statusCode, set.body).toBe(200);
    await runWorker(space.householdId);
    const before = await stored(space.householdId);
    const categories = await categoriesOfFile(space);
    const queued = await reviewQueue(space);

    const again = await importedMore(space, FILE);
    expect(again).toMatchObject({ import: 0, merge: 0, "possible-duplicate": 0 });
    expect(await stored(space.householdId)).toEqual(before);
    expect(await categoriesOfFile(space)).toEqual(categories);
    expect(categories[2]).toMatchObject({ categoryId: clothing, source: "manual" });
    expect(await reviewQueue(space)).toEqual(queued);
  });

  it("FLW-17@poc AC7: the same file in two batches applied at once — each row is written once, the budget counts it once", async () => {
    const space = await flowSpace();
    const one = await parsed(space, "card.csv", statement(FILE));
    const two = await parsed(space, "card-again.csv", statement(FILE));
    const [a, b] = await Promise.all([apply(space, one.batchId), apply(space, two.batchId)]);
    await runWorker(space.householdId);
    expect([a.import, b.import].sort()).toEqual([0, 3]);
    expect([a.merge, b.merge].sort()).toEqual([0, 1]);
    const imported = (await stored(space.householdId)).filter((r) => r.source === "imported");
    expect(imported.map((r) => r.amount).sort()).toEqual(["-10", "-42", "-55", "-70"]);
    expect((await listed(space)).map((t) => t["counterparty"])).toEqual(FILE.map((r) => r[1]));
    const spent = [...(await budgetByCategory(space, "2026-04-01", "2026-04-30")).values()].reduce(
      (sum, v) => sum.plus(v),
      new Decimal(0),
    );
    expect(spent.toFixed(2)).toBe("-177.00");
  });
});
