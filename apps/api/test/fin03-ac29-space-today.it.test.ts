import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, createSpaceTodays, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory, createAccountsServices } from "../src/modules/accounts/index.ts";
import { createTransactionsServices } from "../src/modules/transactions/index.ts";

/**
 * FIN-03@PoC AC29 and FR 29 on a real PostgreSQL: the server refuses a transaction's date as a future one by «сьогодні»
 * of the space (`today(space)`, ARC-03, П-27) with a one-day margin — not by the Kyiv date or the server's clock. The
 * clock is fixed at moments where the space's date and the Kyiv date differ. Synthetic names and amounts only.
 */
const WEB = "http://localhost:5173";
let now = 0;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(timeZone: string): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId,
    displayName: "Марія Синтетична",
    timeZone,
  });
  return { accountId, householdId };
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

async function account(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний поточний",
    balance: { amount: "1000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const add = (space: Space, accountId: string, date: string) =>
  call(space, "POST", "/v1/transactions", { accountId, amount: { amount: "-12.30", currency: "EUR" }, date });

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const clock = { now: () => now };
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
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
          audit,
          clock,
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: createAccountDirectory(db.databases.for("accounts")),
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
          spaceToday: createSpaceTodays(db.databases.for("household"), clock.now),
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

describe("FIN-03@PoC FR 29: a future date is judged by «сьогодні» of the space (П-27)", () => {
  it("FIN-03@PoC AC29: a space in Europe/Madrid whose «сьогодні» is 2026-11-16 — a transaction dated 2026-11-17 is saved (one-day margin), one dated 2026-11-18 is refused as a future date", async () => {
    // 2026-11-16 23:30 in Madrid; already 2026-11-17 in Kyiv — a Kyiv «today» would let 2026-11-18 through.
    now = Date.parse("2026-11-16T22:30:00Z");
    const space = await newSpace("Europe/Madrid");
    const accountId = await account(space);

    const margin = await add(space, accountId, "2026-11-17");
    expect(margin.statusCode, margin.body).toBe(201);
    expect(margin.json().date).toBe("2026-11-17");

    const future = await add(space, accountId, "2026-11-18");
    expect(future.statusCode).toBe(400);
    expect(future.json().errors).toEqual([{ in: "body", path: "date", issue: "date_in_future" }]);
    const { rows } = await db.owner.query(
      `SELECT occurred_on::text AS date FROM transactions.transactions WHERE household_id = $1 ORDER BY occurred_on`,
      [space.householdId],
    );
    expect(rows.map((r: { date: string }) => r.date)).toEqual(["2026-11-17"]);
  });

  it("FIN-03@PoC FR 29: a space ahead of Kyiv (Asia/Tokyo, already 2026-11-17) accepts 2026-11-18 and refuses 2026-11-19; another space at the same moment keeps its own «сьогодні»", async () => {
    // 2026-11-17 05:00 in Tokyo, 2026-11-16 22:00 in Kyiv, 21:00 in Madrid.
    now = Date.parse("2026-11-16T20:00:00Z");
    const tokyo = await newSpace("Asia/Tokyo");
    const madrid = await newSpace("Europe/Madrid");
    const tokyoAccount = await account(tokyo);
    const madridAccount = await account(madrid);

    expect((await add(tokyo, tokyoAccount, "2026-11-18")).statusCode).toBe(201);
    expect((await add(tokyo, tokyoAccount, "2026-11-19")).statusCode).toBe(400);
    expect((await add(madrid, madridAccount, "2026-11-17")).statusCode).toBe(201);
    const refused = await add(madrid, madridAccount, "2026-11-18");
    expect(refused.statusCode).toBe(400);
    expect(refused.json().errors).toEqual([{ in: "body", path: "date", issue: "date_in_future" }]);
  });
});
