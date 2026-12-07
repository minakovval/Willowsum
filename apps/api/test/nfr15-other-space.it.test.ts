import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiRoutes, mountApi } from "../src/api.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createCategoriesServices } from "../src/modules/categories/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-15@PoC FR 9 and NFR-01@PoC FR 13 through the real API on a real PostgreSQL: an identifier outside the
 * caller's space is answered as one that does not exist — 404, the same status, code and body — on the
 * categories routes (the only module with routes by id so far), for reads, changes and deletes; the role is checked on the server.
 * Names are synthetic.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-16T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(displayName: string): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName });
  return { accountId, householdId };
}

function call(space: Space, method: string, url: string, body?: unknown, role = "owner") {
  return app.inject({
    method: method as "GET",
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, role }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const bare = (body: Record<string, unknown>) => ({ ...body, instance: undefined, supportId: undefined });

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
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
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("NFR-15@PoC FR 9 / NFR-01@PoC FR 13: no identifier outside the caller's space is answered differently from one that does not exist", () => {
  it("NFR-15@PoC FR 9: a record of another space — read, changed, deleted — is the same 404 as a random id, and nothing of it changes", async () => {
    const a = await newSpace("Адріана Перша");
    const b = await newSpace("Богдан Другий");
    const groups = (await call(b, "GET", "/v1/categories")).json().groups as { id: string; kind: string }[];
    const made = await call(b, "POST", "/v1/categories", {
      groupId: groups.find((g) => g.kind === "expense")!.id,
      name: "Чужа категорія",
    });
    expect(made.statusCode, made.body).toBe(201);
    const theirs = (made.json() as { id: string }).id;
    const never = randomUUID();
    for (const [method, suffix, body] of [
      ["GET", "", undefined],
      ["GET", "/usage", undefined],
      ["PATCH", "", { name: "Зміна" }],
      ["DELETE", "", undefined],
    ] as const) {
      const other = await call(a, method, `/v1/categories/${theirs}${suffix}`, body);
      const absent = await call(a, method, `/v1/categories/${never}${suffix}`, body);
      expect(other.statusCode, `${method} ${suffix}`).toBe(404);
      expect(bare(other.json())).toEqual(bare(absent.json()));
    }
    const after = await call(b, "GET", `/v1/categories/${theirs}`);
    expect(after.statusCode).toBe(200);
    expect(after.json().name).toBe("Чужа категорія");
  });

  it("NFR-01@PoC FR 13: a space never reads the other's rows even from the database layer, and no route takes a space id", async () => {
    const a = await newSpace("Гліб Перший");
    const b = await newSpace("Дарина Друга");
    const seen = await db.databases
      .for("household")
      .inHousehold(a.householdId, (q) => q.query(`SELECT household_id FROM households`));
    expect(seen.rows).toEqual([{ household_id: a.householdId }]);
    expect(seen.rows.map((r) => r.household_id)).not.toContain(b.householdId);
    for (const r of apiRoutes)
      expect(r.path, `${r.method} ${r.path}`).not.toMatch(/\{(household|space)Id\}/i);
  });

  it("NFR-01@PoC FR 14: a viewer of the space may read but the server refuses its change, whatever the interface hides", async () => {
    const a = await newSpace("Єлизавета Перша");
    const groups = (await call(a, "GET", "/v1/categories", undefined, "viewer")).json().groups as {
      id: string;
      kind: string;
    }[];
    const refused = await call(
      a,
      "POST",
      "/v1/categories",
      { groupId: groups.find((g) => g.kind === "expense")!.id, name: "Не буде" },
      "viewer",
    );
    expect(refused.statusCode).toBe(403);
    const list = (await call(a, "GET", "/v1/categories")).json().groups as {
      categories: { name: string }[];
    }[];
    expect(list.flatMap((g) => g.categories).map((c) => c.name)).not.toContain("Не буде");
  });
});
