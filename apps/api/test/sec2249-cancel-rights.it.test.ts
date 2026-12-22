import { randomBytes, randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createFxRates, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions, createTransactionsServices } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { leakText } from "./leak-text.ts";

/**
 * Security review of PR #2249 (IMP-16@import FR 1, AC9, AC10): who may cancel an applied batch within its 30 days, and
 * that `cancelAllowed` agrees with the answer of the cancel. Real PostgreSQL, the real API. Synthetic data.
 */
const WEB = "http://localhost:5173";
const start = Date.parse("2026-11-20T10:00:00Z");
let nowMs = start;
const clock = { now: () => nowMs };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
  readonly subaccountId: string;
  readonly ledgerAccountId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = randomUUID();
  const sub = { subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() };
  accountsOf.set(`${householdId}/${eur}`, {
    accountId: eur,
    kind: "current",
    status: "active",
    subaccounts: [sub],
  });
  await ledger.openAccount(
    householdId,
    { module: "accounts", id: sub.subaccountId },
    { type: "asset", currency: "EUR", id: sub.ledgerAccountId },
  );
  return {
    accountId,
    householdId,
    eur,
    subaccountId: sub.subaccountId,
    ledgerAccountId: sub.ledgerAccountId,
  };
}

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown) {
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

interface Line {
  readonly date: string;
  readonly amount: string;
  readonly description: string;
}

/** A statement whose figures agree (opening 1 000,00 EUR, its rows, the closing balance); a day past 12 fixes the order. */
function statement(lines: readonly Line[]): Buffer {
  const closing = lines.reduce((sum, l) => sum.plus(l.amount), new Decimal("1000.00"));
  return Buffer.from(
    [
      "Вхідний залишок:;1000.00 EUR",
      "Дата;Сума;Опис",
      ...lines.map((l) => `${l.date};${l.amount};${l.description}`),
      `Кінцевий залишок:;${closing.toFixed(2)} EUR`,
    ].join("\r\n") + "\r\n",
    "utf8",
  );
}

/** `n` purchases of 30,00 EUR on days 13–28, then 1–12 of April (a day past 12 first fixes the order). */
const purchases = (n: number, prefix = "SHOP"): Line[] =>
  Array.from({ length: n }, (_, i) => ({
    date: `${String(((i + 12) % 28) + 1).padStart(2, "0")}.04.2026`,
    amount: "-30.00",
    description: `${prefix} ${i + 1}`,
  }));

async function parsedBatch(space: Space, name: string, bytes: Buffer): Promise<string> {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/csv\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const uploaded = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  const fileIds = (uploaded.json().files as { id: string }[]).map((f) => f.id);
  const started = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: fileIds.map((fileId) => ({ fileId, accountId: space.eur })),
  });
  expect(started.statusCode, started.body).toBe(200);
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
    households: async () => [space.householdId],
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
  return batchId;
}

async function applied(space: Space, name: string, lines: readonly Line[]): Promise<string> {
  const batchId = await parsedBatch(space, name, statement(lines));
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return batchId;
}

const rollback = (space: Space, batchId: string, mode?: "keep-changed" | "all") =>
  call(space, "POST", `/v1/import/batches/${batchId}/rollback`, mode === undefined ? {} : { mode });

/** The account's balance in the journal (all dates). */
async function balance(space: Space): Promise<string> {
  const money = await ledger.balanceAt(space.householdId, space.ledgerAccountId, "2026-12-31");
  return new Decimal(money.toDecimalString()).toFixed(2);
}

/** The space's journal: every entry and the reversals among them. */
async function journal(householdId: string): Promise<{ entries: number; reversals: number }> {
  const { rows } = await db.owner.query<{ entries: number; reversals: number }>(
    `SELECT count(*)::int AS entries, count(reverses_entry_id)::int AS reversals
       FROM ledger.entries WHERE household_id = $1`,
    [householdId],
  );
  return rows[0]!;
}

beforeAll(async () => {
  db = await setupRealModules(8);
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
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        transactions: createTransactionsServices({
          accounts: accounts as AccountDirectory,
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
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
              merged: createImportCategoryCarry(db.databases.for("categorization")),
              categories: createTransactionCategoryRead(db.databases.for("categorization")),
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

function as(space: Space, principal: Record<string, unknown>, batchId: string, body: unknown = {}) {
  return app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/rollback`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: randomUUID(), householdId: space.householdId, ...principal }),
      "content-type": "application/json",
    },
    payload: JSON.stringify(body),
  });
}

describe("IMP-16@import FR 1, AC10: the right to cancel (security review of PR 2249)", () => {
  const read = (space: Space, principal: Record<string, unknown>, url: string) =>
    app.inject({
      method: "GET",
      url,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: randomUUID(), householdId: space.householdId, ...principal }),
      },
    });

  it.each([
    ["the Owner, not the author", { role: "owner" }, false, true],
    ["an Admin, not the author", { role: "admin" }, false, true],
    ["the author, an Editor", { role: "editor" }, true, true],
    ["another Editor", { role: "editor" }, false, false],
    ["the author, now a Viewer", { role: "viewer" }, true, false],
    ["the author, now an Advisor", { role: "advisor" }, true, false],
    ["the author, now a scoped Editor", { role: "editor", scoped: true }, true, false],
    ["a scoped Admin", { role: "admin", scoped: true }, false, false],
  ] as const)(
    "IMP-16@import FR 1: %s — `cancelAllowed` of every read and the answer of the cancel are the same",
    async (_who, who, isAuthor, allowed) => {
      nowMs = start;
      const space = await newSpace();
      const batchId = await applied(space, "kviten.csv", purchases(3));
      nowMs = start + 10 * 86_400_000;
      const principal = { scoped: false, ...who, userId: isAuthor ? space.accountId : randomUUID() };
      for (const url of [`/v1/import/batches/${batchId}`, `/v1/import/batches/${batchId}/rollback`]) {
        const res = await read(space, principal, url);
        if (principal.scoped) expect([403, 404], url).toContain(res.statusCode);
        else {
          expect(res.statusCode, `${url} ${res.body}`).toBe(200);
          expect((res.json().batch ?? res.json()).cancelAllowed, url).toBe(allowed);
        }
      }
      const res = await as(space, principal, batchId, { mode: "all" });
      expect(res.statusCode, res.body).toBe(allowed ? 200 : 403);
      expect(await journal(space.householdId)).toEqual(
        allowed ? { entries: 6, reversals: 3 } : { entries: 3, reversals: 0 },
      );
      expect(await balance(space)).toBe(allowed ? "0.00" : "-90.00");
    },
  );

  it("IMP-16@import FR 1, AC10: a cancelled batch gives another Editor no stored result; an author of one space is nobody in another", async () => {
    nowMs = start;
    const space = await newSpace();
    const other = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(3));
    // The author's account with the role Editor in another space: the batch is not there.
    const foreign = await as(other, { role: "editor", scoped: false, userId: space.accountId }, batchId);
    expect(foreign.statusCode, foreign.body).toBe(403);
    expect(await journal(space.householdId)).toEqual({ entries: 3, reversals: 0 });
    expect((await rollback(space, batchId, "all")).statusCode).toBe(200);
    const again = await as(space, { role: "editor", scoped: false }, batchId);
    expect(again.statusCode, again.body).toBe(403);
    expect(leakText(again.body)).not.toContain("counts");
  });

  it("IMP-16@import FR 1, AC9: one millisecond past 30 days the author Editor and an Admin are refused too, and the preview is null", async () => {
    nowMs = start;
    const space = await newSpace();
    const batchId = await applied(space, "kviten.csv", purchases(3));
    nowMs = Date.parse((await call(space, "GET", `/v1/import/batches/${batchId}`)).json().rollbackUntil) + 1;
    for (const p of [{ role: "editor", userId: space.accountId }, { role: "admin" }]) {
      const res = await as(space, { scoped: false, ...p }, batchId, { mode: "all" });
      expect([res.statusCode, res.json().code]).toEqual([409, "IMPORT_ROLLBACK_EXPIRED"]);
    }
    expect((await call(space, "GET", `/v1/import/batches/${batchId}/rollback`)).json().rollback).toBeNull();
    expect(await journal(space.householdId)).toEqual({ entries: 3, reversals: 0 });
  });
});
