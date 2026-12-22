import { randomBytes, randomUUID } from "node:crypto";
import { exchangeRate } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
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
  createCounterpartyAccounts,
  createOneSidedFlagging,
  createTransactionsServices,
  createTransferCandidates,
  createTransferMarking,
} from "../src/modules/transactions/index.ts";
import {
  createCardPaymentTransfers,
  createTransferMatchingServices,
  type OneSidedDeps,
} from "../src/modules/transfer-matching/index.ts";
import { importedTransactionsFor } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-03@import FR 26 (AC30–AC32) and FR 12, through the real API on a real PostgreSQL and real import batches: the
 * counterparty's full IBAN from a statement, kept sealed with its hash (IMP-01@import FR 24), is evidence of a transfer to
 * the account of the same space with that IBAN. Module accounts is the test's port; every name, number and amount is
 * synthetic; the clock is fixed.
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

/** An account of the space in `currency` — with its number kept when `iban` is given — and its journal account opened. */
async function account(
  space: Space,
  iban?: string,
  currency = "EUR",
  kind: "current" | "credit-card" = "current",
): Promise<string> {
  const id = randomUUID();
  if (iban) numbersOf.set(`${space.householdId}/${id}`, iban);
  const sub = { subaccountId: randomUUID(), currency, ledgerAccountId: randomUUID() };
  accountsOf.set(`${space.householdId}/${id}`, { accountId: id, kind, status: "active", subaccounts: [sub] });
  await ledger.openAccount(
    space.householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: kind === "credit-card" ? "liability" : "asset", currency, id: sub.ledgerAccountId },
  );
  return id;
}

function call(
  space: Space,
  method: "GET" | "POST" | "DELETE",
  url: string,
  body?: unknown,
  as: { role?: "owner" | "admin" | "editor" | "viewer" | "advisor"; scoped?: boolean } = {},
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

/** A clean statement of one line: date, amount, the counterparty's cell and the description; its figures agree. */
function statement(
  account: string,
  [date, amount, counterparty]: readonly [string, string, string],
  currency = "EUR",
  description = "Синтетичний рядок",
): Part {
  return {
    name: "vypyska.csv",
    account,
    bytes: text([
      `Вхідний залишок:;10000.00 ${currency}`,
      "Дата;Сума;Контрагент;Опис",
      [date, amount, counterparty, description].join(";"),
      `Кінцевий залишок:;${(10000 + Number(amount)).toFixed(2)} ${currency}`,
    ]),
  };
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
  // 1 EUR = 40 UAH, whichever way it is asked.
  const rates = async (requests: readonly { from: string; to: string; date: string }[]) =>
    requests.map((r) =>
      exchangeRate({
        base: r.from,
        quote: r.to,
        rate: r.from === "EUR" ? "40" : "0.025",
        date: r.date,
        source: "NBU",
      }),
    );
  const counterparts = createCounterpartyAccounts(db.databases.for("transactions"), keys);
  const numbers = async (h: string) =>
    [...numbersOf]
      .filter(([k]) => k.startsWith(`${h}/`))
      .map(([k, full]) => ({ accountId: k.slice(h.length + 1), last4: full.slice(-4), full }));
  // As main.ts wires it.
  const ibanAccounts = (h: string, ids: readonly string[]) => counterparts.named(h, ids, () => numbers(h));
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const oneSided: OneSidedDeps = {
    singles: (h, limit) => candidates.singles(h, limit),
    oneSided: (h, limit) => candidates.oneSided(h, limit),
    confirmed: (h, limit) => candidates.confirmed(h, limit),
    cards: async (h, ids) =>
      new Set(ids.filter((id) => accountsOf.get(`${h}/${id}`)?.kind === "credit-card")),
    ownNumbers: numbers,
    flag: (h, actor, items) =>
      createOneSidedFlagging(db.databases.for("transactions"), { accounts, ledger, audit }).flag(
        h,
        actor,
        items,
      ),
    today: async () => "2026-10-20",
  };
  const cardPayments = createCardPaymentTransfers({
    ibanAccounts,
    candidates: createTransferCandidates(db.databases.for("transactions")),
    texts: (householdId, ids) =>
      createTransferCandidates(db.databases.for("transactions")).pairingTexts(householdId, ids),
    rates,
    cards: async (householdId, ids) =>
      new Set(ids.filter((id) => accountsOf.get(`${householdId}/${id}`)?.kind === "credit-card")),
    enabled: async () => true,
    oneSided,
    mark: (householdId, actor, outflowId, inflowId) =>
      createTransferMarking(db.databases.for("transactions"), {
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
        flags: fakeFlags(),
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
          flags: fakeFlags(),
          rates,
          duplicates: createDuplicateCheck(),
          cardPayments,
        }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates,
          ibanAccounts,
          oneSided,
        }),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: importedTransactionsFor({
              databases: db.databases,
              audit,
              now: clock.now,
              accounts,
              keys,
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

const IBAN_B = "GB82WEST12345698765432";
/** Another IBAN with the same last 4 characters as `IBAN_B`. */
const SAME_TAIL = "DE89370400440532015432";
const DIGITS = IBAN_B.slice(8);

/** A debit of 500,00 naming `reference` on A, +`received` on B the next day — two batches, A's first. */
async function pairOfBatches(
  reference: string,
  iban = IBAN_B,
  currency = "EUR",
  received = "500.00",
  on = "06.10.2026",
) {
  const space = await newSpace();
  const a = await account(space);
  const b = await account(space, iban, currency);
  const first = await imported(space, [statement(a, ["05.10.2026", "-500.00", reference])]);
  await imported(space, [statement(b, [on, received, "Синтетична Особа"], currency)]);
  const [out] = await rows(space.householdId, a);
  const [into] = await rows(space.householdId, b);
  return { space, a, b, out: out!.id, into: into!.id, batchId: first.batchId };
}

interface Proposal {
  outflow: { transactionId: string };
  inflow: { transactionId: string };
  score: number;
  evidence: { code: string }[];
}

const proposals = async (space: Space, as: Parameters<typeof call>[4] = {}) =>
  call(space, "GET", "/v1/transfer-proposals", undefined, as);
const codes = async (space: Space) =>
  ((await proposals(space)).json().items as Proposal[]).map((p) => p.evidence.map((e) => e.code));
const confirm = (space: Space, out: string, into: string, as: Parameters<typeof call>[4] = {}) =>
  call(space, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: into }, as);
const history = async (householdId: string, ids: readonly string[]) =>
  (
    await Promise.all(
      ids.map((id) => audit.entriesFor(householdId, { type: "transactions.transaction", id })),
    )
  ).flat();

describe("IMP-03@import FR 26: the counterparty's IBAN from the file proposes a transfer", () => {
  it("IMP-03@import AC30, AC32: 500,00 € to the IBAN of account B and 500,00 € on B the next day — proposed with «IBAN іншого рахунку»; the full IBAN is in no response, log or audit entry", async () => {
    const written: string[] = [];
    const spies = [process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, "write").mockImplementation((chunk) => (written.push(String(chunk)), true)),
    );
    let seen: string;
    try {
      const { space, out, into } = await pairOfBatches(IBAN_B);
      const found = await proposals(space);
      expect(found.json().items).toMatchObject([
        { outflow: { transactionId: out }, inflow: { transactionId: into } },
      ]);
      expect(await codes(space)).toEqual([["exact-amount", "days-apart", "other-account-iban"]]);
      const confirmed = await confirm(space, out, into);
      expect(confirmed.statusCode, confirmed.body).toBe(200);
      const pairs = await call(space, "GET", "/v1/transfer-pairs");
      seen = JSON.stringify([
        found.body,
        confirmed.body,
        pairs.body,
        await history(space.householdId, [out, into]),
      ]);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(seen).not.toContain(DIGITS);
    expect(written.join("")).not.toContain(DIGITS);
  });

  it("IMP-03@import AC31: an IBAN with only the same last 4 characters as account B's — the pair is offered by amount and date, without the IBAN evidence", async () => {
    const { space } = await pairOfBatches(SAME_TAIL);
    expect(await codes(space)).toEqual([["exact-amount", "days-apart"]]);
  });

  it("IMP-03@import FR 26: the IBAN of another space's account is answered exactly as an unknown one", async () => {
    const other = await newSpace();
    await account(other, IBAN_B);
    const shape = async (reference: string) => {
      const { space } = await pairOfBatches(reference, "UA213223130000026007233566001");
      const body = (await proposals(space)).json();
      return {
        count: body.count,
        more: body.more,
        items: (body.items as Proposal[]).map((p) => [p.score, p.evidence]),
      };
    };
    const foreign = await shape(IBAN_B);
    expect(foreign.items[0]![1]).toHaveLength(2);
    expect(foreign).toEqual(await shape(SAME_TAIL));
  });

  it("IMP-03@import FR 26: a card payment whose counterparty IBAN is of a current account of the space is marked «Це переказ» once applied", async () => {
    const space = await newSpace();
    await account(space, IBAN_B);
    const card = await account(space, undefined, "EUR", "credit-card");
    await imported(space, [statement(card, ["15.10.2026", "600.00", IBAN_B], "EUR", "Zahlungseingang")]);
    const [line] = await rows(space.householdId, card);
    expect(await get(space, line!.id)).toMatchObject({
      oneSidedTransfer: { state: "marked", evidence: ["card-payment", "other-account-iban"] },
    });
    expect(await budget(space.householdId, [card])).toEqual([]);
  });
});

describe("IMP-03@import FR 9: with the IBAN a pair is looked for up to 5 days", () => {
  const found = async (reference: string, on: string) => {
    const made = await pairOfBatches(reference, IBAN_B, "EUR", "500.00", on);
    return { ...made, items: (await proposals(made.space)).json().items as Proposal[] };
  };

  it("IMP-03@import FR 9, FR 26: the 5th day is proposed, the 6th is not; without the IBAN the 4th is not", async () => {
    const fifth = await found(IBAN_B, "10.10.2026");
    expect(fifth.items).toMatchObject([{ outflow: { transactionId: fifth.out } }]);
    expect(await codes(fifth.space)).toEqual([["exact-amount", "other-account-iban"]]);
    expect((await confirm(fifth.space, fifth.out, fifth.into)).statusCode).toBe(200);
    expect((await found(IBAN_B, "11.10.2026")).items).toEqual([]);
    expect((await found(SAME_TAIL, "09.10.2026")).items).toEqual([]);
  });

  it("IMP-03@import FR 9: an income 5 days later on the named account leaves the pair a day later with another account", async () => {
    const space = await newSpace();
    const a = await account(space);
    const b = await account(space, IBAN_B);
    const c = await account(space);
    await imported(space, [statement(a, ["05.10.2026", "-500.00", IBAN_B])]);
    await imported(space, [statement(c, ["06.10.2026", "500.00", "Синтетична Особа"])]);
    await imported(space, [statement(b, ["10.10.2026", "500.00", "Синтетична Особа"])]);
    const [near] = await rows(space.householdId, c);
    expect((await proposals(space)).json().items).toMatchObject([{ inflow: { transactionId: near!.id } }]);
    expect((await proposals(space)).json().count).toBe(1);
  });
});

describe("IMP-03@import FR 12: the confirmed pair leaves income, expenses and the budget", () => {
  it("IMP-03@import FR 12: before «Підтвердити» an expense and an income, after it neither; the request repeated changes nothing; the batch rolled back, the other side is income again", async () => {
    const { space, a, b, out, into, batchId } = await pairOfBatches(IBAN_B);
    const counted = async () => (await budget(space.householdId, [a, b])).sort();
    const before = [
      [a, "-500"],
      [b, "500"],
    ].sort();
    expect(await counted()).toEqual(before);
    expect((await confirm(space, out, into)).statusCode).toBe(200);
    expect(await counted()).toEqual([]);
    const entries = (await history(space.householdId, [out, into])).length;
    const again = await confirm(space, out, into);
    expect(again.statusCode, again.body).toBe(400);
    expect(await counted()).toEqual([]);
    expect(await history(space.householdId, [out, into])).toHaveLength(entries);
    expect((await proposals(space)).json().count).toBe(0);
    const back = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, { mode: "all" });
    expect(back.statusCode, back.body).toBe(200);
    expect(await counted()).toEqual([[b, "500"]]);
    expect((await get(space, into)).transfer).toBeNull();
    expect((await proposals(space)).json().count).toBe(0);
  });

  it("IMP-03@import FR 12, FR 26: accounts in two currencies — 500,00 € to the IBAN of a UAH account and 20 000,00 UAH on it: proposed with the evidence, confirmed, out of the budget", async () => {
    const { space, a, b, out, into } = await pairOfBatches(IBAN_B, IBAN_B, "UAH", "20000.00");
    expect(await codes(space)).toEqual([["rate-within-1", "days-apart", "other-account-iban"]]);
    const res = await confirm(space, out, into);
    expect(res.statusCode, res.body).toBe(200);
    expect(await budget(space.householdId, [a, b])).toEqual([]);
  });
});

describe("IMP-03@import FR 26: who is shown the evidence and who confirms it", () => {
  it("IMP-03@import FR 26: owner, admin and editor see and confirm; viewer and advisor see and are refused (403); a scoped member sees nothing (404) and is refused (403)", async () => {
    const { space, out, into } = await pairOfBatches(IBAN_B);
    const search = (as: Parameters<typeof call>[4]) =>
      call(space, "POST", "/v1/transfer-proposals/search", undefined, as);
    const scoped = await proposals(space, { role: "editor", scoped: true });
    expect(scoped.statusCode).toBe(404);
    expect(leakText(scoped.body)).not.toContain(into);
    expect((await search({ role: "editor", scoped: true })).statusCode).toBe(403);
    expect((await confirm(space, out, into, { role: "editor", scoped: true })).statusCode).toBe(403);
    for (const role of ["viewer", "advisor"] as const) {
      expect((await proposals(space, { role })).body).toContain("other-account-iban");
      expect((await search({ role })).statusCode).toBe(403);
      expect((await confirm(space, out, into, { role })).statusCode).toBe(403);
    }
    expect((await get(space, out)).transfer).toBeNull();
    for (const role of ["owner", "admin", "editor"] as const) {
      expect((await proposals(space, { role })).body).toContain("other-account-iban");
      expect((await search({ role })).statusCode).toBe(200);
      const res = await confirm(space, out, into, { role });
      expect(res.statusCode, res.body).toBe(200);
      expect((await call(space, "DELETE", `/v1/transactions/${out}/transfer`)).statusCode).toBe(200);
      // «Роз'єднати» keeps the pair out of the proposals; forget that for the next role.
      await db.owner.query(`DELETE FROM transactions.transfer_dismissals WHERE household_id = $1`, [
        space.householdId,
      ]);
    }
  });
});
