import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, createSpaceTodays, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities, type Liabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import {
  createOneSidedFlagging,
  createTransactionCardRepayments,
  createTransactionsServices,
  createTransferCandidates,
} from "../src/modules/transactions/index.ts";
import { createRefundCategories } from "../src/modules/categorization/index.ts";
import {
  createRefundPairLookup,
  createTransferMatchingServices,
} from "../src/modules/transfer-matching/index.ts";
import { isCardPayment } from "../src/modules/transfer-matching/domain/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { exchangeRate, Money } from "@willowsum/domain-kernel";

/**
 * FIN-14@accounts (server): «Кредитні картки» through the real API on a real PostgreSQL — the manual limit, utilisation
 * per card and in total, the statement's states, overpayment, a foreign currency, closed and hidden cards. Every name and
 * amount is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-09-25T10:00:00Z");
let now = NOW;
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let liabilities: Liabilities;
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

type Who = { role?: string; scoped?: boolean };

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  principal: Who = {},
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

async function create(space: Space, body: Record<string, unknown>): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", { balanceDate: "2026-09-01", ...body });
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { id: string }).id;
}

/** A credit card owing `debt` (typed as a positive number), with a limit or none. */
const card = (space: Space, name: string, debt: string, limit: string | null, currency = "EUR") =>
  create(space, {
    kind: "credit-card",
    name,
    balance: { amount: debt, currency },
    ...(limit === null ? {} : { creditLimit: limit }),
  });

interface M {
  readonly amount: string;
  readonly currency: string;
}
interface CardRow {
  readonly accountId: string;
  readonly name: string;
  readonly status: string;
  readonly hidden: boolean;
  readonly debt: M;
  readonly overpayment: M | null;
  readonly creditLimit: M | null;
  readonly limitSource: string | null;
  readonly available: M | null;
  readonly utilisationPercent: number | null;
  readonly statement: null | {
    readonly statementDate: string;
    readonly dueDate: string;
    readonly balance: M;
    readonly minimumPayment: M;
    readonly paid: M;
    readonly payments: M;
    readonly state: string;
    readonly minimumCovered: boolean;
  };
}
interface Cards {
  readonly currency: string;
  readonly overall: {
    readonly debt: M | null;
    readonly limit: M | null;
    readonly limitedDebt: M | null;
    readonly utilisationPercent: number | null;
    readonly approximate: boolean;
    readonly excluded: { readonly withoutLimit: number; readonly unconverted: number };
  };
  readonly cards: CardRow[];
}

async function cards(space: Space, query = ""): Promise<Cards> {
  const res = await call(space, "GET", `/v1/accounts/credit-cards${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Cards;
}

const one = async (space: Space, id: string) => (await cards(space)).cards.find((c) => c.accountId === id)!;

const eur = (amount: string) => ({ amount, currency: "EUR" });

const STATEMENT = {
  statementDate: "2026-09-15",
  dueDate: "2026-10-10",
  balance: eur("1840.00"),
  minimumPayment: eur("40.00"),
};
const putStatement = (space: Space, id: string, body: unknown = STATEMENT, principal?: Who) =>
  call(space, "PUT", `/v1/accounts/${id}/card-statement`, body, principal);

async function ledgerAccountOf(accountId: string): Promise<string> {
  const { rows } = await db.owner.query<{ ledger_account_id: string }>(
    `SELECT ledger_account_id FROM accounts.subaccounts WHERE account_id = $1`,
    [accountId],
  );
  return rows[0]!.ledger_account_id;
}

/** Money put on the card: a transfer of the journal from a current account of the space. */
async function pay(space: Space, from: string, cardId: string, amount: string, operationDate: string) {
  return ledger.post(space.householdId, {
    source: { module: "transactions", id: randomUUID() },
    idempotencyKey: randomUUID(),
    operationDate,
    event: {
      type: "transfer",
      from: await ledgerAccountOf(from),
      to: await ledgerAccountOf(cardId),
      amount: Money.of(amount, "EUR"),
    },
  });
}

const current = (space: Space) =>
  create(space, { kind: "current", name: "Поточний", balance: eur("10000.00") });

async function seedRates(rows: [currency: string, rate: string][]) {
  for (const [c, r] of rows)
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ('2026-09-25', $1, $2, 'NBU', now())`,
      [c, r],
    );
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  liabilities = createLiabilities(db.databases.for("liabilities"), audit);
  const refundPairs = createRefundPairLookup(db.databases.for("transfer-matching"));
  const services = createAccountsServices({
    walletUsage: [],
    cardRepayments: [
      createTransactionCardRepayments(db.databases.for("transactions"), {
        refundPaired: refundPairs.pairedIds,
      }),
    ],
    pendingPostings: [],
    ledger,
    liabilities,
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    audit,
    clock,
    spaceToday: createSpaceTodays(db.databases.for("household"), clock.now),
    newId: randomUUID,
  });
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: clock.now });
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const categories = createCategoryDirectory({
    db: db.databases.for("categories"),
    audit,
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
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
          categories,
          flags: fakeFlags(),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        transferMatching: createTransferMatchingServices({
          candidates,
          rates: (requests) => fx.rates(requests),
          paired: refundPairs.pairedIds,
          refunds: {
            audit,
            sides: candidates,
            categories: createRefundCategories(db.databases.for("categorization"), categories),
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

beforeEach(async () => {
  now = NOW;
  await db.owner.query("TRUNCATE fx_rates.rates");
  await seedRates([
    ["EUR", "50"],
    ["USD", "40"],
  ]);
});

describe("FIN-14@accounts: utilisation per card and in total", () => {
  it("FIN-14@accounts AC1: 3 200 of 10 000 and 4 600 of 5 000 — 7 800,00 € of 15 000,00 €, 52 %; the cards 32 % and 92 %", async () => {
    const space = await newSpace();
    const a = await card(space, "А", "3200.00", "10000.00");
    const b = await card(space, "Б", "4600.00", "5000.00");

    const view = await cards(space);
    expect(view.currency).toBe("EUR");
    expect(view.overall).toEqual({
      debt: eur("7800"),
      limit: eur("15000"),
      limitedDebt: eur("7800"),
      utilisationPercent: 52,
      approximate: false,
      excluded: { withoutLimit: 0, unconverted: 0 },
    });
    const byId = new Map(view.cards.map((c) => [c.accountId, c]));
    expect(byId.get(a)).toEqual(
      expect.objectContaining({
        debt: eur("3200"),
        creditLimit: eur("10000"),
        available: eur("6800"),
        utilisationPercent: 32,
        overpayment: null,
        statement: null,
      }),
    );
    expect(byId.get(b)).toEqual(expect.objectContaining({ utilisationPercent: 92, available: eur("400") }));
  });

  it("FIN-14@accounts FR 4: a loan is a liability, not a card — it is never listed or counted here", async () => {
    const space = await newSpace();
    const id = await card(space, "Картка", "100.00", "1000.00");
    await create(space, {
      kind: "loan",
      name: "Автокредит",
      balance: eur("12000.00"),
      annualRate: "9.9",
      monthlyPayment: "310.00",
    });

    const view = await cards(space);
    expect(view.cards.map((c) => c.accountId)).toEqual([id]);
    expect(view.overall.debt).toEqual(eur("100"));
    const res = await call(space, "GET", "/v1/accounts/credit-cards");
    expect(leakText(res.body)).not.toContain("Автокредит");
  });

  it("FIN-14@accounts AC4, FIN-14@accounts FR 5: without a limit nothing is counted; a limit of 8 000 typed by hand is marked manual and the utilisation is of it", async () => {
    const space = await newSpace();
    const id = await card(space, "Картка", "2000.00", null);
    expect(await one(space, id)).toEqual(
      expect.objectContaining({
        creditLimit: null,
        limitSource: null,
        available: null,
        utilisationPercent: null,
      }),
    );

    const res = await call(space, "PATCH", `/v1/accounts/${id}/details`, { creditLimit: "8000.00" });
    expect(res.statusCode, res.body).toBe(200);
    expect(await one(space, id)).toEqual(
      expect.objectContaining({
        creditLimit: eur("8000"),
        limitSource: "manual",
        available: eur("6000"),
        utilisationPercent: 25,
      }),
    );
  });

  it("FIN-14@accounts AC5, FIN-14@accounts FR 6: a card without a limit (or a limit of 0) is out of the total utilisation, and counted as the reason; its debt stays in «Заборгованість»", async () => {
    const space = await newSpace();
    await card(space, "З лімітом", "500.00", "1000.00");
    await card(space, "Без ліміту", "300.00", null);
    await card(space, "Нуль", "50.00", "0");

    const { overall } = await cards(space);
    expect(overall).toEqual({
      debt: eur("850"),
      limit: eur("1000"),
      limitedDebt: eur("500"),
      utilisationPercent: 50,
      approximate: false,
      excluded: { withoutLimit: 2, unconverted: 0 },
    });
  });

  it("FIN-14@accounts FR 6: with no limit at all there is no total utilisation", async () => {
    const space = await newSpace();
    await card(space, "Без ліміту", "300.00", null);
    const { overall } = await cards(space);
    expect([overall.limit, overall.limitedDebt, overall.utilisationPercent]).toEqual([null, null, null]);
    expect(overall.excluded).toEqual({ withoutLimit: 1, unconverted: 0 });
  });

  it("FIN-14@accounts EC1, FIN-14@accounts FR 9: an overpaid card is 0 % with «Переплата 120,00 €» and never lowers another card's debt", async () => {
    const space = await newSpace();
    const account = await current(space);
    const over = await card(space, "Переплачена", "0", "1000.00");
    await card(space, "Інша", "400.00", "1000.00");
    await pay(space, account, over, "120.00", "2026-09-20");

    const view = await cards(space);
    expect(view.cards.find((c) => c.accountId === over)).toEqual(
      expect.objectContaining({
        debt: eur("-120"),
        overpayment: eur("120"),
        utilisationPercent: 0,
        available: eur("1120"),
      }),
    );
    expect(view.overall).toEqual(
      expect.objectContaining({ debt: eur("400"), limitedDebt: eur("400"), utilisationPercent: 20 }),
    );
  });

  it("FIN-14@accounts EC2, FIN-14@accounts FR 10: a card in USD is utilised in USD; the total is in EUR at the day's rate", async () => {
    const space = await newSpace();
    const usd = await card(space, "Долари", "1000.00", "2000.00", "USD");
    await card(space, "Євро", "200.00", "1000.00");

    const view = await cards(space);
    expect(view.cards.find((c) => c.accountId === usd)).toEqual(
      expect.objectContaining({
        debt: { amount: "1000", currency: "USD" },
        creditLimit: { amount: "2000", currency: "USD" },
        utilisationPercent: 50,
      }),
    );
    // 1000 USD × 40 / 50 = 800 EUR; 2000 USD = 1600 EUR: (800 + 200) / (1600 + 1000) = 38.46 %.
    expect(view.overall).toEqual(
      expect.objectContaining({
        debt: eur("1000"),
        limit: eur("2600"),
        limitedDebt: eur("1000"),
        utilisationPercent: 38,
        approximate: false,
      }),
    );
  });

  it("FIN-14@accounts FR 10: a card in a currency without any rate is out of the totals, which are «приблизно»; the card itself is in its currency", async () => {
    const space = await newSpace();
    const gbp = await card(space, "Фунти", "300.00", "600.00", "GBP");
    await card(space, "Євро", "200.00", "1000.00");

    const view = await cards(space);
    expect(view.cards.find((c) => c.accountId === gbp)?.utilisationPercent).toBe(50);
    expect(view.overall).toEqual({
      debt: eur("200"),
      limit: eur("1000"),
      limitedDebt: eur("200"),
      utilisationPercent: 20,
      approximate: true,
      excluded: { withoutLimit: 0, unconverted: 1 },
    });
  });

  it("FIN-14@accounts EC3, FIN-14@accounts FR 11: a closed card is out of the total utilisation; it is listed only on request", async () => {
    const space = await newSpace();
    const closed = await card(space, "Закрита", "0", "5000.00");
    const open = await card(space, "Відкрита", "300.00", "1000.00");
    const res = await call(space, "POST", `/v1/accounts/${closed}/close`, { closedOn: "2026-09-25" });
    expect(res.statusCode, res.body).toBe(200);

    const view = await cards(space);
    expect(view.cards.map((c) => c.accountId)).toEqual([open]);
    const all = await cards(space, "?includeClosed=true");
    expect(all.cards.find((c) => c.accountId === closed)?.status).toBe("closed");
    for (const v of [view, all])
      expect(v.overall).toEqual(
        expect.objectContaining({ debt: eur("300"), limit: eur("1000"), utilisationPercent: 30 }),
      );
  });

  it("FIN-14@accounts FR 11: a hidden card is listed, marked, and left out of the totals like the «Кредитні» group header", async () => {
    const space = await newSpace();
    const hidden = await card(space, "Прихована", "900.00", "1000.00");
    await card(space, "Видима", "100.00", "1000.00");
    const res = await call(space, "PATCH", `/v1/accounts/${hidden}/display`, { hidden: true });
    expect(res.statusCode, res.body).toBe(200);

    const view = await cards(space);
    expect(view.cards.find((c) => c.accountId === hidden)?.hidden).toBe(true);
    expect(view.overall).toEqual(expect.objectContaining({ debt: eur("100"), utilisationPercent: 10 }));
  });
});

describe("FIN-14@accounts: the statement", () => {
  async function statementCard() {
    const space = await newSpace();
    const account = await current(space);
    const id = await card(space, "Картка", "1840.00", "5000.00");
    return { space, account, id };
  }
  const state = async (space: Space, id: string) => {
    const s = (await one(space, id)).statement!;
    return [s.state, s.paid.amount, s.minimumCovered];
  };

  it("FIN-14@accounts AC2: statement of 2026-09-15 for 1 840 €, 500 € paid after it — «partly paid, 500 of 1 840», the minimum covered", async () => {
    const { space, account, id } = await statementCard();
    const res = await putStatement(space, id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual(
      expect.objectContaining({
        ...STATEMENT,
        balance: eur("1840"),
        minimumPayment: eur("40"),
        state: "unpaid",
      }),
    );
    await pay(space, account, id, "500.00", "2026-09-20");

    expect((await one(space, id)).statement).toEqual({
      statementDate: "2026-09-15",
      dueDate: "2026-10-10",
      balance: eur("1840"),
      minimumPayment: eur("40"),
      paid: eur("500"),
      payments: eur("500"),
      state: "partly-paid",
      minimumCovered: true,
    });
  });

  it("FIN-14@accounts AC3: 1 340 € more make it «Сплачено»", async () => {
    const { space, account, id } = await statementCard();
    expect((await putStatement(space, id)).statusCode).toBe(200);
    await pay(space, account, id, "500.00", "2026-09-20");
    expect(await state(space, id)).toEqual(["partly-paid", "500", true]);
    await pay(space, account, id, "1340.00", "2026-09-24");
    expect(await state(space, id)).toEqual(["paid", "1840", true]);
  });

  it("FIN-14@accounts FR 3: payments on the statement date, after the due date, reversed ones and a balance correction are not payments of this statement", async () => {
    const { space, account, id } = await statementCard();
    expect((await putStatement(space, id)).statusCode).toBe(200);
    await pay(space, account, id, "10.00", "2026-09-15");
    const undone = await pay(space, account, id, "20.00", "2026-09-18");
    await ledger.reverse(space.householdId, undone.id, randomUUID());
    await ledger.post(space.householdId, {
      source: { module: "accounts", id: randomUUID() },
      idempotencyKey: randomUUID(),
      operationDate: "2026-09-19",
      event: {
        type: "balance-adjustment",
        account: await ledgerAccountOf(id),
        amount: Money.of("30", "EUR"),
      },
    });
    expect(await state(space, id)).toEqual(["unpaid", "0", false]);

    await pay(space, account, id, "39.99", "2026-09-21");
    expect(await state(space, id)).toEqual(["partly-paid", "39.99", false]);

    // Past the due date: a later payment does not change this statement.
    now = Date.parse("2026-10-20T10:00:00Z");
    await pay(space, account, id, "1000.00", "2026-10-11");
    expect(await state(space, id)).toEqual(["partly-paid", "39.99", false]);
    await pay(space, account, id, "0.01", "2026-10-10");
    expect(await state(space, id)).toEqual(["partly-paid", "40", true]);
  });

  it("FIN-14@accounts FR 7: recording a statement only records figures — no journal entry, the debt unchanged; the change is audited", async () => {
    const { space, id } = await statementCard();
    const entries = async () =>
      (
        await db.owner.query(`SELECT count(*)::int AS n FROM ledger.entries WHERE household_id = $1`, [
          space.householdId,
        ])
      ).rows[0] as { n: number };
    const before = await entries();
    expect((await putStatement(space, id)).statusCode).toBe(200);
    expect(await entries()).toEqual(before);
    expect((await one(space, id)).debt).toEqual(eur("1840"));

    const liability = (await liabilities.forAccount(space.householdId, id))!;
    const updates = async () =>
      (await audit.entriesFor(space.householdId, { type: "liabilities.liability", id: liability.id })).filter(
        (e) => e.action === "update",
      );
    const [entry, ...rest] = await updates();
    expect(rest).toEqual([]);
    expect(entry!.changes.map((c) => c.field)).toEqual([
      "statement.statementDate",
      "statement.dueDate",
      "statement.balance",
      "statement.minimumPayment",
    ]);
    // The same figures again change nothing.
    expect((await putStatement(space, id)).statusCode).toBe(200);
    expect(await updates()).toHaveLength(1);
  });

  it("FIN-14@accounts FR 3: the same date again replaces the statement, a newer one is shown; two at once leave one whole row", async () => {
    const { space, id } = await statementCard();
    const rows = async () =>
      (
        await db.owner.query(
          `SELECT statement_date::text AS d, balance::float8 AS b, minimum_payment::float8 AS m
             FROM liabilities.card_statements WHERE household_id = $1 ORDER BY statement_date`,
          [space.householdId],
        )
      ).rows as { d: string; b: number; m: number }[];
    const [x, y] = await Promise.all([
      putStatement(space, id, { ...STATEMENT, balance: eur("100"), minimumPayment: eur("10") }),
      putStatement(space, id, { ...STATEMENT, balance: eur("200"), minimumPayment: eur("20") }),
    ]);
    expect([x.statusCode, y.statusCode]).toEqual([200, 200]);
    const [row, ...more] = await rows();
    expect(more).toEqual([]);
    expect([
      { d: "2026-09-15", b: 100, m: 10 },
      { d: "2026-09-15", b: 200, m: 20 },
    ]).toContainEqual(row);

    expect(
      (await putStatement(space, id, { ...STATEMENT, statementDate: "2026-08-15", dueDate: "2026-09-10" }))
        .statusCode,
    ).toBe(200);
    expect(await rows()).toHaveLength(2);
    expect((await one(space, id)).statement?.statementDate).toBe("2026-09-15");
  });

  it("FIN-14@accounts FR 3: a statement is refused for bad figures, another kind of account or a closed card, and nothing is written", async () => {
    const { space, id } = await statementCard();
    const account = await current(space);
    const issues = async (body: unknown, target = id) => {
      const res = await putStatement(space, target, body);
      expect(res.statusCode, res.body).toBe(400);
      return (res.json() as { errors: { path: string; issue: string }[] }).errors.map((e) => [
        e.path,
        e.issue,
      ]);
    };
    expect(await issues({ ...STATEMENT, statementDate: "2026-09-26", dueDate: "2026-10-10" })).toEqual([
      ["statementDate", "in_future"],
    ]);
    expect(await issues({ ...STATEMENT, dueDate: "2026-09-14" })).toEqual([["dueDate", "before_statement"]]);
    expect(await issues({ ...STATEMENT, minimumPayment: eur("1840.01") })).toEqual([
      ["minimumPayment", "above_balance"],
    ]);
    expect(
      await issues({ ...STATEMENT, balance: { amount: "1", currency: "USD" }, minimumPayment: eur("0") }),
    ).toEqual(expect.arrayContaining([["balance", "currency_mismatch"]]));
    expect(await issues({ ...STATEMENT, balance: eur("-1") })).toEqual(
      expect.arrayContaining([["balance", "invalid"]]),
    );
    expect(await issues(STATEMENT, account)).toEqual([["accountId", "not_credit_card"]]);
    expect((await putStatement(space, id, { ...STATEMENT, extra: 1 })).statusCode).toBe(400);

    const closed = await card(space, "Закрита", "0", "100.00");
    expect(
      (await call(space, "POST", `/v1/accounts/${closed}/close`, { closedOn: "2026-09-25" })).statusCode,
    ).toBe(200);
    const res = await putStatement(space, closed);
    expect([res.statusCode, res.json().code]).toEqual([409, "ACCOUNT_CLOSED"]);
    expect(
      (
        await db.owner.query(`SELECT 1 FROM liabilities.card_statements WHERE household_id = $1`, [
          space.householdId,
        ])
      ).rows,
    ).toEqual([]);
  });

  it("FIN-14@accounts FR 3: a card whose liability has not arrived yet is 409, and nothing is written", async () => {
    const { space, id } = await statementCard();
    await db.owner.query(`DELETE FROM liabilities.liabilities WHERE account_id = $1`, [id]);
    const res = await putStatement(space, id);
    expect([res.statusCode, res.json().code]).toEqual([409, "ACCOUNT_POSTINGS_PENDING"]);
  });

  it("FIN-14@accounts access: another space sees nothing and writes nothing; a scoped member and a role without write are refused", async () => {
    const { space, id } = await statementCard();
    expect((await putStatement(space, id)).statusCode).toBe(200);
    const other = await newSpace();

    const list = await call(other, "GET", "/v1/accounts/credit-cards?includeClosed=true");
    expect(list.statusCode).toBe(200);
    expect(list.json().cards).toEqual([]);
    expect(leakText(list.body)).not.toContain(id);
    const put = await putStatement(other, id);
    expect(put.statusCode).toBe(404);
    expect(leakText(put.body)).not.toContain("1840");

    const scoped = await call(space, "GET", "/v1/accounts/credit-cards", undefined, {
      role: "editor",
      scoped: true,
    });
    expect(scoped.statusCode).toBe(404);
    expect(leakText(scoped.body)).not.toContain(id);
    expect((await putStatement(space, id, STATEMENT, { role: "editor", scoped: true })).statusCode).toBe(403);
    const viewer = await putStatement(space, id, { ...STATEMENT, balance: eur("70") }, { role: "viewer" });
    expect(viewer.statusCode).toBe(403);
    expect((await one(space, id)).statement?.balance).toEqual(eur("1840"));
  });
});

describe("SEC #2242: what counts as paid, «today» and «приблизно»", () => {
  const post = async (
    space: Space,
    id: string,
    type: "transaction" | "opening-balance",
    amount: string,
    date: string,
  ) =>
    ledger.post(space.householdId, {
      source: { module: "transactions", id: randomUUID() },
      idempotencyKey: randomUUID(),
      operationDate: date,
      event: { type, account: await ledgerAccountOf(id), amount: Money.of(amount, "EUR") },
    });

  it("FIN-14@accounts FR 3: a payment dated in the future is not paid yet; from its day on it is", async () => {
    const space = await newSpace();
    const id = await card(space, "К", "1840.00", "5000.00");
    await putStatement(space, id);
    await post(space, id, "transaction", "500", "2026-10-01");
    const before = await one(space, id);
    expect([before.statement!.paid, before.statement!.state, before.debt]).toEqual([
      eur("0"),
      "unpaid",
      eur("1840"),
    ]);
    now = Date.parse("2026-10-01T10:00:00Z");
    const after = await one(space, id);
    expect([after.statement!.paid, after.statement!.state, after.debt]).toEqual([
      eur("500"),
      "partly-paid",
      eur("1340"),
    ]);
  });

  it("FIN-14@accounts FR 3, FR 9: an overpaid opening balance dated after the statement is not a payment", async () => {
    const space = await newSpace();
    const id = await card(space, "К", "0", "5000.00");
    await putStatement(space, id);
    await post(space, id, "opening-balance", "70", "2026-09-20");
    const c = await one(space, id);
    expect([c.debt, c.statement!.paid, c.statement!.state]).toEqual([eur("-70"), eur("0"), "unpaid"]);
  });

  it("FIN-14@accounts FR 10: the debt of a card without a limit and without a rate makes the total approximate", async () => {
    const space = await newSpace();
    await card(space, "Фунти", "300.00", null, "GBP");
    await card(space, "Євро", "200.00", "1000.00");
    const { overall } = await cards(space);
    expect(overall).toEqual({
      debt: eur("200"),
      limit: eur("1000"),
      limitedDebt: eur("200"),
      utilisationPercent: 20,
      approximate: true,
      excluded: { withoutLimit: 1, unconverted: 0 },
    });
  });

  it("FIN-14@accounts FR 3: «today» of a statement is the space's, not UTC's", async () => {
    const space = await newSpace();
    const id = await card(space, "К", "1840.00", "5000.00");
    await db.owner.query(`UPDATE household.households SET time_zone = $2 WHERE household_id = $1`, [
      space.householdId,
      "Europe/Kyiv",
    ]);
    now = Date.parse("2026-09-25T23:30:00Z");
    const res = await putStatement(space, id, { ...STATEMENT, statementDate: "2026-09-26" });
    expect(res.statusCode, res.body).toBe(200);
    expect((await putStatement(space, id, { ...STATEMENT, statementDate: "2026-09-27" })).statusCode).toBe(
      400,
    );
  });
});

describe("FIN-14@accounts FR 3: only money the user paid covers the minimum", () => {
  async function statementCard() {
    const space = await newSpace();
    const account = await current(space);
    const id = await card(space, "Картка", "1840.00", "5000.00");
    expect((await putStatement(space, id)).statusCode).toBe(200);
    return { space, account, id };
  }
  const figures = async (space: Space, id: string) => {
    const s = (await one(space, id)).statement!;
    return [s.state, s.paid.amount, s.payments.amount, s.minimumCovered];
  };
  /** A transaction typed by hand on an account: plus — money in. */
  async function add(space: Space, accountId: string, amount: string, date = "2026-09-20") {
    const res = await call(space, "POST", "/v1/transactions", {
      accountId,
      amount: eur(amount),
      date,
      counterparty: "Синтетичний рядок",
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { id: string }).id;
  }
  const decide = async (space: Space, id: string, isTransfer: boolean) => {
    const res = await call(space, "PUT", `/v1/transactions/${id}/one-sided-transfer`, { isTransfer });
    expect(res.statusCode, res.body).toBe(200);
  };
  /** What module transfer-matching writes when it flags a row (IMP-03 FR 15), arranged directly. */
  const flag = (id: string, evidence: string[]) =>
    db.owner.query(
      `UPDATE transactions.transactions SET one_sided = 'flagged', one_sided_evidence = $2 WHERE id = $1`,
      [id, evidence],
    );
  const set = (id: string, assignment: string) =>
    db.owner.query(`UPDATE transactions.transactions SET ${assignment} WHERE id = $1`, [id]);

  it("FIN-14@accounts AC8: a refund and a cashback of the whole balance — «partly paid 1 840 of 1 840», the minimum not covered; 40 € transferred makes it «Сплачено»", async () => {
    const { space, account, id } = await statementCard();
    await add(space, id, "1800.00");
    await add(space, id, "40.00");
    expect(await figures(space, id)).toEqual(["partly-paid", "1840", "0", false]);
    const res = await putStatement(space, id);
    expect(res.json()).toEqual(
      expect.objectContaining({
        paid: eur("1840"),
        payments: eur("0"),
        state: "partly-paid",
        minimumCovered: false,
      }),
    );
    await pay(space, account, id, "40.00", "2026-09-21");
    expect(await figures(space, id)).toEqual(["paid", "1880", "40", true]);
  });

  it("FIN-14@accounts FR 3: cashback plus a payment below the minimum stays not covered; the payment making it up covers it, and a refund then pays the rest", async () => {
    const { space, account, id } = await statementCard();
    await add(space, id, "100.00");
    await pay(space, account, id, "39.99", "2026-09-20");
    expect(await figures(space, id)).toEqual(["partly-paid", "139.99", "39.99", false]);
    await pay(space, account, id, "0.01", "2026-09-21");
    expect(await figures(space, id)).toEqual(["partly-paid", "140", "40", true]);
    await add(space, id, "1700.00");
    expect(await figures(space, id)).toEqual(["paid", "1840", "40", true]);
  });

  it("FIN-14@accounts FR 3: a one-sided row pays when marked «Це переказ» or flagged as a card payment — not with another evidence, not dismissed, not money out", async () => {
    const { space, id } = await statementCard();
    const row = await add(space, id, "50.00");
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "0", false]);
    await decide(space, row, true);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "50", true]);
    await decide(space, row, false);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "0", false]);

    await flag(row, ["transfer-words", "own-account-words"]);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "0", false]);
    await flag(row, ["card-payment", "own-account-number"]);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "50", true]);
    await set(row, "one_sided = 'dismissed'");
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "0", false]);

    const out = await add(space, id, "-500.00");
    await decide(space, out, true);
    expect((await one(space, id)).statement!.payments).toEqual(eur("0"));
  });

  it("FIN-14@accounts FR 3: a marked row outside the period, hidden, merged, pending or rolled back is no payment", async () => {
    const { space, id } = await statementCard();
    const payments = async () => (await one(space, id)).statement!.payments.amount;
    for (const date of ["2026-09-15", "2026-09-14"])
      await decide(space, await add(space, id, "7.00", date), true);
    expect(await payments()).toBe("0");
    const row = await add(space, id, "50.00", "2026-09-16");
    await decide(space, row, true);
    expect(await payments()).toBe("50");
    for (const [broken, back] of [
      ["hidden = true", "hidden = false"],
      [`merged_into = '${randomUUID()}'`, "merged_into = NULL"],
      ["status = 'pending'", "status = 'posted'"],
      ["rolled_back_at = now()", "rolled_back_at = NULL"],
    ]) {
      await set(row, broken!);
      expect(await payments(), broken).toBe("0");
      await set(row, back!);
      expect(await payments(), back).toBe("50");
    }
    // Deleted: the row leaves the table for the «Відмінити» window.
    expect((await call(space, "DELETE", `/v1/transactions/${row}`)).statusCode).toBeLessThan(300);
    expect(await payments()).toBe("0");
    // The period ends today, and after the due date it ends on the due date.
    await decide(space, await add(space, id, "3.00", "2026-09-26"), true);
    expect(await payments()).toBe("0");
    now = Date.parse("2026-10-20T10:00:00Z");
    await decide(space, await add(space, id, "5.00", "2026-10-11"), true);
    await decide(space, await add(space, id, "9.00", "2026-10-10"), true);
    expect(await payments()).toBe("12");
  });

  it("FIN-14@accounts FR 3: a flagged card payment later paired into a transfer counts once", async () => {
    const { space, account, id } = await statementCard();
    const out = await add(space, account, "-50.00");
    const into = await add(space, id, "50.00");
    await flag(into, ["card-payment"]);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "50", true]);
    const made = await call(space, "POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
    expect(made.statusCode, made.body).toBe(200);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "50", true]);
    // Even a mark left on a paired row would not count it again: the pair's journal event already does.
    await set(into, "one_sided = 'marked'");
    expect((await one(space, id)).statement!.payments).toEqual(eur("50"));
  });

  it("FIN-14@accounts FR 3: a transfer from an account in another currency pays in the card's; a row in another currency is never added", async () => {
    const { space, id } = await statementCard();
    const usd = await create(space, {
      kind: "current",
      name: "Долари",
      balance: { amount: "1000.00", currency: "USD" },
    });
    await ledger.post(space.householdId, {
      source: { module: "transactions", id: randomUUID() },
      idempotencyKey: randomUUID(),
      operationDate: "2026-09-20",
      event: {
        type: "fx-transfer",
        from: await ledgerAccountOf(usd),
        to: await ledgerAccountOf(id),
        sent: Money.of("50", "USD"),
        received: Money.of("40", "EUR"),
        rate: exchangeRate({ base: "EUR", quote: "USD", rate: "1.25", date: "2026-09-20", source: "NBU" }),
      },
    });
    expect(await figures(space, id)).toEqual(["partly-paid", "40", "40", true]);
    const row = await add(space, id, "10.00");
    await decide(space, row, true);
    await set(row, "currency = 'USD'");
    expect((await one(space, id)).statement!.payments).toEqual(eur("40"));
  });

  it("FIN-14@accounts FR 3, FIN-14@accounts access: a row of another space is never a payment of this card", async () => {
    const { space, id } = await statementCard();
    const row = await add(space, id, "50.00");
    await decide(space, row, true);
    const other = await newSpace();
    await db.owner.query(`UPDATE transactions.transactions SET household_id = $2 WHERE id = $1`, [
      row,
      other.householdId,
    ]);
    expect((await one(space, id)).statement!.payments).toEqual(eur("0"));
  });

  it("SEC #2276, FIN-14@accounts FR 3: a marked credit on another account or another card of the space is no payment of this card", async () => {
    const { space, account, id } = await statementCard();
    const other = await card(space, "Інша картка", "500.00", "1000.00");
    await decide(space, await add(space, account, "60.00"), true);
    await decide(space, await add(space, other, "70.00"), true);
    expect(await figures(space, id)).toEqual(["unpaid", "0", "0", false]);
  });

  it("SEC #2276, FIN-14@accounts FR 3: a flagged credit the user confirmed as a refund of a purchase is no payment; unpaired, it is one again", async () => {
    const { space, id } = await statementCard();
    const row = async (amount: string, date: string) => {
      const res = await call(space, "POST", "/v1/transactions", {
        accountId: id,
        amount: eur(amount),
        date,
        counterparty: "Синтетичний магазин",
        description: "Online payment 0001",
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { id: string }).id;
    };
    const purchase = await row("-50.00", "2026-09-10");
    const refund = await row("50.00", "2026-09-20");
    // The merchant's text reads as a repayment, so the product itself flags the refund (IMP-03 FR 15).
    const side = {
      transactionId: refund,
      accountId: id,
      amount: Money.of("50", "EUR"),
      date: "2026-09-20",
      counterparty: "Синтетичний магазин",
      description: "Online payment 0001",
    };
    expect(isCardPayment(side as Parameters<typeof isCardPayment>[0], new Set([id]))).toBe(true);
    await createOneSidedFlagging(db.databases.for("transactions"), {
      accounts: createAccountDirectory(db.databases.for("accounts")),
      ledger,
      audit,
    }).flag(space.householdId, space.accountId, [{ transactionId: refund, evidence: ["card-payment"] }]);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "50", true]);

    const made = await call(space, "POST", "/v1/refund-pairs", { purchaseId: purchase, refundId: refund });
    expect(made.statusCode, made.body).toBe(201);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "0", false]);
    // «Це переказ» on a row that is still a confirmed refund does not make it a payment either.
    await decide(space, refund, true);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "0", false]);

    expect((await call(space, "DELETE", `/v1/refund-pairs/${refund}`)).statusCode).toBeLessThan(300);
    expect(await figures(space, id)).toEqual(["partly-paid", "50", "50", true]);
  });

  it("FIN-14@accounts FR 3: main.ts wires the transactions' one-sided payments into accounts", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toMatch(
      /cardRepayments:\s*\[\s*createTransactionCardRepayments\(databases\.for\("transactions"\),\s*\{\s*refundPaired:\s*refundPairLookup\.pairedIds,?\s*\}\),?\s*\]/,
    );
  });
});
