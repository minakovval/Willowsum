import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiRoutes, mountApi } from "../../api.ts";
import { buildServer } from "../../platform/process/server.ts";
import { isPublic } from "../../platform/http/route.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "../../../test/http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createAuditLog, type AuditLog } from "../audit/index.ts";
import { createHouseholdServices, type HouseholdSpaces } from "./index.ts";
import { leakText } from "../../../test/leak-text.ts";

/**
 * ACC-08@poc FR 2, FR 4, FR 5 and AC5, server side, through the real API on a real PostgreSQL: the space's name for
 * the profile (`GET /v1/space`), renaming by the Owner (`PATCH /v1/space`) with the old and the new name in the space's
 * own audit log, only the session's own space, and exactly one Owner per space. The session is the test's principal
 * header (identity's cookie is covered by first-space.it.test.ts); names and accounts are synthetic.
 */
const WEB = "http://localhost:5173";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();
/** Makes the audit log fail while set (a rename must not stay without its entry). */
let auditDown = false;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(displayName: string): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "PATCH",
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url: "/v1/space",
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function nameOf(householdId: string): Promise<string> {
  const { rows } = await db.owner.query(`SELECT name FROM household.households WHERE household_id = $1`, [
    householdId,
  ]);
  return (rows[0] as { name: string }).name;
}

async function renames(householdId: string) {
  const entries = await audit.entriesFor(householdId, { type: "household.space", id: householdId });
  return entries.filter((e) => e.action === "update");
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const flaky: Pick<AuditLog, "record"> = {
    record: async (householdId, entry) => {
      if (auditDown) throw new Error("audit unavailable");
      return audit.record(householdId, entry);
    },
  };
  const base = fakeFlags();
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled: async (_householdId, flag) => !off.has(flag) },
        authenticate: testAuthenticate,
        household: createHouseholdServices({ audit: flaky }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

beforeEach(() => {
  off.clear();
  auditDown = false;
});

describe("ACC-08@poc FR 5: the Owner renames the space in «Налаштування → Простір»", () => {
  it("ACC-08@poc AC5: «Родина Коваль» → «Коваль і батьки»: the name changes and the log has the old and the new name", async () => {
    const space = await newSpace("Петро Коваль");
    expect(await nameOf(space.householdId)).toBe("Родина Коваль");

    const res = await call(space, "PATCH", { name: "Коваль і батьки" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      name: "Коваль і батьки",
      dataRegion: "eu",
      reportingCurrency: "EUR",
      timeZone: "UTC",
      idleTimeoutMinutes: 15,
    });
    expect(await nameOf(space.householdId)).toBe("Коваль і батьки");

    const entries = await renames(space.householdId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorKind: "user",
      actorId: space.accountId,
      action: "update",
      changes: [{ field: "name", before: "Родина Коваль", after: "Коваль і батьки", masked: false }],
    });
  });

  it("NFR-17@poc FR 1: the region is fixed at creation («eu»); no request changes it, and the rename leaves it as it was", async () => {
    const space = await newSpace("Марія Регіонова");
    const regionOf = async () => {
      const { rows } = await db.owner.query(
        `SELECT data_region FROM household.households WHERE household_id = $1`,
        [space.householdId],
      );
      return (rows[0] as { data_region: string }).data_region;
    };
    expect(await regionOf()).toBe("eu");
    // A region sent along with the new name is not taken: the stored region and the answer stay «eu».
    const res = await call(space, "PATCH", { name: "Нова назва", dataRegion: "us" });
    expect(res.statusCode).not.toBe(500);
    expect(await regionOf()).toBe("eu");
    expect((await call(space, "GET")).json()).toMatchObject({ dataRegion: "eu" });
    // The database itself refuses a region outside the known list.
    await expect(
      db.owner.query(`UPDATE household.households SET data_region = 'us' WHERE household_id = $1`, [
        space.householdId,
      ]),
    ).rejects.toThrow();
    expect(await regionOf()).toBe("eu");
  });

  it("ACC-08@poc AC5: an empty name or one over 60 characters is not saved (400; name and log unchanged)", async () => {
    const space = await newSpace("Ірина Коваль");
    for (const name of ["", "   ", "Д".repeat(61), "😀".repeat(61), "Коваль\nі батьки"]) {
      const res = await call(space, "PATCH", { name });
      expect(res.statusCode, JSON.stringify(name)).toBe(400);
      expect(res.json()).toMatchObject({ code: "VALIDATION_FAILED" });
      // The problem never echoes what was sent.
      expect(leakText(res.body)).not.toContain("Коваль\\nі");
    }
    expect(await nameOf(space.householdId)).toBe("Родина Коваль");
    expect(await renames(space.householdId)).toEqual([]);

    const sixty = await call(space, "PATCH", { name: `  ${"Д".repeat(60)} ` });
    expect(sixty.statusCode).toBe(200);
    expect(await nameOf(space.householdId)).toBe("Д".repeat(60));
  });

  it("ACC-08@poc FR 5: uniqueness is not required: two spaces may have one name; the same name again writes no entry", async () => {
    const a = await newSpace("Андрій Тестовий");
    const b = await newSpace("Богдан Тестовий");
    expect(await nameOf(a.householdId)).toBe(await nameOf(b.householdId));
    expect((await call(a, "PATCH", { name: "Родина Тестовий" })).statusCode).toBe(200);
    expect(await renames(a.householdId)).toEqual([]);
  });

  it.each([["admin"], ["editor"], ["viewer"], ["advisor"]])(
    "a %s may not rename the space (403); the name stays",
    async (role) => {
      const space = await newSpace("Олег Синтетичний");
      const res = await call(space, "PATCH", { name: "Інша назва" }, { role });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: "FORBIDDEN" });
      expect(await nameOf(space.householdId)).toBe("Родина Синтетичний");
      expect(await renames(space.householdId)).toEqual([]);
    },
  );

  it("a scoped member may not rename the space either (403)", async () => {
    const space = await newSpace("Олег Обмежений");
    const res = await call(space, "PATCH", { name: "Інша назва" }, { role: "viewer", scoped: true });
    expect(res.statusCode).toBe(403);
    expect(await nameOf(space.householdId)).toBe("Родина Обмежений");
  });

  it("a failed audit write leaves the old name: no rename without its entry (П-10)", async () => {
    const space = await newSpace("Галина Аудитна");
    auditDown = true;
    const res = await call(space, "PATCH", { name: "Нова назва" });
    expect(res.statusCode).toBe(500);
    expect(leakText(res.body)).not.toContain("audit unavailable");
    auditDown = false;
    expect(await nameOf(space.householdId)).toBe("Родина Аудитна");
    expect(await renames(space.householdId)).toEqual([]);
  });

  it("the flag household.space-settings off: both routes answer 404 as if absent; nothing changes", async () => {
    const space = await newSpace("Вікторія Прапорна");
    off.add("household.space-settings");
    expect((await call(space, "GET")).statusCode).toBe(404);
    expect((await call(space, "PATCH", { name: "Інша назва" })).statusCode).toBe(404);
    expect(await nameOf(space.householdId)).toBe("Родина Прапорна");
  });
});

describe("ACC-08@poc FR 2: the space's name for the profile, and only the session's own space", () => {
  it("ACC-08@poc FR 2: GET /v1/space gives the name and region of the session's space", async () => {
    const space = await newSpace("Марта Профільна");
    const res = await call(space, "GET");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      name: "Родина Профільна",
      dataRegion: "eu",
      reportingCurrency: "EUR",
      timeZone: "UTC",
      idleTimeoutMinutes: 15,
    });
  });

  it.each([["owner"], ["admin"], ["editor"], ["viewer"], ["advisor"]])(
    "ACC-08@poc FR 2: a %s reads the name of the space (200)",
    async (role) => {
      const space = await newSpace("Роксолана Ролева");
      const res = await call(space, "GET", undefined, { role });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        name: "Родина Ролева",
        dataRegion: "eu",
        reportingCurrency: "EUR",
        timeZone: "UTC",
        idleTimeoutMinutes: 15,
      });
    },
  );

  it("ACC-08@poc FR 5: markup in a name is saved and returned as plain text; no session gives 401; a cross-site PATCH 403", async () => {
    const space = await newSpace("Тарас Розмітка");
    const markup = `<img src=x onerror=alert(1)> & "q"`;
    expect((await call(space, "PATCH", { name: markup })).json()).toMatchObject({ name: markup });
    const read = await call(space, "GET");
    expect(read.headers["content-type"]).toMatch(/application\/json/);
    expect(read.json()).toMatchObject({ name: markup });

    const anonymous = await app.inject({ method: "GET", url: "/v1/space", headers: { origin: WEB } });
    expect(anonymous.statusCode).toBe(401);

    const crossSite = await app.inject({
      method: "PATCH",
      url: "/v1/space",
      headers: {
        origin: "https://evil.example",
        "content-type": "application/json",
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      },
      payload: JSON.stringify({ name: "Чужа назва" }),
    });
    expect(crossSite.statusCode).toBe(403);
    expect(await nameOf(space.householdId)).toBe(markup);
  });

  it("renaming space A changes nothing in space B; a space id in the request is ignored (П-5)", async () => {
    const a = await newSpace("Анна Перша");
    const b = await newSpace("Борис Другий");
    const res = await app.inject({
      method: "PATCH",
      url: `/v1/space?householdId=${b.householdId}`,
      headers: {
        origin: WEB,
        "content-type": "application/json",
        "x-household-id": b.householdId,
        ...principalHeader({ userId: a.accountId, householdId: a.householdId }),
      },
      payload: JSON.stringify({ name: "Перейменований A", householdId: b.householdId }),
    });
    expect(res.statusCode).toBe(200);
    expect(await nameOf(a.householdId)).toBe("Перейменований A");
    expect(await nameOf(b.householdId)).toBe("Родина Другий");
    expect(await renames(b.householdId)).toEqual([]);
    expect((await call(b, "GET")).json()).toEqual({
      name: "Родина Другий",
      dataRegion: "eu",
      reportingCurrency: "EUR",
      timeZone: "UTC",
      idleTimeoutMinutes: 15,
    });
  });
});

describe("ACC-08@poc FR 4: a space always has exactly one Owner; no transfer of ownership in PoC", () => {
  it("ACC-08@poc FR 4: the database refuses a second Owner of a space", async () => {
    const space = await newSpace("Оксана Власниця");
    await expect(
      db.owner.query(
        `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'owner')`,
        [randomUUID(), space.householdId],
      ),
    ).rejects.toMatchObject({ code: "23505", constraint: "account_spaces_one_owner" });
    const { rows } = await db.owner.query(
      `SELECT count(*)::int AS owners FROM household.account_spaces WHERE space_id = $1 AND role = 'owner'`,
      [space.householdId],
    );
    expect(rows[0]).toEqual({ owners: 1 });
    // Another role in the same space is still possible (the data model has every role, П-24).
    await db.owner.query(
      `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'viewer')`,
      [randomUUID(), space.householdId],
    );
  });

  it("ACC-08@poc FR 4: no route of the API transfers ownership (none needs household.transfer)", () => {
    const transfer = apiRoutes.filter(
      (r) => !isPublic(r.access) && "permission" in r.access && r.access.permission === "household.transfer",
    );
    expect(transfer).toEqual([]);
    // Transfers of money between own accounts (FIN-03 FR 7, FR 27; FIN-03 b, row 16b) are no transfer of ownership:
    // exactly these paths are let through, and they need household.data.read / write, never household.transfer.
    // «Переказ між рахунками» in one action (FIN-03 FR 1, FR 28; #437) is one of them, and so is «Не пара» of a
    // proposed transfer (IMP-03@poc FR 12, row 48), and the read-only list of candidates of «Позначити як переказ» (IMP-03@poc FR 24).
    // IMP-03@poc d (row 242): «Це переказ» of a one-sided transfer (FR 22), the fee's category of a pair (FR 21), the lists
    // «Односторонні» and «Підтверджені» (FR 18) and «Шукати пари знову» (FR 23).
    // FIN-03 FR 36: the read-only NBU rate of a date for the transfer form (needs household.data.read).
    // IMP-03@import FR 24 (AC24): the read-only halves list of «Поєднати вручну» (needs household.data.write).
    const moneyTransfers = new Set([
      "/v1/transactions/{transactionId}/transfer",
      "/v1/transactions/{transactionId}/not-transfer",
      "/v1/transactions/{transactionId}/transfer-candidates",
      "/v1/transactions/{transactionId}/one-sided-transfer",
      "/v1/transactions/{transactionId}/transfer/fee-category",
      "/v1/transactions/transfers",
      "/v1/transactions/transfer-rate",
      "/v1/transfer-proposals",
      "/v1/transfer-proposals/search",
      "/v1/one-sided-transfers",
      "/v1/transfer-pairs",
      "/v1/transfer-pairs/manual-sides",
    ]);
    const named = apiRoutes.filter((r) => /owner|transfer/i.test(r.path));
    expect(named.filter((r) => !moneyTransfers.has(r.path)).map((r) => r.path)).toEqual([]);
    for (const r of named)
      expect(["household.data.read", "household.data.write"]).toContain(
        !isPublic(r.access) && "permission" in r.access ? r.access.permission : null,
      );
  });
});

describe("ACC-04@accounts FR 7: only the Owner changes the space's idle timeout", () => {
  const minutesOf = async (householdId: string) => {
    const { rows } = await db.owner.query(
      `SELECT session_idle_minutes FROM household.households WHERE household_id = $1`,
      [householdId],
    );
    return (rows[0] as { session_idle_minutes: number }).session_idle_minutes;
  };

  it("ACC-04@accounts FR 7: every other role and a scoped member get 403; another space keeps its own", async () => {
    const space = await newSpace("Роман Тайм-аутний");
    const neighbour = await newSpace("Олег Сусідній");
    for (const principal of [
      ...["admin", "editor", "viewer", "advisor"].map((role) => ({ role })),
      { role: "viewer", scoped: true },
    ]) {
      const res = await call(space, "PATCH", { idleTimeoutMinutes: 45 }, principal);
      expect(res.statusCode, principal.role).toBe(403);
    }
    expect(await minutesOf(space.householdId)).toBe(15);
    expect((await call(space, "PATCH", { idleTimeoutMinutes: 45 })).statusCode).toBe(200);
    expect(await minutesOf(space.householdId)).toBe(45);
    expect(await minutesOf(neighbour.householdId)).toBe(15);
    expect(await spaces.idleTimeoutMinutes(space.accountId)).toBe(45);
    expect(await spaces.idleTimeoutMinutes(randomUUID())).toBeNull();
  });

  it("ACC-04@accounts FR 7: a failed audit write leaves the old timeout (П-10)", async () => {
    const space = await newSpace("Ганна Тайм-аутна");
    auditDown = true;
    expect((await call(space, "PATCH", { idleTimeoutMinutes: 45 })).statusCode).toBe(500);
    expect(await minutesOf(space.householdId)).toBe(15);
  });
});
