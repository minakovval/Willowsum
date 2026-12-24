import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createTransactionCategories,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createFileCategoryCreation } from "../src/modules/categories/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createImportBatchTransactions,
  createImportedTransactions,
  createOneSidedFlagging,
  createTransactionsServices,
  createTransferCandidates,
  createTransferMarking,
} from "../src/modules/transactions/index.ts";
import {
  createRefundPairLookup,
  createCardPaymentTransfers,
  createImportBatchProposals,
  type CardPaymentTransfers,
  createTransferMatchingServices,
  type OneSidedDeps,
} from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-03@main-flows FR 1, FR 2, FR 3, AC1, AC2, AC4 and BUD-12@main-flows FR 1 (G6 part 3), through the real API on
 * a real PostgreSQL: the transfers the user's own table marks — both sides in the import: a confirmed transfer at once;
 * one side: a proposal against the space's transactions or «односторонній переказ»; the rows of a table (with or without a
 * category) never in «До розбору». Every name, number and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-20T10:00:00Z");
const clock = { now: () => NOW };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();
let cardPayments: CardPaymentTransfers;
const accountsOf = new Map<string, PostingAccount>();
/** The IBANs the test's accounts port keeps, by `household/account`. */
const numbersOf = new Map<string, string>();
const accounts: AccountDirectory = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

/** An EUR account of the space — a current account or a credit card — with its journal account opened. */
async function account(
  space: Space,
  kind: "current" | "credit-card" = "current",
  iban?: string,
): Promise<string> {
  const id = randomUUID();
  if (iban) numbersOf.set(`${space.householdId}/${id}`, iban);
  const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
  accountsOf.set(`${space.householdId}/${id}`, { accountId: id, kind, status: "active", subaccounts: [sub] });
  await ledger.openAccount(
    space.householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: kind === "credit-card" ? "liability" : "asset", currency: "EUR", id: sub.ledgerAccountId },
  );
  return id;
}

function call(
  space: Space,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  as: { readonly role?: "owner" | "viewer" | "editor"; readonly scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...as }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

interface Part {
  readonly name: string;
  readonly bytes: Buffer;
}

async function upload(space: Space, parts: readonly Part[]) {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((p) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: text/csv\r\n\r\n`,
        ),
        p.bytes,
        Buffer.from("\r\n"),
      ]),
    ),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileIds: (res.json().files as { id: string }[]).map((f) => f.id) };
}

async function work(householdId: string): Promise<void> {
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
    households: async () => [householdId],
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
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    now: () => new Date(clock.now()),
  });
  const base = fakeFlags();
  const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);
  // One currency only: no rate is asked.
  const rates = async (requests: readonly unknown[]) => requests.map(() => null);
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const oneSided: OneSidedDeps = {
    singles: (h, limit) => candidates.singles(h, limit),
    oneSided: (h, limit) => candidates.oneSided(h, limit),
    confirmed: (h, limit) => candidates.confirmed(h, limit),
    cards: async (h, ids) =>
      new Set(ids.filter((id) => accountsOf.get(`${h}/${id}`)?.kind === "credit-card")),
    ownNumbers: async (h) =>
      [...numbersOf]
        .filter(([k]) => k.startsWith(`${h}/`))
        .map(([k, full]) => ({
          accountId: k.slice(h.length + 1),
          last4: full.slice(-4),
          full,
        })),
    flag: async (h, actor, items) => {
      return createOneSidedFlagging(db.databases.for("transactions"), { accounts, ledger, audit }).flag(
        h,
        actor,
        items,
      );
    },
    today: async () => "2026-10-20",
  };
  cardPayments = createCardPaymentTransfers({
    candidates: createTransferCandidates(db.databases.for("transactions")),
    tableSides: (h, batchId, limit) => candidates.tableTransferSides(h, batchId, limit),
    texts: (householdId, ids) =>
      createTransferCandidates(db.databases.for("transactions")).pairingTexts(householdId, ids),
    rates,
    cards: async (householdId, ids) =>
      new Set(ids.filter((id) => accountsOf.get(`${householdId}/${id}`)?.kind === "credit-card")),
    enabled: async (householdId) => {
      return isEnabled(householdId, "transactions.transfers");
    },
    oneSided,
    mark: (householdId, actor, outflowId, inflowId) =>
      createTransferMarking(db.databases.for("transactions"), {
        inRefundPair: createRefundPairLookup(db.databases.for("transfer-matching")).inPair,
        accounts,
        ledger,
        audit,
        newId: randomUUID,
        rates,
      }).mark(householdId, actor, outflowId, inflowId),
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled },
        authenticate: testAuthenticate,
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({
            rates: {
              rates: async (requests) => requests.map(() => null),
              covers: () => true,
              staleForToday: () => false,
            },
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
          flags: { isEnabled },
          rates,
          duplicates: createDuplicateCheck(),
          cardPayments,
        }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates,
        }),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
            reparse: createImportParsePorts({
              files,
              keys,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              accounts,
              parser: isolatedStatementParser(),
            }),
          },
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
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
            }),
            cardPayments,
          },
          result: {
            transactions: createImportBatchTransactions(db.databases.for("transactions")),
            categories: createTransactionCategories(db.databases.for("categorization")),
            proposals: createImportBatchProposals({
              candidates: createTransferCandidates(db.databases.for("transactions")),
              rates,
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

beforeEach(() => {
  off.clear();
});

const TABLE_HEAD = "Дата;Опис;Сума;Валюта;Категорія;Переказ";

const apply = (space: Space, batchId: string, as?: Parameters<typeof call>[4]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined, as);
const result = (space: Space, batchId: string) => call(space, "GET", `/v1/import/batches/${batchId}/result`);

/**
 * A space with two accounts and the user's table `lines` applied: a table file per account («Моно», «Готівка» — the
 * second field of a line names it, the file has none), both in one batch.
 */
async function applied(lines: readonly string[], space?: Space, head: string = TABLE_HEAD) {
  const s = space ?? (await newSpace());
  const [mono, cash] = [await account(s), await account(s)] as [string, string];
  const byName = new Map<string, string[]>();
  for (const l of lines) {
    const [date, name, ...rest] = l.split(";") as [string, string, ...string[]];
    byName.set(name, [...(byName.get(name) ?? []), [date, ...rest].join(";")]);
  }
  const names = [...byName.keys()];
  const batch = await upload(
    s,
    names.map((n) => ({ name: `${n}.csv`, bytes: text([head, ...byName.get(n)!]) })),
  );
  const started = await call(s, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId, i) => ({ fileId, accountId: names[i] === "Моно" ? mono : cash })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(s.householdId);
  const done = await apply(s, batch.batchId);
  expect(done.statusCode, done.body).toBe(200);
  return { space: s, batchId: batch.batchId, mono, cash };
}

interface Written {
  id: string;
  account_id: string;
  amount: string;
  transfer_id: string | null;
  one_sided: string | null;
  one_sided_evidence: string[] | null;
  review: string | null;
  table_transfer: boolean;
}

async function written(householdId: string): Promise<Written[]> {
  return (
    await db.owner.query<Written>(
      `SELECT id, account_id, amount::text AS amount, transfer_id, one_sided, one_sided_evidence, review, table_transfer
         FROM transactions.transactions WHERE household_id = $1 AND import_batch_id IS NOT NULL
        ORDER BY occurred_on, amount`,
      [householdId],
    )
  ).rows;
}

const transfersOf = async (householdId: string) =>
  Number(
    (
      await db.owner.query<{ n: string }>(
        `SELECT count(*) AS n FROM transactions.transfers WHERE household_id = $1`,
        [householdId],
      )
    ).rows[0]!.n,
  );

const BOTH = [
  "03.10.2026;Моно;На готівку;-50.00;EUR;Переказ;Так",
  "03.10.2026;Готівка;З Моно;50.00;EUR;Переказ;Так",
  "04.10.2026;Моно;Кава;-5.00;EUR;Кава;",
];

// A table with no transfer column: the rows are transfers by their category «Переказ» alone.
const NO_MARK_HEAD = "Дата;Опис;Сума;Валюта;Категорія";
const BY_CATEGORY = [
  "03.10.2026;Моно;На готівку;-50.00;EUR;Переказ",
  "03.10.2026;Готівка;З Моно;50.00;EUR;Переказ",
  "04.10.2026;Моно;Кава;-5.00;EUR;Кава",
];

describe("IMP-03@main-flows AC3, FIN-03@main-flows AC8: a category matched with the transfer category on the «Категорії» step", () => {
  it("IMP-03@main-flows AC3, FIN-03@main-flows AC8: rows of a table with no transfer column whose category «Переказ» the step matched with «Переказ» are recorded as one confirmed transfer, as the column's mark would", async () => {
    const b = await applied(BY_CATEGORY, undefined, NO_MARK_HEAD);
    const rows = await written(b.space.householdId);
    const sides = rows.filter((r) => r.table_transfer);
    expect(sides).toHaveLength(2);
    expect(sides[0]!.transfer_id).not.toBeNull();
    expect(sides[0]!.transfer_id).toBe(sides[1]!.transfer_id);
    expect(await transfersOf(b.space.householdId)).toBe(1);
    // The coffee row (category «Кава», no transfer) is none.
    expect(rows.filter((r) => !r.table_transfer && r.transfer_id !== null)).toHaveLength(0);
    const res = (await result(b.space, b.batchId)).json();
    expect(res.followUp.transferProposals.count).toBe(0);
  });
});

describe("IMP-03@main-flows FR 1, FR 2, AC1: both sides of a transfer in the user's table", () => {
  it("IMP-03@main-flows AC1, FIN-03@main-flows AC6, IMP-15@main-flows AC4: a transfer both of whose rows the table marked is recorded as one confirmed transfer, never a proposal", async () => {
    const b = await applied(BOTH);
    const rows = await written(b.space.householdId);
    const sides = rows.filter((r) => r.table_transfer);
    expect(sides).toHaveLength(2);
    expect(sides[0]!.transfer_id).not.toBeNull();
    expect(sides[0]!.transfer_id).toBe(sides[1]!.transfer_id);
    expect(await transfersOf(b.space.householdId)).toBe(1);
    // The coffee row is no transfer.
    expect(rows.find((r) => r.amount === "-5.0000" || r.amount === "-5.00")?.transfer_id ?? null).toBeNull();
    const res = (await result(b.space, b.batchId)).json();
    expect(res.followUp.transferProposals.count).toBe(0);
    const confirmed = await createTransferCandidates(db.databases.for("transactions")).confirmed(
      b.space.householdId,
      10,
    );
    expect(confirmed.count).toBe(1);
  });

  it("IMP-03@main-flows FR 2 (sec2449): rows with the code «1» in a «Тип» column beside one «Transfer» are no confirmed transfer", async () => {
    const codes = (name: string, sign: string) => [
      ...Array.from({ length: 13 }, (_, i) => `05.10.2026;${name};Кава ${i};-${i + 3}.00;EUR;${i + 2}`),
      `03.10.2026;${name};Оренда;${sign}50.00;EUR;1`,
      `06.10.2026;${name};Інше;-${sign === "-" ? 71 : 72}.00;EUR;Transfer`,
    ];
    const b = await applied(
      [...codes("Моно", "-"), ...codes("Готівка", "")],
      undefined,
      "Дата;Опис;Сума;Валюта;Тип",
    );
    expect(await transfersOf(b.space.householdId)).toBe(0);
    expect((await written(b.space.householdId)).filter((r) => r.table_transfer)).toHaveLength(2);
  });

  it("IMP-03@main-flows FR 2: a second pairing run («Шукати пари знову») marks nothing twice and keeps one transfer", async () => {
    const b = await applied(BOTH);
    const again = await call(b.space, "POST", `/v1/import/batches/${b.batchId}/pairing`, {});
    expect(again.statusCode, again.body).toBe(200);
    expect(await transfersOf(b.space.householdId)).toBe(1);
  });

  it("IMP-03@main-flows FR 1: the two sides share one transfer, so the amount is counted once as a transfer and not as two operations", async () => {
    const b = await applied(BOTH);
    const { rows } = await db.owner.query<{ n: string }>(
      `SELECT count(*) AS n FROM transactions.transactions t
        WHERE t.household_id = $1 AND t.table_transfer AND t.transfer_id IS NOT NULL
          AND (SELECT count(DISTINCT t2.transfer_id) FROM transactions.transactions t2
                WHERE t2.household_id = $1 AND t2.table_transfer) = 1`,
      [b.space.householdId],
    );
    expect(Number(rows[0]!.n)).toBe(2);
  });

  it("IMP-03@main-flows FR 2: a pair of different sizes is not paired by the table — both stay for the person", async () => {
    const b = await applied([
      "03.10.2026;Моно;На готівку;-50.00;EUR;Переказ;Так",
      "03.10.2026;Готівка;З Моно;49.00;EUR;Переказ;Так",
    ]);
    expect(await transfersOf(b.space.householdId)).toBe(0);
    expect((await written(b.space.householdId)).every((r) => r.transfer_id === null)).toBe(true);
  });

  it("IMP-03@main-flows FR 2: a debit with two possible credits is not guessed — nothing is paired", async () => {
    const b = await applied([
      "03.10.2026;Моно;На готівку;-50.00;EUR;Переказ;Так",
      "03.10.2026;Готівка;З Моно;50.00;EUR;Переказ;Так",
      "04.10.2026;Готівка;Ще раз;50.00;EUR;Переказ;Так",
    ]);
    expect(await transfersOf(b.space.householdId)).toBe(0);
  });

  it("IMP-03@main-flows FR 2: with transfers off for the space nothing is paired or flagged", async () => {
    off.add("transactions.transfers");
    const b = await applied(BOTH);
    expect(await transfersOf(b.space.householdId)).toBe(0);
  });

  it("IMP-03@main-flows FR 2: another space never reads the batch's marked sides", async () => {
    const b = await applied(BOTH);
    const other = await newSpace();
    const candidates = createTransferCandidates(db.databases.for("transactions"));
    expect(await candidates.tableTransferSides(other.householdId, b.batchId, 100)).toEqual([]);
    expect(await candidates.tableTransferSides(b.space.householdId, b.batchId, 100)).toHaveLength(0); // paired: no longer free
  });
});

describe("IMP-03@main-flows FR 2, FR 3, AC2, AC4: one side of a transfer in the user's table", () => {
  it("IMP-03@main-flows AC2, FIN-03@main-flows AC7, FIN-03@main-flows FR 2: one marked row and a space transaction of the other account — a proposal on «Пари», nothing recorded", async () => {
    const s = await newSpace();
    const [mono, cash] = [await account(s), await account(s)] as [string, string];
    // The space's own earlier transaction: a bank statement of «Готівка» with the +50.00 of 04.10.2026.
    const bank = await upload(s, [
      {
        name: "vypyska.csv",
        bytes: text(["Дата;Опис;Сума;Валюта", "04.10.2026;Поповнення;50.00;EUR"]),
      },
    ]);
    expect(
      (
        await call(s, "POST", `/v1/import/batches/${bank.batchId}/parse`, {
          files: [{ fileId: bank.fileIds[0]!, accountId: cash }],
        })
      ).statusCode,
    ).toBe(200);
    await work(s.householdId);
    expect((await apply(s, bank.batchId)).statusCode).toBe(200);
    // The user's table has only «Моно»: one marked row.
    const batch = await upload(s, [
      {
        name: "tablytsia.csv",
        bytes: text([
          "Дата;Опис;Сума;Валюта;Категорія;Переказ",
          "03.10.2026;На готівку;-50.00;EUR;Переказ;Так",
        ]),
      },
    ]);
    expect(
      (
        await call(s, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
          files: [{ fileId: batch.fileIds[0]!, accountId: mono }],
        })
      ).statusCode,
    ).toBe(200);
    await work(s.householdId);
    expect((await apply(s, batch.batchId)).statusCode).toBe(200);
    expect(await transfersOf(s.householdId)).toBe(0);
    const res = (await result(s, batch.batchId)).json();
    expect(res.followUp.transferProposals.count).toBe(1);
    // The proposal's side is no one-sided transfer (its pair waits for «Підтвердити»).
    expect((await written(s.householdId)).filter((r) => r.one_sided !== null)).toHaveLength(0);
  });

  it("IMP-03@main-flows AC4: a marked row with no candidate, 4 days old or more, is flagged «односторонній переказ» with its table evidence", async () => {
    const b = await applied(["14.10.2026;Моно;На депозит;-100.00;EUR;Переказ;Так"]);
    const [row] = (await written(b.space.householdId)).filter((r) => r.table_transfer);
    expect(row).toBeDefined();
    expect(row!.one_sided).toBe("flagged");
    expect(row!.one_sided_evidence).toEqual(["table-transfer"]);
    expect(row!.transfer_id).toBeNull();
  });

  it("IMP-03@main-flows FR 3: a marked row younger than 4 days is not flagged yet; an unmarked one with the same words is not either", async () => {
    const b = await applied([
      "19.10.2026;Моно;На депозит;-100.00;EUR;Переказ;Так",
      "01.10.2026;Моно;Кава;-7.00;EUR;Кава;",
    ]);
    const rows = await written(b.space.householdId);
    expect(rows.find((r) => r.table_transfer)?.one_sided).toBeNull();
    expect(rows.filter((r) => !r.table_transfer && r.one_sided !== null)).toHaveLength(0);
  });
});

describe("BUD-12@main-flows FR 1 (G6 part 3): the rows of the user's table are not in «До розбору»", () => {
  it("BUD-12@main-flows FR 1: a table row with a category, one without, and a marked transfer row are none of them queued; a statement row is", async () => {
    const s = await newSpace();
    const [mono] = [await account(s), await account(s)] as [string, string];
    const bank = await upload(s, [
      { name: "vypyska.csv", bytes: text(["Дата;Опис;Сума;Валюта", "05.10.2026;Аптека;-12.00;EUR"]) },
    ]);
    await call(s, "POST", `/v1/import/batches/${bank.batchId}/parse`, {
      files: [{ fileId: bank.fileIds[0]!, accountId: mono }],
    });
    await work(s.householdId);
    expect((await apply(s, bank.batchId)).statusCode).toBe(200);
    const b = await applied(
      [
        "03.10.2026;Моно;Кава;-5.00;EUR;Кава;",
        "04.10.2026;Моно;Хліб;-3.00;EUR;;",
        "05.10.2026;Моно;На депозит;-9.00;EUR;Переказ;Так",
      ],
      s,
    );
    const rows = await written(b.space.householdId);
    const table = rows.filter(
      (r) => r.amount.startsWith("-5.") || r.amount.startsWith("-3.") || r.amount.startsWith("-9."),
    );
    expect(table).toHaveLength(3);
    expect(table.every((r) => r.review === null)).toBe(true);
    const statement = rows.find((r) => r.amount.startsWith("-12."));
    expect(statement?.review).toBe("queued");
  });
});

describe("IMP-03@main-flows FR 2, FR 3 (security review #1733): which marked sides the table pairs", () => {
  it("IMP-03@main-flows FR 2: a marked side of an earlier import and a marked side of this import are never recorded as a transfer by the table", async () => {
    const first = await applied(["03.10.2026;Моно;На готівку;-50.00;EUR;Переказ;Так"]);
    const second = await applied(["03.10.2026;Готівка;З Моно;50.00;EUR;Переказ;Так"], first.space);
    expect(await transfersOf(first.space.householdId)).toBe(0);
    const again = await call(second.space, "POST", `/v1/import/batches/${second.batchId}/pairing`, {});
    expect(again.statusCode, again.body).toBe(200);
    expect(await transfersOf(first.space.householdId)).toBe(0);
  });

  it("IMP-03@main-flows FR 2: the marked sides of a batch are read in its own space and in no other", async () => {
    const b = await applied(["19.10.2026;Моно;На депозит;-100.00;EUR;Переказ;Так"]);
    const other = await newSpace();
    const candidates = createTransferCandidates(db.databases.for("transactions"));
    expect(await candidates.tableTransferSides(b.space.householdId, b.batchId, 100)).toHaveLength(1);
    expect(await candidates.tableTransferSides(other.householdId, b.batchId, 100)).toEqual([]);
  });

  it("IMP-03@main-flows FR 3: a side the person dismissed as «Це не переказ» is no candidate — «Шукати пари знову» pairs the one left and never the dismissed one", async () => {
    const b = await applied([
      "03.10.2026;Моно;На готівку;-50.00;EUR;Переказ;Так",
      "03.10.2026;Моно;Ще на готівку;-50.00;EUR;Переказ;Так",
      "03.10.2026;Готівка;З Моно;50.00;EUR;Переказ;Так",
    ]);
    expect(await transfersOf(b.space.householdId)).toBe(0);
    const debits = (await written(b.space.householdId)).filter((r) => r.amount.startsWith("-50"));
    expect(debits).toHaveLength(2);
    const dismissed = debits[1]!;
    const no = await call(b.space, "PUT", `/v1/transactions/${dismissed.id}/one-sided-transfer`, {
      isTransfer: false,
    });
    expect(no.statusCode, no.body).toBe(200);
    const again = await call(b.space, "POST", `/v1/import/batches/${b.batchId}/pairing`, {});
    expect(again.statusCode, again.body).toBe(200);
    expect(await transfersOf(b.space.householdId)).toBe(1);
    const after = await written(b.space.householdId);
    expect(after.find((r) => r.id === dismissed.id)!.transfer_id).toBeNull();
    expect(after.find((r) => r.id === debits[0]!.id)!.transfer_id).not.toBeNull();
  });
});
