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
import { leakText } from "./leak-text.ts";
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
  createReviewConfirmations,
  type ImportedRowInput,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
  planImport,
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

async function patch(space: Space, id: string, body: unknown) {
  const res = await call(space, "PATCH", `/v1/transactions/${id}`, body);
  expect(res.statusCode, res.body).toBe(200);
  await runWorker(space.householdId);
}

async function unmerge(space: Space, id: string) {
  const res = await call(space, "DELETE", `/v1/transactions/${id}/merge`);
  expect(res.statusCode, res.body).toBe(200);
  await runWorker(space.householdId);
}

async function queue(space: Space) {
  const res = await call(space, "GET", "/v1/transactions?filter=review.eq:queued");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as Transaction[];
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

/**
 * The person corrected the amount of the bank's «в обробці» −30,00 EUR (a merged one refuses it) and then «Об'єднати»
 * with the manual record of the same amount.
 */
async function mergedAfterCorrection(amount: string) {
  const made = await manualSpent(amount);
  const held = await bankRow(made.space, made.a, "-30.00", "2026-10-11", { bankStatus: "processing" });
  await patch(made.space, held.id, { amount: { amount, currency: "EUR" } });
  const merged = await call(made.space, "POST", `/v1/transactions/${held.id}/merge`, {
    duplicateId: made.hand,
  });
  expect(merged.statusCode, merged.body).toBe(200);
  await runWorker(made.space.householdId);
  return { ...made, held: held.id };
}

/** The bank's completed row of the «в обробці» one, with the amount the plan compared. */
const completed = (space: Space, accountId: string, held: string, amount: string, compared: string) =>
  bankRow(space, accountId, amount, "2026-10-12", {
    replaces: { transactionId: held, amount: Money.of(compared, "EUR") },
  });

describe("FIN-03@accounts: merging a manual transaction with the bank's one", () => {
  it("FIN-03@accounts AC5: the bank's −30 two days later — one record with the manual one's category and note, the bank's description and date, «Об'єднано»; «Роз'єднати» gives both back (FR 11)", async () => {
    const { space, a, hand, food } = await manualSpent();
    const bank = (await bankRow(space, a, "-30.00", "2026-10-11", { mergeInto: hand })).id;
    expect(await get(space, bank)).toMatchObject({
      date: "2026-10-11",
      bankDescription: "SYNTH MARKET *0001",
      note: "овочі на тиждень",
      mergedDuplicates: [hand],
      bankConflict: null,
    });
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: food, source: "manual" });
    expect(await get(space, hand)).toMatchObject({ hidden: true, mergedInto: bank });
    expect(await balance(space, a)).toBe("70");

    await unmerge(space, bank);
    expect(await get(space, hand)).toMatchObject({
      hidden: false,
      mergedInto: null,
      date: "2026-10-09",
      note: "овочі на тиждень",
    });
    expect(await categoryOf(space, hand)).toMatchObject({ categoryId: food });
    expect(await categoryOf(space, bank)).toMatchObject({ categoryId: null });
    expect(await balance(space, a)).toBe("40");
  });

  it("FIN-03@accounts FR 44, EC3: the completed row changes the amount and date the person had set — the bank's are in the books, the person's are the conflict in «До розбору», «Підтвердити» ends it", async () => {
    const { space, a, hand, food, held } = await mergedAfterCorrection("-31.00");
    // The date of a merged one the person may still change.
    await patch(space, held, { date: "2026-10-10" });
    expect(await balance(space, a)).toBe("69");

    const done = (await completed(space, a, held, "-30.50", "-31.00")).id;
    const shown = await get(space, done);
    expect(shown).toMatchObject({
      amount: { amount: "-30.5", currency: "EUR" },
      date: "2026-10-12",
      note: "овочі на тиждень",
      review: "queued",
      mergedDuplicates: [hand],
      bankConflict: { amount: { amount: "-31", currency: "EUR" }, date: "2026-10-10" },
    });
    // One operation in the balance and in the journal: nothing doubled.
    expect(await balance(space, a)).toBe("69.5");
    expect(await liveEntriesOf(space.householdId)).toEqual([done]);
    expect(await categoryOf(space, done)).toMatchObject({ categoryId: food, source: "manual" });
    expect(await queue(space)).toEqual([
      expect.objectContaining({ id: done, bankConflict: shown.bankConflict }),
    ]);

    const confirmed = await call(space, "POST", `/v1/transactions/${done}/review/confirm`, {
      version: shown.version,
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(await get(space, done)).toMatchObject({ review: "confirmed", bankConflict: null });
    expect(await queue(space)).toEqual([]);
  });

  it("FIN-03@accounts FR 44: a changed amount the person never edited is no conflict; the note and category stay, and «Роз'єднати» takes the manual one out — never the bank's replaced row", async () => {
    const { space, a, hand, food, held } = await mergedProcessing();
    const done = (await completed(space, a, held, "-30.10", "-30.00")).id;
    expect(await get(space, done)).toMatchObject({
      note: "овочі на тиждень",
      mergedDuplicates: [hand],
      bankConflict: null,
    });
    expect(await categoryOf(space, done)).toMatchObject({ categoryId: food });
    expect(await balance(space, a)).toBe("69.9");

    await unmerge(space, done);
    expect(await get(space, hand)).toMatchObject({ hidden: false, mergedInto: null });
    expect(await get(space, held)).toMatchObject({ hidden: true, mergedInto: done });
    expect(await categoryOf(space, hand)).toMatchObject({ categoryId: food });
    expect(await categoryOf(space, done)).toMatchObject({ categoryId: null });
    expect(await balance(space, a)).toBe("39.9");
  });

  it("FIN-03@accounts FR 11: after the completed row, a category the person changed stays on the bank's record through «Роз'єднати»", async () => {
    const { space, a, held } = await mergedProcessing();
    const done = (await completed(space, a, held, "-30.00", "-30.00")).id;
    const cafe = await categoryId(space, "Кафе і ресторани");
    await setCategory(space, done, cafe);
    await unmerge(space, done);
    expect(await categoryOf(space, done)).toMatchObject({ categoryId: cafe });
  });

  it("FIN-03@accounts FR 44: the rollback of the completed row's import gives the manual one back to the «в обробці» row", async () => {
    const { space, a, hand, held } = await mergedProcessing();
    const done = await completed(space, a, held, "-30.10", "-30.00");
    await rollback(space, a, done.batchId);
    expect(await get(space, held)).toMatchObject({ hidden: false, mergedDuplicates: [hand] });
    expect(await get(space, hand)).toMatchObject({ hidden: true, mergedInto: held });
    expect(await balance(space, a)).toBe("70");
    expect(await liveEntriesOf(space.householdId)).toEqual([held]);
  });

  it("FIN-03@accounts FR 44, EC3: the import plan links the completed row to an «в обробці» one whose amount the person corrected beyond the tolerance — one operation and the conflict, never a second copy", async () => {
    const { space, a, hand, held } = await mergedAfterCorrection("-31.00");
    const fileId = randomUUID();
    const batchId = randomUUID();
    const row = {
      row: 1,
      date: "2026-10-12",
      amount: Money.of("-30.00", "EUR"),
      description: "SYNTH MARKET *0001",
    };
    await port().write(
      space.householdId,
      { batchId, attemptId: randomUUID(), actorId: space.accountId, accountIds: [a], fileIds: [fileId] },
      async (context) => {
        const planned = await planImport({ candidates: context.candidates }, space.householdId, {
          batchId,
          accountId: a,
          sameFileAppliedIn: null,
          rows: [{ ...row, balance: null, status: "posted" }],
        });
        expect(planned).toEqual([expect.objectContaining({ kind: "replace", replaces: held })]);
        await context.create([
          {
            ...row,
            fileId,
            accountId: a,
            counterparty: "SYNTH MARKET",
            balanceAfter: null,
            // As the apply step: the amount shown when the plan read it.
            replaces: { transactionId: held, amount: Money.of("-31.00", "EUR") },
          },
        ]);
        return { imported: 1 };
      },
    );
    await runWorker(space.householdId);
    expect(await balance(space, a)).toBe("70");
    expect(await liveEntriesOf(space.householdId)).toHaveLength(1);
    expect(await queue(space)).toEqual([
      expect.objectContaining({
        mergedDuplicates: [hand],
        bankConflict: { amount: { amount: "-31", currency: "EUR" }, date: null },
      }),
    ]);
  });

  it("FIN-03@accounts FR 44, EC3: a row stored before 0029 keeps the bank's amount at the person's first correction, and the import plan links its completed row", async () => {
    const { space, a } = await manualSpent("-31.00");
    const held = await bankRow(space, a, "-30.00", "2026-10-11", { bankStatus: "processing" });
    // As the migration leaves an existing row: it runs under row security and fills nothing in (ADR-0002).
    await db.owner.query(
      `UPDATE transactions.transactions SET bank_amount = NULL, bank_currency = NULL
        WHERE household_id = $1 AND id = $2`,
      [space.householdId, held.id],
    );
    const bankAmount = async () =>
      (
        await db.owner.query<{ amount: string | null; currency: string | null }>(
          `SELECT trim_scale(bank_amount)::text AS amount, bank_currency AS currency
             FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
          [space.householdId, held.id],
        )
      ).rows;
    await patch(space, held.id, { counterparty: "Синтетична крамниця" });
    expect(await bankAmount()).toEqual([{ amount: null, currency: null }]);
    for (const amount of ["-31.00", "-32.00"]) {
      await patch(space, held.id, { amount: { amount, currency: "EUR" } });
      expect(await bankAmount()).toEqual([{ amount: "-30", currency: "EUR" }]);
    }
    const batchId = randomUUID();
    await port().write(
      space.householdId,
      {
        batchId,
        attemptId: randomUUID(),
        actorId: space.accountId,
        accountIds: [a],
        fileIds: [randomUUID()],
      },
      async (context) => {
        const planned = await planImport({ candidates: context.candidates }, space.householdId, {
          batchId,
          accountId: a,
          sameFileAppliedIn: null,
          rows: [
            {
              row: 1,
              date: "2026-10-12",
              amount: Money.of("-30.00", "EUR"),
              description: "SYNTH MARKET *0001",
              balance: null,
              status: "posted",
            },
          ],
        });
        expect(planned).toEqual([expect.objectContaining({ kind: "replace", replaces: held.id })]);
        return { imported: 0 };
      },
    );
    // One corrected before 0029: the bank's amount is not known, and the person's is never taken for it.
    await db.owner.query(
      `UPDATE transactions.transactions SET bank_amount = NULL, bank_currency = NULL
        WHERE household_id = $1 AND id = $2`,
      [space.householdId, held.id],
    );
    await patch(space, held.id, { amount: { amount: "-33.00", currency: "EUR" } });
    expect(await bankAmount()).toEqual([{ amount: null, currency: null }]);
  });

  it("FIN-03@accounts FR 44: the conflict survives a second «в обробці» version before the completed row; a confirmed one does not come back", async () => {
    for (const confirm of [false, true]) {
      const { space, a, held } = await mergedAfterCorrection("-31.00");
      const second = (
        await bankRow(space, a, "-30.90", "2026-10-11", {
          bankStatus: "processing",
          replaces: { transactionId: held, amount: Money.of("-31.00", "EUR") },
        })
      ).id;
      const shown = await get(space, second);
      expect(shown.bankConflict).toMatchObject({ amount: { amount: "-31" } });
      if (confirm) {
        const res = await call(space, "POST", `/v1/transactions/${second}/review/confirm`, {
          version: shown.version,
        });
        expect(res.statusCode, res.body).toBe(200);
      }
      const done = (await completed(space, a, second, "-30.80", "-30.90")).id;
      expect((await get(space, done)).bankConflict).toEqual(
        confirm ? null : { amount: { amount: "-31", currency: "EUR" }, date: null },
      );
    }
  });

  it("FIN-03@accounts FR 11: two manual ones moved to the completed row, in either order — «Роз'єднати» takes off the category one of them gave", async () => {
    const seen = new Set<boolean>();
    // The order is the order of the ids: repeated until both were seen.
    for (let i = 0; i < 20 && seen.size < 2; i++) {
      const { space, a, hand, food, held } = await mergedProcessing();
      const res = await call(space, "POST", "/v1/transactions", {
        accountId: a,
        amount: { amount: "-30.00", currency: "EUR" },
        date: "2026-10-10",
        counterparty: "Синтетичний другий",
      });
      expect(res.statusCode, res.body).toBe(201);
      const second = res.json().id as string;
      await runWorker(space.householdId);
      const merged = await call(space, "POST", `/v1/transactions/${held}/merge`, { duplicateId: second });
      expect(merged.statusCode, merged.body).toBe(200);
      await runWorker(space.householdId);
      const done = (await completed(space, a, held, "-30.10", "-30.00")).id;
      expect(await categoryOf(space, done)).toMatchObject({ categoryId: food });
      await unmerge(space, done);
      expect(await categoryOf(space, done), `giver first: ${hand < second}`).toMatchObject({
        categoryId: null,
      });
      seen.add(hand < second);
    }
    expect(seen.size).toBe(2);
  }, 90_000);

  it("FIN-03@accounts FR 44: «Запам'ятати» for the merchant leaves a row with a bank conflict in the queue", async () => {
    const { space, a, held } = await mergedAfterCorrection("-31.00");
    const done = (await completed(space, a, held, "-30.50", "-31.00")).id;
    const plain = (await bankRow(space, a, "-5.00", "2026-10-12")).id;
    const { rows } = await db.owner.query<{ merchant_key: string }>(
      `SELECT DISTINCT merchant_key FROM transactions.transactions
        WHERE household_id = $1 AND id = ANY($2::uuid[])`,
      [space.householdId, [done, plain]],
    );
    const confirmed = await createReviewConfirmations(db.databases.for("transactions")).confirmGroup(
      space.householdId,
      rows.map((r) => r.merchant_key),
      async () => {},
    );
    expect(confirmed.map((c) => c.id)).toEqual([plain]);
    expect(await queue(space)).toEqual([expect.objectContaining({ id: done })]);
  });

  it("FIN-03@accounts FR 44: another space gets «не знайдено» for the conflicting record and none of its amounts", async () => {
    const { space, a, held } = await mergedAfterCorrection("-31.37");
    const done = (await completed(space, a, held, "-30.50", "-31.37")).id;
    const other = await newSpace();
    for (const res of [
      await call(other, "GET", `/v1/transactions/${done}`),
      await call(other, "DELETE", `/v1/transactions/${done}/merge`),
    ]) {
      expect(res.statusCode, res.body).toBe(404);
      expect(leakText(res.body)).not.toContain("31.37");
    }
    expect(await queue(other)).toEqual([]);
    expect(await get(space, done)).toMatchObject({ review: "queued" });
  });
});
