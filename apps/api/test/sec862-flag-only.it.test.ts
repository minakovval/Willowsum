import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createCategoriesServices,
  createCategoryDirectory,
  createHistoryLabels,
  type CategoryDirectory,
} from "../src/modules/categories/index.ts";
import {
  categorizationRulePorts,
  createCategorizationServices,
  createHistoryDerivations,
} from "../src/modules/categorization/index.ts";
import { rulesTx } from "../src/modules/categorization/adapters/db/rules.ts";
import { createRule } from "../src/modules/categorization/application/rules.ts";
import type { RuleCondition } from "../src/modules/categorization/domain/rule.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createHistoryDerivationRows,
  createImportSessionsServices,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import {
  createOneSidedFlagging,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionsServices,
  createBudgetTransactions,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferMatchingServices, type OneSidedDeps } from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-21@poc «Правила з історії розбору» d) (wave 2 row 236) on a real PostgreSQL, through the real API and the worker
 * as src/wiring.ts wires it: the suggestions «Переказ» derived from the file's transfer rows (FR 16, EC11) and what a
 * rule «категорія „Переказ“» does on a new transaction by the owner's answer of 2026-11-27 (option б) — the
 * transaction goes to «Пари» as a one-sided transfer awaiting «Це переказ» / «Це не переказ», never becomes a transfer
 * nor gets «Переказ» by itself, and a confirmed pair takes precedence (AC18). Also: a lower rule gives no category,
 * the release flags off, another space, the audit entry without the transaction's text, a dead job and its daily
 * recovery. Every file, name and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-28";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const clock = { now: () => NOW };
const OWN_CARD = "На свою картку";
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let keys: SpaceKeys;
let files: FileStorage;
let directory: CategoryDirectory;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Transaction {
  id: string;
  transfer: { id: string; counterpartId: string } | null;
  oneSidedTransfer: { state: string; evidence: string[] } | null;
}

interface Suggestion {
  kind: string;
  action: string;
  conditions: { field: string; operator: string; value: unknown }[];
  categoryId: string;
  matched: number;
  agreeing: number;
  exceptions: { items: { row: number; categoryId: string }[]; count: number };
  selected?: boolean;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Оксана Синтетична" });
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

/** Passes of the worker as src/wiring.ts wires it, until the space's events are dispatched and its jobs ended. */
async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 20; pass++) {
    const { rows } = await db.owner.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM import_sessions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.jobs WHERE household_id = $1 AND state IN ('queued', 'running'))
            + (SELECT count(*) FROM transactions.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL)
            + (SELECT count(*) FROM categories.outbox_events WHERE household_id = $1 AND dispatched_at IS NULL) AS n`,
      [householdId],
    );
    if (Number(rows[0]!.n) === 0) return;
    const worker = createWorker({
      ...workerQueues(db.databases, { isEnabled }, { files, keys }),
      households: async () => [householdId],
      retryDelayMs: () => 0,
    });
    try {
      await worker.tick();
      await worker.idle();
    } finally {
      await worker.stop();
    }
  }
}

function upload(space: Space, bytes: Buffer) {
  const boundary = `ws-${randomUUID()}`;
  return app.inject({
    method: "POST",
    url: "/v1/import/history-files",
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="istoriya.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
}

interface Line {
  readonly description: string;
  /** The user's category; empty — none (a transfer row by its «Тип»). */
  readonly category?: string;
  /** The column «Тип»: «переказ» marks a transfer (FR 5). */
  readonly type?: string;
}

/** A history file with the column «Тип»: one row a day from 1 January 2025, in the order given. */
function history(lines: readonly Line[]): Buffer {
  const out = ["Дата;Сума;Опис;Категорія;Тип"];
  lines.forEach((l, i) => {
    const day = new Date(Date.UTC(2025, 0, 1) + i * 86_400_000);
    const date = `${String(day.getUTCDate()).padStart(2, "0")}.${String(day.getUTCMonth() + 1).padStart(2, "0")}.${day.getUTCFullYear()}`;
    out.push(`${date};-1 000,00;${l.description};${l.category ?? ""};${l.type ?? "витрата"}`);
  });
  return Buffer.from(out.join("\r\n") + "\r\n", "utf8");
}

const times = (n: number, line: Line): Line[] => Array.from({ length: n }, () => line);
const transferLine: Line = { description: OWN_CARD, type: "переказ" };
const silpo: Line = { description: "SILPO", category: "Продукти" };

/** Uploaded, read by the worker and confirmed with the engine's answers; the derivation's suggestions. */
async function derived(space: Space, bytes: Buffer): Promise<{ suggestions: Suggestion[]; view: unknown }> {
  const res = await upload(space, bytes);
  expect(res.statusCode, res.body).toBe(201);
  const batchId = res.json().batch.id as string;
  await runWorker(space.householdId);
  const view = await call(space, "GET", `/v1/import/history-files/${batchId}`);
  expect(view.statusCode, view.body).toBe(200);
  const done = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
    parseId: view.json().parseId,
  });
  expect(done.statusCode, done.body).toBe(200);
  const derivationId = done.json().derivation.id as string;
  const got = await call(space, "GET", `/v1/category-rule-derivations/${derivationId}`);
  expect(got.statusCode, got.body).toBe(200);
  expect(got.json().derivation.status).toBe("completed");
  return { suggestions: got.json().suggestions as Suggestion[], view: view.json() };
}

const transferCategory = async (householdId: string): Promise<string> =>
  (await directory.serviceCategory(householdId, "transfer"))!.id;

async function categoryNamed(householdId: string, name: string): Promise<string> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM categories.categories WHERE household_id = $1 AND name = $2`,
    [householdId, name],
  );
  expect(rows, name).toHaveLength(1);
  return rows[0]!.id;
}

/**
 * A rule made from a suggestion as its acceptance writes it (the acceptance of row 237: an ordinary category rule with
 * the suggestion's conditions and category) — at the lowest priority, like «Нове правило».
 */
async function ruleFrom(space: Space, s: { conditions: Suggestion["conditions"]; categoryId: string }) {
  const result = await db.databases.for("categorization").inHousehold(space.householdId, (q) =>
    createRule(rulesTx(q), {
      householdId: space.householdId,
      actorAccountId: space.accountId,
      id: randomUUID(),
      fields: {
        conditions: s.conditions as unknown as RuleCondition[],
        accountIds: [],
        categoryId: s.categoryId,
        enabled: true,
        tags: [],
      },
    }),
  );
  expect(result.kind).toBe("ok");
  return (result as { rule: { id: string } }).rule.id;
}

/** The rule of AC18 straight away: «Мерчант дорівнює <merchant of «На свою картку»>» → «Переказ». */
async function ownCardRule(space: Space): Promise<string> {
  const { suggestions } = await derived(space, history([...times(6, transferLine), ...times(3, silpo)]));
  const transfer = suggestions.find((s) => s.action === "transfer");
  expect(transfer, JSON.stringify(suggestions)).toBeDefined();
  return ruleFrom(space, transfer!);
}

async function createAccount(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Рахунок ${randomUUID().slice(0, 6)}`,
    balance: { amount: "50000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function add(space: Space, accountId: string, amount: string, counterparty: string): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date: "2026-11-27",
    counterparty,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const get = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json() as Transaction;

async function categoryOf(space: Space, id: string) {
  const res = await call(space, "GET", `/v1/transactions/${id}/category`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { categoryId: string | null; source: string };
}

async function oneSidedList(space: Space) {
  const res = await call(space, "GET", "/v1/one-sided-transfers");
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    count: number;
    items: { transactionId: string; state: string; evidence: string[] }[];
  };
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    scanner: testVirusScanner(),
    now: () => new Date(clock.now()),
  });
  directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const ledger = createLedger(db.databases.for("ledger"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const rates = (requests: Parameters<typeof fx.rates>[0]) => fx.rates(requests);
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const rulePorts = () =>
    categorizationRulePorts({
      accounts,
      merchants: createMerchantDirectory(db.databases.for("merchants")),
      inputs: createTransactionRuleInputs(db.databases.for("transactions")),
    });
  const historyRows = createHistoryDerivationRows({
    db: db.databases.for("import-sessions"),
    keys,
    accounts,
  });
  const oneSided: OneSidedDeps = {
    singles: (h, limit) => candidates.singles(h, limit),
    oneSided: (h, limit) => candidates.oneSided(h, limit),
    confirmed: (h, limit) => candidates.confirmed(h, limit),
    cards: async () => new Set<string>(),
    flag: (h, actor, items) =>
      createOneSidedFlagging(db.databases.for("transactions"), { accounts, ledger, audit }).flag(
        h,
        actor,
        items,
      ),
    today: async () => TODAY,
  };
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled },
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys,
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock,
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock,
          newId: randomUUID,
          categories: directory,
          flags: { isEnabled },
          rates,
        }),
        transferMatching: createTransferMatchingServices({ candidates, rates, oneSided }),
        categories: createCategoriesServices({ audit, clock, newId: randomUUID, usage: [] }),
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          history: {
            keys,
            accounts,
            labels: createHistoryLabels({
              db: db.databases.for("categories"),
              audit,
              newId: randomUUID,
              clock,
            }),
            derivation: createHistoryDerivations({
              db: db.databases.for("categorization"),
              source: historyRows,
              merchants: rulePorts().merchants,
              transfers: directory,
              audit,
              newId: randomUUID,
              clock,
            }),
          },
        }),
        categorization: createCategorizationServices({
          transactions: createTransactionLookup(db.databases.for("transactions")),
          categories: directory,
          audit,
          rules: rulePorts(),
          clock,
          history: { source: historyRows, newId: randomUUID, transfers: directory },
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

// ---- sec862 -------------------------------------------------------------------------------------------------

async function twoRulesSec(space: Space) {
  const transferRuleId = await ownCardRule(space);
  const rules = await call(space, "GET", "/v1/category-rules");
  const transferRule = (rules.json().items as { id: string; conditions: Suggestion["conditions"] }[]).find(
    (r) => r.id === transferRuleId,
  )!;
  const groceries = await categoryNamed(space.householdId, "Продукти");
  const groceriesRuleId = await ruleFrom(space, {
    conditions: transferRule.conditions,
    categoryId: groceries,
  });
  return { transferRuleId, groceriesRuleId, groceries };
}

const budgetReads = () => createBudgetTransactions(db.databases.for("transactions"));
const counted = async (space: Space, accountId: string) =>
  (await budgetReads().inPeriod(space.householdId, [accountId], "2026-11-01", "2026-11-30")).map((r) => r.id);

describe("sec862: budget actuals count a flagged transaction once, a confirmed one never", () => {
  it("sec862: flagged — counted once under the lower rule's category; «Це переказ» — out of the actuals; «Це не переказ» — back in once", async () => {
    const space = await newSpace();
    const { groceries } = await twoRulesSec(space);
    const account = await createAccount(space);
    const id = await add(space, account, "-1000.00", OWN_CARD);
    await runWorker(space.householdId);
    expect((await get(space, id)).oneSidedTransfer?.state).toBe("flagged");
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries });
    expect(await counted(space, account)).toEqual([id]);
    const yes = await call(space, "PUT", `/v1/transactions/${id}/one-sided-transfer`, { isTransfer: true });
    expect(yes.statusCode, yes.body).toBe(200);
    expect(await counted(space, account)).toEqual([]);
    expect(await budgetReads().firstDate(space.householdId, [account])).toBeNull();
    // Running the worker again (a retry of the job) neither flags again nor un-marks.
    await runWorker(space.householdId);
    expect((await get(space, id)).oneSidedTransfer?.state).toBe("marked");
    expect(await counted(space, account)).toEqual([]);
  });

  it("sec862: «Це не переказ» is final — a retry of the import job does not flag it again and the actuals keep it once", async () => {
    const space = await newSpace();
    await twoRulesSec(space);
    const account = await createAccount(space);
    const id = await add(space, account, "-1000.00", OWN_CARD);
    await runWorker(space.householdId);
    const no = await call(space, "PUT", `/v1/transactions/${id}/one-sided-transfer`, { isTransfer: false });
    expect(no.statusCode, no.body).toBe(200);
    await db.owner.query(`UPDATE categorization.jobs SET state = 'queued' WHERE household_id = $1`, [
      space.householdId,
    ]);
    await runWorker(space.householdId);
    expect((await get(space, id)).oneSidedTransfer).toBeNull();
    expect(await counted(space, account)).toEqual([id]);
  });

  it("sec862: with the transfer flags off the rule «Переказ» does nothing, the lower rule still gives the category once", async () => {
    const space = await newSpace();
    const { groceries } = await twoRulesSec(space);
    const account = await createAccount(space);
    off.add("transactions.transfers");
    const id = await add(space, account, "-1000.00", OWN_CARD);
    await runWorker(space.householdId);
    off.clear();
    expect((await get(space, id)).oneSidedTransfer).toBeNull();
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries });
    expect(await counted(space, account)).toEqual([id]);
  });
});

describe("sec862: the hint and the apply stay in the caller's space", () => {
  it("sec862: the hint of a space with no rules shows nothing of another space's rules, categories or «Переказ»", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const { groceries } = await twoRulesSec(a);
    const accountB = await createAccount(b);
    const url = (accountId: string) =>
      `/v1/category-suggestions?${new URLSearchParams({ counterparty: OWN_CARD, type: "expense", amount: "10.00", currency: "EUR", accountId })}`;
    const res = await call(b, "GET", url(accountB));
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { suggestion: unknown }).suggestion).toBeNull();
    const text = leakText(res.body);
    for (const secret of [groceries, a.householdId, await transferCategory(a.householdId)])
      expect(text).not.toContain(secret);
    // Space A's own hint is the lower rule's category, never «Переказ».
    const own = await call(a, "GET", url(await createAccount(a)));
    expect(own.json().suggestion).toMatchObject({ categoryId: groceries });
    expect(leakText(own.body)).not.toContain(await transferCategory(a.householdId));
  });

  it("sec862: «Застосувати до наявних» of the lower rule changes only the caller's rows; a viewer and another space get no run", async () => {
    const a = await newSpace();
    const b = await newSpace();
    const { groceriesRuleId, groceries } = await twoRulesSec(a);
    await twoRulesSec(b);
    const accA = await createAccount(a);
    const accB = await createAccount(b);
    off.add("transactions.transfers");
    const idA = await add(a, accA, "-1000.00", OWN_CARD);
    const idB = await add(b, accB, "-1000.00", OWN_CARD);
    await runWorker(a.householdId);
    await runWorker(b.householdId);
    off.clear();
    // Reset to uncategorized so the run has something to do.
    await db.owner.query(`DELETE FROM categorization.transaction_categories WHERE household_id = ANY($1)`, [
      [a.householdId, b.householdId],
    ]);
    const before = await categoryOf(b, idB);
    const viewer = await app.inject({
      method: "POST",
      url: `/v1/category-rules/${groceriesRuleId}/apply`,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: a.accountId, householdId: a.householdId, role: "viewer" }),
        "content-type": "application/json",
      },
      payload: "{}",
    });
    expect(viewer.statusCode, viewer.body).toBe(403);
    expect((await call(b, "POST", `/v1/category-rules/${groceriesRuleId}/apply`, {})).statusCode).toBe(404);
    const ok = await call(a, "POST", `/v1/category-rules/${groceriesRuleId}/apply`, {});
    expect(ok.statusCode, ok.body).toBe(201);
    await runWorker(a.householdId);
    expect(await categoryOf(a, idA)).toMatchObject({ categoryId: groceries, source: "rule" });
    expect(await categoryOf(b, idB)).toEqual(before);
    const { rows } = await db.owner.query<{ n: string }>(
      `SELECT count(*) n FROM categorization.transaction_categories WHERE household_id <> $1 AND category_id = $2`,
      [a.householdId, groceries],
    );
    expect(Number(rows[0]!.n)).toBe(0);
  });
});

describe("sec862: a rule flags only when a rule «Переказ» matches", () => {
  it("sec862: a transaction only an ordinary rule matches is categorized and never flagged", async () => {
    const space = await newSpace();
    const { transferRuleId } = await twoRulesSec(space);
    const rules = (await call(space, "GET", "/v1/category-rules")).json().items as {
      id: string;
      conditions: Suggestion["conditions"];
    }[];
    const conditions = rules.find((r) => r.id === transferRuleId)!.conditions;
    expect((await call(space, "DELETE", `/v1/category-rules/${transferRuleId}`)).statusCode).toBeLessThan(
      300,
    );
    const account = await createAccount(space);
    const id = await add(space, account, "-1000.00", OWN_CARD);
    await runWorker(space.householdId);
    expect(conditions.length).toBeGreaterThan(0);
    expect(await categoryOf(space, id)).toMatchObject({ source: "rule" });
    expect((await get(space, id)).oneSidedTransfer).toBeNull();
    expect((await oneSidedList(space)).count).toBe(0);
    expect(await counted(space, account)).toEqual([id]);
  });

  it("sec862: an ordinary rule with tags above a rule «Переказ» does not hide it — the category is the upper one's and the transaction is flagged", async () => {
    const space = await newSpace();
    const { transferRuleId } = await twoRulesSec(space);
    const rules = (await call(space, "GET", "/v1/category-rules")).json().items as {
      id: string;
      conditions: Suggestion["conditions"];
    }[];
    const conditions = rules.find((r) => r.id === transferRuleId)!.conditions;
    const transfer = await transferCategory(space.householdId);
    const groceries = await categoryNamed(space.householdId, "Продукти");
    for (const r of rules) await call(space, "DELETE", `/v1/category-rules/${r.id}`);
    const make = (categoryId: string, tags: string[]) =>
      db.databases.for("categorization").inHousehold(space.householdId, (q) =>
        createRule(rulesTx(q), {
          householdId: space.householdId,
          actorAccountId: space.accountId,
          id: randomUUID(),
          fields: {
            conditions: conditions as unknown as RuleCondition[],
            accountIds: [],
            categoryId,
            enabled: true,
            tags,
          },
        }),
      );
    expect((await make(groceries, ["sec862"])).kind).toBe("ok");
    expect((await make(transfer, [])).kind).toBe("ok");
    const account = await createAccount(space);
    const id = await add(space, account, "-1000.00", OWN_CARD);
    await runWorker(space.householdId);
    expect(await categoryOf(space, id)).toMatchObject({ categoryId: groceries, source: "rule" });
    expect((await get(space, id)).oneSidedTransfer?.state).toBe("flagged");
    expect(await counted(space, account)).toEqual([id]);
  });
});
