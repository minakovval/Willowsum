import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  createAccountsWorkerQueue,
  createFileAccountCreation,
  createWalletProvisioner,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { createAccountCreationGate } from "../src/account-creation-gate.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-08@main-flows FR 7, AC45–AC50 (server part): the currency of an account of a file as the person chose it — the
 * preview, the decision, «Перевірка», the apply and the error file read the stored rows under it — through the real API
 * on a real PostgreSQL. Every name and amount is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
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

async function createAccount(space: Space, extra: readonly string[]): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Wise Мультивалютний",
    balanceDate: "2026-01-01",
    balance: { amount: "0", currency: "EUR" },
    ...(extra.length > 0
      ? { extraCurrencies: extra.map((currency) => ({ amount: "0", currency, date: "2026-01-01" })) }
      : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function batchWith(space: Space, bytes: Buffer) {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="wise.csv"\r\nContent-Type: text/csv\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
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

/** Runs the space's import queue and the accounts queue until nothing is due. */
async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts: createAccountDirectory(db.databases.for("accounts")),
          parser: isolatedStatementParser(),
        },
        now: clock.now,
        newId: randomUUID,
      }),
      createAccountsWorkerQueue(db.databases.for("accounts"), {
        ledger,
        liabilities: createLiabilities(db.databases.for("liabilities"), audit),
        audit,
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

async function parsedBatch(space: Space, accountId: string | null, bytes: Buffer, confirm = true) {
  const batch = await batchWith(space, bytes);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, ...(accountId ? { accountId } : {}) })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  // A file in several currencies has no one sum to check (IMP-05): the user confirms «Залишки не перевірено».
  if (!confirm) return batch;
  const confirmed = await call(space, "POST", `/v1/import/batches/${batch.batchId}/decisions`, {
    decisions: batch.fileIds.map((fileId) => ({ kind: "flag", fileId, code: "balance-not-checked" })),
  });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  return batch;
}

const apply = (space: Space, batchId: string) => call(space, "POST", `/v1/import/batches/${batchId}/apply`);

beforeAll(async () => {
  db = await setupRealModules(3);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    now: () => new Date(clock.now()),
  });
  const accounts = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys,
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    audit,
    clock,
    newId: randomUUID,
  });
  const directory = createAccountDirectory(db.databases.for("accounts"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          // «+ додати ще валюту» needs the space's accounts.manual, as the accounts route (sec1781): both on here.
          accountCreation: createAccountCreationGate({
            flags: { isEnabled: async () => true },
            entitlements: { isEnabled: async () => true },
          }),
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts: directory,
            keys,
            reparse: createImportParsePorts({
              files,
              keys,
              recipes: createImportRecipesReader(db.databases.for("import-recipes")),
              accounts: directory,
              parser: isolatedStatementParser(),
            }),
          },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts: directory,
              wallets: createWalletProvisioner(db.databases.for("accounts"), { newId: randomUUID }),
              ledger,
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
            accounts: createFileAccountCreation(db.databases.for("accounts"), accounts),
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

// A card statement whose currency column is by its header the operation's: the amounts are the card's (UAH).
const CARD_HEADER = "Дата;Опис;Сума;Валюта операції";
const CARD = [CARD_HEADER, "17.03.2026;Kawa Test;-210.00;EUR", "18.03.2026;Pub Test;-320.00;USD"];
const CARD_EUR = [CARD_HEADER, "17.03.2026;Kawa Test;-210.00;EUR", "18.03.2026;Pub Test;-320.00;EUR"];
const HEADER = "Дата;Сума;Валюта;Залишок;Опис";
const PLAIN = [HEADER, "17.03.2026;-5.00;EUR;95.00;Kawa Test", "18.03.2026;-7.50;EUR;87.50;Pub Test"];
const TWO = [HEADER, "17.03.2026;-5.00;EUR;95.00;Kawa Test", "18.03.2026;-7.50;GBP;92.50;Pub Test"];

const choose = (fileId: string, currency: string | null, multiCurrency = false, account = "own") => ({
  kind: "account-currency",
  fileId,
  account,
  currency,
  multiCurrency,
});
const createOwn = (fileId: string, currency?: string, balances?: unknown[]) => ({
  kind: "file-account",
  fileId,
  account: "own",
  action: "create",
  name: "Тестовий рахунок",
  ...(currency ? { currency } : {}),
  ...(balances ? { balances } : {}),
});
const pickExisting = (fileId: string, accountId: string) => ({
  kind: "file-account",
  fileId,
  account: "own",
  action: "existing",
  accountId,
});
const unchecked = (fileId: string) => ({ kind: "flag", fileId, code: "balance-not-checked" });

async function uploaded(lines: readonly string[], space?: Space) {
  const s = space ?? (await newSpace());
  const batch = await parsedBatch(s, null, text(lines), false);
  return { space: s, batchId: batch.batchId, fileId: batch.fileIds[0]! };
}
type Up = Awaited<ReturnType<typeof uploaded>>;

const decide = (up: Up, decisions: readonly unknown[]) =>
  call(up.space, "POST", `/v1/import/batches/${up.batchId}/decisions`, { decisions });
const preview = (up: Up, body: Record<string, unknown>, space = up.space, batchId = up.batchId) =>
  call(space, "POST", `/v1/import/batches/${batchId}/account-currency/preview`, {
    fileId: up.fileId,
    account: "own",
    multiCurrency: false,
    ...body,
  });
const accountRow = async (up: Up) =>
  (await call(up.space, "GET", `/v1/import/batches/${up.batchId}/accounts`)).json().accounts[0];
const reviewRows = async (up: Up) =>
  (await call(up.space, "GET", `/v1/import/batches/${up.batchId}/files/${up.fileId}/review/rows`)).json()
    .items as { row: number; state: string; flags: string[]; decision: { action: string } | null }[];
const storedDecisions = async (up: Up) =>
  (await call(up.space, "GET", `/v1/import/batches/${up.batchId}/decisions?limit=100`)).json().decisions as {
    decision: { kind: string };
  }[];
const transactionsOf = async (householdId: string) =>
  (
    await db.owner.query<{ currency: string; amount: string }>(
      `SELECT currency, trim_scale(amount)::text AS amount FROM transactions.transactions
        WHERE household_id = $1 ORDER BY import_row`,
      [householdId],
    )
  ).rows.map((r) => [r.currency, r.amount]);

describe("IMP-08@main-flows FR 7: the currency of an account as the person chose it (server)", () => {
  it("IMP-08@main-flows AC44: a row of «Рахунки» says its currency, whether several, the ground and the column it was read from", async () => {
    expect(await accountRow(await uploaded(PLAIN))).toMatchObject({
      currency: "EUR",
      multiCurrency: false,
      currencyBasis: "column",
      currencyBasisColumn: "Валюта",
    });
    expect(await accountRow(await uploaded(TWO))).toMatchObject({ currency: null, multiCurrency: true });
  });

  it("IMP-08@main-flows AC45: a file whose operations name no currency at all reads as unknown, so the person can say it", async () => {
    const row = await accountRow(await uploaded(["Дата;Сума;Опис", "17.03.2026;-5.00;Kawa Test"]));
    expect(row).toMatchObject({
      currency: null,
      multiCurrency: false,
      currencyBasis: "unknown",
      currencyBasisColumn: null,
    });
  });

  it("IMP-08@main-flows AC45: every operation is in EUR and nothing names the account's currency — it is unknown until the person says it", async () => {
    const up = await uploaded([
      "Дата;Опис;Сума в валюті картки;Сума в валюті операції;Валюта операції",
      "17.03.2026;Kawa Test;-2236.80;-48.00;EUR",
      "18.03.2026;Pub Test;-466.00;-10.00;EUR",
    ]);
    expect(await accountRow(up)).toMatchObject({
      currency: null,
      multiCurrency: false,
      currencyBasis: "unknown",
    });
    expect((await decide(up, [createOwn(up.fileId)])).statusCode).toBe(422);
    const res = await decide(up, [choose(up.fileId, "UAH"), createOwn(up.fileId, "UAH")]);
    expect(res.statusCode, res.body).toBe(200);
    expect(await accountRow(up)).toMatchObject({
      decision: "create",
      currency: "UAH",
      currencyBasis: "chosen",
    });
  });

  it.each([
    [
      "the purchase is the one in the chosen currency",
      [
        "Дата;Опис;Сума;Валюта;Сума в валюті операції;Валюта операції",
        "17.03.2026;Kawa Test;-48.00;EUR;-2236.80;UAH",
      ],
    ],
    [
      "the amount is the operation's by its header",
      ["Дата;Опис;Сума операції;Валюта операції", "17.03.2026;Kawa Test;-48.00;EUR"],
    ],
    [
      "the debited amount stands in a column nobody read",
      ["Дата;Опис;Сума;Валюта операції;Сума списання", "17.03.2026;Kawa Test;-48.00;EUR;-2236.80"],
    ],
    [
      "the amount is the operation's by a Polish header",
      ["Data;Opis;Kwota operacji;Waluta operacji", "17.03.2026;Kawa Test;-48.00;EUR"],
    ],
    [
      "the debited amount stands in a column taken for a balance",
      ["Дата;Опис;Сума;Валюта операції;Сума в гривні", "17.03.2026;Kawa Test;-48.00;EUR;-2236.80"],
    ],
  ])("IMP-08@main-flows AC47: %s — a question, never 48 UAH", async (_, lines) => {
    const up = await uploaded(lines);
    expect((await preview(up, { currency: "UAH" })).json()).toMatchObject({ rowsToAsk: 1 });
    const res = await decide(up, [createOwn(up.fileId, "UAH"), choose(up.fileId, "UAH")]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await reviewRows(up))[0]).toMatchObject({ state: "error", flags: ["currency-missing"] });
    expect((await apply(up.space, up.batchId)).statusCode).toBe(422);
    expect(await transactionsOf(up.space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows AC47: the comparison of another reading shows a row in the chosen currency, as the apply writes it", async () => {
    const up = await uploaded([...CARD_EUR, "19.03.2026;Cashback Test;5.00;EUR"]);
    await decide(up, [createOwn(up.fileId, "UAH"), choose(up.fileId, "UAH")]);
    const res = await call(
      up.space,
      "POST",
      `/v1/import/batches/${up.batchId}/files/${up.fileId}/reparse/preview`,
      {
        recipe: {
          schemaVersion: 1,
          file: { delimiter: ";" },
          columns: [],
          filters: { ignoreRows: ["Cashback"] },
        },
      },
    );
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      removed: 1,
      changes: [{ change: "removed", before: { amount: "5.00", currency: "UAH" } }],
    });
  });

  it("IMP-08@main-flows AC47: a balance read in another currency than the chosen one is neither offered nor recorded", async () => {
    const up = await uploaded([
      `${CARD_HEADER};Залишок`,
      "17.03.2026;Kawa Test;-210.00;EUR;1000.00",
      "18.03.2026;Pub Test;-320.00;EUR;680.00",
    ]);
    expect((await accountRow(up)).suggestedBalance).toMatchObject({ amount: "680.00", currency: "EUR" });
    await decide(up, [createOwn(up.fileId, "UAH"), choose(up.fileId, "UAH")]);
    expect((await accountRow(up)).suggestedBalance).toBeNull();
    const res = await apply(up.space, up.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const steps = await db.owner.query(
      "SELECT currency, closing FROM import_sessions.statement_steps WHERE household_id = $1",
      [up.space.householdId],
    );
    expect(steps.rows).toEqual([]);
  });

  it("IMP-08@main-flows AC46: the preview says what changes — counts, examples before and after, the balance — and stores nothing", async () => {
    const up = await uploaded(CARD);
    const before = await reviewRows(up);
    const res = await preview(up, { currency: "UAH" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      next: { currency: "UAH", multiCurrency: false, currencyBasis: "chosen" },
      rowsChanged: 2,
      rowsToAsk: 0,
      examples: [
        { description: "Kawa Test", before: { amount: "-210", currency: "EUR" }, after: { currency: "UAH" } },
        { description: "Pub Test", before: { amount: "-320", currency: "USD" }, after: { currency: "UAH" } },
      ],
      balanceCheck: "unknown",
    });
    expect((await preview(await uploaded(PLAIN), { currency: "EUR" })).json()).toMatchObject({
      rowsChanged: 0,
      rowsToAsk: 0,
      balanceCheck: "matches",
    });
    expect(res.json().previous.currencyBasis).not.toBe("chosen");
    expect(await storedDecisions(up)).toEqual([]);
    expect(await reviewRows(up)).toEqual(before);
    expect((await accountRow(up)).currencyBasis).not.toBe("chosen");
  });

  it("IMP-08@main-flows AC47: the confirmed choice reads the draft again and the apply writes the debited amounts in the account's currency", async () => {
    const up = await uploaded(CARD_EUR);
    const saved = await decide(up, [
      createOwn(up.fileId, "UAH"),
      choose(up.fileId, "UAH"),
      unchecked(up.fileId),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await accountRow(up)).toMatchObject({
      currency: "UAH",
      multiCurrency: false,
      currencyBasis: "chosen",
      decision: "create",
    });
    expect((await reviewRows(up)).map((r) => r.state)).toEqual(["ok", "ok"]);
    expect(await transactionsOf(up.space.householdId)).toEqual([]);
    const res = await apply(up.space, up.batchId);
    expect(res.statusCode, res.body).toBe(200);
    await work(up.space.householdId);
    expect(await transactionsOf(up.space.householdId)).toEqual([
      ["UAH", "-210"],
      ["UAH", "-320"],
    ]);
  });

  it("IMP-08@main-flows AC47: a row with no amount in the chosen currency becomes a question; decisions on other rows stay", async () => {
    const up = await uploaded(PLAIN);
    expect(
      (await decide(up, [{ kind: "row", fileId: up.fileId, row: 2, action: "exclude" }])).statusCode,
    ).toBe(200);
    const res = await preview(up, { currency: "UAH" });
    expect(res.json()).toMatchObject({ rowsChanged: 2, rowsToAsk: 2 });
    expect(res.json().examples.map((e: { after: unknown }) => e.after)).toEqual([null, null]);
    expect((await decide(up, [choose(up.fileId, "UAH")])).statusCode).toBe(200);
    const rows = await reviewRows(up);
    expect(rows[1]!.flags).toContain("currency-missing");
    expect(rows[1]!.state).toBe("error");
    expect(rows[0]!.decision?.action).toBe("exclude");
    // Taking the choice back reads the file as it was: nothing stored was rewritten.
    expect((await decide(up, [choose(up.fileId, "EUR")])).statusCode).toBe(200);
    expect((await reviewRows(up))[1]!.state).toBe("ok");
  });

  it("IMP-08@main-flows AC50: «у кількох валютах» needs no currency for «Створити рахунок»; the apply makes a wallet per currency of the rows", async () => {
    const up = await uploaded(TWO);
    const saved = await decide(up, [
      choose(up.fileId, null, true),
      createOwn(up.fileId),
      unchecked(up.fileId),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    const res = await apply(up.space, up.batchId);
    expect(res.statusCode, res.body).toBe(200);
    await work(up.space.householdId);
    const { rows } = await db.owner.query<{ currency: string }>(
      `SELECT currency FROM accounts.subaccounts WHERE household_id = $1 ORDER BY currency`,
      [up.space.householdId],
    );
    expect(rows.map((r) => r.currency)).toEqual(["EUR", "GBP"]);
    expect(await transactionsOf(up.space.householdId)).toEqual([
      ["EUR", "-5"],
      ["GBP", "-7.5"],
    ]);
  });

  it("IMP-08@main-flows AC49: an existing account's currency wins — another is refused with a reason and nothing is stored", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const up = await uploaded(PLAIN, space);
    expect((await decide(up, [pickExisting(up.fileId, account)])).statusCode).toBe(200);
    for (const res of [
      await decide(up, [choose(up.fileId, "UAH")]),
      await decide(up, [choose(up.fileId, null, true)]),
      await preview(up, { currency: "UAH" }),
    ]) {
      expect(res.statusCode, res.body).toBe(422);
      expect(res.body).toContain("ACCOUNT_CURRENCY_MISMATCH");
    }
    expect((await storedDecisions(up)).map((d) => d.decision.kind)).toEqual(["file-account"]);
    expect((await decide(up, [choose(up.fileId, "EUR")])).statusCode).toBe(200);
    expect(await accountRow(up)).toMatchObject({ currency: "EUR", currencyBasis: "account" });
  });

  it("IMP-08@main-flows AC49: the refusal holds when the account is picked in the same request; a multi-currency one reads as several", async () => {
    const space = await newSpace();
    const account = await createAccount(space, ["GBP"]);
    const up = await uploaded(TWO, space);
    const refused = await decide(up, [pickExisting(up.fileId, account), choose(up.fileId, "EUR")]);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(await storedDecisions(up)).toEqual([]);
    const taken = await decide(up, [pickExisting(up.fileId, account), choose(up.fileId, null, true)]);
    expect(taken.statusCode, taken.body).toBe(200);
    expect(await accountRow(up)).toMatchObject({ multiCurrency: true, currencyBasis: "account" });
  });

  it("IMP-08@main-flows AC49: «Створити рахунок» on a file bound to an account does not lift that account's currency", async () => {
    const space = await newSpace();
    const account = await createAccount(space, []);
    const lines = PLAIN.map((l) => l.replace("EUR", "USD"));
    const batch = await parsedBatch(space, account, text(lines), false);
    const up: Up = { space, batchId: batch.batchId, fileId: batch.fileIds[0]! };
    for (const decisions of [
      [choose(up.fileId, "UAH")],
      [createOwn(up.fileId, "UAH"), choose(up.fileId, "UAH")],
      [choose(up.fileId, "UAH"), createOwn(up.fileId, "UAH")],
      [createOwn(up.fileId, "UAH")],
    ]) {
      const res = await decide(up, decisions);
      expect(res.statusCode, res.body).toBe(422);
    }
    expect(await storedDecisions(up)).toEqual([]);
  });

  it("IMP-08@main-flows AC47: «-5.00 EUR» bought for «-210.00 UAH» is asked under the choice UAH and never written as -5 UAH", async () => {
    const up = await uploaded([
      "Дата;Опис;Сума;Валюта;Original amount;Original currency",
      "17.03.2026;Kawa Test;-5.00;EUR;-210.00;UAH",
      "18.03.2026;Pub Test;-7.50;EUR;-315.00;UAH",
    ]);
    const shown = await preview(up, { currency: "UAH" });
    expect(shown.statusCode, shown.body).toBe(200);
    expect(shown.json()).toMatchObject({ rowsToAsk: 2 });
    const saved = await decide(up, [
      createOwn(up.fileId, "UAH"),
      choose(up.fileId, "UAH"),
      unchecked(up.fileId),
    ]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await reviewRows(up)).map((r) => r.state)).toEqual(["error", "error"]);
    await apply(up.space, up.batchId);
    expect(await transactionsOf(up.space.householdId)).toEqual([]);
  });

  it("IMP-08@main-flows AC46, AC47: a foreign batch, a foreign file and an unknown account key are refused, nothing stored", async () => {
    const up = await uploaded(PLAIN);
    const other = await uploaded(PLAIN);
    const foreign = await preview(up, { currency: "EUR" }, other.space);
    expect(foreign.statusCode, foreign.body).toBe(404);
    const theirs = await call(other.space, "POST", `/v1/import/batches/${up.batchId}/decisions`, {
      decisions: [choose(up.fileId, "EUR")],
    });
    expect(theirs.statusCode, theirs.body).toBe(404);
    const file = await preview(up, { currency: "EUR", fileId: other.fileId });
    expect([404, 422], file.body).toContain(file.statusCode);
    expect((await decide(up, [choose(other.fileId, "EUR")])).statusCode).toBe(422);
    expect((await preview(up, { currency: "EUR", account: "a7" })).statusCode).toBe(422);
    expect((await decide(up, [choose(up.fileId, "EUR", false, "a7")])).statusCode).toBe(422);
    expect((await preview(up, { currency: null })).statusCode).toBe(422);
    expect((await decide(up, [choose(up.fileId, null)])).statusCode).toBe(422);
    expect(await storedDecisions(up)).toEqual([]);
  });

  // Digits made at run time: an invented IBAN and a test card number.
  const NUMBERS = [
    ["UA", "21", "3223130000026007233566001"].join(""),
    ["4111", ...Array.from({ length: 3 }, () => "1111")].join(" "),
  ];
  it.each([
    ["the currency column", (n: string) => [`Дата;Сума;Валюта ${n};Опис`, "17.03.2026;-5.00;EUR;Kawa Test"]],
    ["the amount column", (n: string) => [`Дата;Сума (EUR) ${n};Опис`, "17.03.2026;-5.00;Kawa Test"]],
  ])(
    "IMP-08@main-flows AC44: an account or card number in the header of %s is answered with its last 4 only",
    async (_, lines) => {
      const up = await uploaded(lines(NUMBERS.join(" / ")));
      const list = await call(up.space, "GET", `/v1/import/batches/${up.batchId}/accounts`);
      const change = await preview(up, { currency: "UAH" });
      expect([list.statusCode, change.statusCode]).toEqual([200, 200]);
      const shown = [
        list.json().accounts[0].currencyBasisColumn,
        change.json().previous.currencyBasisColumn,
      ] as string[];
      for (const number of NUMBERS) {
        const digits = number.replace(/\D/g, "");
        for (const column of shown) {
          expect(column).toContain(digits.slice(-4));
          expect(column.replace(/\D/g, "")).not.toContain(digits.slice(0, -4));
        }
        for (const body of [list.body, change.body]) expect(body).not.toContain(number);
      }
    },
  );

  it("IMP-08@main-flows AC46: a currency the apply refuses on the rows' dates is counted as questions, as «Перевірка» then shows", async () => {
    const up = await uploaded([
      CARD_HEADER,
      "17.03.2026;Kawa Test;-210.00;EUR",
      "18.03.2026;Pub Test;-320.00;EUR",
    ]);
    const told = (await preview(up, { currency: "HRK" })).json();
    expect(told).toMatchObject({ rowsChanged: 2, rowsToAsk: 2 });
    expect(told.examples.map((x: { after: unknown }) => x.after)).toEqual([null, null]);
    const saved = await decide(up, [choose(up.fileId, "HRK"), createOwn(up.fileId, "HRK")]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await reviewRows(up)).map((r) => r.state)).toEqual(["error", "error"]);
  });
});

describe("IMP-08@main-flows FR 7: the chosen currency survives a file read again", () => {
  const card = async (space: Space) => {
    const res = await call(space, "POST", "/v1/accounts", {
      kind: "credit-card",
      name: "Тестова картка",
      balanceDate: "2026-01-01",
      balance: { amount: "0", currency: "EUR" },
      creditLimit: "1000.00",
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  };
  const written = async (up: Up) => {
    expect((await decide(up, [unchecked(up.fileId)])).statusCode).toBe(200);
    const applied = await apply(up.space, up.batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    await work(up.space.householdId);
    return transactionsOf(up.space.householdId);
  };

  it("IMP-08@main-flows AC47: the choice made with «Створити рахунок» after a card is what the apply writes", async () => {
    const space = await newSpace();
    const cardId = await card(space);
    const up = await uploaded(CARD_EUR, space);
    expect((await decide(up, [pickExisting(up.fileId, cardId)])).statusCode).toBe(200);
    await work(space.householdId);
    const both = await decide(up, [createOwn(up.fileId, "UAH"), choose(up.fileId, "UAH")]);
    expect(both.statusCode, both.body).toBe(200);
    await work(space.householdId);
    expect((await storedDecisions(up)).map((d) => d.decision.kind).sort()).toEqual([
      "account-currency",
      "file-account",
    ]);
    expect(await written(up)).toEqual([
      ["UAH", "-210"],
      ["UAH", "-320"],
    ]);
  });

  it("IMP-08@main-flows AC47: the choice made before a card was tried is still the account's after it", async () => {
    const space = await newSpace();
    const cardId = await card(space);
    const up = await uploaded(CARD_EUR, space);
    expect((await decide(up, [createOwn(up.fileId, "UAH"), choose(up.fileId, "UAH")])).statusCode).toBe(200);
    const picked = await decide(up, [pickExisting(up.fileId, cardId)]);
    expect(picked.statusCode, picked.body).toBe(200);
    await work(space.householdId);
    const again = await decide(up, [createOwn(up.fileId, "UAH")]);
    expect(again.statusCode, again.body).toBe(200);
    await work(space.householdId);
    expect(await written(up)).toEqual([
      ["UAH", "-210"],
      ["UAH", "-320"],
    ]);
  });

  it("IMP-08@main-flows AC49: the kept choice never changes the currency of the card the file is bound to", async () => {
    const space = await newSpace();
    const cardId = await card(space);
    const up = await uploaded(CARD_EUR, space);
    expect((await decide(up, [createOwn(up.fileId, "UAH"), choose(up.fileId, "UAH")])).statusCode).toBe(200);
    expect((await decide(up, [pickExisting(up.fileId, cardId)])).statusCode).toBe(200);
    await work(space.householdId);
    expect(await written(up)).toEqual([
      ["EUR", "-210"],
      ["EUR", "-320"],
    ]);
  });

  it("IMP-08@main-flows AC47: a fee headed with another currency than the chosen one is asked, never added", async () => {
    const up = await uploaded([
      "Дата;Опис;Сума;Валюта операції;Комісія (EUR);Залишок",
      "17.03.2026;Kawa Test;-210.00;EUR;1.20;1000.00",
      "18.03.2026;Pub Test;-320.00;EUR;1.20;678.80",
      "19.03.2026;Bub Test;-20.00;EUR;1.20;657.60",
    ]);
    const both = await decide(up, [createOwn(up.fileId, "UAH"), choose(up.fileId, "UAH")]);
    expect(both.statusCode, both.body).toBe(200);
    expect((await reviewRows(up)).every((r) => r.flags.includes("currency-missing"))).toBe(true);
    await decide(up, [unchecked(up.fileId)]);
    await apply(up.space, up.batchId);
    await work(up.space.householdId);
    expect(await transactionsOf(up.space.householdId)).toEqual([]);
  });

  it("IMP-01@poc FR 11, IMP-14@poc FR 1: «у кількох валютах» with an account made in EUR — a USD row the apply records is no error", async () => {
    const up = await uploaded([
      "Дата;Опис;Сума в валюті картки;Сума в валюті операції;Валюта операції",
      "16.03.2026;Kawa Zero;-2100.00;-40.00;EUR",
      "17.03.2026;Kawa Test;;-48.00;EUR",
      "18.03.2026;Pub Test;;-10.00;USD",
      "19.03.2026;Sklep;;-12.00;EUR",
    ]);
    const res = await decide(up, [
      choose(up.fileId, null, true),
      createOwn(up.fileId, "EUR"),
      unchecked(up.fileId),
    ]);
    expect(res.statusCode, res.body).toBe(200);
    const url = `/v1/import/batches/${up.batchId}`;
    const summary = await call(up.space, "GET", `${url}/error-rows`);
    expect(summary.json()).toMatchObject({
      rowCount: 1,
      files: [{ rows: [2] }],
      accounts: [{ rows: 1, sums: [], unknownCurrencyRows: 1 }],
    });
    expect((await reviewRows(up)).filter((r) => r.state === "error").map((r) => r.row)).toEqual([2]);
    await call(up.space, "POST", `${url}/decisions`, {
      decisions: [{ kind: "row", fileId: up.fileId, row: 2, action: "exclude" }],
    });
    const applied = await apply(up.space, up.batchId);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(await transactionsOf(up.space.householdId)).toHaveLength(3);
    const link = await call(up.space, "POST", `${url}/files/${up.fileId}/errors/link`);
    expect(link.json()).toMatchObject({ rows: 1 });
  });
});
