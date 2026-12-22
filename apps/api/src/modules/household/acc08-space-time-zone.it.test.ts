import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../../api.ts";
import { buildServer } from "../../platform/process/server.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "../../../test/http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { accountsAndTransactions } from "../../../test/space-ledger-app.ts";
import { createAuditLog, type AuditLog } from "../audit/index.ts";
import { createHouseholdServices, spaceToday, type HouseholdSpaces } from "./index.ts";

/**
 * ACC-08@poc AC1 (the owner person), AC6–AC9 (the space's time zone), server side, through the real API on a real
 * PostgreSQL. The time zone is an attribute of the space: taken from the browser of whoever creates the space, `UTC`
 * when the browser gave no valid IANA name, changed only by the Owner, only forward, with the old and the new zone in
 * the space's audit log. Names and accounts are synthetic; the session is the test's principal header.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-16T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(displayName: string, timeZone?: string | null): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId,
    displayName,
    ...(timeZone !== undefined ? { timeZone } : {}),
  });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH",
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

const zoneOf = async (space: Space): Promise<string> =>
  (await call(space, "GET", "/v1/space")).json().timeZone as string;

async function zoneChanges(householdId: string) {
  const entries = await audit.entriesFor(householdId, { type: "household.space", id: householdId });
  return entries.filter((e) => e.action === "update" && e.changes.some((c) => c.field === "timeZone"));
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

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ACC-08@poc FR 1: the first space has the owner person", () => {
  it("ACC-08@poc AC1: «Родина Коваль», the user as Owner, the owner person with the user's name, EUR and the EU region", async () => {
    const accountId = randomUUID();
    const { householdId, role, created } = await spaces.ensureFirstSpace({
      accountId,
      displayName: "Петро Коваль",
    });
    expect([role, created]).toEqual(["owner", true]);

    const space = await db.owner.query(
      `SELECT name, data_region, reporting_currency FROM household.households WHERE household_id = $1`,
      [householdId],
    );
    expect(space.rows).toEqual([{ name: "Родина Коваль", data_region: "eu", reporting_currency: "EUR" }]);
    const member = await db.owner.query(`SELECT role FROM household.account_spaces WHERE space_id = $1`, [
      householdId,
    ]);
    expect(member.rows).toEqual([{ role: "owner" }]);
    const persons = await db.owner.query(
      `SELECT name, account_id, is_owner FROM household.persons WHERE household_id = $1`,
      [householdId],
    );
    expect(persons.rows).toEqual([{ name: "Петро Коваль", account_id: accountId, is_owner: true }]);

    // The creation of the person is in the space's own log; the name is personal data: masked.
    const { rows } = await db.owner.query(`SELECT person_id FROM household.persons WHERE household_id = $1`, [
      householdId,
    ]);
    const entries = await audit.entriesFor(householdId, {
      type: "household.person",
      id: (rows[0] as { person_id: string }).person_id,
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: "create", actorId: accountId });
    expect(entries[0]!.changes.find((c) => c.field === "name")).toMatchObject({ masked: true });
    expect(JSON.stringify(entries)).not.toContain("Петро Коваль");
  });

  it("ACC-08@poc AC1: repeating the first sign-in, also at once, makes no second space and no second person", async () => {
    const accountId = randomUUID();
    const results = await Promise.all(
      [1, 2, 3].map(() => spaces.ensureFirstSpace({ accountId, displayName: "Ірина Мельник" })),
    );
    expect(new Set(results.map((r) => r.householdId)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    const persons = await db.owner.query(`SELECT 1 FROM household.persons WHERE household_id = $1`, [
      results[0]!.householdId,
    ]);
    expect(persons.rowCount).toBe(1);
  });

  it("ACC-08@poc AC1: a person of one space is not visible from another (row policy)", async () => {
    const a = await newSpace("Анна Перша");
    const b = await newSpace("Борис Другий");
    const seen = await db.databases
      .for("household")
      .inHousehold(a.householdId, (q) => q.query(`SELECT household_id, name FROM persons`));
    expect(seen.rows).toEqual([{ household_id: a.householdId, name: "Анна Перша" }]);
    expect(b.householdId).not.toBe(a.householdId);
  });
});

describe("ACC-08@poc FR 5: the time zone of a new space", () => {
  it("ACC-08@poc AC6: a browser in Europe/Madrid gives the space Europe/Madrid, and «Налаштування → Простір» reads it", async () => {
    const space = await newSpace("Марія Мадридська", "Europe/Madrid");
    const res = await call(space, "GET", "/v1/space");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      name: "Родина Мадридська",
      dataRegion: "eu",
      reportingCurrency: "EUR",
      timeZone: "Europe/Madrid",
      idleTimeoutMinutes: 15,
    });
  });

  it.each([
    [undefined],
    [null],
    [""],
    ["Mars/Base"],
    ["+02:00"],
    ["GMT+2"],
    ["Europe/Madrid; DROP TABLE"],
    ["x".repeat(80)],
  ])(
    "ACC-08@poc AC7: a browser that gave no valid IANA name (%j) gives UTC; the Owner may change it",
    async (given) => {
      const space = await newSpace("Тарас Безпоясний", given);
      expect(await zoneOf(space)).toBe("UTC");
      const change = await call(space, "PATCH", "/v1/space", { timeZone: "Europe/Kyiv" });
      expect(change.statusCode).toBe(200);
      expect(await zoneOf(space)).toBe("Europe/Kyiv");
    },
  );
});

describe("ACC-08@poc FR 5: the Owner changes the time zone, forward only", () => {
  it("ACC-08@poc AC8: Europe/Madrid → America/New_York: the transaction date, the balance and the rows stay; «сьогодні» follows the new zone; the log has both zones", async () => {
    const space = await newSpace("Олена Часова", "Europe/Madrid");
    const account = await call(space, "POST", "/v1/accounts", {
      kind: "current",
      name: "Поточний синтетичний",
      balance: { amount: "1000.00", currency: "EUR" },
      balanceDate: "2026-01-01",
    });
    expect(account.statusCode, account.body).toBe(201);
    const accountId = account.json().id as string;
    const tx = await call(space, "POST", "/v1/transactions", {
      accountId,
      amount: { amount: "-25.00", currency: "EUR" },
      date: "2026-11-16",
      counterparty: "Синтетична кав'ярня",
    });
    expect(tx.statusCode, tx.body).toBe(201);
    const txId = tx.json().id as string;
    const rows = async () =>
      (
        await db.owner.query(
          `SELECT id, to_char(occurred_on, 'YYYY-MM-DD') AS d, amount::text AS amount, version, updated_at
             FROM transactions.transactions WHERE household_id = $1 ORDER BY id`,
          [space.householdId],
        )
      ).rows;
    const balance = async () =>
      (await call(space, "GET", `/v1/accounts/${accountId}`)).json().currencies[0].balance.amount as string;
    const before = { rows: await rows(), balance: await balance() };
    // 2026-11-17 03:30 UTC: already the 17th in Madrid, still the 16th in New York.
    const instant = new Date("2026-11-17T03:30:00Z");
    expect(spaceToday(await zoneOf(space), instant)).toBe("2026-11-17");

    const res = await call(space, "PATCH", "/v1/space", { timeZone: "America/New_York" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().timeZone).toBe("America/New_York");

    expect(((await call(space, "GET", `/v1/transactions/${txId}`)).json() as { date: string }).date).toBe(
      "2026-11-16",
    );
    expect({ rows: await rows(), balance: await balance() }).toEqual(before);
    expect(spaceToday(await zoneOf(space), instant)).toBe("2026-11-16");

    const entries = await zoneChanges(space.householdId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorKind: "user",
      actorId: space.accountId,
      changes: [{ field: "timeZone", before: "Europe/Madrid", after: "America/New_York", masked: false }],
    });
  });

  it("ACC-08@poc AC8: the same zone again changes nothing and writes no entry; name and zone together are two changes in one request", async () => {
    const space = await newSpace("Юрій Незмінний", "Europe/Madrid");
    expect((await call(space, "PATCH", "/v1/space", { timeZone: "Europe/Madrid" })).statusCode).toBe(200);
    expect(await zoneChanges(space.householdId)).toEqual([]);
    const both = await call(space, "PATCH", "/v1/space", { name: "Нова назва", timeZone: "Asia/Tokyo" });
    expect(both.json()).toMatchObject({ name: "Нова назва", timeZone: "Asia/Tokyo" });
    expect(await zoneChanges(space.householdId)).toHaveLength(1);
  });

  it.each([["Mars/Base"], ["+02:00"], [""], ["   "], ["Europe/Madrid\n"], ["europe"], [5], [null]])(
    "ACC-08@poc AC9: the server refuses the zone %j with 400; the zone and the log do not change",
    async (zone) => {
      const space = await newSpace("Віктор Перевірений", "Europe/Madrid");
      const res = await call(space, "PATCH", "/v1/space", { timeZone: zone });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: "VALIDATION_FAILED" });
      expect(await zoneOf(space)).toBe("Europe/Madrid");
      expect(await zoneChanges(space.householdId)).toEqual([]);
    },
  );

  it("ACC-08@poc AC9: a request with neither name nor zone is refused (400)", async () => {
    const space = await newSpace("Ліна Порожня", "Europe/Madrid");
    expect((await call(space, "PATCH", "/v1/space", {})).statusCode).toBe(400);
  });

  it.each([["admin"], ["editor"], ["viewer"], ["advisor"]])(
    "ACC-08@poc AC8: a %s may not change the zone (403); another space is never addressed (the session's own only)",
    async (role) => {
      const space = await newSpace("Роман Правовий", "Europe/Madrid");
      const other = await newSpace("Софія Чужа", "Asia/Tokyo");
      const res = await call(space, "PATCH", "/v1/space", { timeZone: "America/New_York" }, { role });
      expect(res.statusCode).toBe(403);
      expect(await zoneOf(space)).toBe("Europe/Madrid");
      // The Owner of one space changes only that space.
      expect((await call(space, "PATCH", "/v1/space", { timeZone: "Europe/Paris" })).statusCode).toBe(200);
      expect(await zoneOf(other)).toBe("Asia/Tokyo");
    },
  );

  it("ACC-08@poc AC9: a failed audit write leaves the old zone (no change without its entry)", async () => {
    const space = await newSpace("Дмитро Аудитний", "Europe/Madrid");
    const failing = buildServer({
      readiness: async () => ({ ready: true }),
      api: (a) =>
        mountApi(a, {
          databases: db.databases,
          entitlements: "all-enabled",
          flags: fakeFlags(),
          authenticate: testAuthenticate,
          household: createHouseholdServices({
            audit: {
              record: async () => {
                throw new Error("audit unavailable");
              },
            },
          }),
          allowedOrigins: new Set([WEB]),
        }),
    });
    await failing.ready();
    const res = await failing.inject({
      method: "PATCH",
      url: "/v1/space",
      headers: {
        origin: WEB,
        "content-type": "application/json",
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      },
      payload: JSON.stringify({ timeZone: "America/New_York" }),
    });
    await failing.close();
    expect(res.statusCode).toBe(500);
    expect(await zoneOf(space)).toBe("Europe/Madrid");
  });
});

describe("ACC-08@poc FR 3, FR 5: security review of the zone change and of persons", () => {
  it.each([["owner"], ["editor"], ["viewer"]])(
    "ACC-08@poc AC8: a member with a limited scope (%s) may not change the zone (403); zone and log unchanged",
    async (role) => {
      const space = await newSpace("Олег Обмежений", "Europe/Madrid");
      const res = await call(space, "PATCH", "/v1/space", { timeZone: "Asia/Tokyo" }, { role, scoped: true });
      expect(res.statusCode).toBe(403);
      expect(await zoneOf(space)).toBe("Europe/Madrid");
      expect(await zoneChanges(space.householdId)).toEqual([]);
    },
  );

  it("ACC-08@poc FR 3: a space cannot write or read a person of another space; other modules cannot read persons", async () => {
    const a = await newSpace("Ганна Перша");
    const b = await newSpace("Богдан Другий");
    const household = db.databases.for("household");
    const write = await household
      .inHousehold(a.householdId, (q) =>
        q.query(`INSERT INTO persons (household_id, person_id, name) VALUES ($1, $2, 'Синтетична особа')`, [
          b.householdId,
          randomUUID(),
        ]),
      )
      .then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    expect(write).toBe("42501");
    const moved = await household.inHousehold(a.householdId, (q) =>
      q.query(`UPDATE persons SET household_id = $1`, [b.householdId]).then(
        () => null,
        (e: { code?: string }) => e.code,
      ),
    );
    expect(moved).toBe("42501");
    const unbound = await household.transaction(
      async (q) => (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM persons`)).rows[0]!.n,
    );
    expect(unbound).toBe(0);
    const foreign = await db.databases
      .for("identity")
      .transaction((q) => q.query(`SELECT * FROM household.persons`))
      .then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    expect(foreign).toBe("42501");
    const flags = await db.owner.query(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'household.persons'::regclass`,
    );
    expect(flags.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  });
});

describe("ACC-08@poc AC7, AC9: the zone is stored in its canonical IANA spelling", () => {
  it("ACC-08@poc AC9: europe/madrid and EUROPE/MADRID are stored as Europe/Madrid, in the space and in the log", async () => {
    const space = await newSpace("Лев Канонічний", "Asia/Tokyo");
    const res = await call(space, "PATCH", "/v1/space", { timeZone: "europe/madrid" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ timeZone: "Europe/Madrid" });
    expect(await zoneOf(space)).toBe("Europe/Madrid");
    const [entry] = await zoneChanges(space.householdId);
    expect(entry!.changes.find((c) => c.field === "timeZone")).toMatchObject({
      before: "Asia/Tokyo",
      after: "Europe/Madrid",
    });
    expect((await call(space, "PATCH", "/v1/space", { timeZone: "EUROPE/MADRID" })).statusCode).toBe(200);
    expect(await zoneChanges(space.householdId)).toHaveLength(1);
  });

  it("ACC-08@poc AC7: a browser zone sent as america/new_york creates the space in America/New_York", async () => {
    const space = await newSpace("Марта Канонічна", "america/new_york");
    expect(await zoneOf(space)).toBe("America/New_York");
  });
});
