import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
import { seedPostingAccount } from "./posting-account-rows.ts";
import { writePlacesBase } from "./places-base.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * BUD-12 (owner, 2027-01-01): which imported rows leave «До розбору» by themselves, on a real PostgreSQL through the real
 * API, the parse worker, module transactions and the worker as src/wiring.ts wires it. That worker reads the system
 * clock, so the statements are dated from the real today. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const now = Date.now();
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

async function newSpace(currency = "EUR", kind: "current" | "loan" = "current"): Promise<Space> {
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
  "Дата i час операції;Контрагент;MCC;Категорія банку;Сума в валюті картки (EUR);Залишок після операції";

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
    recurring: parts.recurring({ accounts: accounts as AccountDirectory, categories: directory }),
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

/** A day `n` days before today, as a statement prints it. */
const ago = (n: number) => new Date(now - n * 86_400_000).toISOString().slice(0, 10);
const printed = (n: number) => `${ago(n).slice(8)}.${ago(n).slice(5, 7)}.${ago(n).slice(0, 4)} 10:00:00`;

interface Op {
  readonly day: number;
  readonly name: string;
  readonly amount: string;
  readonly mcc?: string;
  readonly bank?: string;
}

/** One statement file; the running balance makes its own figures add up. */
const statement = (rows: readonly Op[], currency = "EUR") => {
  let balance = 100_000_00;
  return csv([
    HEADER.replace("(EUR)", `(${currency})`),
    ...rows.map((r) => {
      balance += Math.round(Number(r.amount.replace(",", ".")) * 100);
      const left = (balance / 100).toFixed(2).replace(".", ",");
      return [printed(r.day), r.name, r.mcc ?? "", r.bank ?? "", r.amount, left].join(";");
    }),
  ]);
};

/** `count` everyday expenses of 50 with no reliable category: the sample of «звичайна». */
const everyday = (count: number): Op[] =>
  Array.from({ length: count }, (_, i) => ({ day: 20 + (i % 30), name: `Zapas ${i}`, amount: "-50,00" }));

async function runWorker(householdId: string, placesDir?: string): Promise<void> {
  for (let pass = 0; pass < 100; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0].n) === 0) break;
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
  const { rows } = await db.owner.query(
    `SELECT name, state FROM categorization.jobs WHERE household_id = $1 AND state <> 'done'`,
    [householdId],
  );
  expect(rows).toEqual([]);
}

async function imported(space: Space, rows: readonly Op[], placesDir?: string): Promise<void> {
  await applied(space, `card-${randomUUID()}.csv`, statement(rows));
  await runWorker(space.householdId, placesDir);
}

interface Row {
  readonly id: string;
  readonly counterparty: string;
  readonly review: string | null;
  readonly version: number;
}

/** The space's rows by merchant. */
async function rowsOf(space: Space): Promise<Map<string, Row>> {
  const items: Row[] = [];
  let cursor: string | null = null;
  do {
    const res = await call(
      space,
      "GET",
      `/v1/transactions?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    expect(res.statusCode, res.body).toBe(200);
    items.push(...(res.json().items as Row[]));
    cursor = (res.json().nextCursor as string | null | undefined) ?? null;
  } while (cursor);
  return new Map(items.map((r) => [r.counterparty, r]));
}

const inQueue = (rows: Map<string, Row>, ...names: string[]) =>
  Object.fromEntries(names.map((n) => [n, rows.get(n)?.review]));
const all = (review: string | null, ...names: string[]) => Object.fromEntries(names.map((n) => [n, review]));

async function categoryIdOf(space: Space, id: string): Promise<string> {
  const res = await call(space, "GET", `/v1/transactions/${id}/category`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { categoryId: string }).categoryId;
}

/** The audit entries of changes of a row. */
const updatesAudited = async (id: string) =>
  (
    await db.owner.query(
      `SELECT count(*)::int AS n FROM audit.entries
        WHERE entity_id = $1 AND entity_type = 'transactions.transaction' AND action = 'update'`,
      [id],
    )
  ).rows[0].n as number;

const CAFE: Op = { day: 3, name: "Kiosk Zeta", amount: "-12,00", mcc: "5814" };

describe("BUD-12@PoC: a row with a reliable category does not wait in «До розбору»", () => {
  it("BUD-12@PoC AC13: a category by the MCC, by the list of known shops or by the person's rule keeps the row out of «До розбору»; it is not «confirmed»", async () => {
    const space = await newSpace();
    await imported(space, [...everyday(20), CAFE]);
    const cafes = await categoryIdOf(space, (await rowsOf(space)).get("Kiosk Zeta")!.id);
    const rule = await call(space, "POST", "/v1/category-rules", {
      conditions: [{ field: "merchant", operator: "contains", value: "Vlasne Pravylo" }],
      categoryId: cafes,
    });
    expect(rule.statusCode, rule.body).toBe(201);
    await imported(space, [
      { day: 2, name: "Silpo 1234", amount: "-23,00" },
      { day: 2, name: "Vlasne Pravylo", amount: "-31,00" },
    ]);
    const rows = await rowsOf(space);
    const names = ["Kiosk Zeta", "Silpo 1234", "Vlasne Pravylo"];
    expect(inQueue(rows, ...names)).toEqual(all(null, ...names));
    expect(inQueue(rows, "Zapas 0")).toEqual(all("queued", "Zapas 0"));
    expect(await updatesAudited(rows.get("Kiosk Zeta")!.id)).toBe(1);
  });

  it("BUD-12@PoC AC14: «як раніше» — the person's last category of the same merchant — counts as the person's rule", async () => {
    const space = await newSpace();
    await imported(space, [...everyday(20), CAFE, { day: 4, name: "Lavka Omega", amount: "-14,00" }]);
    const rows = await rowsOf(space);
    expect(inQueue(rows, "Lavka Omega")).toEqual(all("queued", "Lavka Omega"));
    const cafes = await categoryIdOf(space, rows.get("Kiosk Zeta")!.id);
    const set = await call(space, "PUT", `/v1/transactions/${rows.get("Lavka Omega")!.id}/category`, {
      categoryId: cafes,
    });
    expect(set.statusCode, set.body).toBe(200);
    await applied(space, "more.csv", statement([{ day: 1, name: "Lavka Omega", amount: "-15,00" }]));
    await runWorker(space.householdId);
    const later = await db.owner.query(
      `SELECT review FROM transactions.transactions WHERE household_id = $1 AND amount = -15`,
      [space.householdId],
    );
    expect(later.rows).toEqual([{ review: null }]);
  });

  it("BUD-12@PoC AC15: the bank's category, a keyword, the base of places and no category keep the row in «До розбору»", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ws-bud12-places-"));
    try {
      await writePlacesBase(dir, { PL: { "Zielony Koszyk": ["cafes", "cafes"] } });
      const space = await newSpace();
      await imported(space, [
        ...everyday(20),
        { day: 3, name: "Bankova Zeta", amount: "-16,00", bank: "Супермаркети" },
        { day: 3, name: "Pharmacy Syntetychna", amount: "-17,00" },
        { day: 3, name: "Nevidome Qwerty", amount: "-19,00" },
      ]);
      // The base of places needs the purchase's own currency in the file.
      const own =
        "Дата i час операції;Контрагент;MCC;Категорія банку;Сума в валюті картки (EUR);Сума в валюті операції;Валюта операції;Залишок після операції";
      const line = [printed(2), "Zielony Koszyk", "", "", "-18,00", "-18,00", "PLN", "9982,00"].join(";");
      await applied(space, "places.csv", csv([own, line]));
      await runWorker(space.householdId, dir);
      const names = ["Bankova Zeta", "Pharmacy Syntetychna", "Zielony Koszyk", "Nevidome Qwerty"];
      const rows = await rowsOf(space);
      expect(inQueue(rows, ...names)).toEqual(all("queued", ...names));
      // The sources are what the test says: each of the first three has a category.
      for (const name of names.slice(0, 3))
        expect(await categoryIdOf(space, rows.get(name)!.id), name).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("BUD-12@PoC AC15: with the categories of an import switched off there is no category, and every row waits", async () => {
    off.add("categorization.import-categories");
    try {
      const space = await newSpace();
      await imported(space, [...everyday(20), CAFE]);
      expect(inQueue(await rowsOf(space), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
    } finally {
      off.delete("categorization.import-categories");
    }
  });

  it("BUD-12@PoC AC16: money received stays in «До розбору» whatever its category", async () => {
    const space = await newSpace();
    await imported(space, [...everyday(20), { day: 3, name: "Silpo 1234", amount: "+23,00", mcc: "5814" }]);
    expect(inQueue(await rowsOf(space), "Silpo 1234")).toEqual(all("queued", "Silpo 1234"));
  });

  it("BUD-12@PoC AC17: a side of an open «Можливий дубль» stays in «До розбору»", async () => {
    const space = await newSpace();
    await imported(space, [...everyday(20), { day: 4, name: "Silpo 1234", amount: "-77,77" }]);
    await imported(space, [{ day: 3, name: "Kiosk Zeta", amount: "-77,77", mcc: "5814" }]);
    const rows = await rowsOf(space);
    expect(inQueue(rows, "Silpo 1234", "Kiosk Zeta")).toEqual({ "Silpo 1234": null, "Kiosk Zeta": "queued" });
  });

  it("BUD-12@PoC AC18: exactly 5× the usual expense is large and asked about, just below is not", async () => {
    const space = await newSpace();
    await imported(space, [
      ...everyday(30),
      { day: 3, name: "Silpo 1", amount: "-250,00" },
      { day: 3, name: "Silpo 2", amount: "-249,99" },
    ]);
    expect(inQueue(await rowsOf(space), "Silpo 1", "Silpo 2")).toEqual({
      "Silpo 1": "queued",
      "Silpo 2": null,
    });
  });

  it("BUD-12@PoC AC19: a large charge of a confirmed regular payment is not asked about", async () => {
    const space = await newSpace();
    await imported(space, [...everyday(20), CAFE]);
    const cafes = await categoryIdOf(space, (await rowsOf(space)).get("Kiosk Zeta")!.id);
    const payment = await call(space, "POST", "/v1/recurring/payments", {
      name: "Синтетичний абонемент",
      amount: { amount: "900.00", currency: "EUR" },
      frequency: "month",
      anchorDate: ago(2),
      type: "expense",
      categoryId: cafes,
    });
    expect(payment.statusCode, payment.body).toBe(201);
    await imported(space, [
      { day: 2, name: "Kiosk Abonement", amount: "-900,00", mcc: "5814" },
      { day: 2, name: "Kiosk Inshyi", amount: "-700,00", mcc: "5814" },
    ]);
    expect(inQueue(await rowsOf(space), "Kiosk Abonement", "Kiosk Inshyi")).toEqual({
      "Kiosk Abonement": null,
      "Kiosk Inshyi": "queued",
    });
  });

  it("BUD-12@PoC AC20: a row the person confirmed or changed before the job is left as they made it", async () => {
    const space = await newSpace();
    await imported(space, [...everyday(20), CAFE]);
    const other = await categoryIdOf(space, (await rowsOf(space)).get("Kiosk Zeta")!.id);
    await applied(
      space,
      "later.csv",
      statement([
        { day: 2, name: "Silpo 1", amount: "-21,00" },
        { day: 2, name: "Silpo 2", amount: "-22,00" },
        { day: 2, name: "Silpo 3", amount: "-23,00" },
        { day: 2, name: "Silpo 4", amount: "-24,00" },
      ]),
    );
    const before = await rowsOf(space);
    const [confirmed, changed] = [before.get("Silpo 1")!, before.get("Silpo 2")!];
    const confirm = await call(space, "POST", `/v1/transactions/${confirmed.id}/review/confirm`, {
      version: confirmed.version,
    });
    expect(confirm.statusCode, confirm.body).toBe(200);
    const set = await call(space, "PUT", `/v1/transactions/${changed.id}/category`, { categoryId: other });
    expect(set.statusCode, set.body).toBe(200);
    // «замінено»: a row the person had confirmed, whose place «Silpo 3» took with the bank's other amount.
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true, review = 'confirmed', merged_into = $2 WHERE id = $1`,
      [before.get("Silpo 4")!.id, before.get("Silpo 3")!.id],
    );
    await runWorker(space.householdId);
    const rows = await rowsOf(space);
    expect(rows.get("Silpo 1")!.review).toBe("confirmed");
    expect(rows.get("Silpo 2")!.review).not.toBeNull();
    expect(rows.get("Silpo 3")!.review).toBe("queued");
  });

  it("BUD-12@PoC AC21: the job run a second time changes nothing and writes no second audit entry", async () => {
    const space = await newSpace();
    await imported(space, [...everyday(20), CAFE]);
    const first = (await rowsOf(space)).get("Kiosk Zeta")!;
    const again = await db.owner.query(
      `UPDATE categorization.jobs SET state = 'queued', attempts = 0, run_after = now(), finished_at = NULL
        WHERE household_id = $1 AND name = 'categorization.review-release'`,
      [space.householdId],
    );
    expect(again.rowCount).toBe(1);
    await runWorker(space.householdId);
    expect((await rowsOf(space)).get("Kiosk Zeta")).toMatchObject({ review: null, version: first.version });
    expect(await updatesAudited(first.id)).toBe(1);
  });

  it("BUD-12@PoC AC22: the expenses of another space never count", async () => {
    const full = await newSpace();
    await imported(full, everyday(30));
    const empty = await newSpace();
    await imported(empty, [CAFE]);
    expect(inQueue(await rowsOf(empty), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
  });

  it("BUD-12@PoC EC4: with fewer than 20 expenses in 90 days every row is asked about; the 20th lets a reliable one go", async () => {
    const nineteen = await newSpace();
    await imported(nineteen, [...everyday(18), CAFE]);
    expect(inQueue(await rowsOf(nineteen), "Kiosk Zeta")).toEqual(all("queued", "Kiosk Zeta"));
    const twenty = await newSpace();
    await imported(twenty, [...everyday(19), CAFE]);
    expect(inQueue(await rowsOf(twenty), "Kiosk Zeta")).toEqual(all(null, "Kiosk Zeta"));
  });

  it("BUD-12@PoC EC5: a currency without a rate waits; with rates each amount counts at the rate of its date", async () => {
    const space = await newSpace("UAH");
    const cafe = (name: string, amount: string): Op => ({ day: 3, name, amount, mcc: "5814" });
    const sample = everyday(25).map((op) => ({ ...op, amount: "-2000,00" }));
    await applied(space, "none.csv", statement([...sample, cafe("Kiosk Bez Kursu", "-100,00")], "UAH"));
    await runWorker(space.householdId);
    expect(inQueue(await rowsOf(space), "Kiosk Bez Kursu")).toEqual(all("queued", "Kiosk Bez Kursu"));
    // 40 UAH per EUR while the sample was spent (2000 UAH = 50 EUR), 50 for the new rows: large from 250 EUR.
    for (const [day, rate] of [
      [60, "40"],
      [5, "50"],
    ] as const)
      await db.owner.query(
        `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, 'EUR', $2, 'NBU', now())`,
        [ago(day), rate],
      );
    await applied(
      space,
      "rates.csv",
      statement([cafe("Kiosk Velyka", "-12500,00"), cafe("Kiosk Mala", "-12499,50")], "UAH"),
    );
    await runWorker(space.householdId);
    expect(inQueue(await rowsOf(space), "Kiosk Velyka", "Kiosk Mala")).toEqual({
      "Kiosk Velyka": "queued",
      "Kiosk Mala": null,
    });
  });

  it("BUD-12@PoC AC13: a statement of several hundred rows is decided with a bounded number of reads of the sample", async () => {
    const space = await newSpace();
    const shops: Op[] = Array.from({ length: 300 }, (_, i) => ({
      day: 1 + (i % 20),
      name: `Silpo ${i}`,
      amount: `-${10 + (i % 7)},0${i % 10}`,
    }));
    await imported(space, shops);
    const rows = await rowsOf(space);
    expect([...rows.values()].filter((r) => r.review !== null)).toEqual([]);
    // Jobs are taken in batches, one read of the shared sample for each: far fewer reads than rows (the count depends on
    // how the category jobs happen to commit).
    const batches = await db.owner.query(
      `SELECT count(DISTINCT finished_at)::int AS n FROM categorization.jobs
        WHERE household_id = $1 AND name = 'categorization.review-release'`,
      [space.householdId],
    );
    expect(batches.rows[0].n).toBeLessThanOrEqual(shops.length / 5);
  }, 120_000);
});
