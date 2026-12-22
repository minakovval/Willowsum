import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../src/platform/adapters/captcha/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import {
  createAccountDirectory,
  createAccountList,
  createAccountsServices,
  createCreditAccounts,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createBudgetAccounts } from "../src/modules/budget/index.ts";
import { createCashflowServices } from "../src/modules/cashflow/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalFlows, createGoalSpends } from "../src/modules/goals/index.ts";
import {
  createHouseholdServices,
  createHouseholdSpaces,
  createSpaceKeys,
} from "../src/modules/household/index.ts";
import { createIdentityErasure, createIdentityServices } from "../src/modules/identity/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createBudgetTransactions,
  createCashflowMovements,
  createTransactionLookup,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import {
  createTransferMatchingServices,
  createTransferProposalSides,
} from "../src/modules/transfer-matching/index.ts";
import { fakeFlags } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ACC-08@accounts, server side, through the real API on a real PostgreSQL: several spaces of one owner — create, list,
 * switch (the `Willowsum-Space` header), rename, the limit of 10 and the isolation of two spaces of the same owner.
 * Synthetic data only.
 */
const WEB = "http://localhost:5173";
const PASSWORD = "synthetic lower case words";
const NAME = "Ярема Просторовий";

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let audit: AuditLog;
/** The release flag `household.spaces`, as the test switches it. */
let spacesFlag = true;
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];

let ipCounter = 0;
const nextIp = () => `192.0.2.${(++ipCounter % 250) + 1}`;
let seq = 0;

type Method = "GET" | "POST" | "PATCH";
interface Options {
  body?: unknown;
  cookie?: string | undefined;
  space?: string | undefined;
  key?: string;
}

function request(method: Method, url: string, options: Options = {}) {
  return app.inject({
    method,
    url,
    remoteAddress: nextIp(),
    headers: {
      origin: WEB,
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.space !== undefined ? { "willowsum-space": options.space } : {}),
      ...(options.key !== undefined ? { "idempotency-key": options.key } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
}

interface SpaceRow {
  id: string;
  name: string;
  role: string;
  current: boolean;
}

/** A new account, confirmed and signed in (its first space exists after the sign-in, FR 1). */
async function signedIn(label: string) {
  const email = `acc08spaces-${label}.${++seq}@example.test`;
  const registration = await request("POST", "/v1/registrations", {
    body: { name: NAME, email, password: PASSWORD, captchaToken: SYNTHETIC_CAPTCHA_PASS },
  });
  expect(registration.statusCode).toBe(200);
  await Promise.all(pending.splice(0));
  const letter = mail.sent.filter((m) => m.to === email).at(-1)!;
  const token = /\/verify\?token=([A-Za-z0-9_-]{43})/.exec(letter.text)![1]!;
  await request("POST", "/v1/email-confirmations", { body: { token } });
  const res = await request("POST", "/v1/sessions", { body: { email, password: PASSWORD } });
  expect(res.json()).toEqual({ status: "signed-in" });
  const set = res.headers["set-cookie"];
  const cookie = (Array.isArray(set) ? set : [set!]).find((c) => c.startsWith("session="))!.split(";")[0]!;

  const send = (method: Method, url: string, options: Omit<Options, "cookie"> = {}) =>
    request(method, url, { ...options, cookie });
  const list = async (space?: string): Promise<SpaceRow[]> => {
    const answer = await send("GET", "/v1/spaces", { space });
    expect(answer.statusCode).toBe(200);
    return answer.json<{ spaces: SpaceRow[] }>().spaces;
  };
  const create = (name: string, extra: { timeZone?: string; key?: string; space?: string } = {}) =>
    send("POST", "/v1/spaces", {
      body: { name, ...(extra.timeZone !== undefined ? { timeZone: extra.timeZone } : {}) },
      ...(extra.key !== undefined ? { key: extra.key } : {}),
      ...(extra.space !== undefined ? { space: extra.space } : {}),
    });
  const created = async (name: string): Promise<string> => {
    const answer = await create(name);
    expect(answer.statusCode).toBe(201);
    return answer.json<{ id: string }>().id;
  };
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM identity.accounts WHERE email_normalized = $1`,
    [email],
  );
  const accountId = rows[0]!.id;
  const first = (await list())[0]!.id;
  return { accountId, first, send, list, create, created };
}

/** Spaces the account owns, as stored. */
async function ownedSpaces(accountId: string): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM household.account_spaces WHERE account_id = $1 AND role = 'owner'`,
    [accountId],
  );
  return rows[0]!.n;
}

async function spaceRecords(accountId: string): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM household.households h
      WHERE EXISTS (SELECT 1 FROM household.persons p
                     WHERE p.household_id = h.household_id AND p.account_id = $1)`,
    [accountId],
  );
  return rows[0]!.n;
}

type Caller = Awaited<ReturnType<typeof signedIn>>;

interface Group {
  id: string;
  categories: { id: string; name: string }[];
}

async function addCategory(caller: Caller, space: string, name: string): Promise<string> {
  const tree = (await caller.send("GET", "/v1/categories", { space })).json<{ groups: Group[] }>();
  const res = await caller.send("POST", "/v1/categories", {
    space,
    body: { groupId: tree.groups[0]!.id, name },
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ id: string }>().id;
}

async function categoryIds(caller: Caller, space: string): Promise<string[]> {
  const res = await caller.send("GET", "/v1/categories", { space });
  expect(res.statusCode).toBe(200);
  return res.json<{ groups: Group[] }>().groups.flatMap((g) => g.categories.map((c) => c.id));
}

beforeAll(async () => {
  db = await setupRealModules(4);
  const spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const services = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit,
    webOrigin: WEB,
    spaces,
    deliver: (task) => {
      pending.push(task());
    },
  });
  const flags = fakeFlags();
  // The report of AC3 (cashflow) and what it reads; the clock is the test's own.
  const clock = { now: () => Date.parse("2026-11-19T10:00:00Z") };
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
  const rates = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: {
          ...flags,
          isEnabled: async (_householdId: string, flag: string) => flag !== "household.spaces" || spacesFlag,
          isEnabledForAll: async () => true,
        },
        identity: services,
        spaces,
        household: createHouseholdServices({
          audit,
          spaces,
          displayName: createIdentityErasure({ db: db.databases.for("identity"), audit }).displayNameOf,
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => Date.now() },
          newId: randomUUID,
          usage: [],
        }),
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx,
          audit,
          clock,
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(rates), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          categories: directory,
          flags: fakeFlags(),
          rates: (requests) => rates.rates(requests),
        }),
        categorization: createCategorizationServices({ transactions: lookup, categories: directory, audit }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => rates.rates(requests),
        }),
        cashflow: createCashflowServices({
          categories: directory,
          budgetAccounts: createBudgetAccounts(
            db.databases.for("budget"),
            createAccountList(db.databases.for("accounts")),
          ),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          transfers: createTransferProposalSides({
            candidates: createTransferCandidates(db.databases.for("transactions")),
            rates: (requests) => rates.rates(requests),
          }),
          fx,
          movements: createCashflowMovements(db.databases.for("transactions")),
          goals: {
            ...createGoalFlows(db.databases.for("goals")),
            ...createGoalSpends(db.databases.for("goals")),
          },
          credit: createCreditAccounts(db.databases.for("accounts")),
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          ledger,
          clock,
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

describe("ACC-08@accounts: «Створити простір»", () => {
  it("ACC-08@accounts AC5: a new empty space in EUR and the EU region, the user its Owner, ready to switch to", async () => {
    const me = await signedIn("ac5");
    await addCategory(me, me.first, "Синтетична наявна");

    const res = await me.create("  Дача  ", { timeZone: "Europe/Madrid" });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ id: string }>();
    expect(body).toMatchObject({
      name: "Дача",
      dataRegion: "eu",
      reportingCurrency: "EUR",
      timeZone: "Europe/Madrid",
      idleTimeoutMinutes: 15,
    });
    expect(body.id).not.toBe(me.first);

    expect(await me.list()).toEqual([
      { id: me.first, name: "Родина Просторовий", role: "owner", current: true },
      { id: body.id, name: "Дача", role: "owner", current: false },
    ]);
    expect((await me.list(body.id)).map((s) => s.current)).toEqual([false, true]);
    // The same settings through the space's own route, once switched to.
    const settings = await me.send("GET", "/v1/space", { space: body.id });
    expect({ id: body.id, ...settings.json<object>() }).toEqual(body);
    // Empty: the system tree only, none of the first space's own records.
    const tree = (await me.send("GET", "/v1/categories", { space: body.id })).body;
    expect(leakText(tree)).not.toContain("Синтетична наявна");

    const people = await db.owner.query<{ name: string; account_id: string }>(
      `SELECT name, account_id FROM household.persons WHERE household_id = $1`,
      [body.id],
    );
    expect(people.rows).toEqual([{ name: NAME, account_id: me.accountId }]);
    const entries = await audit.entriesFor(body.id, { type: "household.space", id: body.id });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorKind: "user", actorId: me.accountId });
  });

  it("ACC-08@accounts FR 4: a time zone that is not in the IANA database becomes UTC, a name must be 1–60 characters", async () => {
    const me = await signedIn("fr4");
    const res = await me.create("Квартира", { timeZone: "Mars/Olympus" });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ timeZone: "UTC" });
    for (const name of ["", "   ", "я".repeat(61), "два\nрядки"]) {
      expect((await me.create(name)).statusCode).toBe(400);
    }
    expect((await me.create("я".repeat(60))).statusCode).toBe(201);
    expect(await ownedSpaces(me.accountId)).toBe(3);
  });

  it("ACC-08@accounts FR 4: the same Idempotency-Key creates one space; without a session 401; flag off 404", async () => {
    const me = await signedIn("fr4-key");
    const key = randomUUID();
    const one = await me.create("Одна", { key });
    const two = await me.create("Одна", { key });
    expect([one.statusCode, two.statusCode]).toEqual([201, 201]);
    expect(two.json()).toEqual(one.json());
    expect(await ownedSpaces(me.accountId)).toBe(2);

    expect((await request("GET", "/v1/spaces")).statusCode).toBe(401);
    expect((await request("POST", "/v1/spaces", { body: { name: "Чужа" } })).statusCode).toBe(401);

    spacesFlag = false;
    try {
      expect((await me.send("GET", "/v1/spaces")).statusCode).toBe(404);
      expect((await me.create("Ще")).statusCode).toBe(404);
    } finally {
      spacesFlag = true;
    }
    expect(await ownedSpaces(me.accountId)).toBe(2);
  });

  it("ACC-08@accounts FR 4: a failed audit write leaves no space behind, so a retry makes one, not two (П-10)", async () => {
    const me = await signedIn("fr4-audit");
    let failing = true;
    const spaces = createHouseholdSpaces(
      db.databases.for("household"),
      {
        record: (householdId, entry) =>
          failing ? Promise.reject(new Error("synthetic audit failure")) : audit.record(householdId, entry),
      },
      localKeyManagement(),
    );
    const owner = { accountId: me.accountId, displayName: NAME, name: "Повторна" };
    await expect(spaces.createSpace(owner)).rejects.toThrow("synthetic audit failure");
    expect(await ownedSpaces(me.accountId)).toBe(1);
    failing = false;
    const again = await spaces.createSpace(owner);
    expect(again.kind).toBe("created");
    expect(await ownedSpaces(me.accountId)).toBe(2);
  });

  it("ACC-08@accounts AC7: an eleventh own space is LIMIT_REACHED and nothing is created", async () => {
    const me = await signedIn("ac7");
    for (let n = 2; n <= 10; n++) await me.created(`Простір ${n}`);
    const records = await spaceRecords(me.accountId);

    const res = await me.create("Одинадцятий");
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "LIMIT_REACHED", limit: 10 });
    expect(await ownedSpaces(me.accountId)).toBe(10);
    expect(await spaceRecords(me.accountId)).toBe(records);
    // Another account is not affected; its space, where this one is only a member, does not count either.
    const other = await signedIn("ac7-other");
    await db.owner.query(
      `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'viewer')`,
      [other.accountId, me.first],
    );
    // Where it is only a viewer it has no write route; from its own space it creates its second one.
    expect((await other.create("Мій другий", { space: me.first })).statusCode).toBe(403);
    expect((await other.create("Мій другий")).statusCode).toBe(201);
    for (let n = 3; n <= 10; n++) await other.created(`Простір ${n}`);
    expect(await ownedSpaces(other.accountId)).toBe(10);
    expect(await ownedSpaces(me.accountId)).toBe(10);
  });

  it("ACC-08@accounts AC7: requests at once cannot both take the last place", async () => {
    const me = await signedIn("ac7-race");
    for (let n = 2; n <= 9; n++) await me.created(`Простір ${n}`);

    const answers = await Promise.all([me.create("Десятий А"), me.create("Десятий Б")]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([201, 422]);
    expect(await ownedSpaces(me.accountId)).toBe(10);

    const fresh = await signedIn("ac7-burst");
    const burst = await Promise.all(Array.from({ length: 14 }, (_, n) => fresh.create(`Пакет ${n}`)));
    expect(burst.filter((a) => a.statusCode === 201)).toHaveLength(9);
    expect(burst.filter((a) => a.statusCode === 422)).toHaveLength(5);
    expect(await ownedSpaces(fresh.accountId)).toBe(10);
  });

  it("ACC-08@accounts FR 4: the strictest idle timeout of the user's spaces holds when a space is added", async () => {
    const me = await signedIn("fr4-idle");
    const spaces = householdSpaces(db);
    const patch = (minutes: number) =>
      me.send("PATCH", "/v1/space", { body: { idleTimeoutMinutes: minutes } });

    expect((await patch(30)).statusCode).toBe(200);
    expect(await spaces.idleTimeoutMinutes(me.accountId)).toBe(30);
    await me.created("Стандартний");
    expect(await spaces.idleTimeoutMinutes(me.accountId)).toBe(15);

    expect((await patch(5)).statusCode).toBe(200);
    await me.created("Ще один");
    expect(await spaces.idleTimeoutMinutes(me.accountId)).toBe(5);
  });
});

describe("ACC-08@accounts: switching and isolation between two spaces of one owner", () => {
  it("ACC-08@accounts AC3: in space A lists show only A's records, though B has records of the same name", async () => {
    const me = await signedIn("ac3");
    const second = await me.created("Друга");
    const inFirst = await addCategory(me, me.first, "Однакова синтетична");
    const inSecond = await addCategory(me, second, "Однакова синтетична");

    const a = await categoryIds(me, me.first);
    const b = await categoryIds(me, second);
    expect(a).toContain(inFirst);
    expect(a).not.toContain(inSecond);
    expect(b).toContain(inSecond);
    expect(b).not.toContain(inFirst);
    // Without the header the earliest space answers.
    const unnamed = await me.send("GET", `/v1/categories/${inSecond}`);
    expect(unnamed.statusCode).toBe(404);
    expect((await me.send("GET", `/v1/categories/${inSecond}`, { space: second })).statusCode).toBe(200);
    expect((await me.send("GET", `/v1/categories/${inFirst}`, { space: second })).statusCode).toBe(404);
  });

  it("ACC-08@accounts AC3: a report in space A counts only A's transactions, though B has the same month", async () => {
    const me = await signedIn("ac3-report");
    const second = await me.created("Друга");
    const spend = async (space: string, amount: string) => {
      const account = await me.send("POST", "/v1/accounts", {
        space,
        body: {
          kind: "current",
          name: "Однаковий рахунок",
          balance: { amount: "5000.00", currency: "EUR" },
          balanceDate: "2026-01-01",
        },
      });
      expect(account.statusCode, account.body).toBe(201);
      const tx = await me.send("POST", "/v1/transactions", {
        space,
        body: {
          accountId: account.json<{ id: string }>().id,
          amount: { amount, currency: "EUR" },
          date: "2026-09-10",
          counterparty: "Однаковий продавець",
        },
      });
      expect(tx.statusCode, tx.body).toBe(201);
    };
    await spend(me.first, "-100.00");
    await spend(second, "-250.00");

    const expenses = async (space?: string) => {
      const res = await me.send("GET", "/v1/cashflow?type=month&period=2026-09", { space });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ months: { expenses: unknown }[] }>().months[0]!.expenses;
    };
    expect(await expenses(me.first)).toEqual({ amount: "100", currency: "EUR" });
    expect(await expenses(second)).toEqual({ amount: "250", currency: "EUR" });
    expect(await expenses()).toEqual({ amount: "100", currency: "EUR" });
  });

  it("ACC-08@accounts FR 7: a space the account does not belong to is answered as one that does not exist", async () => {
    const me = await signedIn("fr7");
    const stranger = await signedIn("fr7-stranger");
    const theirs = await stranger.created("Чужий синтетичний");

    const answers = [];
    for (const space of [
      theirs,
      stranger.first,
      "00000000-0000-4000-8000-000000000000",
      "не-ідентифікатор",
    ]) {
      for (const [method, url, body] of [
        ["GET", "/v1/space", undefined],
        ["GET", "/v1/spaces", undefined],
        ["PATCH", "/v1/space", { name: "Захоплений" }],
        ["POST", "/v1/spaces", { name: "Через чужий" }],
      ] as const) {
        // A header value is Latin-1 on the wire.
        const res = await me.send(method, url, {
          space: space === "не-ідентифікатор" ? "not-an-id" : space,
          ...(body ? { body } : {}),
        });
        expect(res.statusCode).toBe(404);
        const { code, title, status } = res.json<{ code: string; title: string; status: number }>();
        answers.push({ code, title, status });
        expect(leakText(res.body)).not.toContain("Чужий синтетичний");
      }
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toMatchObject({ code: "NOT_FOUND" });
    expect(await ownedSpaces(me.accountId)).toBe(1);
    expect((await stranger.list()).map((s) => s.name)).toEqual(["Родина Просторовий", "Чужий синтетичний"]);
    expect(leakText(JSON.stringify(await me.list()))).not.toContain("Чужий синтетичний");
  });
});

describe("ACC-08@accounts: renaming one of several spaces", () => {
  it("ACC-08@accounts FR 6, AC6: the Owner renames the named space; a name of 1–60 characters and an audit entry", async () => {
    const me = await signedIn("ac6");
    const second = await me.created("Стара назва");

    const res = await me.send("PATCH", "/v1/space", { space: second, body: { name: "Нова назва" } });
    expect(res.statusCode).toBe(200);
    expect((await me.list()).map((s) => s.name)).toEqual(["Родина Просторовий", "Нова назва"]);
    for (const name of ["", "я".repeat(61)]) {
      expect((await me.send("PATCH", "/v1/space", { space: second, body: { name } })).statusCode).toBe(400);
    }
    // Uniqueness is not required (FR 6).
    expect(
      (await me.send("PATCH", "/v1/space", { space: second, body: { name: "Родина Просторовий" } }))
        .statusCode,
    ).toBe(200);

    const entries = await audit.entriesFor(second, { type: "household.space", id: second });
    const renames = entries.slice(1);
    expect(renames).toHaveLength(2);
    expect(renames[0]).toMatchObject({
      actorId: me.accountId,
      changes: [{ field: "name", before: "Стара назва", after: "Нова назва" }],
    });
    expect(await audit.entriesFor(me.first, { type: "household.space", id: me.first })).toHaveLength(1);
  });
});
