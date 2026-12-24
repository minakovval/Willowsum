import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import { createTransactionsServices, createTransferCandidates } from "../src/modules/transactions/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import { createTransferMatchingServices } from "../src/modules/transfer-matching/index.ts";

/**
 * FIN-03@accounts FR 5 б) (wave 5 row 17), through the real API on a real PostgreSQL: after manual entry («Нова
 * транзакція») the system finds the pair «списання на одному власному рахунку — зарахування на іншому» within 3 days —
 * in one currency a difference of 0 to 2 %, in two currencies up to 3 % at the rate of the date (for UAH the NBU's).
 * The part «після синхронізації» is the release family (wave-5.md, item 4). Every name and amount is synthetic; the
 * session is the test's principal header; the clock is fixed.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-20";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Principal {
  role?: string;
  scoped?: boolean;
}

interface Proposal {
  outflow: { transactionId: string; accountId: string; amount: { amount: string; currency: string } };
  inflow: { transactionId: string; accountId: string; amount: { amount: string; currency: string } };
  date: string;
  kind: string;
  fee: { amount: string; currency: string } | null;
  rate: { rate: string; date: string; source: string } | null;
  converted: { amount: string; currency: string } | null;
  difference: { amount: string; currency: string } | null;
  ambiguousWith: { transactionId: string; score: number }[];
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Тарас Синтетичний" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH" | "DELETE",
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

async function createAccount(space: Space, amount: string, currency = "EUR"): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Рахунок ${currency} ${randomUUID().slice(0, 6)}`,
    balance: { amount, currency },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** «Нова транзакція»: one transaction entered by hand. */
async function enter(space: Space, accountId: string, amount: string, date: string, currency = "EUR") {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency },
    date,
    counterparty: "Синтетичний переказ",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; type: string; transfer: unknown };
}

const get = async (space: Space, id: string) =>
  (await call(space, "GET", `/v1/transactions/${id}`)).json() as { type: string; transfer: unknown };

async function proposals(space: Space, principal: Principal = {}) {
  const res = await call(space, "GET", "/v1/transfer-proposals", undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { count: number; more: boolean; items: Proposal[] };
}

/** The pairs of a read as [outflow id, inflow id]. */
const pairsOf = (found: { items: Proposal[] }) =>
  found.items.map((p) => [p.outflow.transactionId, p.inflow.transactionId]);

/** Official NBU rate: 1 `currency` = `uah` UAH on `date`. */
async function nbuRate(date: string, currency: string, uah: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())
     ON CONFLICT DO NOTHING`,
    [date, currency, uah],
  );
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories: createCategoryDirectory({
            db: db.databases.for("categories"),
            audit,
            newId: randomUUID,
          }),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
        }),
        transferMatching: createTransferMatchingServices({
          candidates: createTransferCandidates(db.databases.for("transactions")),
          rates: (requests) => fx.rates(requests),
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          usage: [],
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
  // The NBU rates of the cross-currency cases: 43,50 UAH per EUR on 11-02, 44,00 on 11-04 (a later, different rate).
  await nbuRate("2026-11-02", "EUR", "43.5");
  await nbuRate("2026-11-04", "EUR", "44");
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-03@accounts FR 5: after manual entry the system looks for the pair on the space's own accounts", () => {
  it("FIN-03@accounts FR 5: one side entered by hand is no pair; the other side entered by hand is a proposal in the next read, and nothing is marked", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "1000.00");
    const b = await createAccount(space, "0.00");
    const out = await enter(space, a, "-250.00", "2026-11-10");
    expect(await proposals(space)).toEqual({ items: [], count: 0, more: false, unambiguousCount: 0 });
    const into = await enter(space, b, "250.00", "2026-11-11");
    const found = await proposals(space);
    expect(found.count).toBe(1);
    expect(found.items[0]).toMatchObject({
      outflow: { transactionId: out.id, accountId: a, amount: { amount: "-250", currency: "EUR" } },
      inflow: { transactionId: into.id, accountId: b, amount: { amount: "250", currency: "EUR" } },
      date: "2026-11-10",
      kind: "same-currency",
      // IMP-03@PoC FR 21: equal amounts are no fee.
      fee: null,
    });
    // FR 6: the search only proposes — both are still an expense and an income.
    expect([await get(space, out.id), await get(space, into.id)]).toMatchObject([
      { type: "expense", transfer: null },
      { type: "income", transfer: null },
    ]);
  });

  it("FIN-03@accounts FR 5: a side changed or deleted by hand is looked at again — out of the rule or gone, the pair is no longer proposed", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "1000.00");
    const b = await createAccount(space, "0.00");
    const out = await enter(space, a, "-100.00", "2026-11-12");
    const into = await enter(space, b, "100.00", "2026-11-12");
    expect(pairsOf(await proposals(space))).toEqual([[out.id, into.id]]);
    const changed = await call(space, "PATCH", `/v1/transactions/${into.id}`, {
      amount: { amount: "97.99", currency: "EUR" },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await proposals(space)).count).toBe(0);
    const back = await call(space, "PATCH", `/v1/transactions/${into.id}`, {
      amount: { amount: "98.00", currency: "EUR" },
    });
    expect(back.statusCode, back.body).toBe(200);
    expect(pairsOf(await proposals(space))).toEqual([[out.id, into.id]]);
    expect((await call(space, "DELETE", `/v1/transactions/${out.id}`)).statusCode).toBe(200);
    expect((await proposals(space)).count).toBe(0);
  });

  it("FIN-03@accounts FR 5: the window is 3 days — the credit 3 days after or before the debit is a pair, 4 days either way is not", async () => {
    const at = async (debitDate: string, creditDate: string) => {
      const space = await newSpace();
      const a = await createAccount(space, "1000.00");
      const b = await createAccount(space, "0.00");
      const out = await enter(space, a, "-40.00", debitDate);
      const into = await enter(space, b, "40.00", creditDate);
      return { found: await proposals(space), out, into };
    };
    const after3 = await at("2026-11-01", "2026-11-04");
    expect(pairsOf(after3.found)).toEqual([[after3.out.id, after3.into.id]]);
    expect(after3.found.items[0]?.date).toBe("2026-11-01");
    const before3 = await at("2026-11-04", "2026-11-01");
    expect(pairsOf(before3.found)).toEqual([[before3.out.id, before3.into.id]]);
    // EC1: the earlier side's date — here the credit's.
    expect(before3.found.items[0]?.date).toBe("2026-11-01");
    expect((await at("2026-11-01", "2026-11-05")).found.count).toBe(0);
    expect((await at("2026-11-05", "2026-11-01")).found.count).toBe(0);
  });

  it("FIN-03@accounts FR 5: in one currency the credit is 0 to 2 % below the debit, in minor units — 98,00 of 100,00 is a pair with a fee of 2,00; 97,99 and 100,01 are not", async () => {
    const at = async (credit: string) => {
      const space = await newSpace();
      const a = await createAccount(space, "1000.00");
      const b = await createAccount(space, "0.00");
      await enter(space, a, "-100.00", "2026-11-06");
      await enter(space, b, credit, "2026-11-07");
      return proposals(space);
    };
    const edge = await at("98.00");
    expect(edge.count).toBe(1);
    expect(edge.items[0]).toMatchObject({ kind: "same-currency", fee: { amount: "-2", currency: "EUR" } });
    expect((await at("97.99")).count).toBe(0);
    expect((await at("100.01")).count).toBe(0);
    // Two currencies are never compared as one: −100,00 EUR and +98,00 USD without a rate are no pair.
    const space = await newSpace();
    const eur = await createAccount(space, "1000.00");
    const usd = await createAccount(space, "0.00", "USD");
    await enter(space, eur, "-100.00", "2026-11-06");
    await enter(space, usd, "98.00", "2026-11-06", "USD");
    expect((await proposals(space)).count).toBe(0);
  });

  it("FIN-03@accounts FR 5: in two currencies with UAH the rate is the NBU's of the transfer's date — within 3 % either way a pair, beyond it not", async () => {
    // −100,00 EUR on 11-02 at 43,50 UAH per EUR is 4 350,00 UAH; 3 % of it is 130,50.
    const at = async (credit: string, creditDate = "2026-11-02") => {
      const space = await newSpace();
      const eur = await createAccount(space, "1000.00");
      const uah = await createAccount(space, "0.00", "UAH");
      await enter(space, eur, "-100.00", "2026-11-02");
      await enter(space, uah, credit, creditDate, "UAH");
      return proposals(space);
    };
    const low = await at("4219.50");
    expect(low.count).toBe(1);
    expect(low.items[0]).toMatchObject({
      kind: "cross-currency",
      fee: null,
      rate: { rate: "43.5", date: "2026-11-02", source: "NBU" },
      converted: { amount: "4350", currency: "UAH" },
      difference: { amount: "-130.5", currency: "UAH" },
    });
    expect((await at("4480.50")).count).toBe(1);
    expect((await at("4219.49")).count).toBe(0);
    expect((await at("4480.51")).count).toBe(0);
    // The credit two days later, when the rate is 44,00: the date is the debit's, and so is the rate (43,50).
    const later = await at("4350.00", "2026-11-04");
    expect(later.items[0]).toMatchObject({ date: "2026-11-02", rate: { rate: "43.5", date: "2026-11-02" } });
  });
});

describe("FIN-03@accounts FR 5: only the space's own accounts, and the person decides", () => {
  it("FIN-03@accounts FR 5: a debit entered in one space and a credit entered in another are never a pair — in either space", async () => {
    const first = await newSpace();
    const second = await newSpace();
    const a = await createAccount(first, "1000.00");
    const b = await createAccount(second, "0.00");
    await enter(first, a, "-75.00", "2026-11-09");
    await enter(second, b, "75.00", "2026-11-09");
    expect((await proposals(first)).count).toBe(0);
    expect((await proposals(second)).count).toBe(0);
    // The same pair inside the second space is found, and its read holds nothing of the first space.
    const c = await createAccount(second, "500.00");
    const out = await enter(second, c, "-75.00", "2026-11-09");
    const found = await proposals(second);
    expect(found.items.map((p) => p.outflow.transactionId)).toEqual([out.id]);
    expect(found.items.flatMap((p) => [p.outflow.accountId, p.inflow.accountId]).sort()).toEqual(
      [b, c].sort(),
    );
  });

  it("FIN-03@accounts FR 5: the proposals are read by the space's readers only — a viewer sees them, a scoped editor gets 404", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "1000.00");
    const b = await createAccount(space, "0.00");
    await enter(space, a, "-30.00", "2026-11-08");
    await enter(space, b, "30.00", "2026-11-08");
    expect((await proposals(space, { role: "viewer" })).count).toBe(1);
    const scoped = await call(space, "GET", "/v1/transfer-proposals", undefined, {
      role: "editor",
      scoped: true,
    });
    expect(scoped.statusCode).toBe(404);
  });

  it("FIN-03@accounts FR 5: two credits entered by hand for one debit are proposed once, «неоднозначно з…» the other — neither is paired by itself", async () => {
    const space = await newSpace();
    const a = await createAccount(space, "1000.00");
    const b = await createAccount(space, "0.00");
    const c = await createAccount(space, "0.00");
    const out = await enter(space, a, "-60.00", "2026-11-13");
    const first = await enter(space, b, "60.00", "2026-11-13");
    const second = await enter(space, c, "60.00", "2026-11-14");
    const found = await proposals(space);
    expect(found.count).toBe(1);
    const [proposal] = found.items;
    expect(proposal?.outflow.transactionId).toBe(out.id);
    const other = proposal?.inflow.transactionId === first.id ? second.id : first.id;
    expect(proposal?.ambiguousWith.map((x) => x.transactionId)).toEqual([other]);
    for (const id of [out.id, first.id, second.id]) expect((await get(space, id)).transfer).toBeNull();
  });
});

/** Official ECB rate: 1 EUR = `rate` `currency` on `date`, as the ECB publishes it (VAL-05@accounts FR 3). */
async function ecbRate(date: string, currency: string, rate: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'ECB', now())
     ON CONFLICT DO NOTHING`,
    [date, currency, rate],
  );
}

/** −100,00 EUR on `debitDate` and `credit` USD on `creditDate`, both entered by hand in one space. */
async function eurToUsd(credit: string, debitDate: string, creditDate = debitDate) {
  const space = await newSpace();
  const eur = await createAccount(space, "1000.00");
  const usd = await createAccount(space, "0.00", "USD");
  const out = await enter(space, eur, "-100.00", debitDate);
  const into = await enter(space, usd, credit, creditDate, "USD");
  return { found: await proposals(space), out, into };
}

describe("FIN-03@accounts FR 5: a transfer EUR → USD entered by hand is checked at the ECB rate of its date", () => {
  it("FIN-03@accounts FR 5: EUR → USD at the ECB rate of the transfer's date — within 3 % either way (in minor units) a pair with that rate, source and date, beyond it not", async () => {
    // 1 EUR = 1,08 USD on 11-09: −100,00 EUR is 108,00 USD; 3 % of it is 3,24.
    await ecbRate("2026-11-09", "USD", "1.08");
    const low = await eurToUsd("104.76", "2026-11-09");
    expect(low.found.count).toBe(1);
    expect(low.found.items[0]).toMatchObject({
      kind: "cross-currency",
      fee: null,
      rate: { rate: "1.08", date: "2026-11-09", source: "ECB" },
      converted: { amount: "108", currency: "USD" },
      difference: { amount: "-3.24", currency: "USD" },
      outflow: { transactionId: low.out.id, amount: { amount: "-100", currency: "EUR" } },
      inflow: { transactionId: low.into.id, amount: { amount: "104.76", currency: "USD" } },
    });
    expect((await eurToUsd("111.24", "2026-11-09")).found.count).toBe(1);
    expect((await eurToUsd("104.75", "2026-11-09")).found.count).toBe(0);
    expect((await eurToUsd("111.25", "2026-11-09")).found.count).toBe(0);
  });

  it("FIN-03@accounts FR 5: the rate is the one of the transfer's (earlier side's) date — a credit two days later at a different ECB rate is judged at the debit's", async () => {
    await ecbRate("2026-11-10", "USD", "1.10");
    await ecbRate("2026-11-12", "USD", "1.20");
    const found = (await eurToUsd("110.00", "2026-11-10", "2026-11-12")).found;
    expect(found.count).toBe(1);
    expect(found.items[0]).toMatchObject({ date: "2026-11-10", rate: { rate: "1.1", date: "2026-11-10" } });
    // At the credit day's 1,20 the same 110,00 USD would be 8,3 % short.
    expect((await eurToUsd("110.00", "2026-11-12", "2026-11-10")).found.items[0]?.rate?.date).toBe(
      "2026-11-10",
    );
  });

  it("FIN-03@accounts FR 5: no ECB rate for the date — the nearest earlier ECB day serves the pair (a weekend), and it is the rate shown", async () => {
    // The ECB publishes no Saturday rate: the debit of 11-14 (Saturday) is checked at Friday's 1,05.
    await ecbRate("2026-11-13", "USD", "1.05");
    const found = (await eurToUsd("105.00", "2026-11-14")).found;
    expect(found.count).toBe(1);
    expect(found.items[0]).toMatchObject({
      date: "2026-11-14",
      rate: { rate: "1.05", date: "2026-11-13", source: "ECB" },
      converted: { amount: "105", currency: "USD" },
    });
    // A rate of a LATER day is never used: the only ECB rate (02-03) is a day after the debit of 02-02.
    await ecbRate("2026-02-03", "USD", "1.05");
    expect((await eurToUsd("105.00", "2026-02-02")).found.count).toBe(0);
    expect((await eurToUsd("105.00", "2026-02-03")).found.count).toBe(1);
  });

  it("FIN-03@accounts FR 5: no rate at all — no ECB and no NBU row for the pair — EUR → USD is no pair, and nothing fails", async () => {
    const { found, out, into } = await eurToUsd("108.00", "2026-01-05");
    expect(found).toEqual({ items: [], count: 0, more: false, unambiguousCount: 0 });
    // The sides stay what they were entered as.
    expect(out.type).toBe("expense");
    expect(into.type).toBe("income");
  });

  it("FIN-03@accounts FR 5: when both sources quote the pair the current ECB day wins over the NBU cross rate", async () => {
    // NBU cross on 11-16: 43,50 / 40,00 = 1,0875 USD per EUR; ECB: 1,10. A credit of 110,00 USD is a pair only at the ECB's.
    await nbuRate("2026-11-16", "EUR", "43.5");
    await nbuRate("2026-11-16", "USD", "40");
    await ecbRate("2026-11-16", "USD", "1.10");
    const found = (await eurToUsd("110.00", "2026-11-16")).found;
    expect(found.items[0]).toMatchObject({
      rate: { rate: "1.1", source: "ECB" },
      difference: { amount: "0", currency: "USD" },
    });
  });
});

/** `amount` of `from` debited and `credit` of `to` credited on `date`, both entered by hand in one space. */
async function manualPair(from: string, to: string, debit: string, credit: string, date: string) {
  const space = await newSpace();
  const src = await createAccount(space, "1000.00", from);
  const dst = await createAccount(space, "0.00", to);
  await enter(space, src, debit, date, from);
  await enter(space, dst, credit, date, to);
  return proposals(space);
}

/** Both sources' rows of one pair on one day: the NBU's UAH per unit of each currency (VAL-05@accounts FR 3). */
async function nbuDay(date: string, rates: Record<string, string>) {
  for (const [currency, uah] of Object.entries(rates)) await nbuRate(date, currency, uah);
}

describe("FIN-03@accounts FR 5: a stale ECB day gives way to the NBU's cross rate (the ECB trails the NBU by more than 3 days)", () => {
  it("FIN-03@accounts FR 5: ECB day 4 days behind the NBU's — the pair is judged at the NBU cross rate, source «НБУ», not at the stale ECB rate", async () => {
    // ECB 1 EUR = 1,00 CHF on 03-03; NBU on 03-07: 43,50 UAH per EUR, 45,00 per CHF → 0,9666… CHF per EUR.
    await ecbRate("2026-03-03", "CHF", "1.00");
    await nbuDay("2026-03-07", { EUR: "43.5", CHF: "45" });
    const found = await manualPair("EUR", "CHF", "-100.00", "96.67", "2026-03-07");
    expect(found.count).toBe(1);
    expect(found.items[0]).toMatchObject({
      kind: "cross-currency",
      rate: { date: "2026-03-07", source: "NBU" },
      inflow: { amount: { amount: "96.67", currency: "CHF" } },
    });
    // At the stale ECB rate 100,00 CHF would be the exact credit; at the NBU's it is 3,45 % too much — no pair.
    expect((await manualPair("EUR", "CHF", "-100.00", "100.00", "2026-03-07")).count).toBe(0);
  });

  it("FIN-03@accounts FR 5: ECB day exactly 3 days behind the NBU's is still current — the pair is judged at the ECB rate", async () => {
    // ECB 1 EUR = 11,00 SEK on 03-04; NBU on 03-07: 43,50 / 4,00 = 10,875 SEK per EUR.
    await ecbRate("2026-03-04", "SEK", "11.00");
    await nbuDay("2026-03-07", { SEK: "4" });
    const found = await manualPair("EUR", "SEK", "-100.00", "1100.00", "2026-03-07");
    expect(found.count).toBe(1);
    expect(found.items[0]).toMatchObject({
      rate: { rate: "11", date: "2026-03-04", source: "ECB" },
      difference: { amount: "0", currency: "SEK" },
    });
  });

  it("FIN-03@accounts FR 5: ECB day behind but the NBU has no day for the pair — the ECB rate still serves, it is the only one", async () => {
    await ecbRate("2026-03-01", "NOK", "11.50");
    const found = await manualPair("EUR", "NOK", "-100.00", "1150.00", "2026-03-07");
    expect(found.count).toBe(1);
    expect(found.items[0]).toMatchObject({ rate: { rate: "11.5", date: "2026-03-01", source: "ECB" } });
  });
});

describe("FIN-03@accounts FR 5: two currencies other than EUR (and UAH) are crossed through EUR at the ECB rates", () => {
  it("FIN-03@accounts FR 5: USD → GBP at the ECB cross rate of the date — within 3 % either way (in minor units) a pair, beyond it not; the NBU cross is not used", async () => {
    // ECB on 03-08: 1 EUR = 1,25 USD = 0,80 GBP → 0,64 GBP per USD: −100,00 USD is 64,00 GBP; 3 % of it is 1,92.
    // NBU on 03-08: 40 / 50 → 0,80 GBP per USD — 80,00 GBP; a credit of that size is no pair at the ECB's.
    await ecbRate("2026-03-08", "USD", "1.25");
    await ecbRate("2026-03-08", "GBP", "0.80");
    await nbuDay("2026-03-08", { USD: "40", GBP: "50" });
    const low = await manualPair("USD", "GBP", "-100.00", "62.08", "2026-03-08");
    expect(low.count).toBe(1);
    expect(low.items[0]).toMatchObject({
      kind: "cross-currency",
      fee: null,
      rate: { rate: "0.64", date: "2026-03-08", source: "ECB" },
      converted: { amount: "64", currency: "GBP" },
      difference: { amount: "-1.92", currency: "GBP" },
    });
    expect((await manualPair("USD", "GBP", "-100.00", "65.92", "2026-03-08")).count).toBe(1);
    expect((await manualPair("USD", "GBP", "-100.00", "62.07", "2026-03-08")).count).toBe(0);
    expect((await manualPair("USD", "GBP", "-100.00", "65.93", "2026-03-08")).count).toBe(0);
    expect((await manualPair("USD", "GBP", "-100.00", "80.00", "2026-03-08")).count).toBe(0);
  });

  it("FIN-03@accounts FR 5: the same USD → GBP pair with the ECB 12 days behind the NBU's falls back to the NBU cross rate", async () => {
    await nbuDay("2026-03-20", { USD: "40", GBP: "50" });
    const found = await manualPair("USD", "GBP", "-100.00", "80.00", "2026-03-20");
    expect(found.count).toBe(1);
    expect(found.items[0]).toMatchObject({
      rate: { rate: "0.8", date: "2026-03-20", source: "NBU" },
      converted: { amount: "80", currency: "GBP" },
    });
    expect((await manualPair("USD", "GBP", "-100.00", "64.00", "2026-03-20")).count).toBe(0);
  });
});
