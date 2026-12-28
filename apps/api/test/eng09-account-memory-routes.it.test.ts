import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesAccountMemory,
  createImportRecipesServices,
  type Confirmed,
  type FileTable,
  type ImportRecipesAccountMemory,
} from "../src/modules/import-recipes/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ENG-09@engine, part 3: a person sees, changes and erases the memory of an account, through the real API on a real
 * PostgreSQL. The accounts module and the new engine's switch are the test's ports. Every name and value is synthetic.
 */
const WEB = "http://localhost:5173";
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let keys: SpaceKeys;
let memory: ImportRecipesAccountMemory;
let app: ReturnType<typeof buildServer>;
let engineOn = true;
let now = Date.parse("2026-12-28T10:00:00Z");
const clock = { now: () => (now += 1000) };
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  memory = createImportRecipesAccountMemory({
    db: db.databases.for("import-recipes"),
    keys,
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
        importRecipes: createImportRecipesServices({
          keys,
          audit,
          clock,
          newId: randomUUID,
          accounts,
          newEngine: async () => engineOn,
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.close();
});

function addAccount(householdId: string, status: "active" | "closed" = "active"): string {
  const id = randomUUID();
  accountsOf.set(`${householdId}/${id}`, { accountId: id, kind: "current", status, subaccounts: [] });
  return id;
}

async function newSpace() {
  const actor = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId: actor,
    displayName: "Олена Синтетична",
  });
  return { actor, householdId, account: addAccount(householdId), other: addAccount(householdId) };
}
type Space = Awaited<ReturnType<typeof newSpace>>;

const look = { type: null, dateOrder: null, decimalMark: null, signNotation: null } as const;
const table = (...headers: string[]): FileTable => ({
  headed: true,
  columns: headers.map((header) => ({ header, look })),
});
const T = table("Дата операції", "Опис таємний", "Сума", "Стан", "IBAN UA213223130000026007233566001");
const confirmed: Confirmed = {
  table: T,
  fields: {
    encoding: { ground: "proof", value: "utf-8", columns: [] },
    dateOrder: { ground: "person", value: "dmy", columns: [1] },
    currency: { ground: "proof", value: { kind: "one", code: "EUR" }, columns: [] },
    direction: { ground: "person", value: { rule: "as-marked" }, columns: [3] },
    states: { ground: "person", value: [{ value: "Зупинено", meaning: "void" }], columns: [4] },
  },
};

const remember = (s: Space, account = s.account, c: Confirmed = confirmed) =>
  memory.remember(s.householdId, account, s.actor, randomUUID(), c);

type Method = "GET" | "PUT" | "DELETE";
function call(
  s: Space,
  method: Method,
  url: string,
  body?: unknown,
  who: { role?: string; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: s.actor, householdId: s.householdId, ...who } as never),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const formatsUrl = (account: string) => `/v1/import/accounts/${account}/formats`;
const fieldUrl = (account: string, format: string, field: string) =>
  `${formatsUrl(account)}/${format}/fields/${field}`;
const list = async (s: Space, account = s.account) => {
  const res = await call(s, "GET", formatsUrl(account));
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items as Record<string, unknown>[];
};
const rows = async (sql: string, ...values: unknown[]) => (await db.owner.query(sql, values)).rows;
const entries = (s: Space) =>
  rows(
    `SELECT * FROM audit.entries WHERE household_id = $1 AND entity_type = 'import-recipes.account-format'
      ORDER BY occurred_at`,
    s.householdId,
  );
const versionCount = async (s: Space) =>
  (await rows(`SELECT 1 FROM import_recipes.account_format_versions WHERE household_id = $1`, s.householdId))
    .length;
const NOTHING_OF_THE_FILE = /таємний|Опис|Стан|Зупинено|UA213223|233566001/i;

/** Every route of the memory against one format. */
const every = (account: string, format: string): [Method, string, unknown?][] => [
  ["GET", formatsUrl(account)],
  ["PUT", fieldUrl(account, format, "dateOrder"), { expectedVersion: 1, value: "mdy", columns: [1] }],
  ["DELETE", `${formatsUrl(account)}/${format}`],
  ["DELETE", formatsUrl(account)],
];

describe("ENG-09 account memory routes", () => {
  it("account memory, ENG-09 requirement FR-13, AC-12: a field that stands on 300 columns does not keep the memory from being erased", async () => {
    const s = await newSpace();
    const headers = Array.from({ length: 300 }, (_, i) => `c${i}`);
    const columns = headers.map((_, i) => i + 1);
    const states = {
      ground: "person",
      value: [{ value: "Zurueckgestellt", meaning: "void" }],
      columns,
    } as const;
    const { formatId } = await remember(s, s.account, { table: table(...headers), fields: { states } });
    const put = await call(s, "PUT", fieldUrl(s.account, formatId, "primaryDate"), {
      expectedVersion: 1,
      value: null,
      columns,
    });
    expect(put.statusCode, put.body).toBe(200);
    const res = await call(s, "DELETE", formatsUrl(s.account));
    expect(res.json()).toEqual({ deleted: 1 });
    expect(await versionCount(s)).toBe(0);
    const gone = (await entries(s)).at(-1)!;
    expect(gone.changes).toContainEqual(
      expect.objectContaining({
        field: "states",
        before: '{"ground":"person","value":{"void":1},"columns":300}',
      }),
    );
    expect(JSON.stringify(gone)).not.toContain("Zurueckgestellt");
  });

  it("account memory, ENG-09 requirement FR-6 and FR-13: the list shows every format with each remembered field", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    await remember(s, s.account, { table: table("x", "y"), fields: {} });
    const items = await list(s);
    expect(items.map((f) => f.number)).toEqual([1, 2]);
    expect(items[0]).toMatchObject({ id: formatId, version: 1, confirmedAt: expect.any(String) });
    expect(items[0]!.columns).toContainEqual({ column: 2, name: "опис таємнии" });
    expect(JSON.stringify(items)).not.toContain("233566001");
    expect(items[0]!.fields).toContainEqual({
      field: "dateOrder",
      undistinguished: false,
      ground: "person",
      value: "dmy",
      columns: [1],
    });
    expect((items[0]!.fields as unknown[]).length).toBe(5);
    expect(await list(s, s.other)).toEqual([]);
  });

  it("account memory, ENG-09 requirement FR-13: a changed field is a new version with the ground «person»; the next file gets it", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    const url = fieldUrl(s.account, formatId, "currency");
    const value = { kind: "one", code: "USD" };
    const res = await call(s, "PUT", url, { expectedVersion: 1, value, columns: [] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: formatId, version: 2 });
    const found = await memory.find(s.householdId, s.account, T);
    expect(found).toMatchObject({ version: 2, recall: { currency: { ground: "person", value } } });
    expect(found!.recall.dateOrder).toMatchObject({ ground: "person", value: "dmy", columns: [1] });

    const stale = await call(s, "PUT", url, { expectedVersion: 1, value, columns: [] });
    expect(stale.json()).toMatchObject({ status: 409, code: "TEMPLATE_CHANGED", currentVersion: 2 });
    const same = await call(s, "PUT", url, { expectedVersion: 2, value, columns: [] });
    expect(same.json()).toMatchObject({ version: 2 });
    expect(await versionCount(s)).toBe(2);
    expect(await entries(s)).toHaveLength(2);

    const unsure = await call(s, "PUT", fieldUrl(s.account, formatId, "dateOrder"), {
      expectedVersion: 2,
      undistinguished: true,
    });
    expect(unsure.json().fields).toContainEqual({
      field: "dateOrder",
      undistinguished: true,
      ground: null,
      value: null,
      columns: [],
    });
  });

  it("account memory, ENG-09 requirement FR-13: a wrong value or a column the format has not is refused and writes nothing", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    for (const [field, body] of [
      ["dateOrder", { expectedVersion: 1, value: "mdy", columns: [6] }],
      ["dateOrder", { expectedVersion: 1, value: "ydm", columns: [1] }],
      ["dateOrder", { expectedVersion: 1, columns: [1] }],
      ["nothing", { expectedVersion: 1, value: "mdy", columns: [1] }],
    ] as const) {
      const res = await call(s, "PUT", fieldUrl(s.account, formatId, field), body);
      expect(res.json()).toMatchObject({ status: 400, code: "VALIDATION_FAILED" });
    }
    expect(await versionCount(s)).toBe(1);
  });

  it("account memory, ENG-09 requirement FR-13: two changes of one version at once — one wins, one is 409", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    const done = await Promise.all(
      ["mdy", "ymd"].map((value) =>
        call(s, "PUT", fieldUrl(s.account, formatId, "dateOrder"), {
          expectedVersion: 1,
          value,
          columns: [1],
        }),
      ),
    );
    expect(done.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await versionCount(s)).toBe(2);
  });

  it("account memory, ENG-09 requirement FR-13: the ceiling of 20 versions holds for changes too", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    for (let version = 1; version <= 21; version++) {
      const res = await call(s, "PUT", fieldUrl(s.account, formatId, "dateOrder"), {
        expectedVersion: version,
        value: version % 2 ? "mdy" : "dmy",
        columns: [1],
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    expect(await versionCount(s)).toBe(20);
  }, 60_000);

  it("account memory, ENG-09 requirement FR-6, AC-5: a deleted format is gone with its versions, another stays", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    await remember(s, s.account, { table: table("x", "y"), fields: {} });
    const res = await call(s, "DELETE", `${formatsUrl(s.account)}/${formatId}`);
    expect(res.json()).toEqual({ deleted: 1 });
    expect(await memory.find(s.householdId, s.account, T)).toBeNull();
    expect(await list(s)).toHaveLength(1);
    expect((await call(s, "DELETE", `${formatsUrl(s.account)}/${formatId}`)).statusCode).toBe(404);
  });

  it("account memory, ENG-09 requirement FR-13, AC-12: «Стерти все» erases every format and version of the account only", async () => {
    const s = await newSpace();
    await remember(s);
    await remember(s, s.account, { table: table("x", "y"), fields: {} });
    await remember(s, s.other);
    const res = await call(s, "DELETE", formatsUrl(s.account));
    expect(res.json()).toEqual({ deleted: 2 });
    expect(await memory.find(s.householdId, s.account, T)).toBeNull();
    expect(await list(s)).toEqual([]);
    expect(await list(s, s.other)).toHaveLength(1);
    expect(await versionCount(s)).toBe(1);
    expect((await call(s, "DELETE", formatsUrl(s.account))).json()).toEqual({ deleted: 0 });
  });

  it("account memory, ENG-09 requirement FR-14, AC-16: a change is in the audit with the format, the field and both values", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    const res = await call(s, "PUT", fieldUrl(s.account, formatId, "dateOrder"), {
      expectedVersion: 1,
      value: "mdy",
      columns: [1],
    });
    expect(res.statusCode, res.body).toBe(200);
    const entry = (await entries(s)).at(-1)!;
    expect(entry).toMatchObject({ action: "update", actor_id: s.actor, channel: "web" });
    expect(entry.occurred_at).toBeInstanceOf(Date);
    expect(entry.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "format", before: "1", after: "1" }),
        expect.objectContaining({
          field: "dateOrder",
          before: '{"ground":"person","value":"dmy","columns":[1]}',
          after: '{"ground":"person","value":"mdy","columns":[1]}',
        }),
      ]),
    );
    expect(JSON.stringify(entry)).not.toMatch(NOTHING_OF_THE_FILE);
  });

  it("account memory, ENG-09 requirement FR-14, AC-15: deleting and «Стерти все» leave one entry a format, nothing of the file", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    await remember(s, s.account, { table: table("x", "y"), fields: {} });
    await remember(s, s.account, { table: table("p", "q"), fields: {} });
    await call(s, "DELETE", `${formatsUrl(s.account)}/${formatId}`);
    await call(s, "DELETE", formatsUrl(s.account));
    const gone = (await entries(s)).filter((e) => e.action === "delete");
    expect(gone).toHaveLength(3);
    const changes = (e: (typeof gone)[number]) => e.changes as { field: string; before: string | null }[];
    expect(gone.map((e) => changes(e).find((c) => c.field === "format")!.before).sort()).toEqual([
      "1",
      "2",
      "3",
    ]);
    const first = changes(gone[0]!);
    expect(first).toContainEqual(
      expect.objectContaining({
        field: "states",
        before: '{"ground":"person","value":{"void":1},"columns":[4]}',
        after: null,
      }),
    );
    expect(JSON.stringify(gone)).not.toMatch(NOTHING_OF_THE_FILE);
  });

  it("account memory, ENG-09 «Права»: every role reads; only owner, admin and editor change or erase", async () => {
    for (const role of ["owner", "admin", "editor", "viewer", "advisor"]) {
      const s = await newSpace();
      const { formatId } = await remember(s);
      const writes = ["owner", "admin", "editor"].includes(role);
      for (const [method, url, body] of every(s.account, formatId)) {
        const res = await call(s, method, url, body, { role });
        expect(res.statusCode, `${role} ${method} ${url}`).toBe(method === "GET" || writes ? 200 : 403);
      }
      expect(await versionCount(s)).toBe(writes ? 0 : 1);
    }
  });

  it("account memory, ENG-09 «Права»: a scoped member gets nothing", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    for (const role of ["editor", "viewer", "advisor"])
      for (const [method, url, body] of every(s.account, formatId)) {
        const res = await call(s, method, url, body, { role, scoped: true });
        expect(res.statusCode, `${role} ${method} ${url}`).toBe(method === "GET" ? 404 : 403);
        expect(leakText(res.body)).not.toContain(formatId);
      }
    expect(await versionCount(s)).toBe(1);
  });

  it("account memory, ENG-09 requirement FR-8, AC-9: another space, an unknown account and another account's format are one 404", async () => {
    const s = await newSpace();
    const stranger = await newSpace();
    const { formatId } = await remember(s);
    await remember(s, s.other);
    const calls = [
      ...every(s.account, formatId).map((c) => [stranger, ...c] as const),
      ...every(randomUUID(), formatId).map((c) => [s, ...c] as const),
      // The first account's format through the second account's path.
      ...every(s.other, formatId)
        .slice(1, 3)
        .map((c) => [s, ...c] as const),
    ];
    for (const [who, method, url, body] of calls) {
      const res = await call(who, method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expect(res.json().code).toBe("NOT_FOUND");
    }
    expect(await versionCount(s)).toBe(2);
    // An account id of one's own space under another space's memory: nothing of the first is seen.
    accountsOf.set(`${stranger.householdId}/${s.account}`, accountsOf.get(`${s.householdId}/${s.account}`)!);
    expect(await list(stranger, s.account)).toEqual([]);
  });

  it("account memory, ENG-09 requirement FR-13: a closed account's memory is still read, changed and erased", async () => {
    const s = await newSpace();
    const closed = addAccount(s.householdId, "closed");
    const { formatId } = await remember(s, closed);
    for (const [method, url, body] of every(closed, formatId)) {
      const res = await call(s, method, url, body);
      expect(res.statusCode, `${method} ${url} ${res.body}`).toBe(200);
    }
    expect(await versionCount(s)).toBe(0);
  });

  it("account memory, ENG-08 requirement FR-16: off the new engine every route is 404 and nothing changes", async () => {
    const s = await newSpace();
    const { formatId } = await remember(s);
    engineOn = false;
    try {
      for (const [method, url, body] of every(s.account, formatId))
        expect((await call(s, method, url, body)).statusCode, `${method} ${url}`).toBe(404);
    } finally {
      engineOn = true;
    }
    expect(await versionCount(s)).toBe(1);
  });
});
