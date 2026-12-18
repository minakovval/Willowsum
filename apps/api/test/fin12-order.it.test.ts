import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createAccountsServices } from "../src/modules/accounts/index.ts";

/**
 * FIN-12@accounts FR 3, AC1 (wave 5 row 13, server part; dragging on the page is row 15) through the real API on a real
 * PostgreSQL: «Власний порядок» of a group — `PUT /v1/accounts/order` — is kept on the server, so every device lists the
 * same; the list keeps it whatever else changes; a request built on an out-of-date list, an id outside the group and two
 * reorders at once; who may reorder. Every name and amount is synthetic; the clock is the test's (all in EUR).
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-16T10:00:00Z");
const clock = { now: () => NOW };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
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
  method: "GET" | "POST" | "PATCH" | "PUT",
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

const reorder = (space: Space, group: "cash" | "credit", accountIds: string[], principal?: Principal) =>
  call(space, "PUT", "/v1/accounts/order", { group, accountIds }, principal);

async function create(space: Space, kind: string, name: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind,
    name,
    balance: { amount: "100.00", currency: "EUR" },
    balanceDate: "2026-10-01",
    ...(kind === "credit-card" ? { creditLimit: "5000.00" } : {}),
    ...(kind === "loan" ? { annualRate: "9.9", monthlyPayment: "310.00" } : {}),
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const listed = async (space: Space, query = "", principal?: Principal) => {
  const res = await call(space, "GET", `/v1/accounts${query}`, undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().items as { id: string }[]).map((i) => i.id);
};

/** The audit entries of the account that change its position, oldest first. */
async function positionChanges(space: Space, id: string) {
  return (await audit.entriesFor(space.householdId, { type: "accounts.account", id }))
    .flatMap((e) => e.changes)
    .filter((c) => c.field === "position");
}

/** The space of AC1: six «Готівкові» and two «Кредитні» accounts, in the order of adding. */
async function eightAccounts(space: Space) {
  const cash = [
    await create(space, "current", "monobank Чорна"),
    await create(space, "current", "ПриватБанк Універсальна"),
    await create(space, "cash", "Готівка"),
    await create(space, "deposit", "Депозит Ощадбанк"),
    await create(space, "current", "Revolut EUR"),
    await create(space, "savings", "ПриватБанк Ощадний"),
  ];
  const credit = [
    await create(space, "credit-card", "monobank Кредитка"),
    await create(space, "loan", "Кредит на авто"),
  ];
  return { cash, credit, savings: cash[5]! };
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const services = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    ledger: createLedger(db.databases.for("ledger")),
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

describe("FIN-12@accounts AC1: «Власний порядок» is kept on the server", () => {
  it("FIN-12@accounts AC1: 8 accounts, «ПриватБанк Ощадний» dragged to the first place of «Готівкові» — another device lists the same order; reading the list again (after a temporary sort on the page) gives the saved order", async () => {
    const space = await newSpace();
    const { cash, credit, savings } = await eightAccounts(space);
    expect(await listed(space, "?group=cash")).toEqual(cash);

    const wanted = [savings, ...cash.slice(0, 5)];
    const res = await reorder(space, "cash", wanted);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ group: "cash", accountIds: wanted });

    // Another device: a request of its own that shares nothing with this one but the server's data.
    expect(await listed(space, "?group=cash", { role: "owner" })).toEqual(wanted);
    // «Баланс» and back to «Власний порядок» sort on the page only: the server's list is the saved order each time.
    expect(await listed(space, "?group=cash")).toEqual(wanted);
    // The other group is untouched; without a group both are listed, each in its order.
    expect(await listed(space, "?group=credit")).toEqual(credit);
    expect(await listed(space)).toEqual([...wanted, ...credit]);

    // One audit entry per account moved, with its position before and after; the rest unchanged.
    expect(await positionChanges(space, savings)).toEqual([
      expect.objectContaining({ field: "position", before: null, after: "1" }),
    ]);
    expect(await positionChanges(space, cash[4]!)).toEqual([
      expect.objectContaining({ before: null, after: "6" }),
    ]);
  });
});

describe("FIN-12@accounts FR 3: the custom order on the server", () => {
  it("FIN-12@accounts FR 3: the order stays through a rename, «Обране», «Приховати» and closing; a new account comes last; the same order again writes nothing", async () => {
    const space = await newSpace();
    const a = await create(space, "current", "Поточний А");
    const b = await create(space, "current", "Поточний Б");
    const c = await create(space, "current", "Поточний В");
    expect((await reorder(space, "cash", [c, a, b])).statusCode).toBe(200);

    expect((await call(space, "PATCH", `/v1/accounts/${a}`, { name: "Поточний А2" })).statusCode).toBe(200);
    expect((await call(space, "PATCH", `/v1/accounts/${b}/display`, { favourite: true })).statusCode).toBe(
      200,
    );
    expect((await call(space, "PATCH", `/v1/accounts/${c}/display`, { hidden: true })).statusCode).toBe(200);
    const d = await create(space, "cash", "Готівка");
    expect(await listed(space)).toEqual([c, a, b, d]);

    // A closed account keeps its place under «Показати закриті».
    await create(space, "current", "Порожній");
    const zero = await call(space, "POST", "/v1/accounts", {
      kind: "current",
      name: "Нульовий",
      balance: { amount: "0.00", currency: "EUR" },
      balanceDate: "2026-10-01",
    });
    const z = zero.json().id as string;
    const all = await listed(space, "?includeClosed=true");
    expect((await reorder(space, "cash", [z, ...all.filter((id) => id !== z)])).statusCode).toBe(200);
    expect(
      (await call(space, "POST", `/v1/accounts/${z}/close`, { closedOn: "2026-11-16" })).statusCode,
    ).toBe(200);
    expect((await listed(space, "?includeClosed=true"))[0]).toBe(z);
    expect(await listed(space)).not.toContain(z);

    const before = (await positionChanges(space, a)).length;
    const again = await reorder(space, "cash", await listed(space, "?includeClosed=true"));
    expect(again.statusCode, again.body).toBe(200);
    expect((await positionChanges(space, a)).length).toBe(before);
  });

  it("FIN-12@accounts FR 3: pages of the list follow the custom order with no account twice or left out", async () => {
    const space = await newSpace();
    const ids = [];
    for (let i = 1; i <= 7; i++) ids.push(await create(space, "current", `Рахунок ${i}`));
    const wanted = [ids[6]!, ids[2]!, ids[0]!, ids[5]!];
    // Only four ordered by an earlier request on a smaller group: the three added later follow in the order of adding.
    await db.owner.query(
      `UPDATE accounts.accounts a SET sort_position = c.p FROM unnest($2::uuid[]) WITH ORDINALITY AS c(id, p)
        WHERE a.household_id = $1 AND a.id = c.id`,
      [space.householdId, wanted],
    );
    const expected = [...wanted, ids[1]!, ids[3]!, ids[4]!];
    expect(await listed(space)).toEqual(expected);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await call(space, "GET", `/v1/accounts?limit=3${cursor ? `&cursor=${cursor}` : ""}`);
      expect(res.statusCode, res.body).toBe(200);
      paged.push(...(res.json().items as { id: string }[]).map((i) => i.id));
      cursor = res.json().nextCursor as string | null;
    } while (cursor);
    expect(paged).toEqual(expected);
  });

  it("FIN-12@accounts FR 3: a repeated id, an account of the other group and a merged account are refused (400); a list missing an account is out of date (409); nothing changes", async () => {
    const space = await newSpace();
    const a = await create(space, "current", "Поточний");
    const b = await create(space, "cash", "Готівка");
    const card = await create(space, "credit-card", "Кредитка");
    const merged = await create(space, "current", "Дубль з імпорту");
    await db.owner.query(
      `UPDATE accounts.accounts SET status = 'closed', closed_on = '2026-11-16', merged_into = $3
        WHERE household_id = $1 AND id = $2`,
      [space.householdId, merged, a],
    );

    const issue = async (ids: string[]) => {
      const res = await reorder(space, "cash", ids);
      expect(res.statusCode, res.body).toBe(400);
      return res.json().errors;
    };
    expect(await issue([a, a, b])).toEqual([
      expect.objectContaining({ path: "accountIds", issue: "duplicate" }),
    ]);
    expect(await issue([a, b, card])).toEqual([expect.objectContaining({ issue: "not_in_group" })]);
    expect(await issue([merged, a, b])).toEqual([expect.objectContaining({ issue: "not_in_group" })]);
    const stale = await reorder(space, "cash", [b]);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe("VERSION_CONFLICT");
    const unknownField = await call(space, "PUT", "/v1/accounts/order", {
      group: "cash",
      accountIds: [b, a],
      x: 1,
    });
    expect(unknownField.statusCode).toBe(400);

    expect(await listed(space, "?group=cash")).toEqual([a, b]);
    expect(await positionChanges(space, b)).toEqual([]);
  });

  it("FIN-12@accounts FR 3: two reorders of one group at once — each answered 200, and the stored order is one of the two whole, never a mix", async () => {
    for (let round = 0; round < 5; round++) {
      const space = await newSpace();
      const ids = [];
      for (let i = 1; i <= 5; i++) ids.push(await create(space, "current", `Рахунок ${i}`));
      const first = [...ids].reverse();
      const second = [ids[2]!, ids[0]!, ids[4]!, ids[1]!, ids[3]!];
      const [r1, r2] = await Promise.all([reorder(space, "cash", first), reorder(space, "cash", second)]);
      expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
      const stored = await listed(space);
      expect([first, second]).toContainEqual(stored);
      // Every account is in the audit log at its stored place (the hand-offs of the two may be written in either order).
      for (const [i, id] of stored.entries()) {
        const afters = (await positionChanges(space, id)).map((c) => c.after);
        expect(afters).toContain(String(i + 1));
      }
    }
  });

  it("FIN-12@accounts FR 3: a reorder racing a new account — either the reorder is out of date (409) or the new account is listed after the ordered ones", async () => {
    const space = await newSpace();
    const a = await create(space, "current", "Поточний");
    const b = await create(space, "cash", "Готівка");
    const [res, created] = await Promise.all([
      reorder(space, "cash", [b, a]),
      call(space, "POST", "/v1/accounts", {
        kind: "current",
        name: "Новий",
        balance: { amount: "1.00", currency: "EUR" },
        balanceDate: "2026-10-01",
      }),
    ]);
    expect(created.statusCode).toBe(201);
    const c = created.json().id as string;
    if (res.statusCode === 200) expect(await listed(space)).toEqual([b, a, c]);
    else {
      expect(res.statusCode).toBe(409);
      expect(await listed(space)).toEqual([a, b, c]);
    }
  });
});

describe("FIN-12@accounts FR 3: who may change the order", () => {
  it("FIN-12@accounts FR 3: a user of another space naming this space's accounts gets the same 400 as for unknown ids; neither space changes", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const a = await create(space, "current", "Поточний");
    const b = await create(space, "cash", "Готівка");
    const theirs = await create(stranger, "current", "Їхній");

    const foreign = await reorder(stranger, "cash", [b, a, theirs]);
    const unknown = await reorder(stranger, "cash", [randomUUID(), randomUUID(), theirs]);
    expect(foreign.statusCode).toBe(400);
    expect(foreign.json()).toEqual(unknown.json());
    expect(await listed(space)).toEqual([a, b]);
    expect(await listed(stranger)).toEqual([theirs]);
    // This space's order is not reachable by naming only the stranger's own ids either.
    expect((await reorder(stranger, "cash", [theirs])).statusCode).toBe(200);
    expect(await listed(space)).toEqual([a, b]);
    expect(await positionChanges(space, b)).toEqual([]);
  });

  it.each([
    ["viewer", false],
    ["advisor", false],
    ["editor", true],
  ])(
    "FIN-12@accounts FR 3: a %s (scoped: %s) of the space may not change the order (403); nothing changes",
    async (role, scoped) => {
      const space = await newSpace();
      const a = await create(space, "current", "Поточний");
      const b = await create(space, "cash", "Готівка");
      expect((await reorder(space, "cash", [b, a], { role, scoped })).statusCode).toBe(403);
      expect(await listed(space)).toEqual([a, b]);
      expect(await positionChanges(space, b)).toEqual([]);
    },
  );

  it("FIN-12@accounts FR 3: the Owner changes the order", async () => {
    const space = await newSpace();
    const a = await create(space, "current", "Поточний");
    const b = await create(space, "cash", "Готівка");
    expect((await reorder(space, "cash", [b, a], { role: "owner" })).statusCode).toBe(200);
    expect(await listed(space)).toEqual([b, a]);
  });
});
