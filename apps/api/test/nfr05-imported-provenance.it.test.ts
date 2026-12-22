import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { leakText } from "./leak-text.ts";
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
  createCategoryTransactions,
} from "../src/modules/categorization/index.ts";
import {
  createDuplicateCandidates,
  createImportedTransactions,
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
 * NFR-05@import FR 7, the imported-records part (owner decision 2026-12-04), through the real API on a real PostgreSQL:
 * every imported record has an external identifier, its source (batch, file, row), the date of its import and the list
 * of its fields changed by hand; the bank's data — the same batch applied again, the bank's posted row that replaces a
 * pending one — never overwrites a person's change, and applying again makes no duplicate. Helpers as in
 * sec778-carry-isolation.it.test.ts. Every name and amount is synthetic; the clock is fixed.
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
  principal: { role?: string; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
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

interface Batch {
  readonly batchId: string;
  readonly fileId: string;
}

/** One statement row written by the import's apply step (module transactions' `createImportedTransactions`). */
async function imported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  batch: Batch = { batchId: randomUUID(), fileId: randomUUID() },
  link: {
    readonly replaces?: { readonly transactionId: string; readonly amount: Money };
    readonly reference?: string;
    readonly sheetFingerprint?: string;
    readonly identifiers?: { readonly iban: string };
  } = {},
): Promise<string> {
  await createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
  }).write(
    space.householdId,
    {
      batchId: batch.batchId,
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [accountId],
      fileIds: [batch.fileId],
    },
    async (context) => {
      await context.create([
        {
          fileId: batch.fileId,
          row: 1,
          accountId,
          amount: Money.of(amount, "EUR"),
          date,
          description: "SYNTH CAFE *0001",
          counterparty: "SYNTH CAFE",
          balanceAfter: null,
          ...link,
        },
      ]);
      return { imported: 1 };
    },
  );
  await runWorker(space.householdId);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2`,
    [space.householdId, batch.fileId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

/** A pending row of the bank (as an apply that reads the bank's status will write it). */
async function pendingImported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
): Promise<string> {
  const id = randomUUID();
  const { rowCount } = await db.owner.query(
    `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                            counterparty, description, status, source, import_batch_id,
                                            import_file_id, import_row, bank_description, review)
     SELECT $1, $2, $3, s.id, $4, 'EUR', $5, 'SYNTH CAFE', 'SYNTH CAFE', 'pending', 'imported', $6, $7, 1,
            'SYNTH CAFE *0001', 'queued'
       FROM accounts.subaccounts s WHERE s.household_id = $1 AND s.account_id = $3 AND s.currency = 'EUR'`,
    [space.householdId, id, accountId, amount, date, randomUUID(), randomUUID()],
  );
  expect(rowCount).toBe(1);
  return id;
}

interface Provenance {
  id: string;
  source: string;
  external_id: string | null;
  import_batch_id: string | null;
  import_file_id: string | null;
  import_row: number | null;
  created_at: Date;
  manual_fields: string[];
  counterparty: string | null;
  description: string | null;
  note: string | null;
  amount: string;
  status: string;
  hidden: boolean;
}

async function provenance(space: Space, where = "true", values: unknown[] = []): Promise<Provenance[]> {
  return (
    await db.owner.query<Provenance>(
      `SELECT id, source, external_id, import_batch_id, import_file_id, import_row, created_at,
              manual_fields::text[] AS manual_fields, counterparty, description, note, trim_scale(amount)::text AS amount,
              status, hidden
         FROM transactions.transactions WHERE household_id = $1 AND ${where} ORDER BY created_at, id`,
      [space.householdId, ...values],
    )
  ).rows;
}

const balance = async (space: Space, accountId: string) =>
  (await call(space, "GET", `/v1/accounts/${accountId}`)).json().currencies[0].balance.amount as string;

/** A person's change: the texts through «Змінити», the note through the attributes (BUD-13). */
const patch = async (space: Space, id: string, body: { note?: string; [field: string]: unknown }) => {
  const { note, ...texts } = body;
  if (Object.keys(texts).length > 0) {
    const res = await call(space, "PATCH", `/v1/transactions/${id}`, texts);
    expect(res.statusCode, res.body).toBe(200);
  }
  if (note !== undefined) {
    const res = await call(space, "PATCH", `/v1/transactions/${id}/attributes`, { note });
    expect(res.statusCode, res.body).toBe(200);
  }
};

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
          categoryTransactions: createCategoryTransactions(db.databases.for("categorization")),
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

describe("NFR-05@import FR 7: an imported record keeps its source, and the bank's data never overwrites a person's change", () => {
  it("NFR-05@import FR 7: an imported record has its external identifier, source (batch, file, row), import date and an empty list of fields changed by hand; a manual one has no external identifier", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const batch = { batchId: randomUUID(), fileId: randomUUID() };
    const id = await imported(space, a, "-12.50", "2026-10-10", batch);
    const [row] = await provenance(space, "id = $2", [id]);
    expect(row).toMatchObject({
      source: "imported",
      external_id: `${batch.fileId}#1`,
      import_batch_id: batch.batchId,
      import_file_id: batch.fileId,
      import_row: 1,
      manual_fields: [],
    });
    expect(row!.created_at.getTime()).toBeGreaterThan(0);
    // The bank's own reference, when the statement has one, is the external identifier.
    await db.owner.query(
      `UPDATE transactions.transactions SET bank_reference = 'SYNTH-REF-1' WHERE id = $1`,
      [id],
    );
    expect((await provenance(space, "id = $2", [id]))[0]!.external_id).toBe("ref:SYNTH-REF-1");
    const hand = await call(space, "POST", "/v1/transactions", {
      accountId: a,
      amount: { amount: "-5.00", currency: "EUR" },
      date: "2026-10-11",
      counterparty: "Синтетична кав'ярня",
    });
    expect(hand.statusCode, hand.body).toBe(201);
    expect((await provenance(space, "id = $2", [hand.json().id]))[0]).toMatchObject({
      source: "manual",
      external_id: null,
      manual_fields: [],
    });
  });

  it("NFR-05@import FR 7: a person's change of an imported record is recorded; the same batch applied again makes no duplicate and keeps the person's values", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const batch = { batchId: randomUUID(), fileId: randomUUID() };
    const id = await imported(space, a, "-12.50", "2026-10-10", batch);
    await patch(space, id, { description: "Кава з колегою", note: "синтетична нотатка" });
    expect((await provenance(space, "id = $2", [id]))[0]!.manual_fields).toEqual(["description", "note"]);
    await patch(space, id, { counterparty: "Синтетична кав'ярня" });
    expect((await provenance(space, "id = $2", [id]))[0]!.manual_fields).toEqual([
      "counterparty",
      "description",
      "note",
    ]);
    // Re-processing: the same batch, file and row again.
    expect(await imported(space, a, "-12.50", "2026-10-10", batch)).toBe(id);
    const rows = await provenance(space, "source = 'imported'");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      counterparty: "Синтетична кав'ярня",
      description: "Кава з колегою",
      note: "синтетична нотатка",
      manual_fields: ["counterparty", "description", "note"],
    });
    expect(await balance(space, a)).toBe("87.5");
  });

  it("NFR-05@import FR 7: the bank posts a pending record a person changed — the posted record keeps the person's texts and note and their list; the money is the bank's", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const pending = await pendingImported(space, a, "-30.00", "2026-10-10");
    await patch(space, pending, { description: "Обід із синтетичним клієнтом", note: "для звіту" });
    expect((await provenance(space, "id = $2", [pending]))[0]!.manual_fields).toEqual([
      "description",
      "note",
    ]);
    const posted = await imported(space, a, "-31.20", "2026-10-12", undefined, {
      replaces: { transactionId: pending, amount: Money.of("-30.00", "EUR") },
    });
    const [row] = await provenance(space, "id = $2", [posted]);
    expect(row).toMatchObject({
      status: "posted",
      counterparty: "SYNTH CAFE",
      description: "Обід із синтетичним клієнтом",
      note: "для звіту",
      amount: "-31.2",
      manual_fields: ["description", "note"],
    });
    expect((await provenance(space, "id = $2", [pending]))[0]).toMatchObject({ hidden: true });
    expect(await balance(space, a)).toBe("68.8");
  });

  /** A person's review of a pending record: the amount corrected, texts, note, tag and «Одноразова витрата», then «Підтвердити». */
  const reviewedAndEdited = async (space: Space, a: string) => {
    const pending = await pendingImported(space, a, "-30.00", "2026-10-10");
    await patch(space, pending, {
      amount: { amount: "-31.00", currency: "EUR" },
      description: "Обід із синтетичним клієнтом",
      note: "для звіту",
    });
    expect(
      (await call(space, "PATCH", `/v1/transactions/${pending}/attributes`, { tags: ["відрядження"] }))
        .statusCode,
    ).toBe(200);
    expect(
      (await call(space, "PUT", `/v1/transactions/${pending}/one-off`, { oneOff: true })).statusCode,
    ).toBe(200);
    const { rows } = await db.owner.query<{ version: number }>(
      `SELECT version FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, pending],
    );
    const res = await call(space, "POST", `/v1/transactions/${pending}/review/confirm`, {
      version: rows[0]!.version,
    });
    expect(res.statusCode, res.body).toBe(200);
    return pending;
  };
  const reviewOf = async (space: Space, id: string) =>
    (
      await db.owner.query<{ review: string | null; one_off: boolean; tags: number }>(
        `SELECT review, one_off, cardinality(tag_ids) AS tags
           FROM transactions.transactions t WHERE household_id = $1 AND id = $2`,
        [space.householdId, id],
      )
    ).rows[0]!;

  it("NFR-05@import FR 7, ARC-04@accounts FR 5 (owner 2026-12-05): the bank's final amount differs from the one a person corrected — the bank's amount, date and account win, the person's texts, note, tags and «Одноразова витрата» stay, and the record is back in «До розбору»", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const pending = await reviewedAndEdited(space, a);
    expect((await reviewOf(space, pending)).review).toBe("confirmed");
    const posted = await imported(space, a, "-31.20", "2026-10-12", undefined, {
      replaces: { transactionId: pending, amount: Money.of("-31.00", "EUR") },
    });
    const [row] = await provenance(space, "id = $2", [posted]);
    expect(row).toMatchObject({
      status: "posted",
      description: "Обід із синтетичним клієнтом",
      note: "для звіту",
      amount: "-31.2",
    });
    expect(await reviewOf(space, posted)).toMatchObject({ review: "queued", one_off: true, tags: 1 });
    expect(await balance(space, a)).toBe("68.8");
  });

  it("NFR-05@import FR 7 (owner 2026-12-05): the bank's final amount is the one the person corrected — the record stays reviewed", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const pending = await reviewedAndEdited(space, a);
    const posted = await imported(space, a, "-31.00", "2026-10-12", undefined, {
      replaces: { transactionId: pending, amount: Money.of("-31.00", "EUR") },
    });
    expect(await reviewOf(space, posted)).toMatchObject({ review: "confirmed", one_off: true, tags: 1 });
  });

  it("NFR-05@import FR 7 (security review): a record a person confirmed without changing anything, and one a person changed but left in «До розбору», go back to «До розбору» when the bank posts", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const untouched = await pendingImported(space, a, "-30.00", "2026-10-10");
    const { rows } = await db.owner.query<{ version: number }>(
      `SELECT version FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, untouched],
    );
    const res = await call(space, "POST", `/v1/transactions/${untouched}/review/confirm`, {
      version: rows[0]!.version,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await reviewOf(space, untouched)).review).toBe("confirmed");
    const postedUntouched = await imported(space, a, "-30.00", "2026-10-12", undefined, {
      replaces: { transactionId: untouched, amount: Money.of("-30.00", "EUR") },
    });
    expect((await reviewOf(space, postedUntouched)).review).toBe("queued");
    const edited = await pendingImported(space, a, "-12.00", "2026-10-11");
    await patch(space, edited, { description: "Синтетична правка", note: "лишилась в черзі" });
    expect((await reviewOf(space, edited)).review).toBe("queued");
    const postedEdited = await imported(space, a, "-12.00", "2026-10-12", undefined, {
      replaces: { transactionId: edited, amount: Money.of("-12.00", "EUR") },
    });
    expect(await reviewOf(space, postedEdited)).toMatchObject({ review: "queued" });
  });

  it("NFR-05@import FR 7: a person corrected only the amount of a pending record and confirmed it — the bank posts another amount: the bank's amount wins and the record is back in «До розбору»", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const pending = await pendingImported(space, a, "-30.00", "2026-10-10");
    await patch(space, pending, { amount: { amount: "-31.00", currency: "EUR" } });
    const { rows } = await db.owner.query<{ version: number }>(
      `SELECT version FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
      [space.householdId, pending],
    );
    const res = await call(space, "POST", `/v1/transactions/${pending}/review/confirm`, {
      version: rows[0]!.version,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await reviewOf(space, pending)).review).toBe("confirmed");
    const posted = await imported(space, a, "-31.20", "2026-10-12", undefined, {
      replaces: { transactionId: pending, amount: Money.of("-31.00", "EUR") },
    });
    expect((await provenance(space, "id = $2", [posted]))[0]).toMatchObject({
      status: "posted",
      amount: "-31.2",
    });
    expect(await reviewOf(space, posted)).toMatchObject({ review: "queued" });
    expect(await balance(space, a)).toBe("68.8");
  });

  it("NFR-05@import FR 7 (#1249): a person corrected only the amount of a pending record and confirmed it — the bank posts the same corrected amount: the record stays confirmed; another amount puts it back in «До розбору»", async () => {
    const run = async (postedAmount: string) => {
      const space = await newSpace();
      const a = await createAccount(space, "100.00");
      const pending = await pendingImported(space, a, "-30.00", "2026-10-10");
      await patch(space, pending, { amount: { amount: "-31.00", currency: "EUR" } });
      const { rows } = await db.owner.query<{ version: number }>(
        `SELECT version FROM transactions.transactions WHERE household_id = $1 AND id = $2`,
        [space.householdId, pending],
      );
      const res = await call(space, "POST", `/v1/transactions/${pending}/review/confirm`, {
        version: rows[0]!.version,
      });
      expect(res.statusCode, res.body).toBe(200);
      const posted = await imported(space, a, postedAmount, "2026-10-12", undefined, {
        replaces: { transactionId: pending, amount: Money.of("-31.00", "EUR") },
      });
      const [row] = await provenance(space, "id = $2", [posted]);
      return { row, review: (await reviewOf(space, posted)).review, balance: await balance(space, a) };
    };
    const same = await run("-31.00");
    // The money is the bank's posting: the posted row lists no money field as changed by hand.
    expect(same.row).toMatchObject({ status: "posted", amount: "-31" });
    expect(same.row!.manual_fields).toEqual([]);
    expect(same.review).toBe("confirmed");
    expect(same.balance).toBe("69");
    const other = await run("-31.20");
    expect(other.row).toMatchObject({ status: "posted", amount: "-31.2" });
    expect(other.review).toBe("queued");
    expect(other.balance).toBe("68.8");
  });

  it("NFR-05@import FR 7: a person split a pending record and the bank posts another amount — the split goes on to the posted record marked «потребує перегляду», the record is in «До розбору»; the same amount keeps the split without the mark", async () => {
    const splitOfRow = async (space: Space, id: string) =>
      (
        await db.owner.query<{
          split_mode: string | null;
          split_needs_review: boolean;
          review: string;
          parts: number;
        }>(
          `SELECT split_mode, split_needs_review, review,
                  (SELECT count(*)::int FROM transactions.transaction_parts p
                    WHERE p.household_id = t.household_id AND p.transaction_id = t.id) AS parts
             FROM transactions.transactions t WHERE household_id = $1 AND id = $2`,
          [space.householdId, id],
        )
      ).rows[0]!;
    const run = async (postedAmount: string) => {
      const space = await newSpace();
      const a = await createAccount(space, "100.00");
      const pending = await pendingImported(space, a, "-30.00", "2026-10-10");
      const cats = (await call(space, "GET", "/v1/categories")).json().groups as {
        categories: { id: string; kind: string }[];
      }[];
      const category = cats.flatMap((g) => g.categories).find((c) => c.kind === "expense")!.id;
      const res = await call(space, "POST", `/v1/transactions/${pending}/split`, {
        mode: "months",
        startMonth: "2026-10",
        months: 3,
        categoryId: category,
      });
      expect(res.statusCode, res.body).toBe(200);
      const posted = await imported(space, a, postedAmount, "2026-10-12", undefined, {
        replaces: { transactionId: pending, amount: Money.of("-30.00", "EUR") },
      });
      return splitOfRow(space, posted);
    };
    expect(await run("-31.20")).toMatchObject({
      split_mode: "months",
      split_needs_review: true,
      review: "queued",
      parts: 3,
    });
    expect(await run("-30.00")).toMatchObject({
      split_mode: "months",
      split_needs_review: false,
      review: "queued",
      parts: 3,
    });
  });

  it("NFR-05@import FR 7: a pending record nobody changed takes the bank's posted texts, with an empty list", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const pending = await pendingImported(space, a, "-30.00", "2026-10-10");
    const posted = await imported(space, a, "-30.00", "2026-10-12", undefined, {
      replaces: { transactionId: pending, amount: Money.of("-30.00", "EUR") },
    });
    expect((await provenance(space, "id = $2", [posted]))[0]).toMatchObject({
      description: "SYNTH CAFE *0001",
      note: null,
      manual_fields: [],
    });
  });

  it("NFR-05@import FR 7: the list holds only the known field names, at most ten (ARC-05)", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const id = await imported(space, a, "-1.00", "2026-10-10");
    const set = (list: string) =>
      db.owner.query(`UPDATE transactions.transactions SET manual_fields = $2::text[] WHERE id = $1`, [
        id,
        list,
      ]);
    await expect(set("{note,unknown}")).rejects.toThrow(/check constraint/);
    await expect(set("{note,note,note,note,note,note,note,note,note,note,note}")).rejects.toThrow(
      /check constraint/,
    );
    await set("{account,amount,date,counterparty,description,status,note,tags,oneOff,split}");
    await expect(
      db.owner.query(`UPDATE transactions.transactions SET external_id = 'x' WHERE id = $1`, [id]),
    ).rejects.toThrow(/can only be updated to DEFAULT/);
  });
});

const FINGERPRINT = "sha256:7f3a9c1d5e2b4a60";

describe("NFR-05@main-flows FR 1, AC1: the provenance of a record through the API", () => {
  const provenanceOf = (space: Space, id: string, principal?: { role?: string; scoped?: boolean }) =>
    call(space, "GET", `/v1/transactions/${id}/provenance`, undefined, principal);

  it("NFR-05@main-flows AC1: a record from a table row merged with a statement row shows both sources — the bank's external identifier and the row's fingerprint — and the fields changed by hand", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const id = await imported(space, a, "-65.00", "2026-10-10", undefined, {
      reference: "SYNTH-REF-65",
      sheetFingerprint: FINGERPRINT,
    });
    await patch(space, id, { description: "Кава з колегою", note: "синтетична" });
    const res = await provenanceOf(space, id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      origin: "imported",
      externalId: "ref:SYNTH-REF-65",
      sheetFingerprint: FINGERPRINT,
      sources: [
        { kind: "statement", externalId: "ref:SYNTH-REF-65" },
        { kind: "table", fingerprint: FINGERPRINT },
      ],
      importedAt: expect.stringMatching(/^2\d{3}-\d\d-\d\dT/),
      manualFields: ["description", "note"],
      counterpartyIban: null,
      counterpartyCode: null,
    });
  });

  it("NFR-05@main-flows FR 1: a statement row without a reference has the file and row as its identifier and no table source; the fingerprint stays through the person's changes", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const id = await imported(space, a, "-12.00", "2026-10-10");
    const [row] = await provenance(space, "id = $2", [id]);
    const res = await provenanceOf(space, id);
    expect(res.json()).toMatchObject({
      origin: "imported",
      externalId: row!.external_id,
      sheetFingerprint: null,
      sources: [{ kind: "statement", externalId: row!.external_id }],
      manualFields: [],
    });
    const withFingerprint = await imported(space, a, "-13.00", "2026-10-11", undefined, {
      sheetFingerprint: FINGERPRINT,
    });
    await patch(space, withFingerprint, { description: "Інший опис" });
    const merged = (await provenanceOf(space, withFingerprint)).json();
    // A table row alone has no statement source; its fingerprint is kept apart from the person's change.
    expect(merged).toMatchObject({
      externalId: null,
      sources: [{ kind: "table", fingerprint: FINGERPRINT }],
      manualFields: ["description"],
    });
  });

  it("NFR-05@main-flows FR 1: a manual transaction has no sources and no import date", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const made = await call(space, "POST", "/v1/transactions", {
      accountId: a,
      amount: { amount: "-5.00", currency: "EUR" },
      date: "2026-10-10",
      description: "Синтетичний",
    });
    expect(made.statusCode, made.body).toBe(201);
    expect((await provenanceOf(space, made.json().id)).json()).toEqual({
      origin: "manual",
      externalId: null,
      sheetFingerprint: null,
      sources: [],
      importedAt: null,
      manualFields: [],
      counterpartyIban: null,
      counterpartyCode: null,
    });
  });

  it("NFR-05@main-flows FR 1: another space's transaction, an unknown one and a scoped member's request get 404 or 403 with no provenance", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const a = await createAccount(space, "100.00");
    const id = await imported(space, a, "-65.00", "2026-10-10", undefined, { reference: "SYNTH-REF-66" });
    for (const res of [await provenanceOf(stranger, id), await provenanceOf(space, randomUUID())]) {
      expect(res.statusCode).toBe(404);
      expect(leakText(res.body)).not.toContain("SYNTH-REF-66");
    }
    const scoped = await provenanceOf(space, id, { role: "viewer", scoped: true });
    expect([403, 404]).toContain(scoped.statusCode);
    expect(leakText(scoped.body)).not.toContain("SYNTH-REF-66");
    // A viewer of the space reads it (household.data.read); the fingerprint shape is checked by the database.
    expect((await provenanceOf(space, id, { role: "viewer" })).statusCode).toBe(200);
    await expect(
      db.owner.query(`UPDATE transactions.transactions SET sheet_fingerprint = 'bad value' WHERE id = $1`, [
        id,
      ]),
    ).rejects.toThrow(/check constraint/);
  });
});

describe("IMP-01@import FR 24: the space's log about an imported counterparty's IBAN", () => {
  it("IMP-01@import AC22: the entry of the new transaction names the field and masks it whole; the log holds neither the IBAN nor its end", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const iban = "GB82WEST12345698765432";
    const id = await imported(space, a, "-12.50", "2026-10-10", undefined, { identifiers: { iban } });
    const entries = await audit.entriesFor(space.householdId, { type: "transactions.transaction", id });
    expect(entries.flatMap((e) => e.changes).filter((c) => c.field === "counterpartyIban")).toMatchObject([
      { before: null, after: "•••" },
    ]);
    const { rows } = await db.owner.query<{ row: string }>(
      `SELECT row_to_json(e)::text AS row FROM audit.entries e WHERE household_id = $1`,
      [space.householdId],
    );
    for (const { row } of rows) expect(row).not.toMatch(/WEST|…5432/);
  });
});
