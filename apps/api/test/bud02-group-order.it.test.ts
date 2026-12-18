import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer } from "../src/platform/process/server.ts";
import {
  createAccountDirectory,
  createAccountList,
  createAccountsServices,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import {
  createBudgetCategoryUsage,
  createBudgetServices,
  type BudgetServices,
} from "../src/modules/budget/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import {
  createBudgetTransactions,
  createTransactionLookup,
  createTransactionsServices,
} from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-02@PoC FR 26 (owner decision 2026-12-17), the server part: rename and reorder the groups of the budget, through
 * the real API on a real PostgreSQL with the real categories, budget, accounts, transactions and categorization
 * modules. Every name is synthetic; the screens' menu items and the dialog are part 2 (web).
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-18";
const clock = { now: () => Date.parse(`${TODAY}T10:00:00Z`) };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;
let budgetServices: BudgetServices;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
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

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const directory = createCategoryDirectory({ db: db.databases.for("categories"), audit, newId: randomUUID });
  const lookup = createTransactionLookup(db.databases.for("transactions"));
  const fx = createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now });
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
          fx,
          audit,
          clock,
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({
            rates: officialDatedRates(createFxRates({ db: db.databases.for("fx-rates"), now: clock.now })),
            now: clock.now,
          }),
          audit,
          clock,
          newId: randomUUID,
          categories: directory,
          flags: fakeFlags(),
        }),
        categories: createCategoriesServices({
          audit,
          clock,
          newId: randomUUID,
          usage: [createBudgetCategoryUsage(db.databases.for("budget"), () => budgetServices)],
        }),
        categorization: createCategorizationServices({ transactions: lookup, categories: directory, audit }),
        budget: (budgetServices = createBudgetServices({
          planEnabled: async () => true,
          categories: directory,
          accounts: createAccountList(db.databases.for("accounts")),
          transactions: createBudgetTransactions(db.databases.for("transactions")),
          categorization: createTransactionCategories(db.databases.for("categorization")),
          fx,
          audit,
          clock,
          newId: randomUUID,
        })),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

interface Group {
  id: string;
  kind: "expense" | "income" | "service";
  name: string;
  systemKey: string | null;
  categories: { id: string; name: string }[];
}

async function tree(space: Space, principal: { role?: string } = {}): Promise<Group[]> {
  const res = await call(space, "GET", "/v1/categories", undefined, principal);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().groups as Group[];
}

async function group(space: Space, name: string): Promise<Group> {
  const found = (await tree(space)).find((g) => g.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

const names = (groups: { name: string }[]) => groups.map((g) => g.name);
const expenseNames = async (space: Space) => names((await tree(space)).filter((g) => g.kind === "expense"));
const rename = (space: Space, id: string, name: string, principal: { role?: string } = {}) =>
  call(space, "PATCH", `/v1/category-groups/${id}`, { name }, principal);
const reorder = (space: Space, groupIds: string[], principal: { role?: string; scoped?: boolean } = {}) =>
  call(space, "PUT", "/v1/category-groups/order", { groupIds }, principal);
const expenseIds = async (space: Space) =>
  (await tree(space)).filter((g) => g.kind === "expense").map((g) => g.id);

/** The budget's period screen: its groups in the order it shows them. */
async function periodGroupIds(space: Space, role?: string): Promise<string[]> {
  const res = await call(space, "GET", "/v1/budget/periods/2026-11", undefined, role ? { role } : {});
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().groups as { groupId: string | null }[]).map((g) => g.groupId!);
}

async function budgetWithLimits(space: Space, groupNames: string[]): Promise<string[]> {
  const limits = [];
  const ids: string[] = [];
  for (const name of groupNames) {
    const g = await group(space, name);
    ids.push(g.id);
    limits.push({ categoryId: g.categories[0]!.id, amount: { amount: "100.00", currency: "EUR" } });
  }
  const res = await call(space, "POST", "/v1/budget", { firstPeriod: "2026-11", limits });
  expect(res.statusCode, res.body).toBe(201);
  return ids;
}

const groupRows = async (householdId: string) =>
  (
    await db.owner.query(
      `SELECT id, name, position, version FROM categories.category_groups WHERE household_id = $1 ORDER BY id`,
      [householdId],
    )
  ).rows;

describe("BUD-02@PoC FR 26: rename a group", () => {
  it("BUD-02@PoC AC24: «Харчування» renamed «Їжа» — the tree and the budget's period show «Їжа»; its categories are the same", async () => {
    const space = await newSpace();
    const food = await group(space, "Харчування");
    await budgetWithLimits(space, ["Харчування", "Транспорт і авто"]);
    const res = await rename(space, food.id, "  Їжа  ");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: food.id, name: "Їжа", renamed: true });
    expect(res.json().categories.map((c: { id: string }) => c.id)).toEqual(food.categories.map((c) => c.id));
    const after = await group(space, "Їжа");
    expect(after.categories).toEqual(food.categories);
    // The budget shows the group by its id: the screen reads the name from the tree (the same row).
    expect(await periodGroupIds(space)).toContain(food.id);
    const entries = await db.owner.query(
      `SELECT changes FROM audit.entries WHERE household_id = $1 AND entity_type = 'categories.group' AND entity_id = $2 AND action = 'update'`,
      [space.householdId, food.id],
    );
    expect(entries.rowCount).toBe(1);
  });

  it("BUD-02@PoC AC25: «Харчування» renamed «Транспорт» (also «транспорт») is refused «Така назва вже існує»; the name does not change", async () => {
    const space = await newSpace();
    const food = await group(space, "Харчування");
    const before = await groupRows(space.householdId);
    for (const name of ["Транспорт і авто", "транспорт і авто"]) {
      const res = await rename(space, food.id, name);
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("CATEGORY_NAME_TAKEN");
    }
    expect(await groupRows(space.householdId)).toEqual(before);
  });

  it("BUD-02@PoC AC25: two requests at once to one name — one is renamed, the other gets the domain error, not 500", async () => {
    const space = await newSpace();
    const [food, transport] = [await group(space, "Харчування"), await group(space, "Транспорт і авто")];
    const both = await Promise.all([
      rename(space, food.id, "Спільна"),
      rename(space, transport.id, "Спільна"),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.statusCode === 409)!.json().code).toBe("CATEGORY_NAME_TAKEN");
  });

  it("BUD-02@PoC AC26: an empty or whitespace-only name is refused with the error at the field; the name does not change", async () => {
    const space = await newSpace();
    const food = await group(space, "Харчування");
    const before = await groupRows(space.householdId);
    for (const name of ["", "   ", "\t \u00a0"]) {
      const res = await rename(space, food.id, name);
      expect(res.statusCode).toBe(400);
      expect(res.json().errors).toEqual([{ in: "body", path: "name", issue: "invalid" }]);
    }
    expect(await groupRows(space.householdId)).toEqual(before);
  });

  it("BUD-02@PoC FR 26: another space's group id is «not found» (404), not forbidden; its group is not touched", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const theirs = await group(other, "Харчування");
    const before = await groupRows(other.householdId);
    const res = await rename(space, theirs.id, "Чужа");
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("NOT_FOUND");
    const moved = await reorder(space, [theirs.id]);
    expect(moved.statusCode).toBe(400);
    expect(await groupRows(other.householdId)).toEqual(before);
  });
});

describe("BUD-02@PoC FR 26: the order of the groups", () => {
  it("BUD-02@PoC AC27: «Дозвілля» first — the tree and the budget's period show «Дозвілля», «Харчування», «Транспорт»; after a new read the order is the same", async () => {
    const space = await newSpace();
    const [food, transport, fun] = [
      await group(space, "Харчування"),
      await group(space, "Транспорт і авто"),
      await group(space, "Відпочинок"),
    ];
    await budgetWithLimits(space, ["Харчування", "Транспорт і авто", "Відпочинок"]);
    const ids = (await expenseIds(space)).filter((id) => ![fun.id, food.id, transport.id].includes(id));
    const res = await reorder(space, [fun.id, food.id, transport.id, ...ids, "outside-plan"]);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().groups.map((g: { id: string }) => g.id)).toEqual((await tree(space)).map((g) => g.id));
    expect((await expenseNames(space)).slice(0, 3)).toEqual([fun.name, food.name, transport.name]);
    // «Поза планом» is not in the list of groups: it is shown after them; the period names the groups in the new order.
    expect(await periodGroupIds(space)).toEqual([fun.id, food.id, transport.id]);
    expect((await call(space, "GET", "/v1/budget/periods/2026-11")).json().outsidePlan).toBeDefined();
    const grid = await call(space, "GET", "/v1/budget/plan-grid");
    expect(grid.statusCode, grid.body).toBe(200);
    expect(
      grid
        .json()
        .expenses.groups.map((g: { groupId: string }) => g.groupId)
        .slice(0, 3),
    ).toEqual([fun.id, food.id, transport.id]);
  });

  it("BUD-02@PoC FR 26: the order is one for the space — the plan grid, the tree and a member of another role read the same; every move is an audit entry", async () => {
    const space = await newSpace();
    const food = await group(space, "Харчування");
    const ids = await budgetWithLimits(space, ["Харчування", "Транспорт і авто"]);
    const all = await expenseIds(space);
    const last = all[all.length - 1]!;
    const wanted = [last, ...all.slice(0, -1)];
    expect((await reorder(space, wanted)).statusCode).toBe(200);
    expect(await expenseIds(space)).toEqual(wanted);
    const viewer = await tree(space, { role: "viewer" });
    expect(viewer.filter((g) => g.kind === "expense").map((g) => g.id)).toEqual(wanted);
    const period = await periodGroupIds(space, "viewer");
    expect(period).toEqual(wanted.filter((id) => ids.includes(id)));
    const moved = await db.owner.query(
      `SELECT count(*)::int AS n FROM audit.entries WHERE household_id = $1 AND entity_type = 'categories.group' AND action = 'update'`,
      [space.householdId],
    );
    expect(moved.rows[0]!.n).toBe(all.length);
    expect(food.id).toBeDefined();
  });

  it("BUD-02@PoC FR 26: the groups of income and of expenses are ordered apart — a list of one type leaves the other as it was; a partial, doubled, mixed or empty list is refused", async () => {
    const space = await newSpace();
    const all = await tree(space);
    const income = all.filter((g) => g.kind === "income");
    const expense = all.filter((g) => g.kind === "expense");
    const before = await groupRows(space.householdId);
    for (const bad of [
      [],
      expense.slice(1).map((g) => g.id),
      [expense[0]!.id, ...expense.map((g) => g.id)],
      [income[0]!.id, ...expense.map((g) => g.id)],
      [randomUUID(), ...expense.slice(1).map((g) => g.id)],
    ]) {
      const res = await reorder(space, bad);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json().errors).toEqual([{ in: "body", path: "groupIds", issue: "invalid" }]);
    }
    expect(await groupRows(space.householdId)).toEqual(before);
    const flipped = [...income].reverse();
    expect(
      (
        await reorder(
          space,
          flipped.map((g) => g.id),
        )
      ).statusCode,
    ).toBe(200);
    const after = await tree(space);
    expect(after.filter((g) => g.kind === "income").map((g) => g.id)).toEqual(flipped.map((g) => g.id));
    expect(after.filter((g) => g.kind === "expense").map((g) => g.id)).toEqual(expense.map((g) => g.id));
  });

  it("BUD-02@PoC FR 26: a service group («Переказ і коригування») keeps its place — a list with it is refused", async () => {
    const space = await newSpace();
    const service = (await tree(space)).find((g) => g.kind === "service")!;
    const before = await groupRows(space.householdId);
    const res = await reorder(space, [service.id]);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("CATEGORY_SERVICE_FIXED");
    expect(await groupRows(space.householdId)).toEqual(before);
  });

  it("BUD-02@PoC FR 26: two reorders at once both succeed and leave one of the two orders, never a mix", async () => {
    const space = await newSpace();
    const all = await expenseIds(space);
    const up = [...all].reverse();
    const both = await Promise.all([reorder(space, up), reorder(space, all)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    const now = await expenseIds(space);
    expect([up, all]).toContainEqual(now);
    expect(new Set(now).size).toBe(all.length);
  });

  it("BUD-02@PoC FR 26: two reorders that wait on the same groups leave one whole order, never both half-applied", async () => {
    const space = await newSpace();
    const all = await expenseIds(space);
    expect(all.length).toBeGreaterThanOrEqual(4);
    const swapFirst = [all[1]!, all[0]!, ...all.slice(2)];
    const swapNext = [all[0]!, all[1]!, all[3]!, all[2]!, ...all.slice(4)];
    // Hold every group of the space, so both requests read the order before either writes unless the read locks.
    await db.owner.query("BEGIN");
    await db.owner.query(`SELECT id FROM categories.category_groups WHERE household_id = $1 FOR UPDATE`, [
      space.householdId,
    ]);
    const both = Promise.all([reorder(space, swapFirst), reorder(space, swapNext)]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await db.owner.query("COMMIT");
    expect((await both).map((r) => r.statusCode)).toEqual([200, 200]);
    expect([swapFirst, swapNext]).toContainEqual(await expenseIds(space));
  });

  it("BUD-02@PoC FR 26: a custom group created later takes the place after the groups of its type, and may be moved", async () => {
    const space = await newSpace();
    const created = await call(space, "POST", "/v1/category-groups", { name: "Хобі", kind: "expense" });
    expect(created.statusCode, created.body).toBe(201);
    const all = await expenseIds(space);
    expect(all[all.length - 1]).toBe(created.json().id);
    expect((await reorder(space, [all[all.length - 1]!, ...all.slice(0, -1)])).statusCode).toBe(200);
    expect((await expenseNames(space))[0]).toBe("Хобі");
  });
});

describe("BUD-02@PoC FR 26: «Поза планом»", () => {
  it("BUD-02@PoC AC28: «Харчування» after «Поза планом» is refused — nothing moves, «Поза планом» stays last", async () => {
    const space = await newSpace();
    const food = await group(space, "Харчування");
    await budgetWithLimits(space, ["Харчування", "Транспорт і авто"]);
    const all = await expenseIds(space);
    const rest = all.filter((id) => id !== food.id);
    const before = await groupRows(space.householdId);
    const periodBefore = await periodGroupIds(space);
    const res = await reorder(space, [...rest, "outside-plan", food.id]);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("GROUP_OUTSIDE_PLAN_FIXED");
    expect(await groupRows(space.householdId)).toEqual(before);
    expect(await periodGroupIds(space)).toEqual(periodBefore);
    expect((await call(space, "GET", "/v1/budget/periods/2026-11")).json().outsidePlan).toBeDefined();
  });

  it("BUD-02@PoC AC29: a direct request to rename or move «Поза планом» is refused; nothing is written", async () => {
    const space = await newSpace();
    const all = await expenseIds(space);
    const before = await groupRows(space.householdId);
    const renamed = await rename(space, "outside-plan", "Інше");
    expect(renamed.statusCode).toBe(409);
    expect(renamed.json().code).toBe("GROUP_OUTSIDE_PLAN_FIXED");
    for (const list of [
      ["outside-plan", ...all],
      ["outside-plan"],
      [all[0]!, "outside-plan", ...all.slice(1)],
    ]) {
      const moved = await reorder(space, list);
      expect(moved.statusCode, JSON.stringify(list)).toBe(409);
      expect(moved.json().code).toBe("GROUP_OUTSIDE_PLAN_FIXED");
    }
    expect(await groupRows(space.householdId)).toEqual(before);
  });
});

describe("BUD-02@PoC FR 26: who may change the groups", () => {
  it.each(["viewer", "advisor"])(
    "BUD-02@family AC31: a %s reads the groups in the order the Owner set but may neither rename nor reorder (403); nothing written",
    async (role) => {
      const space = await newSpace();
      const all = await expenseIds(space);
      const wanted = [...all].reverse();
      expect((await reorder(space, wanted)).statusCode).toBe(200);
      const before = await groupRows(space.householdId);
      const p = { role };
      expect((await tree(space, p)).filter((g) => g.kind === "expense").map((g) => g.id)).toEqual(wanted);
      const refused = [
        await rename(space, all[0]!, "Нова", p),
        await reorder(space, all, p),
        await rename(space, "outside-plan", "Нова", p),
      ];
      expect(refused.map((r) => r.statusCode)).toEqual([403, 403, 403]);
      expect(await groupRows(space.householdId)).toEqual(before);
    },
  );

  it("BUD-02@PoC FR 26: the roles that change categories (owner, editor) rename and reorder; a scoped member is refused", async () => {
    const space = await newSpace();
    const all = await expenseIds(space);
    expect((await rename(space, all[0]!, "Від редактора", { role: "editor" })).statusCode).toBe(200);
    expect((await reorder(space, [...all].reverse(), { role: "editor" })).statusCode).toBe(200);
    const before = await groupRows(space.householdId);
    const scoped = { role: "editor", scoped: true };
    expect((await rename(space, all[0]!, "Х", scoped)).statusCode).toBe(403);
    expect((await reorder(space, all, scoped)).statusCode).toBe(403);
    expect(await groupRows(space.householdId)).toEqual(before);
  });
});
