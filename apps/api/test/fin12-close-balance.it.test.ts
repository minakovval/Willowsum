import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import type { HouseholdQueryRunner } from "../src/platform/db/module-db.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createAccountsServices } from "../src/modules/accounts/index.ts";

/**
 * FIN-12@accounts FR 7, AC5 and FIN-01@accounts EC5 (wave 5 row 13; the closing itself is #920, wave 2 row 13): closing an
 * account whose balance on the closing date is not zero, through the real API on a real PostgreSQL. The dialog shows the
 * balance; the account closes only at zero — after «Перенести на інший рахунок» (a transfer) or «Списати коригуванням»
 * (an adjustment) — and «Не закривати — лише приховати» hides it with its balance (the «Показ» route, FR 10). The
 * closing and its transfer are one change: a failure before the commit leaves nothing, one after it is finished by the
 * worker once, and the journal's money stays where it was in total. Synthetic data, the test's clock, all in EUR.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-16";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const clock = { now: () => NOW };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}
type Principal = { role?: string; scoped?: boolean };

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH",
  url: string,
  body?: unknown,
  principal: Principal = {},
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

async function create(space: Space, kind: string, name: string, amount: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind,
    name,
    balance: { amount, currency: "EUR" },
    balanceDate: "2026-10-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const close = (space: Space, id: string, body: object, principal?: Principal) =>
  call(space, "POST", `/v1/accounts/${id}/close`, { closedOn: TODAY, ...body }, principal);
const transferTo = (toAccountId: string) => ({ settlement: { kind: "transfer", toAccountId } });

async function account(space: Space, id: string) {
  const res = await call(space, "GET", `/v1/accounts/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { status: string; state: string; currencies: { balance: { amount: string } }[] };
}
const balance = async (space: Space, id: string) => (await account(space, id)).currencies[0]!.balance.amount;

/** The space's ledger entries of an event type. */
async function entries(householdId: string, eventType: string) {
  const { rows } = await db.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ledger.entries WHERE household_id = $1 AND event_type = $2`,
    [householdId, eventType],
  );
  return rows[0]!.n;
}

/**
 * The journal is balanced: per currency, the debits and credits over every ledger account of the space net to zero, and
 * no posting names an account of another space.
 */
async function journalBalanced(householdId: string): Promise<void> {
  const { rows } = await db.owner.query<{ currency: string; net: string }>(
    `SELECT l.currency, sum(CASE WHEN p.debit_account_id = l.id THEN p.amount ELSE -p.amount END)::text AS net
       FROM ledger.accounts l
       JOIN ledger.postings p ON p.household_id = l.household_id AND l.id IN (p.debit_account_id, p.credit_account_id)
      WHERE l.household_id = $1
      GROUP BY l.currency`,
    [householdId],
  );
  // Zero as PostgreSQL writes a numeric sum ("0.000…"); compared as text, never as a JS number.
  for (const r of rows) expect(r.net, r.currency).toMatch(/^-?0(\.0+)?$/);
  const { rows: foreign } = await db.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ledger.postings p
      WHERE p.household_id = $1
        AND NOT EXISTS (SELECT 1 FROM ledger.accounts d WHERE d.household_id = $1 AND d.id = p.debit_account_id)
        OR p.household_id = $1
        AND NOT EXISTS (SELECT 1 FROM ledger.accounts c WHERE c.household_id = $1 AND c.id = p.credit_account_id)`,
    [householdId],
  );
  expect(foreign[0]!.n).toBe(0);
}
async function moneyOf(space: Space, ids: readonly string[]): Promise<string> {
  const { rows } = await db.owner.query<{ total: string }>(
    `SELECT coalesce(sum(CASE WHEN p.debit_account_id = s.ledger_account_id THEN p.amount ELSE -p.amount END), 0)::text
            AS total
       FROM accounts.subaccounts s
       JOIN ledger.postings p ON p.household_id = s.household_id
        AND s.ledger_account_id IN (p.debit_account_id, p.credit_account_id)
      WHERE s.household_id = $1 AND s.account_id = ANY($2::uuid[])`,
    [space.householdId, [...ids]],
  );
  return rows[0]!.total.replace(/\.?0+$/, "");
}

const pendingJobs = async (householdId: string) =>
  (
    await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM accounts.jobs WHERE household_id = $1 AND state <> 'done'`,
      [householdId],
    )
  ).rows[0]!.n;

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

/** Fails the first statement of the accounts module that matches `sql` (a step of the closing's transaction). */
function failAccountsStatement(sql: RegExp): void {
  const accountsDb = db.databases.for("accounts");
  const original = accountsDb.inHousehold.bind(accountsDb);
  let failed = false;
  vi.spyOn(accountsDb, "inHousehold").mockImplementation(((
    householdId: string,
    work: (q: HouseholdQueryRunner) => Promise<unknown>,
  ) =>
    original(householdId, (q) =>
      work({
        ...q,
        query: ((text: string, values?: readonly unknown[]) => {
          if (!failed && sql.test(text)) {
            failed = true;
            return Promise.reject(new Error("injected failure"));
          }
          return q.query(text, values);
        }) as HouseholdQueryRunner["query"],
      }),
    )) as typeof accountsDb.inHousehold);
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  const services = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    audit,
    clock,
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
        accounts: services,
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

afterEach(() => vi.restoreAllMocks());

describe("FIN-12@accounts AC5: 430 EUR on the closing date", () => {
  it("FIN-12@accounts AC5, FIN-01@accounts EC5: the dialog shows 430 EUR; without a choice the account stays open; «Перенести на інший рахунок» to «Ощадний» makes a 430 EUR transfer and the account closes with a zero balance", async () => {
    const space = await newSpace();
    const current = await create(space, "current", "Поточний", "430.00");
    const savings = await create(space, "savings", "Ощадний", "1000.00");

    const dialog = await call(space, "GET", `/v1/accounts/${current}/closing?closedOn=${TODAY}`);
    expect(dialog.statusCode, dialog.body).toBe(200);
    expect(dialog.json()).toEqual({
      closedOn: TODAY,
      zero: false,
      currencies: [{ currency: "EUR", balance: { amount: "430", currency: "EUR" } }],
    });
    // FIN-01@accounts EC5: a balance that is not zero is the dialog's choice, never a closing without one.
    const refused = await close(space, current, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe("ACCOUNT_BALANCE_NOT_ZERO");
    expect((await account(space, current)).status).toBe("active");

    const res = await close(space, current, transferTo(savings));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      status: "closed",
      closedOn: TODAY,
      currencies: [{ currency: "EUR", balance: { amount: "0", currency: "EUR" } }],
    });
    expect(await balance(space, savings)).toBe("1430");
    expect(await entries(space.householdId, "transfer")).toBe(1);
    expect(await moneyOf(space, [current, savings])).toBe("1430");
    await journalBalanced(space.householdId);
  });
});

describe("FIN-12@accounts FR 7: the closing dialog's three choices", () => {
  it("FIN-12@accounts FR 7: «Списати коригуванням» writes the 430 EUR off on the closing date and closes at zero", async () => {
    const space = await newSpace();
    const current = await create(space, "current", "Поточний", "430.00");
    const res = await close(space, current, { settlement: { kind: "adjustment" } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: "closed", currencies: [{ balance: { amount: "0" } }] });
    expect(await entries(space.householdId, "balance-adjustment")).toBe(1);
    expect(await entries(space.householdId, "transfer")).toBe(0);
    await journalBalanced(space.householdId);
  });

  it("FIN-12@accounts FR 7: «Не закривати — лише приховати» hides the account with its balance — not closed, nothing in the journal", async () => {
    const space = await newSpace();
    const current = await create(space, "current", "Поточний", "430.00");
    const before = await entries(space.householdId, "transfer");
    const hide = await call(space, "PATCH", `/v1/accounts/${current}/display`, { hidden: true });
    expect(hide.statusCode, hide.body).toBe(200);
    expect(await account(space, current)).toMatchObject({ status: "active", state: "hidden" });
    expect(await balance(space, current)).toBe("430");
    expect(await entries(space.householdId, "transfer")).toBe(before);
    expect(await entries(space.householdId, "balance-adjustment")).toBe(0);
    // The dialog can be opened again later: the balance is still there to settle.
    const dialog = await call(space, "GET", `/v1/accounts/${current}/closing?closedOn=${TODAY}`);
    expect(dialog.json()).toMatchObject({ zero: false });
  });

  it("FIN-12@accounts FR 7: a transfer to a closed account, to the account itself or to another space's account is refused; nothing changes", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const current = await create(space, "current", "Поточний", "430.00");
    const closed = await create(space, "current", "Закритий", "0.00");
    expect((await close(space, closed, {})).statusCode).toBe(200);
    const theirs = await create(stranger, "current", "Їхній", "0.00");

    for (const [to, issue] of [
      [closed, "closed"],
      [current, "same_account"],
      [theirs, "not_found"],
      [randomUUID(), "not_found"],
    ] as const) {
      const res = await close(space, current, transferTo(to));
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toEqual([expect.objectContaining({ path: "settlement.toAccountId", issue })]);
    }
    expect(await account(space, current)).toMatchObject({ status: "active" });
    expect(await balance(space, current)).toBe("430");
    expect(await balance(stranger, theirs)).toBe("0");
    expect(await entries(space.householdId, "transfer")).toBe(0);
  });
});

describe("FIN-12@accounts FR 7: the closing and its transfer are one change", () => {
  it.each([
    ["the account's status", /^\s*UPDATE accounts SET status\b/],
    ["the hand-off job", /^\s*INSERT INTO jobs\b/],
  ])(
    "FIN-12@accounts FR 7: a failure at %s rolls the closing back — the account stays open with 430 EUR, no transfer, no audit entry",
    async (_step, sql) => {
      const space = await newSpace();
      const current = await create(space, "current", "Поточний", "430.00");
      const savings = await create(space, "savings", "Ощадний", "0.00");
      failAccountsStatement(sql);
      const res = await close(space, current, transferTo(savings));
      expect(res.statusCode).toBe(500);
      vi.restoreAllMocks();
      await runWorker(space.householdId);
      expect(await account(space, current)).toMatchObject({ status: "active" });
      expect(await balance(space, current)).toBe("430");
      expect(await balance(space, savings)).toBe("0");
      expect(await entries(space.householdId, "transfer")).toBe(0);
      const updates = (
        await audit.entriesFor(space.householdId, { type: "accounts.account", id: current })
      ).filter((e) => e.action === "update");
      expect(updates).toEqual([]);
      await journalBalanced(space.householdId);
    },
  );

  it("FIN-12@accounts FR 7: the transfer failing after the commit — the account is closed and the worker moves the 430 EUR once", async () => {
    const space = await newSpace();
    const current = await create(space, "current", "Поточний", "430.00");
    const savings = await create(space, "savings", "Ощадний", "0.00");
    vi.spyOn(ledger, "post").mockRejectedValueOnce(new Error("injected"));
    const res = await close(space, current, transferTo(savings));
    expect(res.statusCode, res.body).toBe(200);
    expect(await entries(space.householdId, "transfer")).toBe(0);
    vi.restoreAllMocks();
    await runWorker(space.householdId);
    await runWorker(space.householdId);
    expect(await pendingJobs(space.householdId)).toBe(0);
    expect(await entries(space.householdId, "transfer")).toBe(1);
    expect(await balance(space, current)).toBe("0");
    expect(await balance(space, savings)).toBe("430");
    expect(await moneyOf(space, [current, savings])).toBe("430");
    await journalBalanced(space.householdId);
  });

  it("FIN-12@accounts FR 7: two closings of one account at once, to two different accounts — one closes it, the other is refused; the 430 EUR moves once", async () => {
    for (let round = 0; round < 3; round++) {
      const space = await newSpace();
      const current = await create(space, "current", "Поточний", "430.00");
      const savings = await create(space, "savings", "Ощадний", "0.00");
      const cash = await create(space, "cash", "Готівка", "0.00");
      const results = await Promise.all([
        close(space, current, transferTo(savings)),
        close(space, current, transferTo(cash)),
      ]);
      const codes = results.map((r) => r.statusCode).sort();
      expect(codes).toEqual([200, 409]);
      expect(results.find((r) => r.statusCode === 409)!.json().code).toBe("ACCOUNT_CLOSED");
      await runWorker(space.householdId);
      expect(await entries(space.householdId, "transfer")).toBe(1);
      expect([await balance(space, savings), await balance(space, cash)].sort()).toEqual(["0", "430"]);
      expect(await moneyOf(space, [current, savings, cash])).toBe("430");
      await journalBalanced(space.householdId);
    }
  });
});

describe("FIN-12@accounts FR 7: who may close an account with a balance", () => {
  it("FIN-12@accounts FR 7: a user of another space gets «не знайдено» for the dialog and the closing — the same as for an unknown account; nothing moves", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const current = await create(space, "current", "Поточний", "430.00");
    const theirs = await create(stranger, "savings", "Їхній", "0.00");
    const unknown = randomUUID();

    const dialog = await call(stranger, "GET", `/v1/accounts/${current}/closing?closedOn=${TODAY}`);
    const dialogUnknown = await call(stranger, "GET", `/v1/accounts/${unknown}/closing?closedOn=${TODAY}`);
    expect(dialog.statusCode).toBe(404);
    expect(dialog.json()).toEqual(dialogUnknown.json());
    expect(dialog.body).not.toMatch(/430/);
    const res = await close(stranger, current, transferTo(theirs));
    const resUnknown = await close(stranger, unknown, transferTo(theirs));
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual(resUnknown.json());
    expect(await account(space, current)).toMatchObject({ status: "active" });
    expect(await balance(stranger, theirs)).toBe("0");
  });

  it.each([
    ["viewer", false],
    ["advisor", false],
    ["editor", true],
  ])(
    "FIN-12@accounts FR 7: a %s (scoped: %s) may neither open the dialog nor close (403); nothing moves",
    async (role, scoped) => {
      const space = await newSpace();
      const current = await create(space, "current", "Поточний", "430.00");
      const savings = await create(space, "savings", "Ощадний", "0.00");
      const who = { role, scoped };
      expect(
        (await call(space, "GET", `/v1/accounts/${current}/closing?closedOn=${TODAY}`, undefined, who))
          .statusCode,
      ).toBe(403);
      expect((await close(space, current, transferTo(savings), who)).statusCode).toBe(403);
      expect((await close(space, current, { settlement: { kind: "adjustment" } }, who)).statusCode).toBe(403);
      expect(await account(space, current)).toMatchObject({ status: "active" });
      expect(await entries(space.householdId, "transfer")).toBe(0);
    },
  );
});
