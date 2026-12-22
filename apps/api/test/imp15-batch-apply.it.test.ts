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
import { isolatedStatementParser, type StatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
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
 * IMP-15@main-flows FR 4, FR 5, AC2, AC3, AC5, AC6 (G2 part 4), through the real API on a real PostgreSQL: all accounts of
 * a file are one import batch — applied once, rolled back once, the balance and the duplicates checked per account, the
 * transfers between its accounts paired. Every name, number and amount is synthetic; the clock is fixed.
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
/** IMP-15@main-flows FR 4: the last 4 characters of an account's IBAN and of the IBAN pinned to its import setting, by account id. */
const tailsOf = new Map<string, { own: string | null; pinned: string | null }>();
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
  method: "GET" | "POST" | "DELETE",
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

/** What the worker reports as a file's accounts, when a test makes it report too many (a regression or a hostile worker). */
let reportAccounts: number | null = null;

/** The real worker, its answer's accounts replaced by `reportAccounts` of them while a test asks for it. */
function inflated(real: StatementParser): StatementParser {
  return {
    async parse(...args) {
      const parsed = await real.parse(...args);
      if (reportAccounts === null || !parsed.checks.accounts) return parsed;
      const accounts = Array.from({ length: reportAccounts }, (_, i) => ({
        ...parsed.checks.accounts!.accounts[0]!,
        key: `a${i}`,
        name: `Рахунок ${i}`,
      }));
      return { ...parsed, checks: { ...parsed.checks, accounts: { ...parsed.checks.accounts, accounts } } };
    },
  };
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
          parser: inflated(isolatedStatementParser()),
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
            // IMP-15@main-flows FR 4: the tails of the account's IBAN and of the one pinned to its import setting.
            ibanTails: {
              tails: async (_household, accountId) => tailsOf.get(accountId) ?? { own: null, pinned: null },
            },
            reparse: createImportParsePorts({
              files,
              keys,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              accounts,
              parser: isolatedStatementParser(),
            }),
          },
          apply: {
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

/** Three accounts; every account's balances chain on their own (mixed, they would not). */
const FILE = text([
  "Дата;Рахунок;Опис;Сума;Валюта;Залишок",
  "13.10.2026;Моно;Кава;-45.00;EUR;955.00",
  "14.10.2026;Депозит;Відсотки;5.00;EUR;2005.00",
  "15.10.2026;Моно;Аптека;-80.00;EUR;875.00",
  "16.10.2026;Депозит;Відсотки;4.00;EUR;2009.00",
  "17.10.2026;Готівка;Ринок;-20.00;EUR;180.00",
  "18.10.2026;Готівка;Хліб;-10.00;EUR;170.00",
]);

/** The same, the cash account's second balance is 5.00 off. */
const BROKEN = text(FILE.toString("utf8").replace("170.00", "175.00").split("\r\n"));

/** Two accounts named by an IBAN each (shown as «…4821» and «…9999»). */
const IBANS = text([
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.10.2026;UA00 0000 0000 0000 0000 0000 4821;Кава;-5.00;EUR",
  "13.10.2026;UA00 0000 0000 0000 0000 0000 9999;Кава;-5.00;EUR",
  "14.10.2026;UA00 0000 0000 0000 0000 0000 4821;Хліб;-3.00;EUR",
  "14.10.2026;UA00 0000 0000 0000 0000 0000 9999;Хліб;-3.00;EUR",
]);

/** A transfer between two accounts of the file, not marked as one (AC5). */
const TRANSFER = text([
  "Дата;Рахунок;Опис;Сума;Валюта;Залишок",
  "20.10.2026;Моно;Зняття;-50.00;EUR;950.00",
  "20.10.2026;Готівка;Поповнення;50.00;EUR;250.00",
  "21.10.2026;Моно;Кава;-5.00;EUR;945.00",
  "21.10.2026;Готівка;Ринок;-10.00;EUR;240.00",
  "22.10.2026;Моно;Кава;-5.00;EUR;940.00",
  "22.10.2026;Готівка;Хліб;-10.00;EUR;230.00",
]);

/** The same operation of one day in two accounts (a duplicate only within one account). */
const TWINS = text([
  "Дата;Рахунок;Опис;Сума;Валюта",
  "13.10.2026;Моно;Кава;-5.00;EUR",
  "13.10.2026;Готівка;Кава;-5.00;EUR",
  "14.10.2026;Моно;Хліб;-3.00;EUR",
  "14.10.2026;Готівка;Хліб;-3.00;EUR",
  "15.10.2026;Моно;Сік;-2.00;EUR",
  "15.10.2026;Готівка;Сік;-2.00;EUR",
]);

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });
const choose = (fileId: string, account: string, accountId: string) => ({
  kind: "file-account",
  fileId,
  account,
  action: "existing",
  accountId,
});
const skip = (fileId: string, account: string) => ({ kind: "file-account", fileId, account, action: "skip" });
const apply = (space: Space, batchId: string, as?: Parameters<typeof call>[4]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined, as);
const readiness = (space: Space, batchId: string) =>
  call(space, "GET", `/v1/import/batches/${batchId}/readiness`);
const rollback = (space: Space, batchId: string, as?: Parameters<typeof call>[4]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {}, as);
const result = (space: Space, batchId: string) => call(space, "GET", `/v1/import/batches/${batchId}/result`);

/** A space with three accounts (current, EUR) and a batch of `bytes` parsed, no account decided yet. */
async function parsed(bytes: Buffer, space?: Space) {
  const s = space ?? (await newSpace());
  const [mono, cash, deposit] = [await account(s), await account(s), await account(s)] as [
    string,
    string,
    string,
  ];
  const batch = await upload(s, [{ name: "rakhunky.csv", bytes }]);
  const started = await call(s, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(s.householdId);
  return { space: s, batchId: batch.batchId, file: batch.fileIds[0]!, mono, cash, deposit };
}

/** The decisions that send «Моно», «Готівка» and «Депозит» (a0, a1, a2 by the file's order) to the accounts. */
const allThree = (b: Awaited<ReturnType<typeof parsed>>, order: readonly [string, string, string]) => [
  choose(b.file, "a0", order[0]),
  choose(b.file, "a1", order[1]),
  choose(b.file, "a2", order[2]),
];

/** Every transaction of the space written by an import: its account, batch, rollback and transfer. */
async function written(householdId: string) {
  return (
    await db.owner.query<{
      account_id: string;
      batch: string | null;
      rolled_back: boolean;
      transfer_id: string | null;
      amount: string;
    }>(
      `SELECT account_id, import_batch_id AS batch, rolled_back_at IS NOT NULL AS rolled_back, transfer_id,
              amount::text AS amount
         FROM transactions.transactions WHERE household_id = $1 AND import_batch_id IS NOT NULL
        ORDER BY occurred_on, id`,
      [householdId],
    )
  ).rows;
}

describe("IMP-15@main-flows AC2, FR 4: one batch for all accounts of a file, each account reconciled on its own", () => {
  it("IMP-15@main-flows AC2: every account of the file is «Це мій наявний» — one batch, each account's balances reconciled separately, all rows written", async () => {
    const b = await parsed(FILE);
    const ready = await readiness(b.space, b.batchId);
    expect(ready.statusCode, ready.body).toBe(200);
    // Not yet: the accounts are undecided — but no balance question is open for the mixed balances of the three accounts.
    expect(JSON.stringify(ready.json())).not.toContain("checksum-mismatch");
    expect((await decide(b.space, b.batchId, allThree(b, [b.mono, b.deposit, b.cash]))).statusCode).toBe(200);
    expect((await readiness(b.space, b.batchId)).json()).toMatchObject({ ready: true, refusals: [] });
    const done = await apply(b.space, b.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().result.counts).toMatchObject({ import: 6 });
    const all = await written(b.space.householdId);
    expect(all).toHaveLength(6);
    expect(new Set(all.map((r) => r.batch))).toEqual(new Set([b.batchId]));
    expect(new Set(all.map((r) => r.account_id))).toEqual(new Set([b.mono, b.deposit, b.cash]));
    expect((await result(b.space, b.batchId)).json()).toMatchObject({ batch: { state: "applied" } });
  });

  it("IMP-15@main-flows FR 4: a balance that does not add up in one account is only a warning naming that account (owner decision 2026-12-18, «6. в»); the batch applies with no choice", async () => {
    const b = await parsed(BROKEN);
    await decide(b.space, b.batchId, allThree(b, [b.mono, b.deposit, b.cash]));
    const ready = await readiness(b.space, b.batchId);
    expect(ready.json()).toMatchObject({
      ready: true,
      refusals: [],
      files: [
        {
          fileId: b.file,
          balanceWarnings: [{ key: "a2", name: "Готівка", difference: "5.00", row: 7, breaks: 1 }],
        },
      ],
    });
    const done = await apply(b.space, b.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(await written(b.space.householdId)).toHaveLength(6);
  });

  it("IMP-15@main-flows FR 4: the same operation in two accounts of one file is no duplicate; imported again, each account's rows are duplicates of its own", async () => {
    const first = await parsed(TWINS);
    await decide(first.space, first.batchId, [
      choose(first.file, "a0", first.mono),
      choose(first.file, "a1", first.cash),
    ]);
    const one = await apply(first.space, first.batchId);
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json().result.counts).toMatchObject({ import: 6, duplicate: 0 });
    // Again, into the same two accounts, as a new batch of the same space.
    const batch = await upload(first.space, [{ name: "znovu.csv", bytes: TWINS }]);
    await call(first.space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
      files: batch.fileIds.map((fileId) => ({ fileId })),
    });
    await work(first.space.householdId);
    await decide(first.space, batch.batchId, [
      choose(batch.fileIds[0]!, "a0", first.mono),
      choose(batch.fileIds[0]!, "a1", first.cash),
    ]);
    const two = await apply(first.space, batch.batchId);
    expect(two.statusCode, two.body).toBe(200);
    expect(two.json().result.counts).toMatchObject({ import: 0 });
    expect((await written(first.space.householdId)).length).toBe(6);
  });
});

describe("IMP-15@main-flows AC3: an account that is not in the space is skipped", () => {
  it("IMP-15@main-flows AC3: «Пропустити» for one account — only the others are written and the result counts the skipped rows", async () => {
    const b = await parsed(FILE);
    await decide(b.space, b.batchId, [
      choose(b.file, "a0", b.mono),
      choose(b.file, "a1", b.deposit),
      skip(b.file, "a2"),
    ]);
    const done = await apply(b.space, b.batchId);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().result.counts).toMatchObject({ import: 4, excluded: 2 });
    const all = await written(b.space.householdId);
    expect(new Set(all.map((r) => r.account_id))).toEqual(new Set([b.mono, b.deposit]));
    expect((await result(b.space, b.batchId)).json().result.counts).toMatchObject({ excluded: 2 });
  });

  it("IMP-15@main-flows AC3: a mismatch in the skipped account does not block the batch", async () => {
    const b = await parsed(BROKEN);
    // «Готівка» (a2) carries the broken balance: skipped, it is no part of the batch.
    await decide(b.space, b.batchId, [
      choose(b.file, "a0", b.mono),
      choose(b.file, "a1", b.deposit),
      skip(b.file, "a2"),
    ]);
    expect((await readiness(b.space, b.batchId)).json()).toMatchObject({ ready: true });
    expect((await apply(b.space, b.batchId)).statusCode).toBe(200);
    expect(await written(b.space.householdId)).toHaveLength(4);
  });
});

describe("IMP-15@main-flows FR 5, AC5: transfers between accounts of the same file", () => {
  it("IMP-15@main-flows FR 5: a −50 in one account and a +50 in another of the same file are offered as a pair", async () => {
    const b = await parsed(TRANSFER);
    await decide(b.space, b.batchId, [choose(b.file, "a0", b.mono), choose(b.file, "a1", b.cash)]);
    expect((await apply(b.space, b.batchId)).statusCode).toBe(200);
    const res = await result(b.space, b.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().followUp.transferProposals.count).toBeGreaterThanOrEqual(1);
  });

  it("IMP-15@main-flows AC5: a transfer that is not marked in the file is not recorded as one — it waits in «Пари»", async () => {
    const b = await parsed(TRANSFER);
    await decide(b.space, b.batchId, [choose(b.file, "a0", b.mono), choose(b.file, "a1", b.cash)]);
    expect((await apply(b.space, b.batchId)).statusCode).toBe(200);
    const all = await written(b.space.householdId);
    expect(all).toHaveLength(6);
    expect(all.every((r) => r.transfer_id === null)).toBe(true);
    // «Пари · N»: the pair is a proposal for the person, not a transfer.
    expect((await result(b.space, b.batchId)).json().followUp.transferProposals.count).toBeGreaterThanOrEqual(
      1,
    );
  });
});

describe("IMP-15@main-flows AC6: the batch is applied and undone once, for all its accounts", () => {
  it("IMP-15@main-flows AC6: one «Відкотити» takes every account's transactions out; asked again or twice at once it is the same result", async () => {
    const b = await parsed(FILE);
    await decide(b.space, b.batchId, allThree(b, [b.mono, b.deposit, b.cash]));
    expect((await apply(b.space, b.batchId)).statusCode).toBe(200);
    const [x, y] = await Promise.all([rollback(b.space, b.batchId), rollback(b.space, b.batchId)]);
    expect(x.statusCode, x.body).toBe(200);
    expect(y.statusCode, y.body).toBe(200);
    expect([x.json().first, y.json().first].sort()).toEqual([false, true]);
    expect(x.json().rollback.counts).toMatchObject({ rolledBack: 6, kept: 0 });
    expect(y.json().rollback.counts).toEqual(x.json().rollback.counts);
    const all = await written(b.space.householdId);
    expect(all).toHaveLength(6);
    expect(all.every((r) => r.rolled_back)).toBe(true);
    expect(new Set(all.map((r) => r.account_id)).size).toBe(3);
    const again = await rollback(b.space, b.batchId);
    expect(again.json()).toMatchObject({ first: false, rollback: { counts: { rolledBack: 6 } } });
    const reversals = await db.owner.query<{ n: number }>(
      "SELECT count(reverses_entry_id)::int AS n FROM ledger.entries WHERE household_id = $1",
      [b.space.householdId],
    );
    expect(reversals.rows[0]!.n).toBe(6);
  });

  it("IMP-15@main-flows FR 4: two applies of one batch at once write every account's rows once and return one result", async () => {
    const b = await parsed(FILE);
    await decide(b.space, b.batchId, allThree(b, [b.mono, b.deposit, b.cash]));
    const [x, y] = await Promise.all([apply(b.space, b.batchId), apply(b.space, b.batchId)]);
    expect(x.statusCode, x.body).toBe(200);
    expect(y.statusCode, y.body).toBe(200);
    expect([x.json().first, y.json().first].sort()).toEqual([false, true]);
    expect(x.json().result).toEqual(y.json().result);
    expect(await written(b.space.householdId)).toHaveLength(6);
    const third = await apply(b.space, b.batchId);
    expect(third.json()).toMatchObject({ first: false, result: { counts: { import: 6 } } });
    expect(await written(b.space.householdId)).toHaveLength(6);
  });

  it("IMP-15@main-flows FR 4: another space's batch is 404 on readiness, apply and rollback; a scoped member is not let in", async () => {
    const b = await parsed(FILE);
    await decide(b.space, b.batchId, allThree(b, [b.mono, b.deposit, b.cash]));
    const stranger = await newSpace();
    for (const res of [
      await readiness(stranger, b.batchId),
      await apply(stranger, b.batchId),
      await rollback(stranger, b.batchId),
    ])
      expect(res.statusCode, res.body).toBe(404);
    const scoped = { role: "editor", scoped: true } as const;
    expect((await readiness(b.space, b.batchId)).statusCode).toBe(200);
    expect(
      (await call(b.space, "GET", `/v1/import/batches/${b.batchId}/readiness`, undefined, scoped)).statusCode,
    ).toBe(404);
    for (const res of [await apply(b.space, b.batchId, scoped), await rollback(b.space, b.batchId, scoped)])
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(403);
    expect(await written(b.space.householdId)).toEqual([]);
  });
});

describe("IMP-15@main-flows FR 4: more than 200 accounts in a file", () => {
  it("IMP-15@main-flows FR 4: a file the worker reports with 201 accounts is refused with its own code; 200 are taken", async () => {
    try {
      reportAccounts = 201;
      const too = await parsed(TWINS);
      const view = await call(too.space, "GET", `/v1/import/batches/${too.batchId}/parse`);
      expect(view.statusCode, view.body).toBe(200);
      expect(view.json().files[0]).toMatchObject({ state: "failed", refusal: { code: "TOO_MANY_ACCOUNTS" } });
      expect(view.json().files[0].refusal.message.en).toContain("200 accounts");
      reportAccounts = 200;
      const ok = await parsed(TWINS);
      const step200 = await call(ok.space, "GET", `/v1/import/batches/${ok.batchId}/accounts`);
      expect(step200.json().accounts).toHaveLength(200);
    } finally {
      reportAccounts = null;
    }
  });
});

describe("IMP-15@main-flows FR 4: the IBAN of an account of a file with several accounts", () => {
  it("IMP-15@main-flows FR 4: an account whose IBAN is another one is refused for that file account; the account's own IBAN first, the pinned one when it has none, nothing when neither", async () => {
    const b = await parsed(IBANS);
    const names = (await call(b.space, "GET", `/v1/import/batches/${b.batchId}/accounts`)).json()
      .accounts as {
      name: string;
    }[];
    expect(names.map((n) => n.name).sort()).toEqual(["...4821", "...9999"]);
    // The own IBAN differs: refused, whatever the pin says.
    tailsOf.set(b.mono, { own: "1190", pinned: "4821" });
    const refused = await decide(b.space, b.batchId, [choose(b.file, "a0", b.mono)]);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(JSON.stringify(refused.json())).toContain("ACCOUNT_IBAN_MISMATCH");
    // The own IBAN equals the file's: accepted.
    tailsOf.set(b.mono, { own: "4821", pinned: "1190" });
    expect((await decide(b.space, b.batchId, [choose(b.file, "a0", b.mono)])).statusCode).toBe(200);
    // No own IBAN: the pinned one decides.
    tailsOf.set(b.cash, { own: null, pinned: "1190" });
    expect((await decide(b.space, b.batchId, [choose(b.file, "a1", b.cash)])).statusCode).toBe(422);
    tailsOf.set(b.cash, { own: null, pinned: "9999" });
    expect((await decide(b.space, b.batchId, [choose(b.file, "a1", b.cash)])).statusCode).toBe(200);
    // Neither: nothing to compare.
    tailsOf.set(b.deposit, { own: null, pinned: null });
    expect((await decide(b.space, b.batchId, [choose(b.file, "a1", b.deposit)])).statusCode).toBe(200);
  });
});

describe("IMP-15@main-flows FR 4: a re-parse of a file with several accounts", () => {
  it("IMP-15@main-flows FR 4: read again, each account is still reconciled on its own — the warning names the account, the mixed balances never warn", async () => {
    const b = await parsed(BROKEN);
    const again = await call(b.space, "POST", `/v1/import/batches/${b.batchId}/files/${b.file}/reparse`, {
      recipe: { schemaVersion: 1, file: { delimiter: ";" } },
      confirmed: true,
      formatChangeReviewed: true,
    });
    expect(again.statusCode, again.body).toBe(200);
    await decide(b.space, b.batchId, allThree(b, [b.mono, b.deposit, b.cash]));
    const ready = (await readiness(b.space, b.batchId)).json();
    // One warning, the account's own: no file-level mismatch of the three accounts' mixed balances, nothing blocks.
    expect(ready).toMatchObject({ ready: true, refusals: [] });
    expect(ready.files[0].balanceWarnings).toEqual([
      { key: "a2", name: "Готівка", difference: "5.00", row: 7, breaks: 1 },
    ]);
  });
});
