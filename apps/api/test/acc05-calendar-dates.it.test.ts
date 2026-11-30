import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createHouseholdServices, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { accountsAndTransactions } from "./space-ledger-app.ts";

/**
 * ACC-05@PoC AC4 and edge case 1, server side, on a real PostgreSQL through the real API: the date of an event is a
 * calendar date without a time zone, so a change of the browser's zone, the process's zone or a change to summer time
 * never moves it; the time stamps of the audit log are instants in UTC (what the device shows in its own zone is
 * the web's part). Names and amounts are synthetic.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-04-02T09:00:00Z");
const DATE = "2026-03-15";
/** The zone of the host process and, in the second set, zones with a change to summer time in March 2026. */
const ZONES = ["UTC", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Europe/Madrid", "America/Los_Angeles"];

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const processZone = process.env.TZ;

function call(
  space: { accountId: string; householdId: string },
  method: "GET" | "POST",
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

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        household: createHouseholdServices({ audit }),
        ...accountsAndTransactions(db, audit, NOW),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterEach(() => {
  if (processZone === undefined) delete process.env.TZ;
  else process.env.TZ = processZone;
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

async function spaceWithTransaction(zone: string) {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId,
    displayName: "Олена Календарна",
    timeZone: zone,
  });
  const space = { accountId, householdId };
  const account = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Поточний синтетичний",
    balance: { amount: "500.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(account.statusCode, account.body).toBe(201);
  const tx = await call(space, "POST", "/v1/transactions", {
    accountId: account.json().id,
    amount: { amount: "-12.50", currency: "EUR" },
    date: DATE,
    counterparty: "Синтетична пекарня",
  });
  expect(tx.statusCode, tx.body).toBe(201);
  return { space, txId: tx.json().id as string, accountId: account.json().id as string };
}

describe("ACC-05@PoC AC4: a transaction date does not move with the time zone", () => {
  it("ACC-05@PoC AC4: the date 15.03.2026 stays 2026-03-15 whatever the zone of the browser (the space) and of the process", async () => {
    const { space, txId } = await spaceWithTransaction("Europe/Madrid");
    for (const zone of ZONES) {
      process.env.TZ = zone;
      const read = await call(space, "GET", `/v1/transactions/${txId}`);
      expect(read.statusCode, zone).toBe(200);
      expect(read.json().date, zone).toBe(DATE);
      const list = await call(space, "GET", "/v1/transactions");
      expect(
        (list.json().items as { id: string; date: string }[]).find((t) => t.id === txId)?.date,
        `list in ${zone}`,
      ).toBe(DATE);
    }
    // The browser's zone changes: the space moves to another zone, the date stays.
    const changed = await app.inject({
      method: "PATCH",
      url: "/v1/space",
      headers: {
        origin: WEB,
        "content-type": "application/json",
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      },
      payload: JSON.stringify({ timeZone: "Pacific/Kiritimati" }),
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await call(space, "GET", `/v1/transactions/${txId}`)).json().date).toBe(DATE);
    const { rows } = await db.owner.query(
      `SELECT to_char(occurred_on, 'YYYY-MM-DD') AS d, pg_typeof(occurred_on)::text AS t
         FROM transactions.transactions WHERE id = $1`,
      [txId],
    );
    expect(rows).toEqual([{ d: DATE, t: "date" }]);
  });

  it("ACC-05@PoC EC1: a change to summer time shifts no date — a day before and after the change in Europe and in the USA", async () => {
    // 2026-03-08 the USA, 2026-03-29 the EU: a transaction dated on each night and on the days around.
    const { space, accountId } = await spaceWithTransaction("America/Los_Angeles");
    const dates = ["2026-03-07", "2026-03-08", "2026-03-09", "2026-03-28", "2026-03-29", "2026-03-30"];
    const ids: [string, string][] = [];
    for (const date of dates) {
      const res = await call(space, "POST", "/v1/transactions", {
        accountId,
        amount: { amount: "-1.00", currency: "EUR" },
        date,
        counterparty: "Синтетичний платіж",
      });
      expect(res.statusCode, res.body).toBe(201);
      ids.push([res.json().id as string, date]);
    }
    for (const zone of ["America/Los_Angeles", "Europe/Madrid", "Europe/Kyiv", "Pacific/Auckland", "UTC"]) {
      process.env.TZ = zone;
      for (const [id, date] of ids) {
        expect((await call(space, "GET", `/v1/transactions/${id}`)).json().date, `${zone} ${date}`).toBe(
          date,
        );
      }
    }
  });

  it("ACC-05@PoC AC4: the time stamps of the audit log are instants in UTC, the same whatever the zone of the process", async () => {
    const { space } = await spaceWithTransaction("Europe/Madrid");
    const stamps: string[] = [];
    for (const zone of ZONES) {
      process.env.TZ = zone;
      const entries = await audit.entriesFor(space.householdId, {
        type: "household.space",
        id: space.householdId,
      });
      expect(entries.length).toBeGreaterThan(0);
      stamps.push(...entries.map((e) => e.occurredAt));
    }
    // An ISO instant with «Z», and the same five readings of every entry: no zone leaks into what the log returns.
    expect(stamps.every((s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(s))).toBe(true);
    const perZone = stamps.length / ZONES.length;
    for (let i = 0; i < perZone; i++) {
      expect(new Set(ZONES.map((_, z) => stamps[z * perZone + i])).size).toBe(1);
    }
    const { rows } = await db.owner.query(
      `SELECT to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS u FROM audit.entries
        WHERE household_id = $1 ORDER BY occurred_at LIMIT 1`,
      [space.householdId],
    );
    expect(stamps[0]!.startsWith((rows[0] as { u: string }).u)).toBe(true);
  });
});
