import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { personEntriesElsewhere, workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createFxRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, type AccountDirectory } from "../src/modules/accounts/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategoryTransactions,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createImportedTransactions, createTransactionRuleTags } from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * FIN-03@poc FR 24 «правки користувача зберігаються», EC3; FIN-03@main-flows FR 4: what the person entered on the bank's
 * «Очікує» transaction goes over to the «Проведена» one at «Об'єднати», from either side, and «Роз'єднати» takes back
 * only that. The roles and the refusals: fin03-merge-pending-imported.it.test.ts. Real API on a real PostgreSQL; every name
 * and amount is synthetic; the clock is fixed.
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
  note: string | null;
  tags: { name: string }[];
  oneOff: boolean;
  split: { parts: { categoryId: string | null; amount: { amount: string } }[] } | null;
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

/** One statement row written by the import's apply step (module transactions' `createImportedTransactions`). */
async function imported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  texts: { readonly counterparty: string; readonly description: string } = {
    counterparty: "SYNTH CAFE",
    description: "SYNTH CAFE *0001",
  },
  extra: {
    readonly sheetFingerprint?: string;
    readonly doubtful?: readonly { readonly with: string; readonly reason: "ambiguous" }[];
    readonly bankStatus?: "processing";
    readonly replaces?: { readonly transactionId: string; readonly amount: Money };
  } = {},
): Promise<string> {
  const fileId = randomUUID();
  await createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
  }).write(
    space.householdId,
    {
      batchId: randomUUID(),
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [accountId],
      fileIds: [fileId],
    },
    async (context) => {
      await context.create([
        {
          fileId,
          row: 1,
          accountId,
          amount: Money.of(amount, "EUR"),
          date,
          description: texts.description,
          counterparty: texts.counterparty,
          balanceAfter: null,
          ...extra,
        },
      ]);
      return { imported: 1 };
    },
  );
  await runWorker(space.householdId);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2`,
    [space.householdId, fileId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

/** «Скасувати імпорт» of the batch `id` came with. */
async function rollbackOf(space: Space, accountId: string, id: string): Promise<void> {
  const { rows } = await db.owner.query<{ batch: string }>(
    `SELECT import_batch_id AS batch FROM transactions.transactions WHERE id = $1`,
    [id],
  );
  await createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
    categories: createTransactionCategoryRead(db.databases.for("categorization")),
  }).rollback(space.householdId, {
    batchId: rows[0]!.batch,
    actorId: space.accountId,
    accountIds: [accountId],
    mode: "all",
  });
  await runWorker(space.householdId);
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
  const parts = testParts(db, { now: () => NOW, ledger, audit, fxRates: fx, categoryDirectory: categories });
  app = testServer(db, {
    accounts: parts.accounts(),
    transactions: parts.transactions({
      accounts: directory,
      categories,
      flags: fakeFlags(),
      rates: (requests) => fx.rates(requests),
      duplicates: createDuplicateCheck(),
      enteredElsewhere: personEntriesElsewhere(db.databases),
      categoryTransactions: createCategoryTransactions(db.databases.for("categorization")),
    }),
    duplicateMatching: parts.duplicateMatching(),
    transferMatching: parts.transferMatching(),
    categories: parts.categories(),
    categorization: parts.categorization(),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/** A pending row of the bank (as an apply that reads the bank's status will write it): no journal event. */
async function pendingImported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
): Promise<string> {
  const id = randomUUID();
  const { rowCount } = await db.owner.query(
    `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                            description, status, source, import_batch_id, import_file_id, import_row,
                                            bank_description, review)
     SELECT $1, $2, $3, s.id, $4, 'EUR', $5, 'SYNTH CAFE', 'pending', 'imported', $6, $7, 1, 'SYNTH CAFE *0001',
            'queued'
       FROM accounts.subaccounts s WHERE s.household_id = $1 AND s.account_id = $3 AND s.currency = 'EUR'`,
    [space.householdId, id, accountId, amount, date, randomUUID(), randomUUID()],
  );
  expect(rowCount).toBe(1);
  return id;
}

async function ok(space: Space, method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown) {
  const res = await call(space, method, url, body);
  expect(res.statusCode, res.body).toBe(200);
  return res;
}

const tagsOf = async (space: Space, id: string) => (await get(space, id)).tags.map((t) => t.name).sort();

const fingerprintOf = async (id: string) =>
  (
    await db.owner.query<{ sheet_fingerprint: string | null }>(
      `SELECT sheet_fingerprint FROM transactions.transactions WHERE id = $1`,
      [id],
    )
  ).rows[0]!.sheet_fingerprint;

const manualFieldsOf = async (id: string) =>
  (
    await db.owner.query<{ manual_fields: string[] }>(
      `SELECT manual_fields::text[] AS manual_fields FROM transactions.transactions WHERE id = $1`,
      [id],
    )
  ).rows[0]!.manual_fields;

/** 100,00 EUR, the bank's −30,00 EUR «Очікує» (100,00) and its «Проведена» a day later (70,00). */
async function twoOfBank(extra: Parameters<typeof imported>[5] = {}) {
  const space = await newSpace();
  const a = await createAccount(space, "100.00");
  const pending = await pendingImported(space, a, "-30.00", "2026-10-10");
  const posted = await imported(space, a, "-30.00", "2026-10-11", undefined, extra);
  expect(await balance(space, a)).toBe("70");
  return { space, a, pending, posted };
}

/** The person's work on the pending one: note, tag, «Одноразова витрата», category «Кафе і ресторани». */
async function workOn(space: Space, pending: string) {
  const cafe = await categoryId(space, "Кафе і ресторани");
  await ok(space, "PATCH", `/v1/transactions/${pending}/attributes`, {
    note: "синтетична нотатка",
    tags: ["синтетичний-тег"],
  });
  await ok(space, "PUT", `/v1/transactions/${pending}/one-off`, { oneOff: true });
  await ok(space, "PUT", `/v1/transactions/${pending}/category`, { categoryId: cafe });
  await runWorker(space.householdId);
  return cafe;
}

/** «Об'єднати» called on `side` of the pair. */
const merge = (space: Space, pending: string, posted: string, side: "pending" | "posted") =>
  call(space, "POST", `/v1/transactions/${side === "pending" ? pending : posted}/merge`, {
    duplicateId: side === "pending" ? posted : pending,
  });

async function expectMerged(space: Space, a: string, pending: string, posted: string) {
  expect(await get(space, pending)).toMatchObject({ hidden: true, mergedInto: posted });
  expect(await get(space, posted)).toMatchObject({ hidden: false, mergedInto: null });
  expect(await balance(space, a)).toBe("70");
  expect(await liveEntriesOf(space.householdId)).toEqual([posted]);
}

describe("FIN-03@poc FR 24: «Об'єднати» of the bank's «Очікує» and «Проведена» ones", () => {
  for (const side of ["pending", "posted"] as const) {
    it(`FIN-03@main-flows FR 4: called on the ${side} one — the note, tag, «Одноразова витрата» and category go over; «Роз'єднати» gives both back`, async () => {
      const { space, a, pending, posted } = await twoOfBank({
        sheetFingerprint: `synthetic:${randomUUID()}`,
      });
      const fingerprint = await fingerprintOf(posted);
      const cafe = await workOn(space, pending);
      expect((await merge(space, pending, posted, side)).statusCode).toBe(200);
      await runWorker(space.householdId);
      await expectMerged(space, a, pending, posted);
      expect(await get(space, posted)).toMatchObject({ note: "синтетична нотатка", oneOff: true });
      expect(await tagsOf(space, posted)).toEqual(["синтетичний-тег"]);
      expect(await categoryOf(space, posted)).toMatchObject({ categoryId: cafe, source: "manual" });

      await ok(space, "DELETE", `/v1/transactions/${side === "pending" ? pending : posted}/merge`);
      await runWorker(space.householdId);
      expect(await get(space, posted)).toMatchObject({ hidden: false, note: null, oneOff: false, tags: [] });
      expect(await categoryOf(space, posted)).toMatchObject({ categoryId: null, source: "none" });
      expect(await fingerprintOf(posted)).toBe(fingerprint);
      expect(await get(space, pending)).toMatchObject({
        hidden: false,
        mergedInto: null,
        note: "синтетична нотатка",
        oneOff: true,
      });
      expect(await tagsOf(space, pending)).toEqual(["синтетичний-тег"]);
      expect(await categoryOf(space, pending)).toMatchObject({ categoryId: cafe, source: "manual" });
      expect(await balance(space, a)).toBe("70");
      expect(await liveEntriesOf(space.householdId)).toEqual([posted]);
    });
  }

  it("FIN-03@main-flows FR 4: the posted one's own note and category are kept, its tags joined, and «Роз'єднати» leaves its own", async () => {
    const { space, a, pending, posted } = await twoOfBank();
    await workOn(space, pending);
    const food = await categoryId(space, "Продукти");
    await ok(space, "PATCH", `/v1/transactions/${posted}/attributes`, {
      note: "своя нотатка",
      tags: ["свій-тег"],
    });
    await ok(space, "PUT", `/v1/transactions/${posted}/category`, { categoryId: food });
    expect((await merge(space, pending, posted, "pending")).statusCode).toBe(200);
    await runWorker(space.householdId);
    await expectMerged(space, a, pending, posted);
    expect(await get(space, posted)).toMatchObject({ note: "своя нотатка", oneOff: true });
    expect(await tagsOf(space, posted)).toEqual(["свій-тег", "синтетичний-тег"]);
    expect(await categoryOf(space, posted)).toMatchObject({ categoryId: food, source: "manual" });

    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    await runWorker(space.householdId);
    expect(await get(space, posted)).toMatchObject({ note: "своя нотатка", oneOff: false });
    expect(await tagsOf(space, posted)).toEqual(["свій-тег"]);
    expect(await categoryOf(space, posted)).toMatchObject({ categoryId: food, source: "manual" });
  });

  it("FIN-03@poc EC3: values changed by hand after the merge stay after «Роз'єднати»", async () => {
    const { space, pending, posted } = await twoOfBank();
    await workOn(space, pending);
    expect((await merge(space, pending, posted, "pending")).statusCode).toBe(200);
    await runWorker(space.householdId);
    const food = await categoryId(space, "Продукти");
    await ok(space, "PATCH", `/v1/transactions/${posted}/attributes`, {
      note: "після злиття",
      tags: ["новий-тег"],
    });
    await ok(space, "PUT", `/v1/transactions/${posted}/category`, { categoryId: food });
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    await runWorker(space.householdId);
    expect(await get(space, posted)).toMatchObject({ note: "після злиття" });
    expect(await tagsOf(space, posted)).toEqual(["новий-тег"]);
    expect(await categoryOf(space, posted)).toMatchObject({ categoryId: food, source: "manual" });
  });

  it("FIN-03@poc EC3: a pair merged before anything was carried — «Роз'єднати» keeps the posted one's own values", async () => {
    const { space, a, pending, posted } = await twoOfBank();
    await ok(space, "PATCH", `/v1/transactions/${posted}/attributes`, {
      note: "своя нотатка",
      tags: ["свій-тег"],
    });
    await db.owner.query(
      `UPDATE transactions.transactions SET hidden = true, merged_into = $2, version = version + 1 WHERE id = $1`,
      [pending, posted],
    );
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    await runWorker(space.householdId);
    expect(await get(space, posted)).toMatchObject({ note: "своя нотатка" });
    expect(await tagsOf(space, posted)).toEqual(["свій-тег"]);
    expect(await balance(space, a)).toBe("70");
  });

  it("FIN-03@main-flows FR 4: the pending one's split goes over when the amounts are equal, and back with «Роз'єднати»", async () => {
    const { space, pending, posted } = await twoOfBank();
    const cafe = await categoryId(space, "Кафе і ресторани");
    const food = await categoryId(space, "Продукти");
    await ok(space, "POST", `/v1/transactions/${pending}/split`, {
      mode: "categories",
      parts: [
        { categoryId: cafe, amount: "-10.00" },
        { categoryId: food, amount: "-20.00" },
      ],
    });
    expect((await merge(space, pending, posted, "pending")).statusCode).toBe(200);
    await runWorker(space.householdId);
    expect((await get(space, posted)).split?.parts.map((p) => p.categoryId)).toEqual([cafe, food]);
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    expect((await get(space, posted)).split).toBeNull();
    expect((await get(space, pending)).split?.parts).toHaveLength(2);
  });

  for (const side of ["pending", "posted"] as const)
    it(`FIN-03@main-flows FR 4: a split one of another amount, called on the ${side} one — refused (split) on the field of the request, nothing changes`, async () => {
      const space = await newSpace();
      const a = await createAccount(space, "100.00");
      const pending = await pendingImported(space, a, "-30.00", "2026-10-10");
      const posted = await imported(space, a, "-31.00", "2026-10-11", undefined, {
        doubtful: [{ with: pending, reason: "ambiguous" }],
      });
      const cafe = await categoryId(space, "Кафе і ресторани");
      const food = await categoryId(space, "Продукти");
      await ok(space, "POST", `/v1/transactions/${pending}/split`, {
        mode: "categories",
        parts: [
          { categoryId: cafe, amount: "-10.00" },
          { categoryId: food, amount: "-20.00" },
        ],
      });
      const res = await merge(space, pending, posted, side);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toEqual([
        expect.objectContaining({
          path: side === "pending" ? "transactionId" : "duplicateId",
          issue: "split",
        }),
      ]);
      expect(await get(space, pending)).toMatchObject({ hidden: false, mergedInto: null });
      expect(await get(space, posted)).toMatchObject({ hidden: false, mergedInto: null });
      expect(await balance(space, a)).toBe("69");
    });

  it("FIN-03@poc FR 24: «Об'єднати» from both sides at once — one merge, counted once (70,00)", async () => {
    const { space, a, pending, posted } = await twoOfBank();
    await workOn(space, pending);
    const answers = await Promise.all([
      merge(space, pending, posted, "pending"),
      merge(space, pending, posted, "posted"),
    ]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    await runWorker(space.householdId);
    await expectMerged(space, a, pending, posted);
    expect(await tagsOf(space, posted)).toEqual(["синтетичний-тег"]);
  });

  for (const side of ["pending", "posted"] as const)
    it(`FIN-03@poc FR 24: called on the ${side} one — the name and description typed on the pending one stay; «Роз'єднати» gives the bank's description back`, async () => {
      const { space, pending, posted } = await twoOfBank();
      const typed = { counterparty: "Синтетична назва", description: "синтетичний опис" };
      await ok(space, "PATCH", `/v1/transactions/${pending}`, typed);
      expect((await merge(space, pending, posted, side)).statusCode).toBe(200);
      await runWorker(space.householdId);
      expect(await get(space, posted)).toMatchObject(typed);
      expect(await manualFieldsOf(posted)).toEqual(["counterparty", "description"]);

      await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
      await runWorker(space.householdId);
      expect(await get(space, posted)).toMatchObject({
        counterparty: "SYNTH CAFE",
        description: "SYNTH CAFE *0001",
      });
      expect(await manualFieldsOf(posted)).toEqual([]);
      expect(await get(space, pending)).toMatchObject(typed);
    });

  it("FIN-03@poc FR 24: a name and description typed on the posted one win over the pending one's", async () => {
    const { space, pending, posted } = await twoOfBank();
    const own = { counterparty: "Своя назва", description: "свій опис" };
    await ok(space, "PATCH", `/v1/transactions/${pending}`, {
      counterparty: "Синтетична назва",
      description: "синтетичний опис",
    });
    await ok(space, "PATCH", `/v1/transactions/${posted}`, own);
    expect((await merge(space, pending, posted, "pending")).statusCode).toBe(200);
    expect(await get(space, posted)).toMatchObject(own);
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    expect(await get(space, posted)).toMatchObject(own);
  });

  it("FIN-03@poc EC3: «Роз'єднати» takes the carried values off even after the posted one's status was changed", async () => {
    const { space, pending, posted } = await twoOfBank();
    await workOn(space, pending);
    await ok(space, "PATCH", `/v1/transactions/${pending}`, { description: "синтетичний опис" });
    expect((await merge(space, pending, posted, "pending")).statusCode).toBe(200);
    await runWorker(space.householdId);
    await ok(space, "PATCH", `/v1/transactions/${posted}`, { status: "pending" });
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    await runWorker(space.householdId);
    expect(await get(space, posted)).toMatchObject({
      note: null,
      oneOff: false,
      tags: [],
      description: "SYNTH CAFE *0001",
    });
    expect(await categoryOf(space, posted)).toMatchObject({ categoryId: null, source: "none" });
  });

  it("FIN-03@poc EC3: two «Очікує» merged — «Роз'єднати» keeps the kept one's own values", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "100.00");
    const first = await pendingImported(space, a, "-30.00", "2026-10-10");
    const second = await pendingImported(space, a, "-30.00", "2026-10-10");
    for (const id of [first, second]) {
      await workOn(space, id);
      await ok(space, "PATCH", `/v1/transactions/${id}`, { description: "однаковий опис" });
    }
    await ok(space, "POST", `/v1/transactions/${first}/merge`, { duplicateId: second });
    await runWorker(space.householdId);
    await ok(space, "DELETE", `/v1/transactions/${first}/merge`);
    await runWorker(space.householdId);
    expect(await get(space, first)).toMatchObject({
      note: "синтетична нотатка",
      oneOff: true,
      description: "однаковий опис",
    });
    expect(await tagsOf(space, first)).toEqual(["синтетичний-тег"]);
    expect(await categoryOf(space, first)).toMatchObject({ source: "manual" });
  });

  it("FIN-03@poc EC3: two «Очікує» in one «Проведена» — giving back one keeps what the other, still merged, has too", async () => {
    const { space, a, pending, posted } = await twoOfBank();
    const other = await pendingImported(space, a, "-30.00", "2026-10-09");
    for (const id of [pending, other]) {
      await workOn(space, id);
      await ok(space, "PATCH", `/v1/transactions/${id}`, { description: "однаковий опис" });
      await ok(space, "POST", `/v1/transactions/${posted}/merge`, { duplicateId: id });
      await runWorker(space.householdId);
    }
    const carried = { note: "синтетична нотатка", oneOff: true, description: "однаковий опис" };
    await ok(space, "DELETE", `/v1/transactions/${pending}/merge`);
    await runWorker(space.householdId);
    expect(await get(space, posted)).toMatchObject(carried);
    expect(await tagsOf(space, posted)).toEqual(["синтетичний-тег"]);
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    await runWorker(space.householdId);
    expect(await get(space, posted)).toMatchObject({
      note: null,
      oneOff: false,
      tags: [],
      description: "SYNTH CAFE *0001",
    });
  });

  const manyTags = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => `${prefix}-${i}`);
  const tag = (space: Space, id: string, tags: string[]) =>
    ok(space, "PATCH", `/v1/transactions/${id}/attributes`, { tags });

  for (const side of ["pending", "posted"] as const) {
    it(`FIN-03@main-flows FR 4: more than 20 tags together, called on the ${side} one — refused (too_many), nothing written`, async () => {
      const { space, a, pending, posted } = await twoOfBank();
      await tag(space, pending, manyTags("тег-очікує", 11));
      await tag(space, posted, manyTags("тег-проведена", 10));
      const before = [await get(space, pending), await get(space, posted)];
      const res = await merge(space, pending, posted, side);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toEqual([
        expect.objectContaining({
          path: side === "pending" ? "transactionId" : "duplicateId",
          issue: "too_many",
        }),
      ]);
      expect([await get(space, pending), await get(space, posted)]).toEqual(before);
      expect(await balance(space, a)).toBe("70");
    });

    it(`FIN-03@main-flows FR 4: a manual one and the bank's with more than 20 tags together, called on the ${side === "pending" ? "manual" : "bank's"} one — refused (too_many)`, async () => {
      const space = await newSpace();
      const a = await createAccount(space, "100.00");
      const res0 = await call(space, "POST", "/v1/transactions", {
        accountId: a,
        amount: { amount: "-30.00", currency: "EUR" },
        date: "2026-10-10",
        counterparty: "Синтетична кав'ярня",
      });
      expect(res0.statusCode, res0.body).toBe(201);
      const hand = res0.json().id as string;
      await runWorker(space.householdId);
      const bank = await imported(space, a, "-30.00", "2026-10-11");
      await tag(space, hand, manyTags("тег-ручна", 11));
      await tag(space, bank, manyTags("тег-банк", 10));
      const res = await merge(space, hand, bank, side);
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toEqual([
        expect.objectContaining({
          path: side === "pending" ? "transactionId" : "duplicateId",
          issue: "too_many",
        }),
      ]);
      expect(await get(space, hand)).toMatchObject({ hidden: false, mergedInto: null });
      expect((await get(space, bank)).tags).toHaveLength(10);
    });
  }

  it("FIN-03@main-flows FR 4: exactly 20 tags together (one the same) are merged", async () => {
    const { space, pending, posted } = await twoOfBank();
    await tag(space, pending, [...manyTags("тег-очікує", 10), "спільний"]);
    await tag(space, posted, [...manyTags("тег-проведена", 9), "спільний"]);
    expect((await merge(space, pending, posted, "pending")).statusCode).toBe(200);
    expect((await get(space, posted)).tags).toHaveLength(20);
  });

  it("FIN-03@poc FR 20: what went over and came back is in the posted one's audit", async () => {
    const { space, pending, posted } = await twoOfBank();
    await workOn(space, pending);
    const fields = async () =>
      (await audit.entriesFor(space.householdId, { type: "transactions.transaction", id: posted }))
        .filter((e) => e.action === "update")
        .map((e) => e.changes.map((c) => c.field).sort());
    await ok(space, "POST", `/v1/transactions/${pending}/merge`, { duplicateId: posted });
    await runWorker(space.householdId);
    expect(await fields()).toEqual([["note", "oneOff", "tags"]]);
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    await runWorker(space.householdId);
    expect(await fields()).toEqual([
      ["note", "oneOff", "tags"],
      ["note", "oneOff", "tags"],
    ]);
  });

  it("FIN-03@poc FR 24: a viewer, a scoped member and another space are refused; nothing changes", async () => {
    const { space, a, pending, posted } = await twoOfBank();
    const stranger = await newSpace();
    const strangerAccount = await createAccount(stranger, "100.00");
    const own = await pendingImported(stranger, strangerAccount, "-30.00", "2026-10-10");
    for (const [principal, status] of [
      [{ userId: space.accountId, householdId: space.householdId, role: "viewer" as const }, 403],
      [
        { userId: space.accountId, householdId: space.householdId, role: "editor" as const, scoped: true },
        403,
      ],
      [{ userId: stranger.accountId, householdId: stranger.householdId }, 404],
    ] as const)
      for (const [id, duplicateId] of [
        [pending, posted],
        [posted, pending],
      ]) {
        const res = await app.inject({
          method: "POST",
          url: `/v1/transactions/${id}/merge`,
          headers: { origin: WEB, "content-type": "application/json", ...principalHeader(principal) },
          payload: JSON.stringify({ duplicateId }),
        });
        expect(res.statusCode, res.body).toBe(status);
      }
    for (const duplicateId of [pending, posted]) {
      const res = await call(stranger, "POST", `/v1/transactions/${own}/merge`, { duplicateId });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toEqual([
        expect.objectContaining({ path: "duplicateId", issue: "not_found" }),
      ]);
    }
    expect(await get(space, pending)).toMatchObject({ hidden: false, mergedInto: null });
    expect(await get(space, posted)).toMatchObject({ hidden: false, mergedInto: null });
    expect(await balance(space, a)).toBe("70");
  });

  /** A category rule's tags: not a change by hand, so nothing marks them as the transaction's own. */
  const ruleTag = async (space: Space, id: string) => {
    const rules = createTransactionRuleTags({
      db: db.databases.for("transactions"),
      accounts: directory,
      newId: randomUUID,
      flags: { isEnabled: async () => true },
    });
    const added = await rules.addTags(space.householdId, id, ["тег-правила"], space.accountId);
    expect(added.kind).toBe("changed");
  };

  for (const kind of ["«Проведена»", "«Очікує»"] as const)
    it(`FIN-03@poc FR 24: a rule's tag both had — «Роз'єднати» leaves it on the ${kind} one that stayed`, async () => {
      const { space, a, pending, posted } = await twoOfBank();
      const stays = kind === "«Проведена»" ? posted : await pendingImported(space, a, "-30.00", "2026-10-10");
      await ruleTag(space, pending);
      await ruleTag(space, stays);
      await ok(space, "POST", `/v1/transactions/${stays}/merge`, { duplicateId: pending });
      await ok(space, "DELETE", `/v1/transactions/${stays}/merge`);
      expect(await tagsOf(space, stays)).toEqual(["тег-правила"]);
      expect(await tagsOf(space, pending)).toEqual(["тег-правила"]);
    });

  it("FIN-03@poc FR 24: the same description typed on both — «Роз'єднати» leaves the posted one's own", async () => {
    const { space, pending, posted } = await twoOfBank();
    for (const id of [pending, posted])
      await ok(space, "PATCH", `/v1/transactions/${id}`, { description: "однаковий опис" });
    expect((await merge(space, pending, posted, "pending")).statusCode).toBe(200);
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    expect((await get(space, posted)).description).toBe("однаковий опис");
  });

  it("FIN-03@main-flows FR 4: fields the person had changed on the posted one before the merge — the carried note, tag, «Одноразова витрата» and split still go back", async () => {
    const { space, pending, posted } = await twoOfBank();
    await workOn(space, pending);
    await ok(space, "PATCH", `/v1/transactions/${posted}/attributes`, {
      note: "тимчасова",
      tags: ["свій-тег"],
    });
    await ok(space, "PATCH", `/v1/transactions/${posted}/attributes`, { note: null });
    for (const oneOff of [true, false])
      await ok(space, "PUT", `/v1/transactions/${posted}/one-off`, { oneOff });
    const cafe = await categoryId(space, "Кафе і ресторани");
    const food = await categoryId(space, "Продукти");
    for (const id of [pending, posted])
      await ok(space, "POST", `/v1/transactions/${id}/split`, {
        mode: "categories",
        parts: [
          { categoryId: cafe, amount: "-10.00" },
          { categoryId: food, amount: "-20.00" },
        ],
      });
    await ok(space, "DELETE", `/v1/transactions/${posted}/split`);
    await ok(space, "POST", `/v1/transactions/${posted}/merge`, { duplicateId: pending });
    const merged = await get(space, posted);
    expect(merged).toMatchObject({ note: "синтетична нотатка", oneOff: true });
    expect(merged.split).not.toBeNull();

    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    expect(await get(space, posted)).toMatchObject({ note: null, oneOff: false, split: null });
    expect(await tagsOf(space, posted)).toEqual(["свій-тег"]);
  });

  it("FIN-03@poc EC3: tags changed by hand between two merges of «Очікує» ones stay after both are given back", async () => {
    const { space, a, pending, posted } = await twoOfBank();
    const second = await pendingImported(space, a, "-30.00", "2026-10-12");
    for (const id of [pending, second])
      await ok(space, "PATCH", `/v1/transactions/${id}/attributes`, { tags: ["спільний"] });
    await ok(space, "POST", `/v1/transactions/${posted}/merge`, { duplicateId: pending });
    await ok(space, "PATCH", `/v1/transactions/${posted}/attributes`, { tags: ["спільний", "після"] });
    await ok(space, "POST", `/v1/transactions/${posted}/merge`, { duplicateId: second });
    await ok(space, "DELETE", `/v1/transactions/${posted}/merge`);
    expect(await tagsOf(space, posted)).toEqual(["після", "спільний"]);
  });

  const split = async (space: Space, id: string) =>
    ok(space, "POST", `/v1/transactions/${id}/split`, {
      mode: "categories",
      parts: [
        { categoryId: await categoryId(space, "Кафе і ресторани"), amount: "-10.00" },
        { categoryId: await categoryId(space, "Продукти"), amount: "-20.00" },
      ],
    });
  const mergeInto = async (space: Space, posted: string, pending: string) => {
    await ok(space, "POST", `/v1/transactions/${posted}/merge`, { duplicateId: pending });
    await runWorker(space.householdId);
  };
  const giveBack = async (space: Space, id: string) => {
    await ok(space, "DELETE", `/v1/transactions/${id}/merge`);
    await runWorker(space.householdId);
  };
  /** Every stored column of the transaction that a merge and its «Роз'єднати» must leave as it was, and the category. */
  const whole = async (space: Space, id: string) => {
    const { rows } = await db.owner.query(`SELECT * FROM transactions.transactions WHERE id = $1`, [id]);
    const row = { ...rows[0], version: null, updated_at: null, merchant_key: null, merchant_source: null };
    const { categoryId: category, source } = await categoryOf(space, id);
    return { row, split: (await get(space, id)).split, category, source };
  };

  for (const side of ["pending", "posted"] as const)
    it(`FIN-03@poc EC3: «Об'єднати» and «Роз'єднати» twice, called on the ${side} one — both are each time as before`, async () => {
      const { space, a, pending, posted } = await twoOfBank();
      await workOn(space, pending);
      await split(space, pending);
      await ok(space, "PATCH", `/v1/transactions/${pending}`, {
        counterparty: "Синтетична назва",
        description: "синтетичний опис",
      });
      await ok(space, "PATCH", `/v1/transactions/${posted}/attributes`, { tags: ["свій-тег"] });
      await runWorker(space.householdId);
      const before = [await whole(space, pending), await whole(space, posted)];
      for (let round = 0; round < 2; round++) {
        expect((await merge(space, pending, posted, side)).statusCode).toBe(200);
        await runWorker(space.householdId);
        await expectMerged(space, a, pending, posted);
        expect(await get(space, posted)).toMatchObject({
          note: "синтетична нотатка",
          oneOff: true,
          counterparty: "Синтетична назва",
          description: "синтетичний опис",
        });
        expect((await get(space, posted)).split?.parts).toHaveLength(2);
        await giveBack(space, side === "pending" ? pending : posted);
        expect([await whole(space, pending), await whole(space, posted)]).toEqual(before);
      }
    });

  for (const order of ["the first one first", "the second one first"] as const)
    it(`FIN-03@poc EC3: two «Очікує» with different entries, ${order} given back — each takes only its own`, async () => {
      const { space, a, pending: first, posted } = await twoOfBank();
      const second = await pendingImported(space, a, "-30.00", "2026-10-09");
      await ok(space, "PATCH", `/v1/transactions/${first}/attributes`, {
        note: "перша",
        tags: ["один", "спільний"],
      });
      await ok(space, "PATCH", `/v1/transactions/${second}/attributes`, { tags: ["два", "спільний"] });
      await ok(space, "PUT", `/v1/transactions/${second}/one-off`, { oneOff: true });
      const before = await whole(space, posted);
      await mergeInto(space, posted, first);
      await mergeInto(space, posted, second);
      expect(await get(space, posted)).toMatchObject({ note: "перша", oneOff: true });
      expect(await tagsOf(space, posted)).toEqual(["два", "один", "спільний"]);

      const firstGoes = order === "the first one first";
      await giveBack(space, firstGoes ? first : second);
      expect(await get(space, posted)).toMatchObject(
        firstGoes ? { note: null, oneOff: true } : { note: "перша", oneOff: false },
      );
      expect(await tagsOf(space, posted)).toEqual(firstGoes ? ["два", "спільний"] : ["один", "спільний"]);
      await giveBack(space, firstGoes ? second : first);
      expect(await whole(space, posted)).toEqual(before);
    });

  for (const order of ["first", "second"] as const)
    it(`FIN-03@poc EC3: two «Очікує» with the same texts, the ${order} one given back first — the bank's texts come back after both`, async () => {
      const { space, a, pending: first, posted } = await twoOfBank();
      const second = await pendingImported(space, a, "-30.00", "2026-10-09");
      const typed = { counterparty: "Синтетична назва", description: "однаковий опис" };
      for (const id of [first, second]) await ok(space, "PATCH", `/v1/transactions/${id}`, typed);
      const before = await whole(space, posted);
      await mergeInto(space, posted, first);
      await mergeInto(space, posted, second);
      await giveBack(space, order === "first" ? first : second);
      expect(await get(space, posted)).toMatchObject(typed);
      await giveBack(space, order === "first" ? second : first);
      expect(await whole(space, posted)).toEqual(before);
    });

  it("FIN-03@poc EC3: a bank's own text equal to the one typed on the other «Очікує» does not hold it", async () => {
    const { space, a, pending, posted } = await twoOfBank();
    const second = await pendingImported(space, a, "-30.00", "2026-10-09");
    await db.owner.query(
      `UPDATE transactions.transactions SET counterparty = 'Синтетична назва' WHERE id = $1`,
      [second],
    );
    await ok(space, "PATCH", `/v1/transactions/${pending}`, { counterparty: "Синтетична назва" });
    await mergeInto(space, posted, pending);
    await mergeInto(space, posted, second);
    await giveBack(space, pending);
    expect(await get(space, posted)).toMatchObject({ counterparty: "SYNTH CAFE" });
  });

  it("FIN-03@poc EC3: a note cleared by hand between two merges is carried again from the second one and goes back with it", async () => {
    const { space, a, pending: first, posted } = await twoOfBank();
    const second = await pendingImported(space, a, "-30.00", "2026-10-09");
    for (const id of [first, second])
      await ok(space, "PATCH", `/v1/transactions/${id}/attributes`, { note: "однакова" });
    await mergeInto(space, posted, first);
    await ok(space, "PATCH", `/v1/transactions/${posted}/attributes`, { note: null });
    await mergeInto(space, posted, second);
    expect((await get(space, posted)).note).toBe("однакова");
    await giveBack(space, second);
    expect((await get(space, posted)).note).toBeNull();
    await giveBack(space, first);
    expect((await get(space, posted)).note).toBeNull();
  });

  it("FIN-03@poc EC3: texts and a split changed by hand after the merge stay, the untouched ones go back", async () => {
    const { space, pending, posted } = await twoOfBank();
    await split(space, pending);
    await ok(space, "PATCH", `/v1/transactions/${pending}`, {
      counterparty: "Синтетична назва",
      description: "синтетичний опис",
    });
    await mergeInto(space, posted, pending);
    await ok(space, "PATCH", `/v1/transactions/${posted}`, { description: "після злиття" });
    await ok(space, "DELETE", `/v1/transactions/${posted}/split`);
    await split(space, posted);
    await giveBack(space, posted);
    expect(await get(space, posted)).toMatchObject({
      counterparty: "SYNTH CAFE",
      description: "після злиття",
    });
    expect((await get(space, posted)).split?.parts).toHaveLength(2);
  });

  it("BUD-01@main-flows FR 4: a category «з файлу» goes over and back", async () => {
    const { space, pending, posted } = await twoOfBank();
    const cafe = await categoryId(space, "Кафе і ресторани");
    await db.owner.query(
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'file')
       ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = $3, source = 'file'`,
      [space.householdId, pending, cafe],
    );
    await mergeInto(space, posted, pending);
    expect(await categoryOf(space, posted)).toMatchObject({ categoryId: cafe, source: "file" });
    await giveBack(space, posted);
    expect(await categoryOf(space, posted)).toMatchObject({ categoryId: null, source: "none" });
    expect(await categoryOf(space, pending)).toMatchObject({ categoryId: cafe, source: "file" });
  });

  it("FIN-03@accounts FR 44: the bank's completed row takes the place of the «в обробці» one — «Роз'єднати» still takes off only what was carried", async () => {
    const { space, a, pending, posted: held } = await twoOfBank({ bankStatus: "processing" });
    await ok(space, "PATCH", `/v1/transactions/${pending}/attributes`, {
      note: "синтетична нотатка",
      tags: ["синтетичний-тег"],
    });
    await ok(space, "PATCH", `/v1/transactions/${held}/attributes`, { tags: ["свій-тег"] });
    await mergeInto(space, held, pending);
    const done = await imported(space, a, "-30.00", "2026-10-12", undefined, {
      replaces: { transactionId: held, amount: Money.of("-30.00", "EUR") },
    });
    expect(await get(space, done)).toMatchObject({ note: "синтетична нотатка" });
    expect(await get(space, pending)).toMatchObject({ mergedInto: done });
    await giveBack(space, done);
    expect(await get(space, done)).toMatchObject({ note: null });
    expect(await tagsOf(space, done)).toEqual(["свій-тег"]);
    expect(await balance(space, a)).toBe("70");
  });

  it("FIN-03@accounts FR 44: «Роз'єднати» of the completed row gives back its own bank texts, not the «в обробці» one's", async () => {
    const { space, a, pending, posted: held } = await twoOfBank({ bankStatus: "processing" });
    await ok(space, "PATCH", `/v1/transactions/${pending}`, {
      counterparty: "Синтетична назва",
      description: "синтетичний опис",
    });
    await mergeInto(space, held, pending);
    const own = { counterparty: "SYNTH CAFE DONE", description: "SYNTH CAFE DONE *0002" };
    const done = await imported(space, a, "-30.00", "2026-10-12", own, {
      replaces: { transactionId: held, amount: Money.of("-30.00", "EUR") },
    });
    await giveBack(space, done);
    expect(await get(space, done)).toMatchObject(own);
  });

  it("FIN-03@accounts FR 44: the completed row rolled back — the «в обробці» one gives back what was carried to it", async () => {
    const { space, a, pending, posted: held } = await twoOfBank({ bankStatus: "processing" });
    await ok(space, "PATCH", `/v1/transactions/${pending}/attributes`, { note: "синтетична нотатка" });
    await mergeInto(space, held, pending);
    const done = await imported(space, a, "-30.00", "2026-10-12", undefined, {
      replaces: { transactionId: held, amount: Money.of("-30.00", "EUR") },
    });
    await rollbackOf(space, a, done);
    expect(await get(space, pending)).toMatchObject({ mergedInto: held });
    await giveBack(space, held);
    expect(await get(space, held)).toMatchObject({ hidden: false, note: null });
    expect(await get(space, pending)).toMatchObject({ hidden: false, note: "синтетична нотатка" });
  });

  it("IMP-16@poc: the rollback of the «Очікує» one's own import leaves the person's edits on the «Проведена» one", async () => {
    const { space, a, pending, posted } = await twoOfBank();
    await ok(space, "PATCH", `/v1/transactions/${pending}/attributes`, { note: "синтетична нотатка" });
    await mergeInto(space, posted, pending);
    await rollbackOf(space, a, pending);
    expect(await get(space, posted)).toMatchObject({ hidden: false, note: "синтетична нотатка" });
    expect(await balance(space, a)).toBe("70");
  });

  it("FIN-03@poc EC3: «Роз'єднати» by the pending one's id in capital letters takes the carried values off", async () => {
    const { space, pending, posted } = await twoOfBank();
    await split(space, pending);
    await ok(space, "PATCH", `/v1/transactions/${pending}`, { counterparty: "Синтетична назва" });
    await ok(space, "PATCH", `/v1/transactions/${pending}/attributes`, {
      note: "синтетична нотатка",
      tags: ["синтетичний-тег"],
    });
    await mergeInto(space, posted, pending);
    await giveBack(space, pending.toUpperCase());
    expect(await get(space, posted)).toMatchObject({
      counterparty: "SYNTH CAFE",
      note: null,
      split: null,
      tags: [],
    });
  });
});
