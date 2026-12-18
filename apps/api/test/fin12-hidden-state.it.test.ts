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
 * FIN-12@accounts FR 10, FR 11, AC8, AC9 and FIN-01@accounts FR 22, FR 25 (wave 5 row 12; FIN-01 FR 22 is a reference to
 * FIN-12 FR 10, FR 11 since the owner decision of 2026-12-04, item 6 а) through the real API on a real PostgreSQL:
 * «Приховати» and «Враховувати в net worth» in «Показ» (`PATCH /v1/accounts/{id}/display`), the state «Активний /
 * Прихований / Закритий» only the user sets, net worth and «Приховані · N» of the summary, the hidden filter of the
 * list, the duplicate rule for a manual account and who may hide or close. Every name and amount is synthetic; the
 * clock is the test's (all amounts in EUR, the profile currency, so no rate is needed).
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-16T10:00:00Z");
const TODAY = "2026-11-16";
const clock = { now: () => NOW };
const IBAN = "UA113223130000026007233561234";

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

const display = (space: Space, id: string, body: unknown, principal?: Principal) =>
  call(space, "PATCH", `/v1/accounts/${id}/display`, body, principal);

async function create(space: Space, body: object): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", { balanceDate: "2026-10-01", ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}
const cash = (name: string, amount: string) =>
  ({ kind: "current", name, balance: { amount, currency: "EUR" } }) as const;
const card = (name: string, debt: string) =>
  ({
    kind: "credit-card",
    name,
    balance: { amount: debt, currency: "EUR" },
    creditLimit: "5000.00",
  }) as const;

async function summary(space: Space) {
  const res = await call(space, "GET", "/v1/accounts/summary");
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
const listed = async (space: Space, query = "") => {
  const res = await call(space, "GET", `/v1/accounts${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as { id: string; hidden: boolean; includeInNetWorth: boolean; state: string }[];
};
const ids = (items: readonly { id: string }[]) => items.map((i) => i.id);

/** The audit entries of the account that change a display flag, oldest first. */
async function displayChanges(space: Space, id: string) {
  return (await audit.entriesFor(space.householdId, { type: "accounts.account", id }))
    .flatMap((e) => e.changes)
    .filter((c) => ["favourite", "hidden", "includeInNetWorth"].includes(c.field));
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

describe("FIN-12@accounts AC9: a hidden account is out of the list, in net worth until its switch is off", () => {
  it("FIN-12@accounts AC9: hidden «Заначка» with 1 000 EUR and «Враховувати в net worth» on — not in the group, in net worth; switching it off lowers net worth by 1 000 EUR", async () => {
    const space = await newSpace();
    const daily = await create(space, cash("Щоденний", "2500.00"));
    const stash = await create(space, cash("Заначка", "1000.00"));
    const before = await summary(space);
    expect(before.netWorth.total).toEqual({ amount: "3500", currency: "EUR" });

    const hide = await display(space, stash, { hidden: true });
    expect(hide.statusCode, hide.body).toBe(200);
    expect(hide.json()).toMatchObject({ id: stash, hidden: true, includeInNetWorth: true, state: "hidden" });

    // The group shows only what is not hidden; «Приховані · N» expands the rest.
    expect(ids(await listed(space, "?group=cash&hidden=exclude"))).toEqual([daily]);
    expect(ids(await listed(space, "?group=cash&hidden=only"))).toEqual([stash]);
    const hidden = await summary(space);
    expect(hidden.hidden).toEqual({ cash: 1, credit: 0 });
    expect(hidden.moneyTogether.total).toEqual({ amount: "2500", currency: "EUR" });
    expect(hidden.netWorth.total).toEqual({ amount: "3500", currency: "EUR" });

    const off = await display(space, stash, { includeInNetWorth: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json()).toMatchObject({ hidden: true, includeInNetWorth: false, state: "hidden" });
    const after = await summary(space);
    expect(after.netWorth.total).toEqual({ amount: "2500", currency: "EUR" });
    expect(after.moneyTogether.total).toEqual({ amount: "2500", currency: "EUR" });
  });
});

describe("FIN-12@accounts FR 10: «Приховати», «Враховувати в net worth» and the totals", () => {
  it("FIN-12@accounts FR 10: a hidden card's debt leaves «Гроші разом» and the «Кредитні» header but still lowers net worth; showing it again restores both", async () => {
    const space = await newSpace();
    await create(space, cash("Щоденний", "2000.00"));
    const visa = await create(space, card("Віза", "300.00"));
    expect((await display(space, visa, { hidden: true })).statusCode).toBe(200);
    const hidden = await summary(space);
    expect(hidden.moneyTogether.total).toEqual({ amount: "2000", currency: "EUR" });
    expect(hidden.credit.cardDebt.total).toEqual({ amount: "0", currency: "EUR" });
    expect(hidden.netWorth.total).toEqual({ amount: "1700", currency: "EUR" });
    expect(hidden.hidden).toEqual({ cash: 0, credit: 1 });

    const shown = await display(space, visa, { hidden: false });
    expect(shown.json()).toMatchObject({ hidden: false, state: "active" });
    const back = await summary(space);
    expect(back.moneyTogether.total).toEqual({ amount: "1700", currency: "EUR" });
    expect(back.credit.cardDebt.total).toEqual({ amount: "300", currency: "EUR" });
    expect(back.netWorth.total).toEqual({ amount: "1700", currency: "EUR" });
    expect(back.hidden).toEqual({ cash: 0, credit: 0 });
  });

  it("FIN-12@accounts FR 10: «Враховувати в net worth» off on a shown account takes it out of net worth only; the list by default still has every account", async () => {
    const space = await newSpace();
    const a = await create(space, cash("Щоденний", "100.00"));
    const b = await create(space, cash("Ощадний", "40.00"));
    expect((await display(space, b, { includeInNetWorth: false })).statusCode).toBe(200);
    const s = await summary(space);
    expect(s.moneyTogether.total).toEqual({ amount: "140", currency: "EUR" });
    expect(s.netWorth.total).toEqual({ amount: "100", currency: "EUR" });
    expect((await listed(space)).map((i) => [i.id, i.hidden, i.includeInNetWorth, i.state])).toEqual([
      [a, false, true, "active"],
      [b, false, false, "active"],
    ]);
  });

  it("FIN-12@accounts FR 10: each change of «Показ» has one audit entry with each changed field; the same values again write nothing", async () => {
    const space = await newSpace();
    const id = await create(space, cash("Щоденний", "100.00"));
    expect((await display(space, id, { hidden: true, includeInNetWorth: false })).statusCode).toBe(200);
    expect(
      (await display(space, id, { hidden: true, includeInNetWorth: false, favourite: false })).statusCode,
    ).toBe(200);
    expect(await displayChanges(space, id)).toEqual([
      { field: "hidden", before: "false", after: "true", masked: false },
      { field: "includeInNetWorth", before: "true", after: "false", masked: false },
    ]);
  });

  it("FIN-12@accounts FR 10: two simultaneous changes of different flags on one account — both kept, no lost update", async () => {
    const space = await newSpace();
    const id = await create(space, cash("Щоденний", "100.00"));
    const both = await Promise.all([
      display(space, id, { hidden: true }),
      display(space, id, { includeInNetWorth: false }),
    ]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    const view = (await call(space, "GET", `/v1/accounts/${id}`)).json();
    expect(view).toMatchObject({ hidden: true, includeInNetWorth: false, state: "hidden" });
    expect((await displayChanges(space, id)).map((c) => c.field).sort()).toEqual([
      "hidden",
      "includeInNetWorth",
    ]);
  });

  it("FIN-12@accounts FR 10: the body names at least one flag, each a boolean; anything else is 400 and nothing changes", async () => {
    const space = await newSpace();
    const id = await create(space, cash("Щоденний", "100.00"));
    for (const body of [
      {},
      { hidden: "true" },
      { includeInNetWorth: null },
      { hidden: true, state: "hidden" },
    ]) {
      const res = await display(space, id, body);
      expect([body, res.statusCode]).toEqual([body, 400]);
    }
    expect((await call(space, "GET", "/v1/accounts?hidden=maybe")).statusCode).toBe(400);
    expect((await call(space, "GET", `/v1/accounts/${id}`)).json()).toMatchObject({
      hidden: false,
      includeInNetWorth: true,
    });
    expect(await displayChanges(space, id)).toEqual([]);
  });
});

describe("FIN-12@accounts FR 11, FIN-01@accounts FR 22: «Активний / Прихований / Закритий» only from the user", () => {
  it("FIN-12@accounts FR 11: an account without transactions for over 90 days stays «Активний» — no «Неактивний»", async () => {
    const space = await newSpace();
    const id = await create(space, { ...cash("Стара картка", "50.00"), balanceDate: "2026-06-01" });
    expect((await call(space, "GET", `/v1/accounts/${id}`)).json()).toMatchObject({
      state: "active",
      status: "active",
    });
    expect((await listed(space)).map((i) => i.state)).toEqual(["active"]);
  });

  it("FIN-12@accounts FR 11, FIN-01@accounts FR 22: hiding, closing and reopening are the only ways the state changes; a closed hidden account is «Закритий», shown only with «Показати закриті», and comes back hidden", async () => {
    const space = await newSpace();
    const id = await create(space, cash("Старий", "0.00"));
    expect((await display(space, id, { hidden: true })).json().state).toBe("hidden");
    const closed = await call(space, "POST", `/v1/accounts/${id}/close`, { closedOn: TODAY });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json()).toMatchObject({ state: "closed", hidden: true, closedOn: TODAY });
    expect(ids(await listed(space))).toEqual([]);
    expect((await listed(space, "?includeClosed=true")).map((i) => [i.id, i.state])).toEqual([
      [id, "closed"],
    ]);
    // A closed account is out of every current total, hidden counts too.
    const s = await summary(space);
    expect(s.hidden).toEqual({ cash: 0, credit: 0 });
    expect(s.netWorth.total?.amount ?? "0").toBe("0");
    // A display flag still changes on a closed account (FIN-12 FR 8); the state stays «Закритий».
    expect((await display(space, id, { hidden: false })).json()).toMatchObject({
      state: "closed",
      hidden: false,
    });
    expect((await display(space, id, { hidden: true })).statusCode).toBe(200);
    const reopened = await call(space, "POST", `/v1/accounts/${id}/reopen`);
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(reopened.json()).toMatchObject({ state: "hidden", status: "active" });
  });
});

describe("FIN-12@accounts AC8: hiding or closing from outside the space", () => {
  it("FIN-12@accounts AC8: a user of another space hiding or closing the account gets «не знайдено» — the same answer as for an account that does not exist — and nothing changes", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const id = await create(space, cash("Щоденний", "0.00"));
    const unknown = randomUUID();

    const hide = await display(stranger, id, { hidden: true });
    const hideUnknown = await display(stranger, unknown, { hidden: true });
    expect(hide.statusCode).toBe(404);
    expect(hide.json()).toEqual(hideUnknown.json());
    const close = await call(stranger, "POST", `/v1/accounts/${id}/close`, { closedOn: TODAY });
    const closeUnknown = await call(stranger, "POST", `/v1/accounts/${unknown}/close`, { closedOn: TODAY });
    expect(close.statusCode).toBe(404);
    expect(close.json()).toEqual(closeUnknown.json());
    const net = await call(stranger, "PATCH", `/v1/accounts/${id}/display`, { includeInNetWorth: false });
    expect(net.statusCode).toBe(404);

    // The stranger's own summary has none of this space's accounts, counts or sums.
    const theirs = await summary(stranger);
    expect(theirs.hidden).toEqual({ cash: 0, credit: 0 });
    expect(theirs.sources).toEqual({ import: 0, manual: 0 });
    expect(ids(await listed(stranger, "?includeClosed=true"))).toEqual([]);

    expect((await call(space, "GET", `/v1/accounts/${id}`)).json()).toMatchObject({
      state: "active",
      hidden: false,
      includeInNetWorth: true,
    });
    expect(await displayChanges(space, id)).toEqual([]);
  });

  it.each([
    ["viewer", false],
    ["advisor", false],
    ["editor", true],
  ])(
    "FIN-12@accounts AC8: a %s (scoped: %s) of the space may neither hide nor close an account (403); nothing changes",
    async (role, scoped) => {
      const space = await newSpace();
      const id = await create(space, cash("Щоденний", "0.00"));
      const who = { role, scoped };
      expect((await display(space, id, { hidden: true }, who)).statusCode).toBe(403);
      expect((await display(space, id, { includeInNetWorth: false }, who)).statusCode).toBe(403);
      expect(
        (await call(space, "POST", `/v1/accounts/${id}/close`, { closedOn: TODAY }, who)).statusCode,
      ).toBe(403);
      expect((await call(space, "GET", `/v1/accounts/${id}`)).json()).toMatchObject({
        state: "active",
        hidden: false,
      });
      expect(await displayChanges(space, id)).toEqual([]);
    },
  );

  it("FIN-12@accounts AC8: the Owner hides and closes", async () => {
    const space = await newSpace();
    const id = await create(space, cash("Щоденний", "0.00"));
    expect((await display(space, id, { hidden: true }, { role: "owner" })).statusCode).toBe(200);
    expect(
      (await call(space, "POST", `/v1/accounts/${id}/close`, { closedOn: TODAY }, { role: "owner" }))
        .statusCode,
    ).toBe(200);
  });
});

describe("FIN-01@accounts FR 25: a manual account that duplicates one in the space is not created", () => {
  const privat = (name: string, currency = "UAH") => ({
    kind: "current",
    name,
    institution: { name: "ПриватБанк", country: "UA" },
    balance: { amount: "100.00", currency },
    number: IBAN,
  });

  it("FIN-01@accounts FR 25: the same institution, IBAN and currency — 409, nothing written; the check names «ПриватБанк ••1234» and the account to open, a hidden or closed one too", async () => {
    const space = await newSpace();
    const existing = await create(space, privat("Гривневий"));
    expect((await display(space, existing, { hidden: true })).statusCode).toBe(200);
    const again = await call(space, "POST", "/v1/accounts", {
      balanceDate: "2026-10-01",
      ...privat("Інша назва"),
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "ACCOUNT_DUPLICATE" });
    const check = await call(space, "POST", "/v1/accounts/duplicate-check", {
      institution: { name: "ПриватБанк", country: "UA" },
      number: IBAN,
      currencies: ["UAH"],
    });
    expect(check.json()).toEqual({
      duplicate: { accountId: existing, institution: "ПриватБанк", maskedNumber: "••1234" },
    });
    expect(ids(await listed(space, "?includeClosed=true"))).toEqual([existing]);
    // Another currency is another account.
    await create(space, privat("Євровий", "EUR"));
  });

  it("FIN-01@accounts FR 25: two simultaneous creates of the same account — one account and one refusal (creations of a space are serialised in the database)", async () => {
    const space = await newSpace();
    const body = { balanceDate: "2026-10-01", ...privat("Гривневий") };
    const results = await Promise.all([
      call(space, "POST", "/v1/accounts", body),
      call(space, "POST", "/v1/accounts", body),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(ids(await listed(space, "?includeClosed=true"))).toHaveLength(1);
  });
});

describe("FIN-12@accounts FR 10, FR 11: the hidden filter follows the state", () => {
  it("FIN-12@accounts FR 11: an account hidden before closing is «Закритий» — with «Показати закриті» it is in its group, never under «Приховані · N»", async () => {
    const space = await newSpace();
    const id = await create(space, cash("Старий", "0.00"));
    expect((await display(space, id, { hidden: true })).statusCode).toBe(200);
    expect((await call(space, "POST", `/v1/accounts/${id}/close`, { closedOn: TODAY })).statusCode).toBe(200);
    expect(ids(await listed(space, "?group=cash&includeClosed=true&hidden=exclude"))).toEqual([id]);
    expect(ids(await listed(space, "?group=cash&includeClosed=true&hidden=only"))).toEqual([]);
    expect((await summary(space)).hidden).toEqual({ cash: 0, credit: 0 });
  });
});
