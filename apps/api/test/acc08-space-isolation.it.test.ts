import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createCategoriesServices } from "../src/modules/categories/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ACC-08@PoC FR 3, AC3, AC4 through the real API on a real PostgreSQL: a space is the boundary of data isolation.
 * Two spaces hold records with the same name; lists and the database policy return only the session's own space; a
 * record of another space, and a space id sent by the client, behave as if they did not exist (404, the same answer
 * as for an id that never existed). Names are synthetic.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-16T10:00:00Z");
const SAME_NAME = "Кава з собою";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

interface Category {
  id: string;
  name: string;
}

async function newSpace(displayName: string): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST" | "PATCH", url: string, body?: unknown, extra = {}) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...extra,
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function categories(space: Space, url = "/v1/categories", extra = {}): Promise<Category[]> {
  const res = await call(space, "GET", url, undefined, extra);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().groups as { categories: Category[] }[]).flatMap((g) => g.categories);
}

/** A custom category named SAME_NAME in the first expense group of the space. */
async function addSameName(space: Space): Promise<Category> {
  const groups = (await call(space, "GET", "/v1/categories")).json().groups as { id: string; kind: string }[];
  const res = await call(space, "POST", "/v1/categories", {
    groupId: groups.find((g) => g.kind === "expense")!.id,
    name: SAME_NAME,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Category;
}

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

describe("ACC-08@PoC FR 3: lists in a space return only the data of that space", () => {
  it("ACC-08@PoC AC3: spaces A and B both have a record with the same name; A's list holds only A's, B's only B's", async () => {
    const a = await newSpace("Анна Перша");
    const b = await newSpace("Борис Другий");
    const inA = await addSameName(a);
    const inB = await addSameName(b);
    expect(inA.id).not.toBe(inB.id);

    const listA = await categories(a);
    const listB = await categories(b);
    expect(listA.filter((c) => c.name === SAME_NAME).map((c) => c.id)).toEqual([inA.id]);
    expect(listB.filter((c) => c.name === SAME_NAME).map((c) => c.id)).toEqual([inB.id]);
    expect(listA.map((c) => c.id)).not.toContain(inB.id);
    expect(listB.map((c) => c.id)).not.toContain(inA.id);
    // Nothing of the other space even by id: the two lists share no category (the system tree is made per space).
    const idsB = new Set(listB.map((c) => c.id));
    expect(listA.filter((c) => idsB.has(c.id))).toEqual([]);
  });

  it("ACC-08@PoC AC3: below the API, a query bound to space A cannot read B's rows, even without a filter (row policy)", async () => {
    const a = await newSpace("Ганна Перша");
    const b = await newSpace("Григорій Другий");
    await addSameName(a);
    const inB = await addSameName(b);
    const seen = await db.databases
      .for("categories")
      .inHousehold(a.householdId, (q) => q.query(`SELECT id, household_id FROM categories`));
    expect(seen.rowCount).toBeGreaterThan(0);
    expect(seen.rows.every((r) => r.household_id === a.householdId)).toBe(true);
    expect(seen.rows.map((r) => r.id as string)).not.toContain(inB.id);
    // The same for the space's own record in household.
    const own = await db.databases
      .for("household")
      .inHousehold(a.householdId, (q) => q.query(`SELECT household_id FROM households`));
    expect(own.rows).toEqual([{ household_id: a.householdId }]);
  });
});

describe("ACC-08@PoC FR 3: a space that is not the session's is «не знайдено»", () => {
  it("ACC-08@PoC AC4: another space's record is 404, the same answer as for an id that never existed", async () => {
    const a = await newSpace("Данило Перший");
    const b = await newSpace("Єва Друга");
    const theirs = await addSameName(b);
    const never = randomUUID();
    const strip = (body: Record<string, unknown>) => {
      return { ...body, instance: undefined, supportId: undefined };
    };
    for (const [method, suffix, body] of [
      ["GET", "", undefined],
      ["GET", "/usage", undefined],
      ["PATCH", "", { name: "Чужа зміна" }],
    ] as const) {
      const other = await call(a, method, `/v1/categories/${theirs.id}${suffix}`, body);
      const absent = await call(a, method, `/v1/categories/${never}${suffix}`, body);
      expect(other.statusCode, `${method} ${suffix}`).toBe(404);
      expect(absent.statusCode, `${method} ${suffix}`).toBe(404);
      expect(strip(other.json())).toEqual(strip(absent.json()));
      expect(other.json().code).toBe("NOT_FOUND");
    }
    // Nothing of B changed, and A's attempt never said «немає доступу».
    expect((await categories(b)).find((c) => c.id === theirs.id)!.name).toBe(SAME_NAME);
  });

  it("ACC-08@PoC AC4: the space is the session's: an id of another space in a header or in the query is not an address", async () => {
    const a = await newSpace("Жанна Перша");
    const b = await newSpace("Захар Другий");
    const theirs = await addSameName(b);
    for (const url of [
      `/v1/categories?householdId=${b.householdId}`,
      `/v1/categories?spaceId=${b.householdId}`,
    ]) {
      expect((await categories(a, url)).map((c) => c.id)).not.toContain(theirs.id);
    }
    const viaHeader = await categories(a, "/v1/categories", {
      "x-household-id": b.householdId,
      "x-space-id": b.householdId,
    });
    expect(viaHeader.map((c) => c.id)).not.toContain(theirs.id);
    // There is no route that takes a space id at all.
    const asked = await call(a, "GET", `/v1/spaces/${b.householdId}`);
    expect(asked.statusCode).toBe(404);
    const unknown = await call(a, "GET", `/v1/spaces/${randomUUID()}`);
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe(asked.json().code);
  });
});
