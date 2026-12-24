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
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createBudgetTransactions,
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
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-03@poc FR 16, AC12, through the real API on a real PostgreSQL and a real import batch: the pairing after the apply
 * (card payments from an own account marked, then one-sided transfers flagged; transfer-matching `pairAfterImport`)
 * fails — by a failure injected into the module's own ports (`fail`) — after the write committed. The apply stands (the
 * transactions are there, the batch «застосовано»), the failure is on the batch's result and in its audit log, and
 * «Шукати пари знову» (`POST /v1/import/batches/{id}/pairing`) runs it again for that batch. The accounts module is the
 * test's port; every name, number and amount is synthetic; the clock is fixed.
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
/** The steps of the pairing that fail now: `start` (its first read, before any mark) and `flag` (the one-sided flags). */
const fail = new Set<"start" | "flag">();
class InjectedFailure extends Error {}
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
    flag: async (h, actor, items) => {
      if (fail.has("flag")) throw new InjectedFailure("flag");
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
      if (fail.has("start")) throw new InjectedFailure("start");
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
  fail.clear();
});

/** +600,00 EUR on the card on the 15th: a card payment without a source — after a good pairing, flagged one-sided. */
const payment = (card: string): Part => ({
  name: "kartka.csv",
  account: card,
  bytes: statement("-1500.00", [["15.10.2026", "600.00", "Payment received - thank you"]], "-900.00"),
});

const result = (space: Space, batchId: string) => call(space, "GET", `/v1/import/batches/${batchId}/result`);
const searchAgain = (space: Space, batchId: string, as?: Parameters<typeof call>[4]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/pairing`, undefined, as);

/** The batch's audit changes of the pairing's outcome, oldest first. */
async function pairingAudit(space: Space, batchId: string) {
  const entries = await audit.entriesFor(space.householdId, { type: "import-sessions.batch", id: batchId });
  return entries
    .slice()
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))
    .flatMap((e) =>
      e.changes
        .filter((c) => c.field === "pairing")
        .map((c) => ({ actor: e.actorId, before: c.before, after: c.after })),
    );
}

/** A space with a card whose statement was imported while the pairing step `step` failed. */
async function failedImport(step: "start" | "flag") {
  const space = await newSpace();
  await account(space, "current");
  const card = await account(space, "credit-card");
  fail.add(step);
  const { batchId, applied } = await imported(space, [payment(card)]);
  fail.clear();
  return { space, card, batchId, applied };
}

describe("IMP-03@poc FR 16: the pairing after the apply runs after the write; its failure never undoes the apply", () => {
  it("IMP-03@poc FR 16: the one-sided flags fail after the write — the apply answers 200 and stands (the batch «застосовано», its transaction written and counted), the failure is in the batch's audit log by the person who applied", async () => {
    const { space, card, batchId, applied } = await failedImport("flag");
    expect(applied.json()).toMatchObject({ first: true, batch: { state: "applied" } });
    const [line, ...more] = await rows(space.householdId, card);
    expect(more).toEqual([]);
    expect(line!.batch).toBe(batchId);
    // Not flagged: the failed step never ran; the line is an income in the budget as any applied row.
    expect(await get(space, line!.id)).toMatchObject({ type: "income", oneSidedTransfer: null });
    expect(await budget(space.householdId, [card])).toEqual([[card, "600"]]);
    expect(await pairingAudit(space, batchId)).toEqual([
      { actor: space.accountId, before: null, after: "failed" },
    ]);
  });

  it("IMP-03@poc FR 16: a failure at the pairing's first step (before any mark) is recorded the same way, and the apply repeated returns the stored result without pairing again", async () => {
    const { space, batchId } = await failedImport("start");
    const again = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ first: false });
    expect((await result(space, batchId)).json()).toMatchObject({ followUp: { pairingFailed: true } });
    expect(await pairingAudit(space, batchId)).toEqual([
      { actor: space.accountId, before: null, after: "failed" },
    ]);
  });

  it("IMP-03@poc FR 16: a pairing that succeeds records nothing — `pairingFailed` false, no audit change of the pairing, the line flagged", async () => {
    const space = await newSpace();
    const card = await account(space, "credit-card");
    const { batchId } = await imported(space, [payment(card)]);
    expect((await result(space, batchId)).json()).toMatchObject({ followUp: { pairingFailed: false } });
    expect(await pairingAudit(space, batchId)).toEqual([]);
    const [line] = await rows(space.householdId, card);
    expect(await get(space, line!.id)).toMatchObject({ oneSidedTransfer: { state: "flagged" } });
  });
});

describe("IMP-03@poc AC12: after a failed pairing the result keeps the apply and offers the pair search again", () => {
  it("IMP-03@poc AC12: the result opened after the failure shows the apply kept (counts, «застосовано») with `pairingFailed: true`; «Шукати пари знову» runs the pairing for the batch — the line flagged, the failure cleared with an audit entry, the result `pairingFailed: false`", async () => {
    const { space, card, batchId } = await failedImport("flag");
    const opened = await result(space, batchId);
    expect(opened.statusCode, opened.body).toBe(200);
    expect(opened.json()).toMatchObject({
      batch: { state: "applied" },
      result: { counts: { import: 1 } },
      followUp: { pairingFailed: true },
    });

    const searched = await searchAgain(space, batchId);
    expect(searched.statusCode, searched.body).toBe(200);
    expect(searched.json()).toEqual({ pairingFailed: false });
    const [line] = await rows(space.householdId, card);
    expect(await get(space, line!.id)).toMatchObject({
      oneSidedTransfer: { state: "flagged", evidence: ["card-payment"] },
    });
    expect((await result(space, batchId)).json()).toMatchObject({ followUp: { pairingFailed: false } });
    expect(await pairingAudit(space, batchId)).toEqual([
      { actor: space.accountId, before: null, after: "failed" },
      { actor: space.accountId, before: "failed", after: "done" },
    ]);
  });

  it("IMP-03@poc AC12 (two at once): two «Шукати пари знову» of the same batch at the same time — both 200, the line flagged once (one flag audit entry), the failure cleared once", async () => {
    const { space, card, batchId } = await failedImport("flag");
    const both = await Promise.all([searchAgain(space, batchId), searchAgain(space, batchId)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(both.map((r) => r.json())).toEqual([{ pairingFailed: false }, { pairingFailed: false }]);
    const [line] = await rows(space.householdId, card);
    expect(await get(space, line!.id)).toMatchObject({ oneSidedTransfer: { state: "flagged" } });
    const flags = (
      await audit.entriesFor(space.householdId, { type: "transactions.transaction", id: line!.id })
    ).filter((e) => JSON.stringify(e.changes).includes("card-payment"));
    expect(flags).toHaveLength(1);
    expect(await pairingAudit(space, batchId)).toEqual([
      { actor: space.accountId, before: null, after: "failed" },
      { actor: space.accountId, before: "failed", after: "done" },
    ]);
  });

  it("IMP-03@poc AC12 (five at once, a card payment): five «Шукати пари знову» of a batch with a card payment from an own account at the same time — one transfer of both sides, the budget counts neither side, the failure cleared once", async () => {
    const space = await newSpace();
    const current = await account(space, "current");
    const card = await account(space, "credit-card");
    fail.add("start");
    const { batchId } = await imported(space, [
      {
        name: "rakhunok.csv",
        account: current,
        bytes: statement("5000.00", [["15.10.2026", "-600.00", "Card repayment"]], "4400.00"),
      },
      payment(card),
    ]);
    fail.clear();
    expect((await rows(space.householdId, current))[0]!.transfer_id).toBeNull();
    const all = await Promise.all(Array.from({ length: 5 }, () => searchAgain(space, batchId)));
    expect(all.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    const [outflow] = await rows(space.householdId, current);
    const [inflow] = await rows(space.householdId, card);
    expect(outflow!.transfer_id).not.toBeNull();
    expect(inflow!.transfer_id).toBe(outflow!.transfer_id);
    const transfers = await db.owner.query<{ n: number }>(
      `SELECT count(DISTINCT transfer_id)::int AS n FROM transactions.transactions
        WHERE household_id = $1 AND transfer_id IS NOT NULL`,
      [space.householdId],
    );
    expect(transfers.rows[0]!.n).toBe(1);
    expect(await budget(space.householdId, [current, card])).toEqual([]);
    expect(await pairingAudit(space, batchId)).toEqual([
      { actor: space.accountId, before: null, after: "failed" },
      { actor: space.accountId, before: "failed", after: "done" },
    ]);
  });

  it("IMP-03@poc AC12: the search failing again answers 200 `pairingFailed: true`, the apply still stands and the offer stays", async () => {
    const { space, card, batchId } = await failedImport("flag");
    fail.add("flag");
    const searched = await searchAgain(space, batchId);
    expect(searched.statusCode, searched.body).toBe(200);
    expect(searched.json()).toEqual({ pairingFailed: true });
    expect(await rows(space.householdId, card)).toHaveLength(1);
    expect((await result(space, batchId)).json()).toMatchObject({
      batch: { state: "applied" },
      followUp: { pairingFailed: true },
    });
    expect((await pairingAudit(space, batchId)).map((c) => c.after)).toEqual(["failed", "failed"]);
  });

  it("IMP-03@poc AC12 (permissions): «Шукати пари знову» on another space's batch is 404 and runs nothing; a viewer and a scoped member — 403 (as the apply); the failure stays recorded", async () => {
    const { space, card, batchId } = await failedImport("flag");
    const other = await newSpace();
    const foreign = await searchAgain(other, batchId);
    expect(foreign.statusCode, foreign.body).toBe(404);
    expect(leakText(foreign.body)).not.toContain(batchId);
    expect(leakText(foreign.body)).not.toContain("pairingFailed");
    const viewer = await searchAgain(space, batchId, { role: "viewer" });
    expect(viewer.statusCode, viewer.body).toBe(403);
    const scoped = await searchAgain(space, batchId, { role: "editor", scoped: true });
    expect(scoped.statusCode, scoped.body).toBe(403);
    // Nothing ran: the line is still not flagged and the failure is still offered.
    const [line] = await rows(space.householdId, card);
    expect(await get(space, line!.id)).toMatchObject({ oneSidedTransfer: null });
    expect((await result(space, batchId)).json()).toMatchObject({ followUp: { pairingFailed: true } });
    expect(await pairingAudit(space, batchId)).toHaveLength(1);
  });

  it("IMP-03@poc AC12: a batch not applied yet, or rolled back, is 409 — nothing is paired", async () => {
    const space = await newSpace();
    const created = await call(space, "POST", "/v1/import/batches", {});
    const fresh = await searchAgain(space, created.json().id as string);
    expect(fresh.statusCode, fresh.body).toBe(409);
    expect(fresh.json()).toMatchObject({ code: "BATCH_STATE_CONFLICT" });

    const failed = await failedImport("flag");
    const rolled = await call(failed.space, "POST", `/v1/import/batches/${failed.batchId}/rollback`, {});
    expect(rolled.statusCode, rolled.body).toBe(200);
    const after = await searchAgain(failed.space, failed.batchId);
    expect(after.statusCode, after.body).toBe(409);
    expect(await pairingAudit(failed.space, failed.batchId)).toHaveLength(1);
  });
});
