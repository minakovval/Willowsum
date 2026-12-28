import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesAccountMemory,
  FORMATS_PER_ACCOUNT,
  type Confirmed,
  type FileTable,
  type ImportRecipesAccountMemory,
} from "../src/modules/import-recipes/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** Security review of #2689: guards of account memory (ENG-09@engine) no other test holds. Every value is synthetic. */
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let keys: SpaceKeys;
let memory: ImportRecipesAccountMemory;
let now = Date.parse("2026-12-28T10:00:00Z");

beforeAll(async () => {
  // Four connections: with the default two a space's transactions run one by one and hide a missing lock.
  db = await setupRealModules(4);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  memory = createImportRecipesAccountMemory({
    db: db.databases.for("import-recipes"),
    keys,
    audit,
    clock: { now: () => (now += 1000) },
    newId: randomUUID,
  });
}, 120_000);

afterAll(async () => {
  await db?.close();
});

async function newSpace() {
  const actor = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId: actor,
    displayName: "Олена Синтетична",
  });
  return { actor, householdId, account: randomUUID() };
}

const look = { type: null, dateOrder: null, decimalMark: null, signNotation: null } as const;
const table = (...headers: string[]): FileTable => ({
  headed: true,
  columns: headers.map((header) => ({ header, look })),
});
const confirmed = (t: FileTable, word = "Completed"): Confirmed => ({
  table: t,
  fields: { states: { ground: "person", value: [{ value: word, meaning: "passed" }], columns: [1] } },
});
const T = table("Секретна колонка", "Інша колонка", "Ще колонка");

type Space = Awaited<ReturnType<typeof newSpace>>;
const remember = (s: Space, c: Confirmed, source: string = randomUUID(), account = s.account) =>
  memory.remember(s.householdId, account, s.actor, source, c);

async function rows(sql: string, ...values: unknown[]): Promise<Record<string, unknown>[]> {
  return (await db.owner.query(sql, values)).rows;
}

const formatsOf = (s: Space, account: string) =>
  rows(
    `SELECT number FROM import_recipes.account_formats WHERE household_id = $1 AND account_id = $2`,
    s.householdId,
    account,
  );

describe("ENG-09 account memory guards", () => {
  it("account memory, ENG-09 requirement FR-1 and FR-5: another account of the space is neither read, counted nor erased", async () => {
    const s = await newSpace();
    const other = randomUUID();
    const source = randomUUID();
    await remember(s, confirmed(T), source);
    // The other account starts from nothing: its own «Формат 1», and the source of the first is no repeat here.
    expect(await remember(s, confirmed(T), source, other)).toMatchObject({ kind: "new", number: 1 });
    for (const account of [s.account, other])
      expect(await memory.find(s.householdId, account, T)).toMatchObject({ number: 1, version: 1 });
    expect(await memory.forget(s.householdId, other, s.actor)).toBe(1);
    expect(await formatsOf(s, s.account)).toHaveLength(1);
    expect(await memory.find(s.householdId, s.account, T)).toMatchObject({ version: 1 });
  });

  it("account memory, ENG-09 requirement FR-5: confirmations at once wait for each other", async () => {
    const s = await newSpace();
    await remember(s, confirmed(T, "Zero"));
    const done = await Promise.all(["One", "Two", "Three"].map((word) => remember(s, confirmed(T, word))));
    expect(done.map((d) => d.version).sort()).toEqual([2, 3, 4]);
    const found = await memory.find(s.householdId, s.account, T);
    expect((found!.recall.states as { value: unknown[] }).value).toHaveLength(4);
  });

  it("account memory, ENG-09 requirement FR-1: sealed content does not open as another version", async () => {
    const s = await newSpace();
    await remember(s, confirmed(T, "One"));
    await remember(s, confirmed(T, "Two"));
    await db.owner.query(
      `UPDATE import_recipes.account_format_versions v SET content_sealed = o.content_sealed
         FROM import_recipes.account_format_versions o
        WHERE v.household_id = $1 AND o.household_id = $1 AND v.version = 2 AND o.version = 1`,
      [s.householdId],
    );
    await expect(memory.find(s.householdId, s.account, T)).rejects.toMatchObject({
      code: "SEALED_VALUE_INVALID",
    });
  });

  it("account memory, ENG-09 requirement FR-14: with the audit log down the entry waits in the queue", async () => {
    const s = await newSpace();
    const down = createImportRecipesAccountMemory({
      db: db.databases.for("import-recipes"),
      keys,
      audit: { record: () => Promise.reject(new Error("down")) },
      clock: { now: () => (now += 1000) },
      newId: randomUUID,
    });
    await down.remember(s.householdId, s.account, s.actor, randomUUID(), confirmed(T));
    await down.forget(s.householdId, s.account, s.actor);
    const jobs = await rows(`SELECT payload FROM import_recipes.jobs WHERE household_id = $1`, s.householdId);
    expect(jobs.map((j) => (j.payload as { action: string }).action).sort()).toEqual(["create", "delete"]);
  });

  it("account memory, ENG-09 requirement FR-14: a format that falls out over the ceiling is in the audit", async () => {
    const s = await newSpace();
    for (let i = 0; i <= FORMATS_PER_ACCOUNT; i++)
      await remember(s, confirmed(table(`only ${"x".repeat(i)}`)));
    const gone = await rows(
      `SELECT 1 FROM audit.entries WHERE household_id = $1 AND action = 'delete'
          AND entity_type = 'import-recipes.account-format'`,
      s.householdId,
    );
    expect(gone).toHaveLength(1);
  }, 60_000);
});
