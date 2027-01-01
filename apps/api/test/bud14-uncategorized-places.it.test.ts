import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createAccountDirectory } from "../src/modules/accounts/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationCategoryUsage,
} from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createTransactionCategoryUsage,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionRuleTags,
} from "../src/modules/transactions/index.ts";
import { writePlacesBase } from "./places-base.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * BUD-14@main-flows FR 11, BUD-14@poc FR 18: «Поставити категорії транзакціям без категорії» asks the base of places
 * last, as the import does: on the same conditions, with the same answer, and «Відмінити» takes it back. Synthetic data
 * and a synthetic base; clock injected.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
testTelemetryForFile();

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();
let placesDir: string;
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);
const MADRID = 1304 * 3600 + 1762;
const VALENCIA = 1294 * 3600 + 1796;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface RunBody {
  id: string;
  status: "running" | "completed" | "undoing" | "undone";
  background: boolean;
  count: number;
  processed: number;
  changed: number;
  undo: { available: boolean; until: string | null; restored: number; notRestored: number };
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function category(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function createAccount(space: Space, name = "Синтетичний рахунок"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name,
    balance: { amount: "50000.00", currency: "EUR" },
    balanceDate: "2025-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function purchase(
  space: Space,
  accountId: string,
  counterparty: string,
  amount = "-59.99",
  date = "2026-10-15",
): Promise<string> {
  const t = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty,
  });
  expect(t.statusCode, t.body).toBe(201);
  return t.json().id as string;
}

async function categoryOf(space: Space, transactionId: string) {
  const res = await call(space, "GET", `/v1/transactions/${transactionId}/category`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    categoryId: string | null;
    source: string;
    rule?: { id: string; position: number };
    appliedRules?: { id: string; position: number }[];
  };
}

async function run(space: Space, runId: string): Promise<RunBody> {
  const res = await call(space, "GET", `/v1/category-rule-bulk-runs/${runId}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as RunBody;
}

/**
 * Passes of the worker as main.ts wires it until the space's events are dispatched and its jobs have ended (a run of
 * 1 200 records leaves one audit job per changed transaction: more at a time than the worker's default).
 */
async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 200; pass++) {
    const { rows } = await db.owner.query(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL)
            + (SELECT count(*) FROM categories.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0].n) === 0) return;
    const worker = createWorker({
      ...workerQueues(db.databases, { isEnabled }),
      households: async () => [householdId],
      concurrency: 50,
    });
    try {
      await worker.tick();
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const base = fakeFlags();
  const parts = testParts(db, {
    now: () => NOW,
    audit,
    accountDirectory: accounts,
    transactionLookup: lookup,
    categoryDirectory: directory,
  });
  placesDir = mkdtempSync(path.join(tmpdir(), "ws-places-button-"));
  await writePlacesBase(placesDir, {
    PL: { "Zielony Koszyk": ["cafes"], "Pietruszka Bis": ["cafes", "groceries"] },
    ES: {
      "Tylko Rynek": [
        ["cafes", MADRID],
        ["groceries", VALENCIA],
      ],
    },
  });
  app = testServer(db, {
    flags: { ...base, isEnabled },
    accounts: parts.accounts(),
    transactions: parts.transactions({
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
        placesDir,
        accounts,
        merchants: createMerchantDirectory(db.databases.for("merchants")),
        inputs: createTransactionRuleInputs(db.databases.for("transactions")),
        tags: createTransactionRuleTags({
          db: db.databases.for("transactions"),
          accounts,
          newId: randomUUID,
          flags: { isEnabled },
        }),
      }),
      scanMax: 2000,
      clock: { now: () => NOW },
      flags: { isEnabled },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
  rmSync(placesDir, { recursive: true, force: true });
});

beforeEach(() => {
  off.clear();
});

/** What a statement printed besides the counterparty. */
interface Printed {
  mcc?: string;
  bankCategory?: string;
}

/** A transaction as a statement's import saved it before its categories were on: no category, nothing in the queue. */
async function imported(
  space: Space,
  accountId: string,
  counterparty: string,
  printed: Printed = {},
): Promise<string> {
  const id = await purchase(space, accountId, counterparty);
  // Its «Нова транзакція» is handled while it is still one entered by hand: the worker sets no category later.
  await runWorker(space.householdId);
  await db.owner.query(
    `UPDATE transactions.transactions SET source = 'imported', mcc = $3, bank_category = $4
      WHERE household_id = $1 AND id = $2`,
    [space.householdId, id, printed.mcc ?? null, printed.bankCategory ?? null],
  );
  return id;
}

async function applyAll(space: Space): Promise<RunBody> {
  const res = await call(space, "POST", "/v1/category-rules/apply-uncategorized", {});
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as RunBody;
}

async function undo(space: Space, runId: string): Promise<RunBody> {
  const res = await call(space, "POST", `/v1/category-rule-bulk-runs/${runId}/undo`, {});
  expect(res.statusCode, res.body).toBe(200);
  await runWorker(space.householdId);
  return run(space, runId);
}

/** An imported expense with the currency of the purchase printed by the statement. */
async function abroad(space: Space, accountId: string, counterparty: string, printed: Printed = {}) {
  const id = await imported(space, accountId, counterparty, printed);
  await db.owner.query(
    `UPDATE transactions.transactions SET original_currency = 'PLN', original_amount = -250.00, import_file_id = gen_random_uuid(),
            import_batch_id = gen_random_uuid(), import_row = 1
      WHERE household_id = $1 AND id = $2`,
    [space.householdId, id],
  );
  return id;
}

describe("BUD-14@main-flows FR 11: the base of places for transactions already imported", () => {
  it("BUD-14@main-flows FR 11: «за словником» from the base when no earlier source gives one, on the import's conditions; «Відмінити» takes it back", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const [cafes, groceries] = [await category(space, "Кафе і ресторани"), await category(space, "Продукти")];
    const first = await abroad(space, account, "Zielony Koszyk");
    const second = await abroad(space, account, "Zielony Koszyk");
    const byMcc = await abroad(space, account, "Zielony Koszyk", { mcc: "5411" });
    const mixed = await abroad(space, account, "Pietruszka Bis");
    const noCurrency = await imported(space, account, "Zielony Koszyk");
    const byHand = await purchase(space, account, "Zielony Koszyk");

    const started = await applyAll(space);
    expect(started).toMatchObject({ count: 3, changed: 3 });
    for (const id of [first, second])
      expect(await categoryOf(space, id)).toMatchObject({ categoryId: cafes, source: "dictionary" });
    expect(await categoryOf(space, byMcc)).toMatchObject({ categoryId: groceries, source: "dictionary" });
    for (const id of [mixed, noCurrency, byHand])
      expect(await categoryOf(space, id)).toMatchObject({ categoryId: null, source: "none" });

    expect(await undo(space, started.id)).toMatchObject({ undo: { restored: 3, notRestored: 0 } });
    expect(await categoryOf(space, first)).toMatchObject({ categoryId: null, source: "none" });
  });

  it("BUD-14@main-flows FR 11, AC27: a row with no city takes the city of the same account's expenses around it", async () => {
    const space = await newSpace();
    const account = await createAccount(space);
    const elsewhere = await createAccount(space, "Інший синтетичний рахунок");
    const cafes = await category(space, "Кафе і ресторани");
    await imported(space, account, "Sklep Inny MADRID ES", { mcc: "5999" });
    await imported(space, elsewhere, "Sklep Obcy VALENCIA ES", { mcc: "5999" });
    const bare = await imported(space, account, "Tylko Rynek");

    const started = await applyAll(space);
    expect(await categoryOf(space, bare)).toMatchObject({ categoryId: cafes, source: "dictionary" });

    await undo(space, started.id);
    expect(await categoryOf(space, bare)).toMatchObject({ categoryId: null, source: "none" });
  });
});
