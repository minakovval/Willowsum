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
  type CategorizationRulePorts,
} from "../src/modules/categorization/index.ts";
import { rulesTx } from "../src/modules/categorization/adapters/db/rules.ts";
import { runsTx } from "../src/modules/categorization/adapters/db/runs.ts";
import { acceptSuggestions } from "../src/modules/categorization/application/acceptance.ts";
import { acceptancesTx } from "../src/modules/categorization/adapters/db/acceptances.ts";
import { undoAcceptance } from "../src/modules/categorization/application/acceptance-undo.ts";
import { startRun } from "../src/modules/categorization/application/runs.ts";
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
  createTransactionRuleTags,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createTransferMatchingServices, type OneSidedDeps } from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-21@poc «Правила з історії розбору» e) (wave 2 row 237) on a real PostgreSQL, through the real API and the worker
 * as src/wiring.ts wires it: the check on the history (FR 18), the suggestions against the space's transactions (FR 19)
 * and rules (FR 20), the acceptance into ordinary rules «з історії» below the existing ones in the order of FR 20 with
 * their tags created and «Застосувати до наявних» as one run with «Відмінити» for 7 days (FR 22), the rejection for
 * good (FR 23), a category deleted or merged before the acceptance (EC8), the count of suggestions on «Правила
 * категорій» (BUD-14 FR 16), the audit (BUD-21 FR 26), another space, a scoped member, the flags, two acceptances at once, and
 * a dead job of the run with its daily recovery. Every file, name and amount is synthetic; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-28";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const DAY = 24 * 60 * 60 * 1000;
const clock = { now: () => NOW };
const off = new Set<string>();
const isEnabled = async (_householdId: string, flag: string) => !off.has(flag);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let keys: SpaceKeys;
let files: FileStorage;
let directory: CategoryDirectory;
let rulePorts: CategorizationRulePorts;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Suggestion {
  ordinal: number;
  kind: string;
  action: string;
  conditions: { field: string; operator: string; value: unknown }[];
  categoryId: string;
  matched: number;
  tags: string[];
  existing: number;
  conflict: { ruleId: string; position: number } | null;
  selected: boolean;
  categoryDeleted: boolean;
}

interface Derivation {
  derivation: { id: string; batchId: string; status: string };
  check: {
    status: string;
    rows: number;
    covered: number | null;
    agreeing: number | null;
    minimum: number;
  } | null;
  existing: { imported: number; matched: number; descriptionsDiffer: boolean; truncated: boolean } | null;
  suggestions: Suggestion[];
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Марта Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

/** Passes of the worker as src/wiring.ts wires it, until the space's events are dispatched and its jobs ended. */
async function runWorker(householdId: string): Promise<void> {
  for (let pass = 0; pass < 30; pass++) {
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
  readonly tags?: string;
  /** The row's date as «дд.мм.рррр»; absent — one row a day from 1 January 2024. */
  readonly date?: string;
}

/**
 * A history file: one row a day from 1 January 2024 (dates as «дд.мм.рррр»), in the order given; the columns «Тип» and
 * «Теги» only when a row has them (as the files of bud21-transfer-rules and bud21-derivation).
 */
function history(lines: readonly Line[]): Buffer {
  const typed = lines.some((l) => l.type !== undefined);
  const tagged = lines.some((l) => l.tags !== undefined);
  const out = [
    ["Дата;Сума;Опис;Категорія", ...(typed ? ["Тип"] : []), ...(tagged ? ["Теги"] : [])].join(";"),
  ];
  lines.forEach((l, i) => {
    const day = new Date(Date.UTC(2024, 0, 1) + i * DAY);
    const date = `${String(day.getUTCDate()).padStart(2, "0")}.${String(day.getUTCMonth() + 1).padStart(2, "0")}.${day.getUTCFullYear()}`;
    const cells = [l.date ?? date, "-120,00", l.description, l.category ?? ""];
    if (typed) cells.push(l.type ?? "витрата");
    if (tagged) cells.push(l.tags ?? "");
    out.push(cells.join(";"));
  });
  return Buffer.from(out.join("\r\n") + "\r\n", "utf8");
}

const times = (n: number, line: Line): Line[] => Array.from({ length: n }, () => line);

/** Uploaded, read by the worker and confirmed with the engine's answers: the derivation's id and batch. */
async function confirmed(space: Space, bytes: Buffer): Promise<{ derivationId: string; batchId: string }> {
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
  return { derivationId: done.json().derivation.id as string, batchId };
}

async function derivation(space: Space, id: string): Promise<Derivation> {
  const res = await call(space, "GET", `/v1/category-rule-derivations/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Derivation;
}

async function categoryNamed(householdId: string, name: string): Promise<string> {
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM categories.categories WHERE household_id = $1 AND name = $2`,
    [householdId, name],
  );
  expect(rows, name).toHaveLength(1);
  return rows[0]!.id;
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

async function add(
  space: Space,
  accountId: string,
  counterparty: string,
  amount = "-12.00",
): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date: "2026-11-27",
    counterparty,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function addMany(space: Space, accountId: string, counterparty: string, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let at = 0; at < n; at += 20)
    ids.push(
      ...(await Promise.all(
        Array.from({ length: Math.min(20, n - at) }, () => add(space, accountId, counterparty)),
      )),
    );
  return ids;
}

async function categoryOf(space: Space, id: string) {
  const res = await call(space, "GET", `/v1/transactions/${id}/category`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { categoryId: string | null; source: string; rule?: { id: string } };
}

async function listRules(space: Space) {
  const res = await call(space, "GET", "/v1/category-rules");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as {
    id: string;
    position: number;
    conditions: { field: string; value: unknown }[];
    categoryId: string;
    tags: string[];
    origin: string | null;
  }[];
}

async function handRule(space: Space, merchant: string, categoryId: string): Promise<string> {
  const res = await call(space, "POST", "/v1/category-rules", {
    conditions: [{ field: "merchant", operator: "equals", value: merchant }],
    accountIds: [],
    categoryId,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const accept = (space: Space, derivationId: string, body: unknown) =>
  call(space, "POST", `/v1/category-rule-derivations/${derivationId}/accept`, body);

const selectedOf = (d: Derivation) =>
  d.suggestions.filter((s) => s.selected).map((s) => ({ ordinal: s.ordinal }));

async function auditRows(householdId: string, type: string) {
  const { rows } = await db.owner.query<{
    entity_id: string;
    action: string;
    changes: { field: string; after: string | null }[];
  }>(
    `SELECT entity_id, action, changes FROM audit.entries WHERE household_id = $1 AND entity_type = $2
      ORDER BY occurred_at, id`,
    [householdId, type],
  );
  return rows.map((r) => ({
    entityId: r.entity_id,
    action: r.action,
    changes: Object.fromEntries(r.changes.map((c) => [c.field, c.after])),
  }));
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
  const flagging = createOneSidedFlagging(db.databases.for("transactions"), { accounts, ledger, audit });
  rulePorts = categorizationRulePorts({
    accounts,
    merchants: createMerchantDirectory(db.databases.for("merchants")),
    inputs: createTransactionRuleInputs(db.databases.for("transactions")),
    tags: createTransactionRuleTags({
      db: db.databases.for("transactions"),
      accounts,
      newId: randomUUID,
      flags: { isEnabled },
    }),
    transfers: {
      flagging,
      enabled: async (h) =>
        (await isEnabled(h, "categorization.history-rules")) &&
        (await isEnabled(h, "transactions.transfers")),
    },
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
    flag: (h, actor, items) => flagging.flag(h, actor, items),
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
              merchants: rulePorts.merchants,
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
          rules: rulePorts,
          clock,
          history: { source: historyRows, newId: randomUUID, transfers: directory },
          flags: { isEnabled },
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

beforeEach(() => {
  off.clear();
});

const undo = (space: Space, acceptanceId: string, principal?: { role?: string; scoped?: boolean }) =>
  call(space, "POST", `/v1/category-rule-acceptances/${acceptanceId}/undo`, {}, principal);

/** «SILPO» ×5 «Продукти», «ATB» ×4 «Ринок»; the space has 3 «SILPO» and 2 «ATB» transactions, none with a category. */
async function accepted(apply: boolean) {
  const space = await newSpace();
  const { derivationId, batchId } = await confirmed(
    space,
    history([
      ...times(5, { description: "SILPO", category: "Продукти" }),
      ...times(4, { description: "ATB", category: "Ринок" }),
    ]),
  );
  const account = await createAccount(space);
  const silpo = await addMany(space, account, "SILPO", 3);
  const atb = await addMany(space, account, "ATB", 2);
  await runWorker(space.householdId);
  const got = await derivation(space, derivationId);
  const res = await accept(space, derivationId, { suggestions: selectedOf(got), apply });
  expect(res.statusCode, res.body).toBe(201);
  return { space, derivationId, batchId, silpo, atb, got, accepted: res.json() };
}

describe("BUD-21@main-flows FR 12: the acceptance applies only to transactions without a category", () => {
  it("BUD-21@main-flows FR 12: of 5 matching transactions one was set by hand — the dialog and the summary count the 4 without a category, the manual one stays", async () => {
    const space = await newSpace();
    const { derivationId } = await confirmed(
      space,
      history([
        ...times(5, { description: "SILPO", category: "Продукти" }),
        ...times(4, { description: "ATB", category: "Ринок" }),
      ]),
    );
    const account = await createAccount(space);
    const silpo = await addMany(space, account, "SILPO", 3);
    const atb = await addMany(space, account, "ATB", 2);
    await runWorker(space.householdId);
    const home = await categoryNamed(space.householdId, "Дім");
    const set = await call(space, "PUT", `/v1/transactions/${silpo[0]!}/category`, { categoryId: home });
    expect(set.statusCode, set.body).toBe(200);
    const got = await derivation(space, derivationId);
    const body = { suggestions: selectedOf(got) };
    const matches = await call(space, "POST", `/v1/category-rule-derivations/${derivationId}/matches`, body);
    expect(matches.json()).toEqual({ count: 4, withoutCategory: 4, transfers: 0, truncated: false });

    const res = await accept(space, derivationId, { ...body, apply: true });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().summary).toEqual({ rules: 2, categorized: 4 });
    expect(res.json().run).toMatchObject({
      status: "completed",
      count: 4,
      changed: 4,
      skipped: { manual: 0 },
    });
    expect(await categoryOf(space, silpo[0]!)).toMatchObject({ categoryId: home, source: "manual" });
    for (const id of [...silpo.slice(1), ...atb])
      expect(await categoryOf(space, id)).toMatchObject({ source: "rule" });
  });

  it("BUD-21@main-flows FR 12: a transaction that got a category from a rule after the plan, before its turn in the run, keeps it; the other one is categorized", async () => {
    const space = await newSpace();
    // The history file brings the categories «Продукти» and «Дім» into the space.
    await confirmed(
      space,
      history([
        ...times(3, { description: "SILPO", category: "Продукти" }),
        ...times(3, { description: "EPICENTR", category: "Дім" }),
      ]),
    );
    const account = await createAccount(space);
    const home = await categoryNamed(space.householdId, "Дім");
    await handRule(space, "SILPO", home);
    const ruled = await add(space, account, "SILPO");
    const plain = await add(space, account, "ATB");
    await runWorker(space.householdId);
    expect(await categoryOf(space, ruled)).toMatchObject({ categoryId: home, source: "rule" });
    const groceries = await categoryNamed(space.householdId, "Продукти");
    const merchant = (value: string): RuleCondition[] => [{ field: "merchant", operator: "equals", value }];
    const names = await rulePorts.merchants.knownNames(space.householdId, ["SILPO", "ATB"]);
    const [ruleA, ruleB, runId] = [randomUUID(), randomUUID(), randomUUID()];
    const rule = (id: string, ordinal: number, name: string) => ({
      id,
      ordinal,
      conditions: merchant(names.get(name)!),
      accountIds: [],
      categoryId: groceries,
      tags: [],
      matched: 5,
      rows: [1],
      transfer: false,
    });
    // A stale plan (made before the hand rule categorized «SILPO»): both transactions in it; the job takes them later.
    const done = await db.databases.for("categorization").inHousehold(space.householdId, (q) =>
      acceptSuggestions(rulesTx(q), runsTx(q), {
        householdId: space.householdId,
        actorAccountId: space.accountId,
        derivationId: randomUUID(),
        rules: [rule(ruleA, 1, "SILPO"), rule(ruleB, 2, "ATB")],
        plan: {
          transactionIds: [ruled, plain],
          rules: [
            { ruleId: ruleA, categoryId: groceries, tagRuleId: null, tags: [] },
            { ruleId: ruleB, categoryId: groceries, tagRuleId: null, tags: [] },
          ],
          transfers: 0,
          withoutCategory: 2,
          truncated: false,
        },
        runId,
        now: NOW,
      }),
    );
    expect(done.kind).toBe("ok");
    await runWorker(space.householdId);
    expect(await categoryOf(space, ruled)).toMatchObject({ categoryId: home, source: "rule" });
    expect(await categoryOf(space, plain)).toMatchObject({ categoryId: groceries, source: "rule" });
    const report = await call(space, "GET", `/v1/category-rule-runs/${runId}`);
    expect(report.json()).toMatchObject({ status: "completed", changed: 1 });
  });
});

describe("BUD-21@main-flows FR 11: «Відмінити» of an accepted acceptance", () => {
  it("BUD-21@main-flows FR 11: the toast's numbers (2 rules, 5 transactions), «Відмінити» takes the rules back and the categories, and says which «Готово» to return to", async () => {
    const { space, derivationId, batchId, silpo, atb, accepted: result } = await accepted(true);
    expect(result.summary).toEqual({ rules: 2, categorized: 5 });
    expect(result.undoUntil).toBe(new Date(NOW + 7 * DAY).toISOString());
    expect(await listRules(space)).toHaveLength(2);

    const res = await undo(space, result.acceptanceId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      derivationId,
      batchId,
      rulesRemoved: 2,
      run: { status: "undone", undo: { restored: 5, notRestored: 0 } },
    });
    expect(await listRules(space)).toHaveLength(0);
    for (const id of [...silpo, ...atb])
      expect(await categoryOf(space, id)).toMatchObject({ categoryId: null, source: "none" });
    // The suggestions are back as not accepted (the page «Правила з вашої історії» shows them again).
    const back = await derivation(space, derivationId);
    expect(back.suggestions.filter((s) => s.selected)).toHaveLength(2);

    const twice = await undo(space, result.acceptanceId);
    expect(twice.statusCode).toBe(409);
    expect(twice.json().code).toBe("RULE_RUN_UNDONE");
  });

  it("BUD-21@main-flows FR 11: a transaction changed after the acceptance keeps its new category; the others go back", async () => {
    const { space, silpo, accepted: result } = await accepted(true);
    const home = await categoryNamed(space.householdId, "Дім");
    const set = await call(space, "PUT", `/v1/transactions/${silpo[0]!}/category`, { categoryId: home });
    expect(set.statusCode, set.body).toBe(200);
    const res = await undo(space, result.acceptanceId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().run).toMatchObject({ status: "undone", undo: { restored: 4, notRestored: 1 } });
    expect(await categoryOf(space, silpo[0]!)).toMatchObject({ categoryId: home, source: "manual" });
    expect(await categoryOf(space, silpo[1]!)).toMatchObject({ categoryId: null, source: "none" });
  });

  it("BUD-21@main-flows FR 11: an acceptance without «Розібрати й минулі транзакції» has no run — «Відмінити» takes only the rules back, other rules stay", async () => {
    const { space, accepted: result } = await accepted(false);
    expect(result.summary).toEqual({ rules: 2, categorized: 0 });
    expect(result.run).toBeNull();
    const mine = await handRule(space, "BOLT", await categoryNamed(space.householdId, "Дім"));
    const res = await undo(space, result.acceptanceId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ rulesRemoved: 2, run: null });
    expect((await listRules(space)).map((r) => [r.id, r.position])).toEqual([[mine, 1]]);
  });

  it("BUD-21@main-flows FR 12: «Відмінити» works for 7 days — after 8 days it is refused (409) and the rules and categories stay", async () => {
    const { space, silpo, accepted: result } = await accepted(true);
    await db.owner.query(
      `UPDATE categorization.history_acceptances SET created_at = created_at - interval '8 days' WHERE household_id = $1`,
      [space.householdId],
    );
    const res = await undo(space, result.acceptanceId);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("RULE_RUN_UNDO_EXPIRED");
    expect(await listRules(space)).toHaveLength(2);
    expect(await categoryOf(space, silpo[1]!)).toMatchObject({ source: "rule" });
  });

  it("BUD-21@main-flows FR 11: two «Відмінити» at once — one succeeds, the other is told it is undone; nothing is removed twice", async () => {
    const { space, accepted: result } = await accepted(true);
    const both = await Promise.all([undo(space, result.acceptanceId), undo(space, result.acceptanceId)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await listRules(space)).toHaveLength(0);
  });

  it("BUD-21@main-flows FR 11: another space's acceptance is not found, a viewer or a scoped member is refused, the flag off — not found; nothing changes", async () => {
    const { space, accepted: result } = await accepted(true);
    const other = await newSpace();
    expect((await undo(other, result.acceptanceId)).statusCode).toBe(404);
    expect((await undo(space, randomUUID())).statusCode).toBe(404);
    expect((await undo(space, result.acceptanceId, { role: "viewer" })).statusCode).toBe(403);
    expect((await undo(space, result.acceptanceId, { role: "editor", scoped: true })).statusCode).toBe(403);
    off.add("categorization.history-rules");
    expect((await undo(space, result.acceptanceId)).statusCode).toBe(404);
    off.clear();
    expect(await listRules(space)).toHaveLength(2);
  });

  it("BUD-21@main-flows FR 11: the undo is in the audit log with the number of rules taken back, nothing of the file", async () => {
    const { space, derivationId, accepted: result } = await accepted(true);
    await undo(space, result.acceptanceId);
    await runWorker(space.householdId);
    const entries = await auditRows(space.householdId, "categorization.history-derivation");
    const undone = entries.filter((e) => e.changes.undone !== undefined);
    expect(undone).toEqual([{ entityId: derivationId, action: "update", changes: { undone: "2" } }]);
  });
});

describe("BUD-21@main-flows FR 11: «Відмінити» while a run of the space starts", () => {
  it("BUD-21@main-flows FR 11: the undo takes the rules lock before the run's undo — a run started meanwhile does not deadlock with it; the undo is told `running` and changes nothing", async () => {
    const { space, accepted: result } = await accepted(true);
    await runWorker(space.householdId);
    const ruleId = (await listRules(space))[0]!.id;
    let undoAtRulesLock!: () => void;
    let startHoldsRulesLock!: () => void;
    const undoWaits = new Promise<void>((r) => (undoAtRulesLock = r));
    const startHolds = new Promise<void>((r) => (startHoldsRulesLock = r));
    const categorization = db.databases.for("categorization");
    const undoing = categorization.inHousehold(space.householdId, async (q) => {
      const real = rulesTx(q);
      // The undo reaches the rules lock only after the run's start holds it.
      const gated = {
        ...real,
        lockRules: async (householdId: string) => {
          undoAtRulesLock();
          await startHolds;
          return real.lockRules(householdId);
        },
      };
      return undoAcceptance(acceptancesTx(q), gated, runsTx(q), {
        householdId: space.householdId,
        actorAccountId: space.accountId,
        acceptanceId: result.acceptanceId,
        now: NOW + 1000,
      });
    });
    const starting = categorization.inHousehold(space.householdId, async (q) => {
      await undoWaits;
      await rulesTx(q).lockRules(space.householdId);
      startHoldsRulesLock();
      return startRun(rulesTx(q), runsTx(q), {
        householdId: space.householdId,
        actorAccountId: space.accountId,
        id: randomUUID(),
        ruleId,
        transactionIds: [],
        truncated: false,
        now: NOW + 1000,
      });
    });
    const [undone, started] = await Promise.all([undoing, starting]);
    expect(started.kind).toBe("ok");
    expect(undone.kind).toBe("running");
    expect(await listRules(space)).toHaveLength(2);
  });
});
