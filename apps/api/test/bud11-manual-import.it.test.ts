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
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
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
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-11@PoC AC2, AC6, FR 10 (FR 5–7 through the account's «Імпорт виписки»): a manual account with expenses entered by
 * hand gets the bank's statement — the rows that match a manual one with high confidence are merged with it and keep its
 * category, the others that may be duplicates are «Можливий дубль» in «До розбору», new ones get a category by the
 * user's rules, and the budget counts each operation once. The same wiring as bud01-import-categories.it.test.ts (the
 * real API, parse worker, modules transactions and categorization with its queue), with categorization's import carry
 * behind the apply as src/main.ts wires it. Synthetic data only; the clock is the test's.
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

async function newSpace(currency: string, kind: "current" | "loan" = "current"): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const account = randomUUID();
  const sub = { subaccountId: randomUUID(), currency, ledgerAccountId: randomUUID() };
  accountsOf.set(`${householdId}/${account}`, {
    accountId: account,
    kind,
    status: "active",
    subaccounts: [sub],
  });
  // The worker of the categorization queue reads the account's kind from module accounts' own tables (IMP-01 FR 17).
  if (kind === "loan") {
    await db.owner.query(
      `INSERT INTO accounts.accounts (household_id, id, kind, name, institution_key, opened_on)
       VALUES ($1, $2, 'loan', 'Автокредит', 'loan', '2026-01-01')`,
      [householdId, account],
    );
    await db.owner.query(
      `INSERT INTO accounts.subaccounts (household_id, id, account_id, currency, position, ledger_account_id, balance_date)
       VALUES ($1, $2, $3, $4, 0, $5, '2026-01-01')`,
      [householdId, sub.subaccountId, account, currency, sub.ledgerAccountId],
    );
  }
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency, id: sub.ledgerAccountId },
  );
  return { accountId, householdId, account };
}

function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown, scoped = false) {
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

const csv = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

const HEADER =
  "Дата i час операції;Контрагент;MCC;Категорія банку;Сума в валюті картки (UAH);Залишок після операції";

async function applied(
  space: Space,
  name: string,
  bytes: Buffer,
): Promise<{ batchId: string; fileId: string; counts: Record<string, number> }> {
  const created = await call(space, "POST", "/v1/import/batches", {});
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
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return { batchId, fileId, counts: res.json().result.counts as Record<string, number> };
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
  const done = await applied(space, "card.csv", statement(rows));
  await runWorker(space.householdId);
  return done.counts;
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

describe("BUD-11@PoC: a manual account gets the bank's statement through «Імпорт виписки»", () => {
  it("BUD-11@PoC AC2: merged where a manual one matches with high confidence (its category kept), «Можливий дубль» in «До розбору» where two could match, a new one categorised by the user's rule", async () => {
    const space = await newSpace("UAH");
    const cafe = await manual(space, "-42.00", "2026-04-10", "Кафе і ресторани");
    await manual(space, "-30.00", "2026-04-12", "Продукти");
    await manual(space, "-30.00", "2026-04-14", "Продукти");
    const rule = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "contains", value: "Silpo" }],
      categoryId: await categoryId(space, "Продукти"),
    });
    expect(rule.statusCode, rule.body).toBe(201);

    const counts = await importedMore(space, [
      ["11.04.2026 12:00:00", "CAFE CENTRAL", "5812", "", "-42,00"],
      ["13.04.2026 18:00:00", "MARKET 77", "", "", "-30,00"],
      ["15.04.2026 10:00:00", "SILPO 1234", "", "", "-70,00"],
    ]);
    expect(counts).toMatchObject({ merge: 1, "possible-duplicate": 1 });

    const all = await stored(space.householdId);
    // The bank's row of 11.04 is the one shown and takes the manual one's category «вручну».
    const merged = all.find((r) => r.id === cafe)!;
    expect(merged).toMatchObject({ hidden: true });
    const bankCafe = await categorized(space, "CAFE CENTRAL", "2026-04-11");
    expect(merged.merged_into).toBe(bankCafe.id);
    expect(bankCafe).toMatchObject({
      categoryId: await categoryId(space, "Кафе і ресторани"),
      source: "manual",
    });
    // Two manual −30,00 (12.04 and 14.04) within 3 days of the row: no merge, the row waits in «До розбору» as «Можливий дубль».
    const doubtful = all.filter((r) => r.amount === "-30");
    expect(
      doubtful.filter((r) => r.source === "manual").every((r) => !r.hidden && r.merged_into === null),
    ).toBe(true);
    expect(doubtful.find((r) => r.source === "imported")).toMatchObject({
      hidden: false,
      merged_into: null,
      review: "queued",
    });
    // A new row: the user's rule.
    expect(await categorized(space, "SILPO 1234", "2026-04-15")).toMatchObject({
      categoryId: await categoryId(space, "Продукти"),
      source: "rule",
    });
  });

  it("BUD-11@PoC AC6: two months of manual expenses and the bank's statement of the same months — merged, the manual categories kept, the budget counts each operation once (FR 10)", async () => {
    const space = await newSpace("UAH");
    await manual(space, "-120.00", "2026-03-05", "Продукти");
    await manual(space, "-80.00", "2026-04-07", "Кафе і ресторани");
    const budget = createBudgetTransactions(db.databases.for("transactions"));
    const spent = async () =>
      (await budget.inPeriod(space.householdId, [space.account], "2026-03-01", "2026-04-30"))
        .map((r) => r.amount.amount)
        .reduce((a, b) => a.plus(b), new Decimal(0))
        .toFixed(2);
    expect(await spent()).toBe("-200.00");

    const counts = await importedMore(space, [
      ["06.03.2026 09:00:00", "SYNTH MARKET", "", "", "-120,00"],
      ["08.04.2026 13:00:00", "SYNTH CAFE", "", "", "-80,00"],
      ["20.04.2026 13:00:00", "SYNTH BOOKS", "", "", "-45,00"],
    ]);
    expect(counts).toMatchObject({ merge: 2, "possible-duplicate": 0 });
    // Each operation once: 120 + 80 merged, 45 new — never 120 + 80 twice.
    expect(await spent()).toBe("-245.00");
    expect(
      (await budget.inPeriod(space.householdId, [space.account], "2026-03-01", "2026-04-30")).length,
    ).toBe(3);
    expect(await categorized(space, "SYNTH MARKET", "2026-03-06")).toMatchObject({
      categoryId: await categoryId(space, "Продукти"),
      source: "manual",
    });
    expect(await categorized(space, "SYNTH CAFE", "2026-04-08")).toMatchObject({
      categoryId: await categoryId(space, "Кафе і ресторани"),
      source: "manual",
    });
    // The manual ones are merged into the bank's rows, hidden, never deleted.
    expect((await stored(space.householdId)).filter((r) => r.source === "manual")).toEqual([
      expect.objectContaining({ hidden: true, merged_into: expect.any(String) }),
      expect.objectContaining({ hidden: true, merged_into: expect.any(String) }),
    ]);
  });
});
