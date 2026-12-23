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
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createBudgetTransactions,
  createImportedTransactions,
  createOneSidedFlagging,
  createTransactionsServices,
  createTransferCandidates,
  createTransferMarking,
} from "../src/modules/transactions/index.ts";
import {
  createRefundPairLookup,
  createCardPaymentTransfers,
  type CardPaymentTransfers,
  createTransferMatchingServices,
  type OneSidedDeps,
} from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-03@poc AC15 (FR 15 exception), through the real API on a real PostgreSQL and a real import batch: a line
 * «Zahlungseingang» +600,00 EUR in a credit card's statement naming the IBAN of a current account of the same space —
 * once the batch is applied it is marked «Це переказ» at once (neither income nor expense), with an audit entry of the
 * automatic decision. The accounts module is the test's port; every name, number and amount is synthetic; the clock is
 * fixed.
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

interface Transaction {
  id: string;
  type: string;
  transfer: { id: string; side: string; counterpartId: string } | null;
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

function call(space: Space, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) {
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

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** A clean statement: opening, rows, closing — its figures agree. */
function statement(opening: string, rows: readonly [string, string, string][], closing: string): Buffer {
  return text([
    `Вхідний залишок:;${opening} EUR`,
    "Дата;Сума;Опис",
    ...rows.map((r) => r.join(";")),
    `Кінцевий залишок:;${closing} EUR`,
  ]);
}

interface Part {
  readonly name: string;
  readonly bytes: Buffer;
  readonly account: string;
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

/** A batch of these files, each parsed for its account, then applied. */
async function imported(space: Space, parts: readonly Part[]) {
  const batch = await upload(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId, i) => ({ fileId, accountId: parts[i]!.account })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  const applied = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`);
  expect(applied.statusCode, applied.body).toBe(200);
  return { batchId: batch.batchId, applied };
}

/** The space's transactions of `accountId`, oldest first. */
async function rows(householdId: string, accountId: string) {
  return (
    await db.owner.query<{ id: string; transfer_id: string | null; batch: string | null }>(
      `SELECT id, transfer_id, import_batch_id AS batch FROM transactions.transactions
        WHERE household_id = $1 AND account_id = $2 ORDER BY occurred_on, id`,
      [householdId, accountId],
    )
  ).rows;
}

const get = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json() as Transaction;

/** The budget's read as main.ts wires it: the counted rows of October (expenses and income; transfers are not). */
const budget = async (householdId: string, accountIds: string[]) =>
  (
    await createBudgetTransactions(db.databases.for("transactions"), {
      feeCategory: async () => null,
    }).inPeriod(householdId, accountIds, "2026-10-01", "2026-10-31")
  ).map((r) => [r.accountId, r.amount.toDecimalString()]);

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
    flag: (h, actor, items) =>
      createOneSidedFlagging(db.databases.for("transactions"), { accounts, ledger, audit }).flag(
        h,
        actor,
        items,
      ),
    today: async () => "2026-10-20",
  };
  cardPayments = createCardPaymentTransfers({
    candidates: createTransferCandidates(db.databases.for("transactions")),
    texts: (householdId, ids) =>
      createTransferCandidates(db.databases.for("transactions")).pairingTexts(householdId, ids),
    rates,
    cards: async (householdId, ids) =>
      new Set(ids.filter((id) => accountsOf.get(`${householdId}/${id}`)?.kind === "credit-card")),
    enabled: (householdId) => isEnabled(householdId, "transactions.transfers"),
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
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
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

beforeEach(() => off.clear());

const IBAN = "UA213223130000026007233566001";

/** +600,00 EUR on the card on the 15th, the line naming `reference`. */
const zahlungseingang = (card: string, reference: string): Part => ({
  name: "kartka.csv",
  account: card,
  bytes: statement("-1500.00", [["15.10.2026", "600.00", `Zahlungseingang ${reference}`]], "-900.00"),
});

describe("IMP-03@poc AC15: a card payment naming an own account's IBAN is a transfer at once", () => {
  it("IMP-03@poc AC15: «Zahlungseingang» +600,00 EUR with the IBAN of a current account of the space — once the batch is applied, marked «Це переказ», out of income, an audit entry of the automatic decision without the number (category «Переказ» not verified: a marked one-sided transfer has no category id, its «Переказ» is the `marked` state)", async () => {
    const space = await newSpace();
    await account(space, "current", IBAN);
    const card = await account(space, "credit-card");
    await imported(space, [zahlungseingang(card, IBAN.replace(/(.{4})/g, "$1 ").trim())]);
    const [line] = await rows(space.householdId, card);
    expect(await get(space, line!.id)).toMatchObject({
      type: "income",
      transfer: null,
      oneSidedTransfer: { state: "marked", evidence: ["card-payment", "own-account-number"] },
    });
    expect(await budget(space.householdId, [card])).toEqual([]);
    const entries = JSON.stringify(
      await audit.entriesFor(space.householdId, { type: "transactions.transaction", id: line!.id }),
    );
    expect(entries).toContain("own-account-number");
    expect(entries).not.toContain("3223130000026007233566001");
  });

  it("IMP-03@poc AC15: the IBAN of another space's account, or none, leaves the line an income flagged «платіж на картку»", async () => {
    const other = await newSpace();
    await account(other, "current", IBAN);
    const space = await newSpace();
    const card = await account(space, "credit-card");
    await imported(space, [zahlungseingang(card, IBAN)]);
    const [line] = await rows(space.householdId, card);
    expect(await get(space, line!.id)).toMatchObject({
      oneSidedTransfer: { state: "flagged", evidence: ["card-payment"] },
    });
    expect(await budget(space.householdId, [card])).toEqual([[card, "600"]]);
  });

  it("IMP-03@poc FR 15 (full number only, owner decision 2026-11-30 item 8 (б)): a foreign IBAN with the same last 4 characters as an own account is flagged for review, never marked", async () => {
    const space = await newSpace();
    await account(space, "current", IBAN);
    const card = await account(space, "credit-card");
    const foreign = "DE89370400440532013000".slice(0, 18) + IBAN.slice(-4);
    await imported(space, [zahlungseingang(card, foreign)]);
    const [line] = await rows(space.householdId, card);
    expect(await get(space, line!.id)).toMatchObject({
      type: "income",
      transfer: null,
      oneSidedTransfer: { state: "flagged", evidence: ["card-payment"] },
    });
    expect(await budget(space.householdId, [card])).toEqual([[card, "600"]]);
  });
});
