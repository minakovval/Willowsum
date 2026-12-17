import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createSavedViewsErasure, createSavedViewsServices } from "../src/modules/saved-views/index.ts";

/**
 * DAT-01@accounts FR 7 and FR 9 (wave 5 row 8), the server part of the module `saved-views`, through the real API on a
 * real PostgreSQL: «Зберегти вигляд» with a name, the menu «Збережені вигляди», «Зробити типовим», «Перейменувати»,
 * «Видалити»; the user's own columns of a list with their widths. Every view and column belongs to its user: another
 * user of the same space and another space see none of them (ARC-07, ARC-03). Every name is synthetic; the session is
 * the test's principal header.
 */
const WEB = "http://localhost:5173";
const FLAG = "data.saved_views";

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
const off = new Set<string>();

interface User {
  readonly accountId: string;
  readonly householdId: string;
  readonly role?: string;
  readonly scoped?: boolean;
}

interface View {
  id: string;
  list: string;
  name: string;
  state: { filters: Record<string, unknown>; sort: unknown; columns: unknown[]; mode: string };
  isDefault: boolean;
  version: number;
}

/** «Вина до продажу»: a filter, a sort, columns with a width and the table mode. */
const wineState = {
  filters: { type: ["wine"], "attr.status": "for-sale", amount: { from: "100.00", to: null } },
  sort: { key: "attr.vintage", direction: "desc" },
  columns: [
    { key: "name", width: 240 },
    { key: "attr.vintage", width: null },
    { key: "value", width: 120 },
  ],
  mode: "table",
} as const;

const cardsState = {
  filters: {},
  sort: null,
  columns: [{ key: "name", width: null }],
  mode: "cards",
} as const;

beforeAll(async () => {
  db = await setupRealModules(4);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const base = fakeFlags();
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled: async (_householdId, flag) => !off.has(flag) },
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

beforeEach(() => off.clear());

async function newUser(): Promise<User> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

/** Another user of the same space (MVP roles; in PoC v2 a space has one user — the test still proves the isolation). */
const memberOf = (u: User, extra: Partial<User> = {}): User => ({
  accountId: randomUUID(),
  householdId: u.householdId,
  role: "editor",
  ...extra,
});

function call(
  user: User,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: user.accountId,
        householdId: user.householdId,
        role: user.role ?? "owner",
        scoped: user.scoped ?? false,
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function save(user: User, name: string, state: object = wineState, extra: object = {}): Promise<View> {
  const res = await call(user, "POST", "/v1/saved-views", { list: "assets", name, state, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as View;
}

async function menu(user: User, list = "assets"): Promise<View[]> {
  const res = await call(user, "GET", `/v1/saved-views?list=${list}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().views as View[];
}

describe("DAT-01@accounts FR 7: a saved view with its name, default, rename and delete", () => {
  it("DAT-01@accounts FR 7: «Зберегти вигляд» named «Вина до продажу» keeps the filters, sorting, columns and mode, and appears in the menu", async () => {
    const user = await newUser();
    const view = await save(user, "  Вина до продажу ");
    expect(view).toMatchObject({ list: "assets", name: "Вина до продажу", isDefault: false, version: 1 });
    expect(view.state).toEqual(wineState);
    const views = await menu(user);
    expect(views.map((v) => [v.id, v.name])).toEqual([[view.id, "Вина до продажу"]]);
    expect(views[0]!.state).toEqual(wineState);
    // Another list's menu does not show it.
    expect(await menu(user, "transactions")).toEqual([]);
  });

  it("DAT-01@accounts FR 7: the view keeps the display mode «Картки / Таблиця» too", async () => {
    const user = await newUser();
    const table = await save(user, "Таблицею");
    const cards = await save(user, "Картками", cardsState);
    expect([table.state.mode, cards.state.mode]).toEqual(["table", "cards"]);
    expect((await menu(user)).map((v) => v.state.mode)).toEqual(["table", "cards"]);
  });

  it("DAT-01@accounts FR 7: «Зробити типовим» — one default per list; making another default clears the first", async () => {
    const user = await newUser();
    const a = await save(user, "Перший", wineState, { isDefault: true });
    const b = await save(user, "Другий");
    expect(a.isDefault).toBe(true);
    const res = await call(user, "PATCH", `/v1/saved-views/${b.id}`, { version: b.version, isDefault: true });
    expect(res.statusCode, res.body).toBe(200);
    expect((await menu(user)).map((v) => [v.name, v.isDefault])).toEqual([
      ["Перший", false],
      ["Другий", true],
    ]);
    // A new view saved as default takes it over as well.
    await save(user, "Третій", cardsState, { isDefault: true });
    expect((await menu(user)).filter((v) => v.isDefault).map((v) => v.name)).toEqual(["Третій"]);
    // Two requests at once making two views default: still one default.
    const views = await menu(user);
    await Promise.all(
      views
        .filter((v) => !v.isDefault)
        .map((v) => call(user, "PATCH", `/v1/saved-views/${v.id}`, { version: v.version, isDefault: true })),
    );
    expect((await menu(user)).filter((v) => v.isDefault)).toHaveLength(1);
  });

  it("DAT-01@accounts FR 7: «Перейменувати» changes the name; the same name (any case) on another view of the list is refused", async () => {
    const user = await newUser();
    const a = await save(user, "Вина до продажу");
    const b = await save(user, "Інший");
    const renamed = await call(user, "PATCH", `/v1/saved-views/${a.id}`, {
      version: 1,
      name: "Вина на 2027",
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json()).toMatchObject({ name: "Вина на 2027", version: 2 });
    const taken = await call(user, "PATCH", `/v1/saved-views/${b.id}`, { version: 1, name: "ВИНА НА 2027" });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe("SAVED_VIEW_NAME_TAKEN");
    const dup = await call(user, "POST", "/v1/saved-views", {
      list: "assets",
      name: "інший",
      state: wineState,
    });
    expect(dup.json().code).toBe("SAVED_VIEW_NAME_TAKEN");
    // The same name on another list is a different view.
    const other = await call(user, "POST", "/v1/saved-views", {
      list: "transactions",
      name: "Інший",
      state: cardsState,
    });
    expect(other.statusCode, other.body).toBe(201);
    // A rename of a view to its own name in another case is allowed.
    const recased = await call(user, "PATCH", `/v1/saved-views/${b.id}`, { version: 1, name: "інший" });
    expect(recased.statusCode, recased.body).toBe(200);
    // Two views renamed to one name at once: one keeps it, the other is 409 and keeps its own.
    const c = await save(user, "Третій");
    const d = await save(user, "Четвертий");
    const both = await Promise.all(
      [c, d].map((v) =>
        call(user, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, name: "Спільна назва" }),
      ),
    );
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await menu(user)).filter((v) => v.name === "Спільна назва")).toHaveLength(1);
    // Two new views of one name at once: one view.
    const created = await Promise.all(
      [1, 2].map(() =>
        call(user, "POST", "/v1/saved-views", { list: "assets", name: "Разом", state: cardsState }),
      ),
    );
    expect(created.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });

  it("DAT-01@accounts FR 7: saving the list's changed state into the view replaces it; a stale version is 409", async () => {
    const user = await newUser();
    const v = await save(user, "Робочий");
    const next = { ...wineState, sort: { key: "value", direction: "asc" }, mode: "cards" };
    const res = await call(user, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, state: next });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().state).toEqual(next);
    const stale = await call(user, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, name: "Застарілий" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "VERSION_CONFLICT", currentVersion: 2 });
    expect((await menu(user))[0]!.name).toBe("Робочий");
  });

  it("DAT-01@accounts FR 7: «Видалити» removes the view from the menu; deleting it again is not found", async () => {
    const user = await newUser();
    const a = await save(user, "На видалення", wineState, { isDefault: true });
    const keep = await save(user, "Лишається");
    const del = await call(user, "DELETE", `/v1/saved-views/${a.id}`);
    expect(del.statusCode, del.body).toBe(200);
    expect(del.json()).toEqual({ deleted: true });
    expect((await menu(user)).map((v) => v.id)).toEqual([keep.id]);
    expect((await call(user, "DELETE", `/v1/saved-views/${a.id}`)).statusCode).toBe(404);
  });

  it("DAT-01@accounts FR 7: a name is 1–60 characters after trimming; the state's shape is checked; amounts are strings", async () => {
    const user = await newUser();
    const post = (body: object) => call(user, "POST", "/v1/saved-views", { list: "assets", ...body });
    const blank = await post({ name: "   ", state: wineState });
    expect(blank.statusCode).toBe(400);
    expect(blank.json().errors).toEqual([{ in: "body", path: "name", issue: "empty" }]);
    expect((await post({ name: "я".repeat(61), state: wineState })).json().errors[0].issue).toBe("too_long");
    expect((await post({ name: "я".repeat(60), state: wineState })).statusCode).toBe(201);
    for (const state of [
      { ...wineState, mode: "grid" },
      { ...wineState, filters: { amount: 100.5 } },
      { ...wineState, columns: [{ key: "name", width: 10 }] },
      {
        ...wineState,
        columns: [
          { key: "name", width: 100 },
          { key: "name", width: 120 },
        ],
      },
      { ...wineState, sort: { key: "name", direction: "up" } },
      { ...wineState, extra: true },
    ]) {
      const res = await post({ name: `Хибний ${randomUUID().slice(0, 6)}`, state });
      expect(res.statusCode, JSON.stringify(state)).toBe(400);
    }
    expect(
      (await call(user, "POST", "/v1/saved-views", { list: "wines", name: "x", state: wineState }))
        .statusCode,
    ).toBe(400);
  });

  it("DAT-01@accounts FR 7: at most 50 views per user per list — the 51st is 422 LIMIT_REACHED, the others stay", async () => {
    const user = await newUser();
    for (let i = 1; i <= 50; i++) await save(user, `Вигляд ${i}`, cardsState);
    const over = await call(user, "POST", "/v1/saved-views", {
      list: "assets",
      name: "Зайвий",
      state: cardsState,
    });
    expect(over.statusCode).toBe(422);
    expect(over.json()).toMatchObject({ code: "LIMIT_REACHED", limit: 50 });
    expect(await menu(user)).toHaveLength(50);
    // Another user of the space has their own 50.
    const member = memberOf(user);
    expect(
      (await call(member, "POST", "/v1/saved-views", { list: "assets", name: "Мій", state: cardsState }))
        .statusCode,
    ).toBe(201);
  });

  it("DAT-01@accounts FR 7: each change writes an audit entry — who, the view, the fields before and after", async () => {
    const user = await newUser();
    const v = await save(user, "Аудит", wineState);
    await call(user, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, name: "Аудит 2" });
    await call(user, "DELETE", `/v1/saved-views/${v.id}`);
    const log = await audit.entriesFor(user.householdId, { type: "saved-views.view", id: v.id });
    expect(log.map((e) => e.action)).toEqual(["create", "update", "delete"]);
    expect(log.every((e) => e.actorKind === "user" && e.actorId === user.accountId)).toBe(true);
    expect(log[1]!.changes).toMatchObject([{ field: "name", before: "Аудит", after: "Аудит 2" }]);
    expect(log[0]!.changes.find((c) => c.field === "mode")).toMatchObject({ before: null, after: "table" });
  });

  it("DAT-01@accounts FR 7: «Зберегти вигляд» repeated with its Idempotency-Key saves one view", async () => {
    const user = await newUser();
    const key = { "idempotency-key": `k-${randomUUID()}` };
    const body = { list: "assets", name: "Один раз", state: wineState };
    const [a, b] = [
      await call(user, "POST", "/v1/saved-views", body, key),
      await call(user, "POST", "/v1/saved-views", body, key),
    ];
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(b.json().id).toBe(a.json().id);
    expect(await menu(user)).toHaveLength(1);
    // Another user of the space with the same key and body gets no stored response of the first: their own view.
    const member = memberOf(user);
    const theirs = await call(member, "POST", "/v1/saved-views", body, key);
    expect(theirs.statusCode, theirs.body).toBe(201);
    expect(theirs.json().id).not.toBe(a.json().id);
  });
});

describe("DAT-01@accounts FR 9: the columns of a list and their widths are the user's, not the space's", () => {
  it("DAT-01@accounts FR 9: the user's columns and widths are kept per list; before the first save there are none", async () => {
    const user = await newUser();
    const empty = await call(user, "GET", "/v1/list-columns/transactions");
    expect(empty.statusCode, empty.body).toBe(200);
    expect(empty.json()).toEqual({ list: "transactions", columns: null, version: 0 });
    const columns = [
      { key: "date", width: 110 },
      { key: "counterparty", width: 320 },
      { key: "amount", width: null },
    ];
    const put = await call(user, "PUT", "/v1/list-columns/transactions", { columns, version: 0 });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json()).toEqual({ list: "transactions", columns, version: 1 });
    expect((await call(user, "GET", "/v1/list-columns/transactions")).json()).toEqual({
      list: "transactions",
      columns,
      version: 1,
    });
    expect((await call(user, "GET", "/v1/list-columns/accounts")).json().columns).toBeNull();
    // A stale write is refused: the second tab does not overwrite the first.
    const stale = await call(user, "PUT", "/v1/list-columns/transactions", { columns: [], version: 0 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "VERSION_CONFLICT", currentVersion: 1 });
    const log = await audit.entriesFor(user.householdId, {
      type: "saved-views.list-columns",
      id: (
        await db.owner.query<{ id: string }>(
          `SELECT id FROM saved_views.list_columns WHERE household_id = $1 AND account_id = $2`,
          [user.householdId, user.accountId],
        )
      ).rows[0]!.id,
    });
    expect(log.map((e) => e.action)).toEqual(["create"]);
  });

  it("DAT-01@accounts FR 9: another user of the same space neither sees nor changes the user's columns", async () => {
    const user = await newUser();
    const member = memberOf(user);
    const mine = [{ key: "date", width: 200 }];
    await call(user, "PUT", "/v1/list-columns/transactions", { columns: mine, version: 0 });
    expect((await call(member, "GET", "/v1/list-columns/transactions")).json()).toEqual({
      list: "transactions",
      columns: null,
      version: 0,
    });
    const theirs = [{ key: "amount", width: 90 }];
    expect(
      (await call(member, "PUT", "/v1/list-columns/transactions", { columns: theirs, version: 0 }))
        .statusCode,
    ).toBe(200);
    expect((await call(user, "GET", "/v1/list-columns/transactions")).json().columns).toEqual(mine);
    expect((await call(member, "GET", "/v1/list-columns/transactions")).json().columns).toEqual(theirs);
  });

  it("DAT-01@accounts FR 9: column widths outside 40–1200 px, a column twice or an unknown list are refused", async () => {
    const user = await newUser();
    for (const body of [
      { columns: [{ key: "date", width: 39 }], version: 0 },
      { columns: [{ key: "date", width: 1201 }], version: 0 },
      { columns: [{ key: "date", width: 100.5 }], version: 0 },
      {
        columns: [
          { key: "date", width: 100 },
          { key: "date", width: 120 },
        ],
        version: 0,
      },
    ])
      expect((await call(user, "PUT", "/v1/list-columns/transactions", body)).statusCode).toBe(400);
    expect((await call(user, "GET", "/v1/list-columns/wines")).statusCode).toBe(400);
  });
});

describe("DAT-01@accounts FR 7, FR 9: permissions (ARC-07) and isolation (ARC-03)", () => {
  it("DAT-01@accounts FR 7: another user's view in the same space is not found — not listed, not renamed, not deleted", async () => {
    const user = await newUser();
    const v = await save(user, "Особистий", wineState, { isDefault: true });
    const member = memberOf(user);
    expect(await menu(member)).toEqual([]);
    const patch = await call(member, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, name: "Чужий" });
    expect(patch.statusCode).toBe(404);
    expect((await call(member, "DELETE", `/v1/saved-views/${v.id}`)).statusCode).toBe(404);
    // The member's own default does not take the user's away.
    await save(member, "Особистий", cardsState, { isDefault: true });
    expect((await menu(user)).map((x) => [x.name, x.isDefault, x.version])).toEqual([["Особистий", true, 1]]);
  });

  it("DAT-01@accounts FR 7: a view of another space is not found, and the answer is the same as for no view at all", async () => {
    const user = await newUser();
    const stranger = await newUser();
    const v = await save(user, "Чужий простір");
    const theirs = await call(stranger, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, name: "x" });
    const none = await call(stranger, "PATCH", `/v1/saved-views/${randomUUID()}`, { version: 1, name: "x" });
    expect([theirs.statusCode, none.statusCode]).toEqual([404, 404]);
    expect(theirs.json().code).toBe(none.json().code);
    expect((await call(stranger, "DELETE", `/v1/saved-views/${v.id}`)).statusCode).toBe(404);
    expect(await menu(stranger)).toEqual([]);
    expect(await menu(user)).toHaveLength(1);
  });

  it("DAT-01@accounts FR 7: a viewer and a scoped member read their own (empty) menu but cannot save, change or delete (403)", async () => {
    const user = await newUser();
    const v = await save(user, "Власника");
    for (const reader of [
      memberOf(user, { role: "viewer" }),
      memberOf(user, { role: "editor", scoped: true }),
    ]) {
      expect(await menu(reader)).toEqual([]);
      expect((await call(reader, "GET", "/v1/list-columns/assets")).statusCode).toBe(200);
      const writes = [
        await call(reader, "POST", "/v1/saved-views", { list: "assets", name: "Мій", state: cardsState }),
        await call(reader, "PATCH", `/v1/saved-views/${v.id}`, { version: 1, name: "x" }),
        await call(reader, "DELETE", `/v1/saved-views/${v.id}`),
        await call(reader, "PUT", "/v1/list-columns/assets", { columns: [], version: 0 }),
      ];
      expect(writes.map((r) => r.statusCode)).toEqual([403, 403, 403, 403]);
    }
    expect(await menu(user)).toHaveLength(1);
  });

  it("DAT-01@accounts FR 7: without a session every route is 401; with the flag off every route is 404", async () => {
    const user = await newUser();
    const anon = await app.inject({
      method: "GET",
      url: "/v1/saved-views?list=assets",
      headers: { origin: WEB },
    });
    expect(anon.statusCode).toBe(401);
    off.add(FLAG);
    const res = [
      await call(user, "GET", "/v1/saved-views?list=assets"),
      await call(user, "POST", "/v1/saved-views", { list: "assets", name: "x", state: cardsState }),
      await call(user, "PATCH", `/v1/saved-views/${randomUUID()}`, { version: 1 }),
      await call(user, "DELETE", `/v1/saved-views/${randomUUID()}`),
      await call(user, "GET", "/v1/list-columns/assets"),
      await call(user, "PUT", "/v1/list-columns/assets", { columns: [], version: 0 }),
    ];
    expect(res.map((r) => r.statusCode)).toEqual([404, 404, 404, 404, 404, 404]);
  });

  it("DAT-01@accounts FR 9: every saved-views table is under an enabled and forced household row policy; no other role has privileges", async () => {
    const { rows } = await db.owner.query<{ table: string; rls: boolean; forced: boolean; policies: number }>(
      `SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'saved_views' AND c.relkind IN ('r', 'p') ORDER BY 1`,
    );
    expect(rows.map((r) => r.table)).toEqual(["idempotency_keys", "list_columns", "views"]);
    for (const r of rows) expect(r, r.table).toMatchObject({ rls: true, forced: true, policies: 1 });
    const { rows: grants } = await db.owner.query<{ grantee: string }>(
      `SELECT DISTINCT grantee FROM information_schema.role_table_grants WHERE table_schema = 'saved_views'`,
    );
    expect(grants.map((g) => g.grantee).filter((g) => !/saved_views/.test(g) && g !== "postgres")).toEqual(
      [],
    );
  });

  it("DAT-01@accounts FR 9: the module's role bound to another space reads none of this space's views, columns or keys", async () => {
    const user = await newUser();
    const stranger = await newUser();
    await call(
      user,
      "POST",
      "/v1/saved-views",
      { list: "assets", name: "Ключ", state: wineState },
      {
        "idempotency-key": `k-${randomUUID()}`,
      },
    );
    await call(user, "PUT", "/v1/list-columns/assets", {
      columns: [{ key: "name", width: 100 }],
      version: 0,
    });
    const counts = await db.databases.for("saved-views").inHousehold(stranger.householdId, async (q) => {
      const n: number[] = [];
      for (const t of ["views", "list_columns", "idempotency_keys"])
        n.push((await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n);
      return n;
    });
    expect(counts).toEqual([0, 0, 0]);
  });

  it("NFR-12@poc FR 3: erasing a space deletes every user's views, columns and stored responses there, and nothing of another space", async () => {
    const user = await newUser();
    const other = await newUser();
    await save(user, "Перший");
    await save(memberOf(user), "Учасника");
    await call(user, "PUT", "/v1/list-columns/assets", {
      columns: [{ key: "name", width: 100 }],
      version: 0,
    });
    await save(other, "Іншого простору");
    const erasure = createSavedViewsErasure(db.databases.for("saved-views"));
    expect(await erasure.eraseHousehold(user.householdId)).toEqual({
      views: 2,
      columns: 1,
      idempotencyKeys: 0,
    });
    expect(await erasure.eraseHousehold(user.householdId)).toEqual({
      views: 0,
      columns: 0,
      idempotencyKeys: 0,
    });
    expect(await menu(other)).toHaveLength(1);
  });
});
