import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesAccountMemory,
  createImportRecipesReader,
  type ImportRecipesAccountMemory,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportCandidates, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createFlagRuntime, REFRESH_MS } from "../src/modules/feature-flags/application/index.ts";
import { memoryFlagStore } from "../src/modules/feature-flags/application/memory-store.test-helper.ts";
import { num, partsOf, row, text, zip } from "../src/modules/file-parsers/domain/engine/excel/testing.ts";
import { createTransactionCategoryRead } from "../src/modules/categorization/index.ts";
import { readingEngineFlag, rollbackPairRelease } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Server spots of a browser walk-through with the new reading engine on (ENG-05@engine, ENG-08@engine, ENG-09@engine),
 * through the real API, parse worker and key on a real PostgreSQL. Every file here is invented.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-12-29T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let memory: ImportRecipesAccountMemory;
let app: ReturnType<typeof buildServer>;
const store = memoryFlagStore();
/** The flag runtime's own clock: moved to make a changed rollout, or an outage, take effect. */
let flagNow = now;
const runtime = createFlagRuntime(store, { now: () => flagNow });
const engineFlag = readingEngineFlag(runtime);
const newEngine = (householdId: string) => engineFlag(householdId);
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};
const parser = isolatedStatementParser();

async function rollout(stage: "off" | "test" | "all"): Promise<void> {
  store.fail = false;
  await store.setRollout("data.import", { stage: "all" });
  await store.setRollout("import.reading-engine", { stage });
  flagNow += REFRESH_MS;
}

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
}

function addAccount(householdId: string): string {
  const id = randomUUID();
  accountsOf.set(`${householdId}/${id}`, {
    accountId: id,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return id;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId, eur: addAccount(householdId) };
}

const call = (space: Space, method: "GET" | "POST", url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

type EnginePort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readEngine"]>;
type BothPort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readBoth"]>;

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser,
  newEngine,
  accountOperations: createImportCandidates(db.databases.for("transactions")),
  accountMemory: memory,
  readEngine: (...[bytes, input, answers]: Parameters<EnginePort>) =>
    parser.readEngine(() => Promise.resolve(bytes), input, answers),
  readBoth: (...[bytes, statement, input, answers]: Parameters<BothPort>) =>
    parser.readBoth(() => Promise.resolve(bytes), statement, input, answers),
});

async function work(householdId: string, ticks = 8): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: parseModules(),
        now: clock.now,
        newId: randomUUID,
      }),
    ],
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < ticks; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

interface Batch {
  readonly batchId: string;
  readonly fileId: string;
}

async function parsed(
  space: Space,
  bytes: Buffer,
  account: string | null = space.eur,
  name = "invented.csv",
): Promise<Batch> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  const fileId = (res.json().files as { id: string }[])[0]!.id;
  const parse = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: [{ fileId, ...(account ? { accountId: account } : {}) }],
  });
  expect(parse.statusCode, parse.body).toBe(200);
  await work(space.householdId);
  return { batchId, fileId };
}

const base = (b: Batch) => `/v1/import/batches/${b.batchId}`;
const reading = (b: Batch) => `${base(b)}/files/${b.fileId}/reading`;

interface Shown {
  readonly parseId: string;
  readonly open: { readonly blocks: boolean; readonly variants: { readonly answers: unknown }[] }[];
}

/** The new engine's reading of the file, or null. */
async function shown(space: Space, b: Batch): Promise<Shown | null> {
  const res = await call(space, "GET", reading(b));
  expect(res.statusCode, res.body).toBe(200);
  return res.json().reading as Shown | null;
}

/** Answers every blocking field of the new engine's card with its first variant. */
async function answerOpen(space: Space, b: Batch): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const got = await shown(space, b);
    const set = got?.open.find((open) => open.blocks)?.variants[0]?.answers;
    if (!set) return;
    const res = await call(space, "POST", `${reading(b)}/answers`, { parseId: got!.parseId, set });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
  }
}

const apply = (space: Space, b: Batch) => call(space, "POST", `${base(b)}/apply`);

// ENG-08@engine FR 10: the look names the reading it was made on.
const rowsReviewed = (space: Space, b: Batch, parseId: string) =>
  call(space, "POST", `${base(b)}/decisions`, {
    decisions: [{ kind: "rows-reviewed", fileId: b.fileId, parseId }],
  });

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  memory = createImportRecipesAccountMemory({
    db: db.databases.for("import-recipes"),
    keys,
    audit,
    clock,
    newId: randomUUID,
  });
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    now: () => new Date(clock.now()),
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          accountCreation: { require: () => Promise.resolve() },
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
            reparse: createImportParsePorts(parseModules()),
          },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
              pairs: rollbackPairRelease(audit, db.databases),
            }),
            newEngine,
            accountMemory: memory,
          },
          preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const csv = (lines: string[]) => Buffer.from([...lines, ""].join("\r\n"));
const get = async (space: Space, url: string) => {
  const res = await call(space, "GET", url);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};
interface Reading {
  readonly parseId: string;
  readonly open: { field: string; blocks: boolean; variants: { answers: unknown }[] }[];
  readonly blocks: { owner: { value: string | null; basis: string } }[];
  readonly counts: { operations: number };
  readonly remembered?: { fields: { field: string }[] }[];
}
const read = async (space: Space, b: Batch) => (await get(space, reading(b))).reading as Reading;
const fields = (r: Reading) => r.open.map((o) => o.field);

/** Answers each blocking question with its first variant, but the one that only offers to leave the file out. */
async function answerAll(space: Space, b: Batch, until?: string): Promise<Reading> {
  let r = await read(space, b);
  for (let i = 0; i < 6 && !fields(r).includes(until ?? ""); i++) {
    const set = r.open.find((o) => o.blocks && o.field !== "owner")?.variants[0]?.answers;
    if (!set) break;
    const res = await call(space, "POST", `${reading(b)}/answers`, { parseId: r.parseId, set });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    r = await read(space, b);
  }
  return r;
}

async function decide(space: Space, b: Batch, decisions: Record<string, unknown>[]): Promise<void> {
  const res = await call(space, "POST", `${base(b)}/decisions`, {
    decisions: decisions.map((d) => ({ fileId: b.fileId, account: "own", ...d })),
  });
  expect(res.statusCode, res.body).toBe(200);
  await work(space.householdId);
}

const PLAIN = "Date;Description;Amount";
const WITH_BALANCE = csv([
  `${PLAIN};Balance`,
  "13.04.2026;A;-10.00;90.00",
  "15.04.2026;B;-5.00;85.00",
  "17.04.2026;C;100.00;185.00",
  "19.04.2026;D;-7.00;178.00",
]);

describe("walk-through with the new reading engine", () => {
  beforeAll(() => rollout("all"));

  it("1. ENG-05@engine FR 12: the only block of a file bound to «Створити рахунок» is that account's", async () => {
    const space = await newSpace();
    const b = await parsed(
      space,
      csv([PLAIN, "13.04.2026;A;-10.00", "15.04.2026;B;-5.00", "17.04.2026;C;100.00"]),
      null,
    );
    await decide(space, b, [
      { kind: "account-currency", currency: "EUR", multiCurrency: false },
      { kind: "file-account", action: "create", name: "Новий рахунок", currency: "EUR" },
    ]);
    const r = await answerAll(space, b);
    expect(fields(r)).not.toContain("owner");
    const { files: seen } = await get(space, `${base(b)}/parse`);
    expect(seen[0].checks.engine.open).toEqual([]);
  }, 60_000);

  it.each([
    ["under the date column", ["Anfangssaldo;;1000,00", "Endsaldo;;700,00"]],
    ["two cells after an empty line", ["", "Anfangssaldo;1000,00", "Endsaldo;700,00"]],
  ])(
    "2. ENG-02@engine FR 6, ENG-08@engine AC 13: balance lines %s are no rows of the file",
    async (_, under) => {
      const space = await newSpace();
      const rows = Array.from(
        { length: 30 },
        (_, i) => `${String((i % 28) + 1).padStart(2, "0")}.03.2026;Laden ${i};-10,00`,
      );
      const b = await parsed(space, csv(["Buchungstag;Verwendungszweck;Betrag", ...rows, ...under]));
      const { files: seen } = await get(space, `${base(b)}/parse`);
      expect(seen[0].rowCount).toBe(30);
    },
    60_000,
  );

  it.each([
    ["bound at the parse", "bound"],
    ["chosen on «Рахунки» before any answer", "early"],
    ["chosen on «Рахунки» after «гроші чи борг» was asked", "late"],
  ])(
    "3. ENG-05@engine FR 7: a credit card %s is asked the sign of the balance",
    async (_, when) => {
      const space = await newSpace();
      const key = `${space.householdId}/${space.eur}`;
      accountsOf.set(key, { ...accountsOf.get(key)!, kind: "credit-card" });
      const b = await parsed(space, WITH_BALANCE, when === "bound" ? space.eur : null);
      if (when === "late")
        expect(fields(await answerAll(space, b, "money-or-debt"))).toContain("money-or-debt");
      if (when !== "bound")
        await decide(space, b, [{ kind: "file-account", action: "existing", accountId: space.eur }]);
      let r = await read(space, b);
      for (let i = 0; i < 4 && !fields(r).includes("balance-sign"); i++) {
        const set = r.open.find((o) => o.blocks)?.variants[0]?.answers;
        expect(set, fields(r).join()).toBeDefined();
        await call(space, "POST", `${reading(b)}/answers`, { parseId: r.parseId, set });
        await work(space.householdId);
        r = await read(space, b);
      }
      expect(fields(r)).toContain("balance-sign");
      expect(fields(r)).not.toContain("money-or-debt");
    },
    60_000,
  );

  it("4. ENG-09@engine FR 1, FR 3: the next month is filled from memory once its account is chosen", async () => {
    const space = await newSpace();
    const month = (m: string) =>
      csv([PLAIN, `03.${m}.2026;Secretshop;-10.00`, `05.${m}.2026;B;-5.00`, `07.${m}.2026;C;100.00`]);
    const first = await parsed(space, month("04"));
    await answerOpen(space, first);
    await rowsReviewed(space, first, (await shown(space, first))!.parseId);
    const applied = await apply(space, first);
    expect(applied.statusCode, applied.body).toBe(200);

    const next = await parsed(space, month("05"), null);
    expect((await read(space, next)).remembered).toBeUndefined();
    await decide(space, next, [{ kind: "file-account", action: "existing", accountId: space.eur }]);
    expect((await read(space, next)).remembered![0]!.fields.map((f) => f.field)).toContain("date-order");
    const { accounts: rows } = await get(space, `${base(next)}/accounts`);
    expect(rows[0]).toMatchObject({ currency: "EUR", currencyBasis: "account" });
  }, 90_000);

  // The balance lines under the table and a currency column, as a German bank prints them.
  it("5. ENG-08@engine FR 7: the account and its currency chosen on «Рахунки» stay after the card's answers", async () => {
    const space = await newSpace();
    const cents = (n: number) => (n / 100).toFixed(2).replace(".", ",");
    const rows = Array.from({ length: 29 }, (_, i) => {
      const day = String((i % 12) + 1).padStart(2, "0");
      return `${day}.03.2026;Laden ${i};-12,50;EUR;${cents(100_000 - 1250 * (i + 1))}`;
    });
    const b = await parsed(
      space,
      csv([
        "Buchungstag;Verwendungszweck;Betrag;Währung;Saldo",
        ...rows,
        "Anfangssaldo;;;;1000,00",
        "Endsaldo;;;;637,50",
      ]),
      null,
    );
    await decide(space, b, [
      { kind: "file-account", action: "existing", accountId: space.eur },
      { kind: "account-currency", currency: "EUR", multiCurrency: false },
    ]);
    // The first row answered: the date order, then the amount column that makes it an expense of 12,50 €.
    await answerAll(space, b);
    const { accounts: shownAccounts } = await get(space, `${base(b)}/accounts`);
    expect(shownAccounts).toHaveLength(1);
    expect(shownAccounts[0]).toMatchObject({ decision: "existing", accountId: space.eur, currency: "EUR" });
    const { rows: kept } = await db.owner.query<{ slot: string }>(
      "select slot from import_sessions.decisions where batch_id = $1 order by slot",
      [b.batchId],
    );
    expect(kept.map((d) => d.slot)).toEqual([
      `account-currency:${b.fileId}:own`,
      `file-account:${b.fileId}:own`,
    ]);
    expect(fields(await read(space, b))).not.toContain("owner");
  }, 60_000);

  const ACCOUNTS = ["Main", "Savings", "Travel"];
  const byColumn = () => {
    const rows = Array.from(
      { length: 66 },
      (_, i) =>
        `${ACCOUNTS[i % 3]};${String((i % 28) + 1).padStart(2, "0")}.03.2026;Shop ${i};-${10 + i}.00;EUR`,
    );
    return csv(["Account;Date;Description;Amount;Currency", ...rows]);
  };
  const bySheet = () => {
    const sheets = ACCOUNTS.map((name, k) => ({
      name,
      rows:
        row(1, text("A1", "Date"), text("B1", "Description"), text("C1", "Amount")) +
        Array.from({ length: 20 }, (_, i) => {
          const at = i + 2;
          const day = `${String(i + 1).padStart(2, "0")}.04.2026`;
          return row(
            at,
            text(`A${at}`, day),
            text(`B${at}`, `Shop ${k}-${i}`),
            num(`C${at}`, `-${10 + i + k}`),
          );
        }).join(""),
    }));
    const override = (part: string, type: string) =>
      `<Override PartName="/xl/${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`;
    const content = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${override("workbook.xml", "sheet.main")}${ACCOUNTS.map((_, k) => override(`worksheets/sheet${k + 1}.xml`, "worksheet")).join("")}</Types>`;
    return Buffer.from(zip([{ name: "[Content_Types].xml", content }, ...partsOf({ sheets })]));
  };
  const accountRowsOf = async (space: Space, b: Batch) =>
    (await get(space, `${base(b)}/accounts`)).accounts as { rowCount: number | null }[];

  it.each([
    ["a column «Account»", byColumn, "invented.csv", 66],
    ["a sheet each", bySheet, "invented.xlsx", 60],
  ])(
    "6. ENG-05@engine FR 5, ENG-08@engine AC 12: three accounts, %s: asked, never one by itself",
    async (_, file, name, total) => {
      const space = await newSpace();
      const b = await parsed(space, file(), space.eur, name);
      // No sum column yet: one row of the step with every row of the file, and nothing to apply.
      expect(await accountRowsOf(space, b)).toMatchObject([{ rowCount: total }]);
      expect((await apply(space, b)).statusCode).toBe(409);
      for (let i = 0; i < 10; i++) {
        const r = await read(space, b);
        const shownRows = await accountRowsOf(space, b);
        // A sheet whose sum is not chosen yet has no account of its own so far; no listed account says «0».
        for (const a of shownRows) expect(a.rowCount).toBeGreaterThan(0);
        const q = r.open.find((o) => o.blocks && o.field !== "owner" && o.field !== "accounts-split");
        if (!q) break;
        const set = q.variants[0]!.answers;
        const res = await call(space, "POST", `${reading(b)}/answers`, { parseId: r.parseId, set });
        expect(res.statusCode, res.body).toBe(200);
        await work(space.householdId);
      }
      const r = await read(space, b);
      expect(fields(r)).toContain("accounts-split");
      expect((r as unknown as { accounts: unknown }).accounts).toEqual({ splitChoices: ["one", "several"] });
      expect(await accountRowsOf(space, b)).toMatchObject(
        ACCOUNTS.map(() => ({ rowCount: total / 3, decision: null })),
      );
      const refused = await apply(space, b);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.body).toContain("file-accounts");
    },
    120_000,
  );

  // «Betrag» and «Saldo» could each be the sum, so it is asked and no row is read yet.
  const unread = (month: string, start: number) => {
    let balance = start;
    const rows = Array.from({ length: 6 }, (_, i) => {
      balance -= (i + 1) * 10;
      return `${13 + i}.${month}.2026;Laden ${i};-${i + 1}0,00;EUR;${balance},00`;
    });
    return csv(["Buchungstag;Verwendungszweck;Betrag;Währung;Saldo", ...rows]);
  };

  it("7. ENG-05@engine FR 5, FR 10: the currency column names the account's currency before and after", async () => {
    const space = await newSpace();
    const first = await parsed(space, unread("04", 900), null);
    expect(fields(await read(space, first))).toContain("amount");
    const { accounts: before } = await get(space, `${base(first)}/accounts`);
    expect(before[0]).toMatchObject({ currency: "EUR", rowCount: 6 });
    await decide(space, first, [{ kind: "file-account", action: "existing", accountId: space.eur }]);
    expect(fields(await answerAll(space, first))).not.toContain("currency");
    await rowsReviewed(space, first, (await shown(space, first))!.parseId);
    const applied = await apply(space, first);
    expect(applied.statusCode, applied.body).toBe(200);

    const next = await parsed(space, unread("05", 690), null);
    expect(fields(await read(space, next))).not.toContain("currency");
    await decide(space, next, [{ kind: "file-account", action: "existing", accountId: space.eur }]);
    const { accounts: after } = await get(space, `${base(next)}/accounts`);
    expect(after[0]).toMatchObject({ currency: "EUR", currencyBasis: "account" });
    expect(fields(await read(space, next))).not.toContain("currency");
  }, 90_000);

  it("8. ENG-08@engine FR 4, FR 7: accounts chosen for three sheets before the sums stay, with the directions", async () => {
    const space = await newSpace();
    const b = await parsed(space, bySheet(), null, "invented.xlsx");
    const first = await read(space, b);
    expect(fields(first).filter((f) => f === "amount")).toHaveLength(3);
    expect(fields(first)).toContain("accounts-split");
    const res = await call(space, "POST", `${reading(b)}/answers`, {
      parseId: first.parseId,
      set: { accounts: { split: "several" } },
    });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
    const listed = () => accountRowsOf(space, b);
    expect(await listed()).toMatchObject(ACCOUNTS.map(() => ({ rowCount: 20, decision: null })));
    await decide(
      space,
      b,
      ACCOUNTS.map((name, i) => ({
        account: `a${i}`,
        kind: "file-account",
        action: "create",
        name,
        currency: "EUR",
      })),
    );
    const chosen = ACCOUNTS.map(() => ({ rowCount: 20, decision: "create" }));
    expect(await listed()).toMatchObject(chosen);
    for (let i = 0; i < 6; i++) {
      const r = await read(space, b);
      const set = r.open.find((o) => o.blocks && o.field !== "owner")?.variants[0]?.answers;
      if (!set) break;
      const answered = await call(space, "POST", `${reading(b)}/answers`, { parseId: r.parseId, set });
      expect(answered.statusCode, answered.body).toBe(200);
      expect(answered.json()).toMatchObject({ reopened: [] });
      await work(space.householdId);
      expect(await listed()).toMatchObject(chosen);
    }
    const last = await read(space, b);
    expect(fields(last)).not.toContain("amount");
    expect(fields(last)).not.toContain("direction");
    expect(fields(last)).not.toContain("accounts-split");
    expect(last.counts.operations).toBe(60);
  }, 120_000);
});
