import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  type AccountDirectory,
} from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import {
  createDuplicateCandidates,
  createImportedTransactions,
  type ImportedRowInput,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
} from "../src/modules/duplicate-matching/index.ts";

/**
 * FIN-03@accounts FR 11, FR 44, edge case 3, AC5: a manual transaction merged with the bank's one, and the bank's later
 * version of it (the completed row of an «в обробці» one, written through the import's apply step — the sandbox path),
 * through the real API on a real PostgreSQL. Attachments of transactions do not exist yet. Every name and amount is
 * synthetic; the session is the test's principal header; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let directory: AccountDirectory;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Transaction {
  id: string;
  amount: { amount: string; currency: string };
  counterparty: string | null;
  description: string | null;
  bankDescription: string | null;
  source: string;
  hidden: boolean;
  mergedInto: string | null;
  mergedDuplicates: string[];
  date: string;
  note: string | null;
  review: string | null;
  version: number;
  bankConflict: { amount: { amount: string; currency: string } | null; date: string | null } | null;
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

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    for (let i = 0; i < 20; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

async function createAccount(space: Space, amount: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Синтетичний EUR ${randomUUID().slice(0, 6)}`,
    balance: { amount, currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

const balance = async (space: Space, accountId: string) =>
  (await call(space, "GET", `/v1/accounts/${accountId}`)).json().currencies[0].balance.amount as string;

const get = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json() as Transaction;

async function categoryId(space: Space, name: string): Promise<string> {
  const res = await call(space, "GET", "/v1/categories");
  expect(res.statusCode, res.body).toBe(200);
  const found = (res.json().groups as { categories: { id: string; name: string }[] }[])
    .flatMap((g) => g.categories)
    .find((c) => c.name === name);
  expect(found, name).toBeDefined();
  return found!.id;
}

async function categoryOf(space: Space, id: string) {
  const res = await call(space, "GET", `/v1/transactions/${id}/category`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { categoryId: string | null; source: string };
}

/** The live journal entries of the space from the transactions module, by the transaction they are of. */
async function liveEntriesOf(householdId: string): Promise<string[]> {
  const { rows } = await db.owner.query<{ source_id: string }>(
    `SELECT e.source_id FROM ledger.entries e
      WHERE e.household_id = $1 AND e.source_module = 'transactions' AND e.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger.entries r WHERE r.household_id = e.household_id
                          AND r.reverses_entry_id = e.id)
      ORDER BY e.recorded_at`,
    [householdId],
  );
  return rows.map((r) => r.source_id);
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  directory = createAccountDirectory(db.databases.for("accounts"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const categories = createCategoryDirectory({
    db: db.databases.for("categories"),
    audit,
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: directory,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories,
          flags: fakeFlags(),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        duplicateMatching: createDuplicateMatchingServices({
          candidates: createDuplicateCandidates(db.databases.for("transactions")),
        }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => fx.rates(requests),
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories,
          audit,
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

function port() {
  return createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
    merged: createImportCategoryCarry(db.databases.for("categorization")),
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
  });
}

type RowExtra = Pick<ImportedRowInput, "bankStatus" | "mergeInto" | "replaces">;

/** One statement row of the sandbox bank written by the import's apply step: its batch and the transaction. */
async function bankRow(space: Space, accountId: string, amount: string, date: string, extra: RowExtra = {}) {
  const fileId = randomUUID();
  const batchId = randomUUID();
  await port().write(
    space.householdId,
    {
      batchId,
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [accountId],
      fileIds: [fileId],
    },
    async (context) => {
      const created = await context.create([
        {
          fileId,
          row: 1,
          accountId,
          amount: Money.of(amount, "EUR"),
          date,
          description: "SYNTH MARKET *0001",
          counterparty: "SYNTH MARKET",
          balanceAfter: null,
          ...extra,
        },
      ]);
      expect(created.unlinked).toEqual([]);
      return { imported: 1 };
    },
  );
  await runWorker(space.householdId);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2`,
    [space.householdId, fileId],
  );
  expect(rows).toHaveLength(1);
  return { batchId, id: rows[0]!.id };
}

async function rollback(space: Space, accountId: string, batchId: string) {
  await port().rollback(space.householdId, {
    batchId,
    actorId: space.accountId,
    accountIds: [accountId],
    mode: "all",
  });
  await runWorker(space.householdId);
}

async function setCategory(space: Space, id: string, category: string) {
  const res = await call(space, "PUT", `/v1/transactions/${id}/category`, { categoryId: category });
  expect(res.statusCode, res.body).toBe(200);
  await runWorker(space.householdId);
}

async function unmerge(space: Space, id: string) {
  const res = await call(space, "DELETE", `/v1/transactions/${id}/merge`);
  expect(res.statusCode, res.body).toBe(200);
  await runWorker(space.householdId);
}

/** 100,00 EUR and a manual −30,00 EUR of 09.10 with «Продукти» and a note. */
async function manualSpent(amount = "-30.00") {
  const space = await newSpace();
  const a = await createAccount(space, "100.00");
  const res = await call(space, "POST", "/v1/transactions", {
    accountId: a,
    amount: { amount, currency: "EUR" },
    date: "2026-10-09",
    counterparty: "Синтетичний ринок",
  });
  expect(res.statusCode, res.body).toBe(201);
  const hand = res.json().id as string;
  await runWorker(space.householdId);
  const noted = await call(space, "PATCH", `/v1/transactions/${hand}/attributes`, {
    note: "овочі на тиждень",
  });
  expect(noted.statusCode, noted.body).toBe(200);
  await runWorker(space.householdId);
  const food = await categoryId(space, "Продукти");
  await setCategory(space, hand, food);
  return { space, a, hand, food };
}

/** The same, merged into the bank's «в обробці» −30,00 EUR of 11.10. */
async function mergedProcessing() {
  const made = await manualSpent();
  const held = await bankRow(made.space, made.a, "-30.00", "2026-10-11", {
    bankStatus: "processing",
    mergeInto: made.hand,
  });
  expect(await balance(made.space, made.a)).toBe("70");
  return { ...made, held: held.id };
}

/** The bank's completed row of the «в обробці» one, with the amount the plan compared. */
const completed = (space: Space, accountId: string, held: string, amount: string, compared: string) =>
  bankRow(space, accountId, amount, "2026-10-12", {
    replaces: { transactionId: held, amount: Money.of(compared, "EUR") },
  });

/** The rows that count now (shown, posted, in nothing merged) are exactly the ones with a live journal event. */
async function countedOnce(space: Space) {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions
      WHERE household_id = $1 AND status = 'posted' AND merged_into IS NULL AND rolled_back_at IS NULL AND NOT hidden`,
    [space.householdId],
  );
  const live = await liveEntriesOf(space.householdId);
  expect([...live].sort()).toEqual(rows.map((r) => r.id).sort());
  return live;
}

describe("FIN-03@accounts FR 44 (security review #2217): the operation counts once", () => {
  it("FIN-03@accounts FR 44: two records merged into the «в обробці» row both move; «Роз'єднати» gives back both and never the bank's earlier version", async () => {
    // The merged records move in the order of their ids: the one that gave the category goes last once and first once.
    const seen = new Set<boolean>();
    for (let i = 0; i < 12 && seen.size < 2; i++) {
      const { space, a, hand, held } = await mergedProcessing();
      const second = await call(space, "POST", "/v1/transactions", {
        accountId: a,
        amount: { amount: "-30.00", currency: "EUR" },
        date: "2026-10-10",
        counterparty: "Синтетичний ринок 2",
      });
      expect(second.statusCode, second.body).toBe(201);
      const hand2 = second.json().id as string;
      await runWorker(space.householdId);
      const m = await call(space, "POST", `/v1/transactions/${held}/merge`, { duplicateId: hand2 });
      expect(m.statusCode, m.body).toBe(200);
      await runWorker(space.householdId);
      const done = (await completed(space, a, held, "-30.10", "-30.00")).id;
      expect([...(await get(space, done)).mergedDuplicates].sort()).toEqual([hand, hand2].sort());
      expect(await countedOnce(space)).toEqual([done]);
      expect(await balance(space, a)).toBe("69.9");
      await unmerge(space, held);
      expect(await countedOnce(space)).toEqual([done]);
      await unmerge(space, done);
      expect((await countedOnce(space)).sort()).toEqual([done, hand, hand2].sort());
      expect(await balance(space, a)).toBe("9.9");
      expect(await categoryOf(space, done)).toMatchObject({ categoryId: null });
      seen.add(hand < hand2);
    }
    expect(seen.size).toBe(2);
  });

  it("FIN-03@accounts FR 44: after the rollback «Роз'єднати» of the «в обробці» row takes the carried category off it, and the completed row imported again replaces it once", async () => {
    const { space, a, hand, food, held } = await mergedProcessing();
    const first = await completed(space, a, held, "-30.10", "-30.00");
    await rollback(space, a, first.batchId);
    const again = await completed(space, a, held, "-30.10", "-30.00");
    expect(await countedOnce(space)).toEqual([again.id]);
    expect(await balance(space, a)).toBe("69.9");
    expect(await get(space, again.id)).toMatchObject({ mergedDuplicates: [hand] });
    expect(await categoryOf(space, again.id)).toMatchObject({ categoryId: food });
    await rollback(space, a, again.batchId);
    expect(await countedOnce(space)).toEqual([held]);
    await unmerge(space, held);
    expect((await countedOnce(space)).sort()).toEqual([hand, held].sort());
    expect(await categoryOf(space, held)).toMatchObject({ categoryId: null });
    expect(await balance(space, a)).toBe("40");
  });

  it("FIN-03@accounts FR 44: the rollback of the «в обробці» row's import, then of the completed one's, leaves the manual one alone", async () => {
    const made = await manualSpent();
    const { space, a, hand } = made;
    const held = await bankRow(space, a, "-30.00", "2026-10-11", {
      bankStatus: "processing",
      mergeInto: hand,
    });
    const done = await completed(space, a, held.id, "-30.10", "-30.00");
    await rollback(space, a, held.batchId);
    expect(await countedOnce(space)).toEqual([done.id]);
    await rollback(space, a, done.batchId);
    expect(await countedOnce(space)).toEqual([hand]);
    expect(await balance(space, a)).toBe("70");
  });

  it("FIN-03@accounts FR 44: «Роз'єднати», a change of the date and two applies of the completed row at once with it — the operation counts once", async () => {
    for (let i = 0; i < 6; i++) {
      const { space, a, hand, held } = await mergedProcessing();
      const settled = await Promise.allSettled([
        completed(space, a, held, "-30.10", "-30.00"),
        call(space, "DELETE", `/v1/transactions/${i % 2 ? held : hand}/merge`),
        call(space, "PATCH", `/v1/transactions/${held}`, { date: "2026-10-10" }),
      ]);
      for (const s of settled)
        if (s.status === "fulfilled" && "statusCode" in s.value) expect(s.value.statusCode).toBeLessThan(500);
      await runWorker(space.householdId);
      const live = await countedOnce(space);
      const bank = live.filter((id) => id !== hand);
      expect(bank).toHaveLength(1);
      if (settled[0]!.status === "fulfilled") expect(bank[0]).not.toBe(held);
    }
  });

  it("FIN-03@accounts FR 44: after «Роз'єднати» the completed row still has the bank's earlier version — it is not merged into another one, so a rollback never shows both", async () => {
    const { space, a, hand, held } = await mergedProcessing();
    const done = await completed(space, a, held, "-30.00", "-30.00");
    await unmerge(space, done.id);
    const other = await bankRow(space, a, "-30.00", "2026-10-12");
    const refused = await call(space, "POST", `/v1/transactions/${other.id}/merge`, { duplicateId: done.id });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json().errors).toEqual([{ in: "body", path: "duplicateId", issue: "has_duplicates" }]);
    // The other way round it is merged, and the rollback leaves the operation once.
    const merged = await call(space, "POST", `/v1/transactions/${done.id}/merge`, { duplicateId: other.id });
    expect(merged.statusCode, merged.body).toBe(200);
    await runWorker(space.householdId);
    expect((await countedOnce(space)).sort()).toEqual([hand, done.id].sort());
    await rollback(space, a, done.batchId);
    expect((await countedOnce(space)).sort()).toEqual([hand, held].sort());
    expect(await balance(space, a)).toBe("40");
  });

  it("FIN-03@accounts FR 44: a category the person set on the «в обробці» row after the merge goes on to the completed one and stays there after «Роз'єднати»", async () => {
    const { space, a, held } = await mergedProcessing();
    const cafe = await categoryId(space, "Кафе і ресторани");
    await setCategory(space, held, cafe);
    const done = (await completed(space, a, held, "-30.10", "-30.00")).id;
    expect(await categoryOf(space, done)).toMatchObject({ categoryId: cafe });
    await unmerge(space, done);
    expect(await categoryOf(space, done)).toMatchObject({ categoryId: cafe });
  });

  it("FIN-03@accounts FR 44, EC3: a merged «в обробці» row outside the queue whose date the person changed comes to «До розбору» with the conflict", async () => {
    const { space, a, held } = await mergedProcessing();
    const patched = await call(space, "PATCH", `/v1/transactions/${held}`, { date: "2026-10-10" });
    expect(patched.statusCode, patched.body).toBe(200);
    await runWorker(space.householdId);
    // An import's merge takes the manual one's state: not in the queue.
    expect((await get(space, held)).review).not.toBe("queued");
    const done = (await completed(space, a, held, "-30.00", "-30.00")).id;
    expect(await get(space, done)).toMatchObject({
      review: "queued",
      bankConflict: { amount: null, date: "2026-10-10" },
    });
  });

  it("FIN-03@accounts FR 44: a merged record another writer holds — the completed row is not written at all, and the next try replaces once", async () => {
    // Only a record whose id is below the «в обробці» row's is taken without waiting (imported.ts, lockLinks).
    let made = await mergedProcessing();
    for (let i = 0; i < 20 && made.hand > made.held; i++) made = await mergedProcessing();
    const { space, a, hand, held } = made;
    expect(hand < held).toBe(true);
    await db.owner.query("BEGIN");
    let first: string;
    try {
      await db.owner.query(`SELECT 1 FROM transactions.transactions WHERE id = $1 FOR UPDATE`, [hand]);
      first = await Promise.race([
        completed(space, a, held, "-30.10", "-30.00").then(
          () => "written",
          (e: unknown) => (e as Error).name,
        ),
        new Promise<string>((resolve) => setTimeout(resolve, 3000, "waits")),
      ]);
    } finally {
      await db.owner.query("ROLLBACK");
    }
    expect(first).toBe("ImportBusy");
    expect(await countedOnce(space)).toEqual([held]);
    const done = (await completed(space, a, held, "-30.10", "-30.00")).id;
    expect(await countedOnce(space)).toEqual([done]);
    expect(await balance(space, a)).toBe("69.9");
  });

  it("FIN-03@accounts FR 44: the «в обробці» row the rollback gave back is an ordinary one again — merged into another by the person, «Роз'єднати» returns it", async () => {
    const { space, a, hand, held } = await mergedProcessing();
    const done = await completed(space, a, held, "-30.10", "-30.00");
    await rollback(space, a, done.batchId);
    await unmerge(space, held);
    const other = await bankRow(space, a, "-30.00", "2026-10-12");
    const merged = await call(space, "POST", `/v1/transactions/${other.id}/merge`, { duplicateId: held });
    expect(merged.statusCode, merged.body).toBe(200);
    await runWorker(space.householdId);
    expect((await countedOnce(space)).sort()).toEqual([hand, other.id].sort());
    await unmerge(space, other.id);
    expect((await countedOnce(space)).sort()).toEqual([hand, held, other.id].sort());
  });
});
