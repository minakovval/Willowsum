import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesAccountMemory,
  createImportRecipesErasure,
  FORMAT_VERSIONS_KEPT,
  FORMATS_PER_ACCOUNT,
  importRecipesResealPart,
  type Confirmed,
  type FileTable,
  type ImportRecipesAccountMemory,
} from "../src/modules/import-recipes/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** ENG-09@engine, part 1 (storage of account memory) on a real PostgreSQL. Every name and value is synthetic. */
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let keys: SpaceKeys;
let memory: ImportRecipesAccountMemory;
let now = Date.parse("2026-12-28T10:00:00Z");

beforeAll(async () => {
  // Four connections, so that a search runs beside a save.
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
const versionsOf = async (householdId: string) =>
  rows(`SELECT * FROM import_recipes.account_format_versions WHERE household_id = $1`, householdId);

describe("ENG-09 account memory storage", () => {
  it("account memory, ENG-09 requirement FR-1 and FR-5: remembers, recalls, versions, and a repeated source adds nothing", async () => {
    const s = await newSpace();
    const source = randomUUID();
    expect(await remember(s, confirmed(T), source)).toMatchObject({ kind: "new", number: 1, version: 1 });
    expect(await remember(s, confirmed(T, "Other"), source)).toMatchObject({ kind: "repeat", version: 1 });
    expect(await remember(s, confirmed(T))).toMatchObject({ kind: "same", version: 1 });
    const changed = table("Секретна колонка", "Інша колонка", "Ще колонка", "Kategorie");
    expect(await remember(s, confirmed(changed))).toMatchObject({ kind: "version", number: 1, version: 2 });
    // The old version still reads the old file; the old file confirmed again saves nothing.
    expect(await memory.find(s.householdId, s.account, T)).toMatchObject({
      version: 1,
      similarity: 1,
      changed: [],
    });
    expect(await memory.find(s.householdId, s.account, changed)).toMatchObject({ version: 2, similarity: 1 });
    expect(await remember(s, confirmed(T))).toMatchObject({ kind: "same", version: 1 });
    expect(await versionsOf(s.householdId)).toHaveLength(2);
    expect(await memory.find(s.householdId, s.account, table("x", "y"))).toBeNull();
    expect(await memory.find(s.householdId, randomUUID(), T)).toBeNull();
    expect(await remember(s, confirmed(table("x", "y")))).toMatchObject({ kind: "new", number: 2 });
  });

  it("account memory, ENG-09 requirement FR-5: the same look answered back the old way is a correction, not the old version", async () => {
    const s = await newSpace();
    const answer = (value: "as-marked" | "reversed"): Confirmed => ({
      table: T,
      fields: { direction: { ground: "person", value: { rule: value }, columns: [2] } },
    });
    await remember(s, answer("as-marked"));
    await remember(s, answer("reversed"));
    expect(await remember(s, answer("as-marked"))).toMatchObject({ kind: "version", version: 3 });
    expect((await memory.find(s.householdId, s.account, T))!.recall.direction).toMatchObject({
      value: { rule: "as-marked" },
    });
  });

  it("account memory, ENG-09 requirement FR-5: an older version of the same look does not hide a correction", async () => {
    const s = await newSpace();
    const changed = table("Секретна колонка", "Інша колонка", "Ще колонка", "Kategorie");
    const answer = (t: FileTable, value: "as-marked" | "reversed"): Confirmed => ({
      table: t,
      fields: { direction: { ground: "person", value: { rule: value }, columns: [2] } },
    });
    await remember(s, answer(T, "as-marked"));
    await remember(s, answer(T, "reversed"));
    await remember(s, answer(changed, "reversed"));
    expect(await remember(s, answer(T, "as-marked"))).toMatchObject({ kind: "version", version: 4 });
    expect((await memory.find(s.householdId, s.account, T))!.recall.direction).toMatchObject({
      value: { rule: "as-marked" },
    });
  });

  it("account memory, ENG-09 requirement FR-5, FR-13: a partly known look does not bring back a corrected answer", async () => {
    const dated = (dateOrder: "dmy" | "mdy" | null, ...headers: string[]): FileTable => ({
      headed: true,
      columns: headers.map((header, i) => ({
        header,
        look: { type: null, dateOrder: i === 0 ? dateOrder : null, decimalMark: null, signNotation: null },
      })),
    });
    const answer = (t: FileTable, value: "as-marked" | "reversed"): Confirmed => ({
      table: t,
      fields: { direction: { ground: "person", value: { rule: value }, columns: [2] } },
    });
    const partly = dated(null, "a", "b", "c");
    // The last version of these names may be of another look: the corrected one is between.
    for (const later of [[], [answer(dated("mdy", "a", "b", "c"), "as-marked")]]) {
      const s = await newSpace();
      await remember(s, answer(partly, "as-marked"));
      await remember(s, answer(dated("dmy", "a", "b", "c"), "reversed"));
      for (const c of later) await remember(s, c);
      await remember(s, answer(dated("dmy", "a", "b", "c", "d"), "reversed"));
      const file = later.length === 0 ? partly : dated("dmy", "a", "b", "c");
      expect((await memory.find(s.householdId, s.account, file))!.recall.direction).toMatchObject({
        value: { rule: "reversed" },
      });
    }
  });

  it("account memory, ENG-09 requirement FR-8: the open hashes of one table differ between accounts and spaces", async () => {
    const [a, b] = [await newSpace(), await newSpace()];
    await remember(a, confirmed(T));
    await remember({ ...a, account: randomUUID() }, confirmed(T));
    await remember({ ...b, account: a.account }, confirmed(T));
    const found = await rows(
      `SELECT names_key, look_key FROM import_recipes.account_format_versions WHERE household_id = ANY($1::uuid[])`,
      [a.householdId, b.householdId],
    );
    expect(found).toHaveLength(3);
    for (const key of ["names_key", "look_key"]) expect(new Set(found.map((r) => r[key])).size).toBe(3);
  });

  it("account memory, ENG-09 requirement FR-5: the words of an old look are built on, not those of another look", async () => {
    const s = await newSpace();
    const old = table("a", "b", "s");
    await remember(s, confirmed(old, "Completed"));
    await remember(s, confirmed(table("a", "b", "z"), "Other"));
    expect(await remember(s, confirmed(old, "Reverted"))).toMatchObject({ kind: "version", version: 3 });
    const states = (await memory.find(s.householdId, s.account, old))!.recall.states;
    expect((states as { value: { value: string }[] }).value.map((w) => w.value)).toEqual([
      "Completed",
      "Reverted",
    ]);
  });

  it("account memory, ENG-09 requirement FR-5: a search beside saves and forgets sees one whole state", async () => {
    const s = await newSpace();
    const busy = async () => {
      for (let i = 0; i < 8; i++) {
        await remember(s, confirmed(T, `w${i}`));
        await memory.forget(s.householdId, s.account, s.actor);
      }
    };
    let done = false;
    const writer = busy().finally(() => (done = true));
    while (!done) {
      const found = await memory.find(s.householdId, s.account, T);
      if (found) expect(found.recall.states).toBeDefined();
    }
    await writer;
  }, 60_000);

  it("account memory, ENG-09 requirement FR-5: a search opens only the newest version and the newest of the same look", async () => {
    const s = await newSpace();
    for (let i = 0; i < 6; i++) await remember(s, confirmed(T, `word ${i}`));
    await remember(s, confirmed(table("Секретна колонка", "Інша колонка", "Ще колонка", "Kategorie")));
    let opened = 0;
    const counting = createImportRecipesAccountMemory({
      db: db.databases.for("import-recipes"),
      keys: {
        sealBytes: (...a) => keys.sealBytes(...a),
        openBytes: (...a) => {
          opened += 1;
          return keys.openBytes(...a);
        },
      },
      audit,
      clock: { now: () => (now += 1000) },
      newId: randomUUID,
    });
    expect(await counting.find(s.householdId, s.account, T)).toMatchObject({ version: 6, similarity: 1 });
    expect(opened).toBe(2);
  });

  it("account memory, ENG-09 requirement FR-14: every audit entry names the account it is about", async () => {
    const s = await newSpace();
    await remember(s, confirmed(T, "One"));
    await remember(s, confirmed(T, "Two"));
    await memory.forget(s.householdId, s.account, s.actor);
    const entries = await rows(
      `SELECT * FROM audit.entries WHERE household_id = $1 AND entity_type = 'import-recipes.account-format'`,
      s.householdId,
    );
    expect(entries).toHaveLength(3);
    for (const entry of entries) expect(JSON.stringify(entry)).toContain(s.account);
  });

  it("account memory, part of ENG-09 criterion EC-2, FR-8: another space sees nothing, through the module and through the row policy", async () => {
    const a = await newSpace();
    const b = await newSpace();
    await remember(a, confirmed(T));
    expect(await memory.find(b.householdId, a.account, T)).toBeNull();
    expect(await memory.forget(b.householdId, a.account, b.actor)).toBe(0);
    const seen = await db.databases
      .for("import-recipes")
      .inHousehold(b.householdId, (q) =>
        q.query("SELECT 1 FROM account_formats UNION ALL SELECT 1 FROM account_format_versions"),
      );
    expect(seen.rows).toEqual([]);
  });

  it("account memory, ENG-09 requirement FR-5: two «apply» at once lose no version", async () => {
    const s = await newSpace();
    await remember(s, confirmed(T));
    const done = await Promise.all([remember(s, confirmed(T, "One")), remember(s, confirmed(T, "Two"))]);
    expect(done.map((d) => d.version).sort()).toEqual([2, 3]);
    const found = await memory.find(s.householdId, s.account, T);
    expect((found!.recall.states as { value: unknown[] }).value).toHaveLength(3);
  });

  it("account memory, ENG-09 requirement FR-5: 20 versions a format and 20 formats an account, the oldest confirmed goes", async () => {
    const s = await newSpace();
    for (let i = 0; i <= FORMAT_VERSIONS_KEPT; i++) await remember(s, confirmed(T, `word ${i}`));
    expect(await versionsOf(s.householdId)).toHaveLength(FORMAT_VERSIONS_KEPT);
    for (let i = 0; i < FORMATS_PER_ACCOUNT; i++)
      await remember(s, confirmed(table(`only ${"x".repeat(i)}`)));
    const formats = await rows(
      `SELECT number FROM import_recipes.account_formats WHERE household_id = $1 ORDER BY number`,
      s.householdId,
    );
    expect(formats).toHaveLength(FORMATS_PER_ACCOUNT);
    expect(formats[0]).toEqual({ number: 2 });
  }, 60_000);

  it("account memory, ENG-09 requirement FR-1 and FR-14: the database holds no column name or word openly; the audit no value", async () => {
    const s = await newSpace();
    await remember(s, confirmed(T, "Таємний стан"));
    const stored = JSON.stringify([
      await rows(`SELECT * FROM import_recipes.account_formats WHERE household_id = $1`, s.householdId),
      await rows(
        `SELECT *, encode(content_sealed, 'escape') AS raw FROM import_recipes.account_format_versions WHERE household_id = $1`,
        s.householdId,
      ),
      await rows(`SELECT * FROM import_recipes.jobs WHERE household_id = $1`, s.householdId),
    ]);
    expect(stored).not.toMatch(/колонка|Таємний/);
    expect(await memory.forget(s.householdId, s.account, s.actor)).toBe(1);
    expect(await versionsOf(s.householdId)).toEqual([]);
    const entries = await rows(
      `SELECT * FROM audit.entries WHERE household_id = $1 AND entity_type = 'import-recipes.account-format'`,
      s.householdId,
    );
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(entries)).not.toMatch(/колонка|Таємний/);
  });

  it("account memory, ENG-09 requirement FR-5: a space's memory is sealed again by the key rotation and erased with the space", async () => {
    const s = await newSpace();
    await remember(s, confirmed(T));
    const part = importRecipesResealPart(db.databases.for("import-recipes"));
    expect(await part.count(s.householdId)).toBe(1);
    const seen: string[] = [];
    const changed = await part.reseal(
      s.householdId,
      {
        field: () => null,
        bytes: (purpose, sealed) => {
          seen.push(purpose);
          return Buffer.from(sealed);
        },
      },
      10,
    );
    expect(changed).toBe(1);
    expect(seen[0]).toMatch(/^account-format:[0-9a-f-]{36}-1$/);
    await createImportRecipesErasure(db.databases.for("import-recipes")).eraseHousehold(s.householdId);
    expect(await versionsOf(s.householdId)).toEqual([]);
  });
});
