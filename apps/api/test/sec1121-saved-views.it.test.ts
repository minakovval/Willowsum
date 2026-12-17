import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createSavedViewsErasure, createSavedViewsServices } from "../src/modules/saved-views/index.ts";

/**
 * Security review of PR #1121 (DAT-01@accounts FR 7, FR 9; NFR-12@poc FR 3): the properties the module's own suite
 * leaves without a killing test. Synthetic users and names only.
 */
const WEB = "http://localhost:5173";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

beforeAll(async () => {
  db = await setupRealModules(4);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabled: async () => true },
        authenticate: testAuthenticate,
        savedViews: createSavedViewsServices({ audit, newId: randomUUID }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

interface User {
  readonly accountId: string;
  readonly householdId: string;
}

async function newUser(): Promise<User> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Тест Синтетичний" });
  return { accountId, householdId };
}

function call(user: User, method: "GET" | "POST" | "PATCH", url: string, body?: unknown, headers = {}) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: user.accountId,
        householdId: user.householdId,
        role: "owner",
        scoped: false,
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const cards = { filters: {}, sort: null, columns: [{ key: "name", width: null }], mode: "cards" };

describe("sec1121: saved views — erasure and isolation gaps", () => {
  it("NFR-12@poc FR 3: erasing a space deletes the stored responses of «Зберегти вигляд» (they hold the view's name and state)", async () => {
    const user = await newUser();
    const res = await call(
      user,
      "POST",
      "/v1/saved-views",
      { list: "assets", name: "Синтетичний", state: cards },
      {
        "idempotency-key": `k-${randomUUID()}`,
      },
    );
    expect(res.statusCode, res.body).toBe(201);
    const erasure = createSavedViewsErasure(db.databases.for("saved-views"));
    expect(await erasure.eraseHousehold(user.householdId)).toEqual({
      views: 1,
      columns: 0,
      idempotencyKeys: 1,
    });
    const left = await db.databases
      .for("saved-views")
      .inHousehold(user.householdId, async (q) => (await q.query(`SELECT 1 FROM idempotency_keys`)).rowCount);
    expect(left).toBe(0);
  });

  it("DAT-01@accounts FR 7: another user of the space cannot overwrite a view's state or default (the path without a rename)", async () => {
    const user = await newUser();
    const member = { accountId: randomUUID(), householdId: user.householdId };
    const v = (
      await call(user, "POST", "/v1/saved-views", { list: "assets", name: "Мій", state: cards })
    ).json();
    const state = { ...cards, mode: "table" };
    expect((await call(member, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, state })).statusCode).toBe(
      404,
    );
    expect(
      (await call(member, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, isDefault: false })).statusCode,
    ).toBe(404);
    const mine = (await call(user, "GET", "/v1/saved-views?list=assets")).json().views;
    expect(mine.map((x: { state: { mode: string }; version: number }) => [x.state.mode, x.version])).toEqual([
      ["cards", 1],
    ]);
  });

  it("DAT-01@accounts FR 7: a state the schema and the body limit accept is saved, never a 500 from the table's size check", async () => {
    const user = await newUser();
    // 50 filters of 100 values (the schema's bounds), ~61 KiB of compact JSON: under the route's 64 KiB body limit, but
    // PostgreSQL's jsonb text adds a space after every comma and colon (> 65536 bytes).
    const filters: Record<string, string[]> = {};
    for (let i = 0; i < 50; i++)
      filters[`f${i}`] = Array.from({ length: 100 }, (_, j) => (j < 20 ? "abcdefghij" : "abcdefghi"));
    const body = {
      list: "assets",
      name: "Великий",
      state: { filters, sort: null, columns: [], mode: "cards" },
    };
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(64 * 1024);
    const res = await call(user, "POST", "/v1/saved-views", body);
    expect([201, 400], res.body).toContain(res.statusCode);
  });
});
