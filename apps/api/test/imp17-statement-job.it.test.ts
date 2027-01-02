import { randomBytes, randomUUID } from "node:crypto";
import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { MAX_ATTEMPTS, createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createRefundCategories } from "../src/modules/categorization/index.ts";
import { createRefundPairLookup } from "../src/modules/transfer-matching/index.ts";
import { rollbackPairRelease } from "../src/wiring.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsApplyRecovery,
  createImportSessionsWorkerQueue,
  type StatementAccounts,
} from "../src/modules/import-sessions/index.ts";
import { applicationsTx } from "../src/modules/import-sessions/adapters/db/applications.ts";
import {
  createImportCategoryCarry,
  createTransactionCategoryRead,
} from "../src/modules/categorization/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createImportedTransactions,
  ImportWriteRefused,
  type ImportedTransactions,
  createHoldSettlement,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { principalHeader } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * IMP-17@poc FR 3, FR 4 (review round 1 of #876): the balance step of an applied batch is a job queued in the apply's own
 * transaction (`import-sessions.statement-balance`) — kept with the batch, retried while the account's postings are
 * pending, idempotent, a permanent refusal recorded on the step and in the audit trail — and a batch's rollback gives the
 * adjustment back by the same job. Real PostgreSQL, the real API and the worker queue of import-sessions; the accounts are
 * the test's port (the real accounts' side is in fin12-accounts.it.test.ts). Synthetic data only.
 */
const WEB = "http://localhost:5173";
const start = Date.parse("2026-11-20T10:00:00Z");
const nowMs = start;
const clock = { now: () => nowMs };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;
let pairs: ReturnType<typeof rollbackPairRelease>;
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

function call(space: Space, method: "GET" | "POST" | "PUT", url: string, body?: unknown) {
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
function statement(lines: readonly Line[], printed?: string): Buffer {
  const closing = printed
    ? new Decimal(printed)
    : lines.reduce((sum, l) => sum.plus(l.amount), new Decimal("1000.00"));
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

async function parsedBatch(space: Space, name: string, bytes: Buffer, bound = true): Promise<string> {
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
    files: fileIds.map((fileId) => ({ fileId, ...(bound ? { accountId: space.eur } : {}) })),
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

/** While `refuseWrites` is set, the apply's write plans (the rows are recorded) and is then refused, as a closed account would. */
let refuseWrites = false;
/** Runs once before the next apply's write (module transactions' import lock): what a concurrent request does then. */
let beforeWrite: (() => Promise<void>) | null = null;
/** The next apply's process ends after its rows are committed (step B), before the finish. */
let crashAfterWrite = false;
/** The next write commits, this runs, and the request is told it was refused (a request that joined the attempt wrote). */
let refusedAfterWrite: (() => Promise<unknown>) | null = null;
let imported: ImportedTransactions;
const refusingWrites = (real: ImportedTransactions): ImportedTransactions => ({
  ...real,
  write: async (householdId, input, plan) => {
    const hook = beforeWrite;
    beforeWrite = null;
    if (hook) await hook();
    if (crashAfterWrite) {
      crashAfterWrite = false;
      await real.write(householdId, input, plan);
      throw new Error("synthetic: the process ended");
    }
    const joined = refusedAfterWrite;
    refusedAfterWrite = null;
    if (joined) {
      await real.write(householdId, input, plan);
      await joined();
      throw new ImportWriteRefused("account-closed", { accountId: input.accountIds[0] ?? "" });
    }
    return refuseWrites
      ? real.write(householdId, input, async (context) => {
          await plan(context);
          throw new ImportWriteRefused("account-closed", { accountId: input.accountIds[0] ?? "" });
        })
      : real.write(householdId, input, plan);
  },
});

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  ledger = createLedger(db.databases.for("ledger"));
  pairs = rollbackPairRelease(audit, db.databases);
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const lookup = createRefundPairLookup(db.databases.for("transfer-matching"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    now: () => new Date(clock.now()),
  });
  const parts = testParts(db, { clock, audit, categoryDirectory: directory, ledger });
  app = testServer(db, {
    // Many uploads of many spaces in one file; the limits are tested elsewhere (NFR-14).
    rateLimits: "off",
    transferMatching: parts.transferMatching({
      candidates,
      rates: async (requests) => requests.map(() => null),
      paired: lookup.pairedIds,
      holds: {
        audit,
        sides: candidates,
        settlement: createHoldSettlement(db.databases.for("transactions"), { accounts, ledger, audit }),
      },
      refunds: {
        audit,
        sides: candidates,
        categories: createRefundCategories(db.databases.for("categorization"), directory),
      },
    }),
    categories: parts.categories(),
    categorization: parts.categorization(),
    transactions: parts.transactions({
      inRefundPair: lookup.inPair,
      accounts: accounts as AccountDirectory,
    }),
    importSessions: parts.importSessions({
      files,
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      apply: {
        transactions: refusingWrites(
          (imported = createImportedTransactions(db.databases.for("transactions"), {
            accounts,
            ledger,
            audit,
            newId: randomUUID,
            now: clock.now,
            merged: createImportCategoryCarry(db.databases.for("categorization")),
            categories: createTransactionCategoryRead(db.databases.for("categorization")),
            pairs,
          })),
        ),
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

/** The accounts' side as a recording port: one adjustment per account, the answers of `reconcile` scripted. */
const adjustments = new Map<string, { amount: string; date: string } | null>();
const calls: { op: string; input: Record<string, unknown> }[] = [];
let script: (() => unknown)[] = [];
const accountsPort: StatementAccounts = {
  async reconcile(_household, s) {
    calls.push({ op: "reconcile", input: { ...s, closingBalance: s.closingBalance.toDecimalString() } });
    const scripted = script.shift();
    if (scripted) return scripted();
    if (s.choice === "update" && !adjustments.get(s.accountId))
      adjustments.set(s.accountId, { amount: "10", date: s.statementEnd });
    return { kind: "changed" };
  },
  async adjustment(_household, accountId) {
    return { kind: "found", adjustment: adjustments.get(accountId) ?? null };
  },
  async rollback(_household, input) {
    calls.push({ op: "rollback", input: { ...input } });
    adjustments.set(input.accountId, input.before);
    return { kind: "restored" };
  },
};

/** The import-sessions worker with the balance step, as src/wiring.ts gives it. */
async function drain(space: Space): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, undefined, undefined, {
        accounts: accountsPort,
        newId: randomUUID,
      }),
    ],
    households: async () => [space.householdId],
    retryDelayMs: () => 0,
    deferDelayMs: 0,
  });
  try {
    for (let i = 0; i < 40; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

const steps = async (householdId: string) =>
  (
    await db.owner.query<{
      state: string;
      choice: string | null;
      closing: string;
      refusal: string | null;
      before_recorded: boolean;
      before_delta: string | null;
      after_delta: string | null;
    }>(
      `SELECT state, choice, closing, refusal, before_recorded, before_delta, after_delta
         FROM import_sessions.statement_steps WHERE household_id = $1 ORDER BY batch_id`,
      [householdId],
    )
  ).rows;
const jobs = async (householdId: string, state?: string) =>
  (
    await db.owner.query<{ state: string; payload: unknown; attempts: number }>(
      `SELECT state, payload, attempts FROM import_sessions.jobs
        WHERE household_id = $1 AND name = 'import-sessions.statement-balance' ${state ? "AND state = $2" : ""}
        ORDER BY created_at`,
      state ? [householdId, state] : [householdId],
    )
  ).rows;
const auditOf = async (householdId: string, field: string) =>
  (
    await db.owner.query<{ changes: unknown }>(
      `SELECT changes FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'import-sessions.batch' AND changes::text LIKE $2`,
      [householdId, `%${field}%`],
    )
  ).rows;

/** A batch whose statement prints a closing balance 10,00 above its rows (1 000,00 + 440,00 → 1 450,00), «update» chosen. */
async function appliedWithUpdate(space: Space, choice: "update" | "keep" = "update"): Promise<string> {
  const batchId = await parsedBatch(
    space,
    "zhovten.csv",
    statement(
      [
        { date: "15.04.2026", amount: "500.00", description: "Зарплата" },
        { date: "20.04.2026", amount: "-60.00", description: "Кава" },
      ],
      "1450.00",
    ),
  );
  const file = await db.owner.query<{ id: string }>(
    `SELECT id FROM import_sessions.batch_files WHERE household_id = $1 AND batch_id = $2`,
    [space.householdId, batchId],
  );
  const decided = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, {
    decisions: [{ kind: "balance", fileId: file.rows[0]!.id, choice }],
  });
  expect(decided.statusCode, decided.body).toBe(200);
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  return batchId;
}

beforeEach(() => {
  adjustments.clear();
  calls.length = 0;
  script = [];
  refuseWrites = false;
  crashAfterWrite = false;
  refusedAfterWrite = null;
});

describe("IMP-17@poc FR 3: the balance step is a job queued with the apply", () => {
  it("IMP-17@poc FR 3: the apply keeps the closing balance and the choice with the batch and queues one job; the job hands them to the account once and ends the step", async () => {
    const space = await newSpace();
    await appliedWithUpdate(space);
    // Before the worker runs: the step and its job are there already (the apply's own transaction).
    expect(await steps(space.householdId)).toMatchObject([
      { state: "pending", choice: "update", closing: "1450.00" },
    ]);
    expect(await jobs(space.householdId)).toHaveLength(1);
    expect(calls).toEqual([]);
    await drain(space);
    expect(calls).toEqual([
      {
        op: "reconcile",
        input: expect.objectContaining({
          accountId: space.eur,
          statementEnd: "2026-04-20",
          closingBalance: "1450",
          choice: "update",
          actorId: space.accountId,
        }),
      },
    ]);
    expect(await steps(space.householdId)).toMatchObject([
      { state: "done", before_recorded: true, before_delta: null, after_delta: "10" },
    ]);
    expect(await jobs(space.householdId, "done")).toHaveLength(1);
  });

  it("IMP-17@poc FR 3: an apply that fails queues no job and keeps no step; a transaction rolled back after the step was recorded leaves neither", async () => {
    const space = await newSpace();
    const batchId = await parsedBatch(
      space,
      "zhovten.csv",
      statement(
        [
          { date: "15.04.2026", amount: "500.00", description: "Зарплата" },
          { date: "20.04.2026", amount: "-60.00", description: "Кава" },
        ],
        "1450.00",
      ),
    );
    refuseWrites = true;
    const refused = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect(await steps(space.householdId)).toEqual([]);
    expect(await jobs(space.householdId)).toEqual([]);

    // The primitive the apply's step C uses: written in the caller's transaction, gone with it.
    const failure = new Error("rolled back");
    await expect(
      db.databases.for("import-sessions").inHousehold(space.householdId, async (q) => {
        await applicationsTx(q).recordStatements(batchId, space.accountId, [
          {
            batchFileId: randomUUID(),
            accountId: space.eur,
            end: "2026-04-20",
            closing: "1450.00",
            currency: "EUR",
            choice: "update",
          },
        ]);
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await steps(space.householdId)).toEqual([]);
    expect(await jobs(space.householdId)).toEqual([]);
  });

  it("IMP-17@poc FR 3: «postings-pending» keeps the job waiting until the account answers; one recount lands, one adjustment", async () => {
    const space = await newSpace();
    await appliedWithUpdate(space);
    script = [() => ({ kind: "postings-pending" }), () => ({ kind: "postings-pending" })];
    await drain(space);
    expect(calls.filter((c) => c.op === "reconcile")).toHaveLength(3);
    expect(await steps(space.householdId)).toMatchObject([{ state: "done" }]);
    expect([...adjustments.values()]).toEqual([{ amount: "10", date: "2026-04-20" }]);
    // The step's «before» was kept once, before the account was touched, and not overwritten by the retries.
    expect((await steps(space.householdId))[0]).toMatchObject({ before_recorded: true, before_delta: null });
  });

  it("IMP-17@poc FR 3 / #1158: «postings-pending» defers the job — more than 8 waits burn no attempt, the job is never dead and lands one adjustment once the hand-offs finish", async () => {
    const space = await newSpace();
    await appliedWithUpdate(space);
    script = Array.from({ length: MAX_ATTEMPTS + 3 }, () => () => ({ kind: "postings-pending" }));
    await drain(space);
    expect(calls.filter((c) => c.op === "reconcile")).toHaveLength(MAX_ATTEMPTS + 4);
    expect(await jobs(space.householdId)).toMatchObject([{ state: "done", attempts: 1 }]);
    expect(await steps(space.householdId)).toMatchObject([{ state: "done" }]);
    expect([...adjustments.values()]).toEqual([{ amount: "10", date: "2026-04-20" }]);
  });

  it("IMP-17@poc FR 3: a job that runs again after the step finished changes nothing and asks the account nothing", async () => {
    const space = await newSpace();
    const batchId = await appliedWithUpdate(space);
    await drain(space);
    const before = calls.length;
    await db.owner.query(
      `UPDATE import_sessions.jobs SET state = 'queued', attempts = 0, run_after = now()
        WHERE household_id = $1 AND name = 'import-sessions.statement-balance'`,
      [space.householdId],
    );
    await drain(space);
    expect(calls).toHaveLength(before);
    expect(await steps(space.householdId)).toMatchObject([{ state: "done" }]);
    expect(batchId).toBeTruthy();
  });

  it("IMP-17@poc FR 3: a permanent refusal («closed») is recorded on the step and in the batch's audit trail, not retried, not lost", async () => {
    const space = await newSpace();
    await appliedWithUpdate(space);
    script = [() => ({ kind: "closed" })];
    await drain(space);
    expect(calls.filter((c) => c.op === "reconcile")).toHaveLength(1);
    expect(await steps(space.householdId)).toMatchObject([
      { state: "refused", refusal: "closed", choice: "update" },
    ]);
    const trail = await auditOf(space.householdId, "statement.refused");
    expect(trail).toHaveLength(1);
    expect(JSON.stringify(trail[0])).toContain("closed");
  });
});

describe("IMP-17@poc FR 3: a batch's rollback gives the adjustment back", () => {
  it("IMP-17@poc FR 3: after «update» the rollback queues the give-back in its own transaction; the account gets the adjustment as it was before the batch and as the batch left it, the rolling person as the actor, audited", async () => {
    const space = await newSpace();
    const batchId = await appliedWithUpdate(space);
    await drain(space);
    expect([...adjustments.values()]).toEqual([{ amount: "10", date: "2026-04-20" }]);
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
    expect(res.statusCode, res.body).toBe(200);
    expect(await jobs(space.householdId)).toHaveLength(2);
    await drain(space);
    expect(calls.at(-1)).toEqual({
      op: "rollback",
      input: expect.objectContaining({
        accountId: space.eur,
        before: null,
        after: { amount: "10", date: "2026-04-20" },
        actorId: space.accountId,
      }),
    });
    expect([...adjustments.values()]).toEqual([null]);
    expect(await steps(space.householdId)).toMatchObject([{ state: "reverted" }]);
    expect(await auditOf(space.householdId, "statement.adjustment")).toHaveLength(1);
  });

  it("IMP-17@poc FR 3 / #1158: «postings-pending» on a rollback defers the job the same way — more than 8 waits burn no attempt and the give-back lands once", async () => {
    const space = await newSpace();
    const batchId = await appliedWithUpdate(space);
    await drain(space);
    let waits = MAX_ATTEMPTS + 3;
    const give = accountsPort.rollback.bind(accountsPort);
    const rollback = vi
      .spyOn(accountsPort, "rollback")
      .mockImplementation(async (household, input) =>
        waits-- > 0 ? { kind: "postings-pending" } : give(household, input),
      );
    try {
      const res = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
      expect(res.statusCode, res.body).toBe(200);
      await drain(space);
      expect(rollback).toHaveBeenCalledTimes(MAX_ATTEMPTS + 4);
    } finally {
      rollback.mockRestore();
    }
    expect(await jobs(space.householdId)).toMatchObject([
      { state: "done", attempts: 1 },
      { state: "done", attempts: 1 },
    ]);
    expect(await steps(space.householdId)).toMatchObject([{ state: "reverted" }]);
    expect([...adjustments.values()]).toEqual([null]);
  });

  it("IMP-17@poc FR 3: rolled back before the step ran — the step is cancelled and the account is never asked", async () => {
    const space = await newSpace();
    const batchId = await appliedWithUpdate(space);
    // The apply's job is not due yet, so the rollback's job runs first (the worker takes due jobs concurrently).
    await db.owner.query(
      `UPDATE import_sessions.jobs SET run_after = now() + interval '1 hour'
        WHERE household_id = $1 AND name = 'import-sessions.statement-balance'`,
      [space.householdId],
    );
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/rollback`, {});
    expect(res.statusCode, res.body).toBe(200);
    await drain(space);
    expect(calls).toEqual([]);
    expect(await steps(space.householdId)).toMatchObject([{ state: "cancelled" }]);
    await db.owner.query(
      `UPDATE import_sessions.jobs SET run_after = now() WHERE household_id = $1 AND state = 'queued'`,
      [space.householdId],
    );
    await drain(space);
    expect(calls).toEqual([]);
    expect(await steps(space.householdId)).toMatchObject([{ state: "cancelled" }]);
  });
});

/**
 * #2492: a balance whose meaning the file does not show is neither offered in the step «Рахунки» nor recorded on the
 * account the file is applied to; the person types it.
 */
const table = (rows: readonly string[]) =>
  Buffer.from(
    ["Date,Description,Amount,Balance,Currency", ...rows.map((r) => `${r},EUR`)].join("\r\n") + "\r\n",
  );
const CARD = table(["2026-10-01,Shop,10.00,510.00", "2026-10-02,Cafe,5.00,515.00"]);
const RUNNING = table(["2026-10-01,Shop,10.00,10.00", "2026-10-02,Cafe,5.00,15.00"]);
const CARD_CONFIRMED = table(["2026-10-01,Shop,-10.00,510.00", "2026-10-02,Cafe,-5.00,515.00"]);
const ORDINARY = table(["2026-10-01,Shop,-10.00,990.00", "2026-10-02,Pay,50.00,1040.00"]);

async function suggested(space: Space, batchId: string) {
  const res = await call(space, "GET", `/v1/import/batches/${batchId}/accounts`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { accounts: { suggestedBalance: { amount: string } | null }[] }).accounts.map(
    (a) => a.suggestedBalance?.amount ?? null,
  );
}

/** The closing balances the apply handed to the account of a file bound to an account of `kind`. */
async function recorded(bytes: Buffer, kind: "current" | "credit-card"): Promise<unknown[]> {
  const space = await newSpace();
  const key = `${space.householdId}/${space.eur}`;
  accountsOf.set(key, { ...accountsOf.get(key)!, kind });
  const batchId = await parsedBatch(space, "p.csv", bytes);
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode, res.body).toBe(200);
  await drain(space);
  return calls.splice(0).map((c) => c.input["closingBalance"]);
}

describe("IMP-17@poc FR 3: a balance of unknown meaning is not the account's balance", () => {
  it("IMP-17@poc FR 3: the step «Рахунки» offers none for a card debt or a running total, and offers an ordinary one", async () => {
    for (const [bytes, offer] of [
      [CARD, null],
      [RUNNING, null],
      [ORDINARY, "1040.00"],
    ] as const) {
      const space = await newSpace();
      expect(await suggested(space, await parsedBatch(space, "p.csv", bytes, false))).toEqual([offer]);
    }
  });

  it("IMP-17@poc FR 3: the apply records none on an existing account; a confirmed card debt keeps its minus, an ordinary balance is recorded", async () => {
    expect(await recorded(CARD, "credit-card")).toEqual([]);
    expect(await recorded(CARD, "current")).toEqual([]);
    expect(await recorded(RUNNING, "current")).toEqual([]);
    expect(await recorded(CARD_CONFIRMED, "credit-card")).toEqual(["-515"]);
    expect(await recorded(ORDINARY, "current")).toEqual(["1040"]);
  });

  it("IMP-17@poc FR 3: a printed balance below zero is recorded, also beside money in only", async () => {
    const OWED = table(["2026-10-01,Pay,10.00,-500.00", "2026-10-02,Pay,10.00,-490.00"]);
    expect(await recorded(OWED, "credit-card")).toEqual(["-490"]);
    expect(await recorded(OWED, "current")).toEqual(["-490"]);
  });
});

/** The scheduler's daily recovery, an hour after the applies started. */
const recover = (space: Space) =>
  createImportSessionsApplyRecovery({
    db: db.databases.for("import-sessions"),
    transactions: imported,
    audit,
    households: async () => [space.householdId],
    now: () => start + 3_600_000,
    newId: randomUUID,
  }).run();

const resultOf = async (space: Space) =>
  (
    await db.owner.query<{ in_progress: boolean; result: Record<string, unknown> }>(
      `SELECT in_progress, result FROM import_sessions.batch_applications WHERE household_id = $1`,
      [space.householdId],
    )
  ).rows;

/** `appliedWithUpdate`, its process ended after the rows were committed and before the finish. */
async function crashedWithUpdate(space: Space): Promise<string> {
  const batchId = await parsedBatch(
    space,
    "zhovten.csv",
    statement(
      [
        { date: "15.04.2026", amount: "500.00", description: "Зарплата" },
        { date: "20.04.2026", amount: "-60.00", description: "Кава" },
      ],
      "1450.00",
    ),
  );
  const file = await db.owner.query<{ id: string }>(
    `SELECT id FROM import_sessions.batch_files WHERE household_id = $1 AND batch_id = $2`,
    [space.householdId, batchId],
  );
  const decided = await call(space, "POST", `/v1/import/batches/${batchId}/decisions`, {
    decisions: [{ kind: "balance", fileId: file.rows[0]!.id, choice: "update" }],
  });
  expect(decided.statusCode, decided.body).toBe(200);
  crashAfterWrite = true;
  const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
  expect(res.statusCode).toBeGreaterThanOrEqual(500);
  expect(await resultOf(space)).toMatchObject([{ in_progress: true }]);
  return batchId;
}

describe("IMP-17@poc FR 3, IMP-04@main-flows FR 7: a crashed apply is finished with the statement's balance", () => {
  it("IMP-17@poc FR 3: the daily recovery of an apply that ended before its finish leaves the step an ordinary apply leaves, and the job does its work", async () => {
    const ordinary = await newSpace();
    await appliedWithUpdate(ordinary);
    const space = await newSpace();
    const batchId = await crashedWithUpdate(space);
    expect(await steps(space.householdId)).toEqual([]);
    // What is kept for the finish is no part of any answer.
    const read = await call(space, "GET", `/v1/import/batches/${batchId}`);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.body).not.toMatch(/"finish"|"statements"|1450/u);

    await recover(space);

    expect(await steps(space.householdId)).toEqual(await steps(ordinary.householdId));
    expect(await jobs(space.householdId)).toHaveLength(1);
    // The finished result is counts only.
    expect((await resultOf(space)).map((r) => [r.in_progress, Object.keys(r.result)])).toEqual([
      [false, ["counts"]],
    ]);
    await drain(space);
    expect(calls).toEqual([
      {
        op: "reconcile",
        input: expect.objectContaining({
          accountId: space.eur,
          statementEnd: "2026-04-20",
          closingBalance: "1450",
          choice: "update",
          actorId: space.accountId,
        }),
      },
    ]);
    expect(await steps(space.householdId)).toMatchObject([{ state: "done" }]);
  });

  it("IMP-08@main-flows FR 13: a stop asked after the rows were committed loses nothing — the recovery finishes the apply with its step", async () => {
    const ordinary = await newSpace();
    await appliedWithUpdate(ordinary);
    const space = await newSpace();
    const batchId = await crashedWithUpdate(space);
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply/stop`);
    expect(res.statusCode, res.body).toBe(200);
    // The mark keeps what the finish needs.
    expect((await resultOf(space))[0]!.result).toMatchObject({ stop: true, finish: expect.any(Object) });
    await recover(space);
    expect(await steps(space.householdId)).toEqual(await steps(ordinary.householdId));
    expect((await resultOf(space)).map((r) => [r.in_progress, Object.keys(r.result)])).toEqual([
      [false, ["counts"]],
    ]);
  });

  it("IMP-04@main-flows FR 7: apply pressed again after the crash keeps the same step, once; the recovery then changes nothing", async () => {
    const space = await newSpace();
    const batchId = await crashedWithUpdate(space);
    const res = await call(space, "POST", `/v1/import/batches/${batchId}/apply`);
    expect(res.statusCode, res.body).toBe(200);
    expect(leakText(res.body)).not.toContain('"finish"');
    await recover(space);
    expect(await steps(space.householdId)).toMatchObject([
      { state: "pending", choice: "update", closing: "1450.00" },
    ]);
    expect(await jobs(space.householdId)).toHaveLength(1);
  });

  it("IMP-17@poc FR 3: the recovery run twice records no second step", async () => {
    const space = await newSpace();
    await crashedWithUpdate(space);
    await recover(space);
    await recover(space);
    expect(await steps(space.householdId)).toHaveLength(1);
    expect(await jobs(space.householdId)).toHaveLength(1);
  });

  it("IMP-04@main-flows FR 7: an apply in progress with nothing kept for its finish (started by an earlier version) is finished with its counts", async () => {
    const space = await newSpace();
    await crashedWithUpdate(space);
    await db.owner.query(
      `UPDATE import_sessions.batch_applications SET result = result - 'finish' WHERE household_id = $1`,
      [space.householdId],
    );
    await recover(space);
    expect((await resultOf(space)).map((r) => r.in_progress)).toEqual([false]);
    expect(await steps(space.householdId)).toEqual([]);
  });

  it("IMP-04@main-flows FR 7: a write refused to this request but made by a joined one is finished with the writer's kept plan, not this request's", async () => {
    const space = await newSpace();
    // The writer kept another plan: no statement of its own.
    refusedAfterWrite = () =>
      db.owner.query(
        `UPDATE import_sessions.batch_applications SET result = jsonb_set(result, '{finish,statements}', '[]')
          WHERE household_id = $1`,
        [space.householdId],
      );
    await appliedWithUpdate(space);
    expect((await resultOf(space)).map((r) => r.in_progress)).toEqual([false]);
    expect(await steps(space.householdId)).toEqual([]);
  });

  it("IMP-04@main-flows FR 7: the plan is kept only by the attempt in progress — another attempt and a finished apply take nothing", async () => {
    const space = await newSpace();
    const batchId = await crashedWithUpdate(space);
    const row = async () =>
      (
        await db.owner.query<{ result: Record<string, unknown>; attempt_id: string }>(
          `SELECT result, attempt_id FROM import_sessions.batch_applications WHERE batch_id = $1`,
          [batchId],
        )
      ).rows[0]!;
    const keep = (attemptId: string) =>
      db.databases.for("import-sessions").inHousehold(space.householdId, (q) =>
        applicationsTx(q).saveFinish(batchId, attemptId, {
          statements: [],
          balances: [],
          system: "other",
          chosen: [],
        }),
      );
    const before = await row();
    await keep(randomUUID());
    expect(await row()).toEqual(before);
    await recover(space);
    const finished = await row();
    await keep(finished.attempt_id);
    expect(await row()).toEqual(finished);
  });
});
