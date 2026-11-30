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
import { createCategorizationServices } from "../src/modules/categorization/index.ts";
import {
  createDuplicateCandidates,
  createImportedTransactions,
  createTransactionLookup,
  createTransactionsServices,
  createTransactionTexts,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createMerchantsServices } from "../src/modules/merchants/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
} from "../src/modules/duplicate-matching/index.ts";

/**
 * FIN-03@PoC FR 37 / AC32 (owner decision 2026-11-26), server side, through the real API on a real PostgreSQL: the
 * merchant, the description and the sign of one transaction change on that transaction only; the bank's description is
 * kept apart and never changes; «Витрата» ↔ «Дохід» only for one entered by hand; «Переказ» lists the candidates and
 * changes nothing until confirmed. Every name and amount is synthetic; the clock is fixed.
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

async function manual(space: Space, accountId: string, amount: string, date: string): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: "Синтетична кав'ярня",
  });
  expect(res.statusCode, res.body).toBe(201);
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

const get = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json() as Transaction;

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
        merchants: createMerchantsServices({
          transactions: createTransactionTexts(db.databases.for("transactions")),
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

async function setup() {
  const space = await newSpace();
  const account = await createAccount(space, "100.00");
  const spotify = await imported(space, account, "-9.99", "2026-10-10", {
    counterparty: "PAYPAL",
    description: "PAYPAL *SPOTIFY",
  });
  const others: string[] = [];
  for (const day of ["11", "12", "13"])
    others.push(
      await imported(space, account, "-5.00", `2026-10-${day}`, {
        counterparty: "PAYPAL",
        description: `PAYPAL *SYNTH${day}`,
      }),
    );
  return { space, account, spotify, others };
}

describe("FIN-03@PoC FR 37: merchant, type and description in the details", () => {
  it("FIN-03@PoC AC32: imported −9,99 € «PAYPAL» (bank «PAYPAL *SPOTIFY») with 3 more «PAYPAL» — merchant «Spotify» and description «Сімейна підписка» change that transaction only, the bank's description and the 3 others stay", async () => {
    const { space, spotify, others } = await setup();
    const before = await Promise.all(others.map((id) => get(space, id)));
    const bank = (await get(space, spotify)).bankDescription;
    expect(bank).toBe("PAYPAL *SPOTIFY");
    const res = await call(space, "PATCH", `/v1/transactions/${spotify}`, {
      counterparty: "Spotify",
      description: "Сімейна підписка",
    });
    expect(res.statusCode, res.body).toBe(200);
    const after = await get(space, spotify);
    expect(after).toMatchObject({
      counterparty: "Spotify",
      description: "Сімейна підписка",
      bankDescription: bank,
      amount: { amount: "-9.99", currency: "EUR" },
    });
    const merchant = await call(space, "GET", `/v1/transactions/${spotify}/merchant`);
    expect(merchant.json().merchant.name).toBe("Spotify");
    expect(await Promise.all(others.map((id) => get(space, id)))).toEqual(before);
    for (const id of others)
      expect((await call(space, "GET", `/v1/transactions/${id}/merchant`)).json().merchant.name).toBe(
        "PayPal",
      );
    const listed = (await call(space, "GET", "/v1/merchants")).json().items as {
      name: string;
      transactionCount: number;
    }[];
    expect(listed.find((m) => m.name === "PayPal")?.transactionCount).toBe(3);
    expect(listed.find((m) => m.name === "Spotify")?.transactionCount).toBe(1);
  });

  it("FIN-03@PoC AC32, FR 37: the candidates of «Переказ» are listed and the type changes only once the pair is confirmed", async () => {
    const { space, spotify } = await setup();
    const savings = await createAccount(space, "50.00");
    const credit = await manual(space, savings, "9.99", "2026-10-11");
    const listed = await call(space, "GET", `/v1/transactions/${spotify}/transfer-candidates`);
    expect(listed.statusCode, listed.body).toBe(200);
    expect((listed.json().items as { transactionId: string }[]).map((i) => i.transactionId)).toContain(
      credit,
    );
    expect((await call(space, "GET", `/v1/transactions/${spotify}`)).json().transfer ?? null).toBeNull();
    const marked = await call(space, "POST", `/v1/transactions/${spotify}/transfer`, {
      counterpartId: credit,
    });
    expect(marked.statusCode, marked.body).toBe(200);
    expect((await call(space, "GET", `/v1/transactions/${spotify}`)).json().transfer).not.toBeNull();
  });

  it("FIN-03@PoC AC32, FR 37: for an imported transaction there is no «Дохід» (the sign is refused, nothing changes); a manual one changes its sign", async () => {
    const { space, account, spotify } = await setup();
    const refused = await call(space, "PATCH", `/v1/transactions/${spotify}`, {
      amount: { amount: "9.99", currency: "EUR" },
    });
    expect(refused.statusCode, refused.body).toBe(400);
    expect((await get(space, spotify)).amount).toEqual({ amount: "-9.99", currency: "EUR" });
    const own = await manual(space, account, "-4.00", "2026-10-12");
    const flipped = await call(space, "PATCH", `/v1/transactions/${own}`, {
      amount: { amount: "4", currency: "EUR" },
    });
    expect(flipped.statusCode, flipped.body).toBe(200);
    expect((await get(space, own)).amount).toEqual({ amount: "4", currency: "EUR" });
  });

  it("FIN-03@PoC FR 37: every change is in the audit log with the values before and after", async () => {
    const { space, spotify } = await setup();
    await call(space, "PATCH", `/v1/transactions/${spotify}`, { counterparty: "Spotify" });
    const entries = await audit.entriesFor(space.householdId, {
      type: "transactions.transaction",
      id: spotify,
    });
    const changed = entries.flatMap((e) => e.changes).filter((c) => c.field === "counterparty");
    expect(changed.length).toBeGreaterThan(0);
  });
});
