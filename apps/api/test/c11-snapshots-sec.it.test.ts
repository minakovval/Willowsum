import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createAccountsServices, createNetWorthAccounts } from "../src/modules/accounts/index.ts";
import { accountsTx } from "../src/modules/accounts/adapters/db/store.ts";
import {
  ENTRY_RECORDED_JOB,
  databaseSnapshotStore,
  markSnapshotsStale,
} from "../src/modules/reports/adapters/index.ts";
import { computeHistory, computeNetWorth, runPass } from "../src/modules/reports/application/index.ts";
import { createReportsRecovery, createSnapshotReader } from "../src/modules/reports/index.ts";
import { reportsSnapshotSources } from "../src/wiring.ts";

/**
 * Security review of #2148 (C11 part 2b), the reviewer's tests: the snapshot read stays in its
 * space (the store's own-space guard and the row policy), and the accounts that feed net worth are only the space's
 * own accounts marked «Враховувати в net worth». Every name and amount is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-16T10:00:00Z");
const clock = { now: () => NOW };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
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

async function createAccount(space: Space, name: string, amount: string, currency = "EUR"): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/accounts",
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      kind: "current",
      name,
      balance: { amount, currency },
      balanceDate: "2026-10-01",
    }),
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

const ledgerIds = (space: Space, id: string) =>
  db.databases
    .for("accounts")
    .inHousehold(space.householdId, async (q) =>
      (await accountsTx(q).subaccounts(space.householdId, id)).map((s) => s.ledgerAccountId),
    );

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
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

describe("Security review #2148: snapshot isolation and the net-worth sources", () => {
  it("C11 part 2b (П-5): another space's reader gets no value of this space, and a store bound to it refuses the key", async () => {
    const a = randomUUID();
    const b = randomUUID();
    const reports = db.databases.for("reports");
    await reports.inHousehold(a, (q) => markSnapshotsStale(q, ["net-worth"], () => new Date(NOW)));
    await reports.inHousehold(a, (q) =>
      runPass(
        databaseSnapshotStore(q),
        a,
        async () => ({ total: "4417.00" }),
        () => new Date(NOW + 60_000),
      ),
    );
    const reader = createSnapshotReader(reports);
    expect(await reader.read(a, "net-worth")).toMatchObject({ available: true, value: { total: "4417.00" } });
    expect(await reader.read(b, "net-worth")).toEqual({
      available: false,
      stale: false,
      computedAt: null,
      value: null,
    });
    await expect(
      reports.inHousehold(b, (q) => databaseSnapshotStore(q).value({ householdId: a, kind: "net-worth" })),
    ).rejects.toThrow("snapshot state of another space");
  });

  it("C11 part 2b (FIN-12 FR 4, П-5): net worth reads only the space's own accounts marked «Враховувати в net worth»", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const counted = await createAccount(space, "Щоденний", "1250.00");
    const excluded = await createAccount(space, "Відкладений", "300.00");
    await createAccount(other, "Чужий", "999.00");
    await db.databases.for("accounts").inHousehold(space.householdId, (q) =>
      accountsTx(q).setDisplay(space.householdId, excluded, {
        favourite: false,
        hidden: false,
        inNetWorth: false,
      }),
    );
    const listed = await createNetWorthAccounts(db.databases.for("accounts")).ledgerAccounts(
      space.householdId,
    );
    expect(listed.map((a) => a.ledgerAccountId).sort()).toEqual((await ledgerIds(space, counted)).sort());
    const value = await computeNetWorth(reportsSnapshotSources(db.databases, clock.now), space.householdId);
    expect(value).toMatchObject({ currency: "EUR", total: "1250", unavailableCount: 0 });
  });

  it("C11 part 2b: the daily recovery also brings back a dead event mark, and only in the spaces it is given", async () => {
    const a = randomUUID();
    const b = randomUUID();
    for (const h of [a, b])
      await db.owner.query(
        `INSERT INTO reports.jobs (household_id, name, dedupe_key, payload, state, attempts, finished_at)
         VALUES ($1, $2, 'k', '{}', 'dead', 8, now())`,
        [h, ENTRY_RECORDED_JOB.name],
      );
    expect(await createReportsRecovery(db.databases.for("reports"), async () => [a]).run()).toBe(1);
    const states = await db.owner.query(
      "SELECT household_id, state FROM reports.jobs WHERE household_id = ANY($1::uuid[]) AND name = $2",
      [[a, b], ENTRY_RECORDED_JOB.name],
    );
    expect(Object.fromEntries(states.rows.map((r) => [r.household_id, r.state]))).toEqual({
      [a]: "queued",
      [b]: "dead",
    });
  });

  it("C11 part 2b (money): each point of the history is converted at the rate of its own month-end, not today's", async () => {
    const space = await newSpace();
    await createAccount(space, "Доларовий", "100.00", "USD");
    for (const [date, rate] of [
      ["2026-10-31", "2"],
      ["2026-11-16", "4"],
    ])
      await db.owner.query(
        `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, 'USD', $2, 'ECB', now())
         ON CONFLICT (rate_date, currency) DO UPDATE SET rate = EXCLUDED.rate`,
        [date, rate],
      );
    const value = await computeHistory(reportsSnapshotSources(db.databases, clock.now), space.householdId);
    const at = (date: string) => value.points.find((p) => p.date === date);
    expect(at("2026-10-31")).toMatchObject({ currency: "EUR", total: "50" });
    expect(at("2026-11-16")).toMatchObject({ currency: "EUR", total: "25" });
  });
});
