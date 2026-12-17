import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rulesTx } from "../src/modules/categorization/adapters/db/rules.ts";
import { applyRulesToNew, createRule, updateRule } from "../src/modules/categorization/application/rules.ts";
import type { RuleCondition } from "../src/modules/categorization/domain/rule.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-14@main-flows FR 1 (#1619) on a real PostgreSQL: the job of a new transaction does not reload the space's rules
 * for every transaction, so the prepared «одне з» values of a rule are shared by the transactions of an import. Every
 * id, name and value is synthetic.
 */
let db: RealModulesDatabase;
const accountId = randomUUID();

beforeAll(async () => {
  db = await setupRealModules(2);
});
afterAll(async () => {
  await db?.close();
});

const space = async () =>
  (await householdSpaces(db).ensureFirstSpace({ accountId: randomUUID(), displayName: "Олена Синтетична" }))
    .householdId;

const oneOf = (...values: string[]): RuleCondition[] => [
  { field: "merchant", operator: "oneOf", values } as unknown as RuleCondition,
];

function inSpace<T>(householdId: string, work: (tx: ReturnType<typeof rulesTx>) => Promise<T>) {
  return db.databases.for("categorization").inHousehold(householdId, (q) => work(rulesTx(q)));
}

async function addRule(householdId: string, conditions: RuleCondition[]): Promise<string> {
  const id = randomUUID();
  const result = await inSpace(householdId, (tx) =>
    createRule(tx, {
      householdId,
      actorAccountId: accountId,
      id,
      fields: { conditions, accountIds: [], categoryId: randomUUID(), enabled: true, tags: [] },
    }),
  );
  expect(result.kind).toBe("ok");
  return id;
}

/** The statements that read the rules' content (not the digest) over `jobs` jobs of new transactions. */
async function loadsOver(householdId: string, jobs: number) {
  let loads = 0;
  const seen: (readonly unknown[])[] = [];
  for (let i = 0; i < jobs; i++) {
    await db.databases.for("categorization").inHousehold(householdId, async (q) => {
      const counting = {
        ...q,
        query: ((text: string, values?: unknown[]) => {
          if (/SELECT id, position, conditions/.test(text)) loads++;
          return q.query(text, values);
        }) as typeof q.query,
      };
      seen.push(await rulesTx(counting).rulesForNew!(householdId));
    });
  }
  return { loads, seen };
}

describe("BUD-14@main-flows FR 1: the rules are loaded once for the transactions of an import (#1619)", () => {
  it("BUD-14@main-flows FR 1: 40 jobs of one space load the rules once and share the same rules", async () => {
    const householdId = await space();
    await addRule(householdId, oneOf("Сільпо", "АТБ", "Варус"));
    const { loads, seen } = await loadsOver(householdId, 40);
    expect(loads).toBe(1);
    expect(new Set(seen).size).toBe(1);
  });

  it("BUD-14@main-flows FR 1: a changed, added, switched-off or deleted rule is loaded again at once", async () => {
    const householdId = await space();
    const first = await addRule(householdId, oneOf("Сільпо", "АТБ"));
    await loadsOver(householdId, 2);

    const second = await addRule(householdId, oneOf("Уклон", "Болт"));
    let now = await loadsOver(householdId, 3);
    expect(now.loads).toBe(1);
    expect(now.seen[0]!.map((r) => (r as { id: string }).id)).toEqual([first, second]);

    await inSpace(householdId, (tx) =>
      updateRule(tx, {
        householdId,
        actorAccountId: accountId,
        id: first,
        fields: { conditions: oneOf("Сільпо", "АТБ", "Метро") },
      }),
    );
    now = await loadsOver(householdId, 3);
    expect(now.loads).toBe(1);
    expect(JSON.stringify(now.seen[0])).toContain("Метро");

    await db.databases
      .for("categorization")
      .inHousehold(householdId, (q) =>
        q.query(`DELETE FROM rules WHERE household_id = $1 AND id = $2`, [householdId, second]),
      );
    now = await loadsOver(householdId, 3);
    expect(now.loads).toBe(1);
    expect(now.seen[0]).toHaveLength(1);
  });

  it("BUD-14@main-flows FR 1: a space never sees the rules cached for another space", async () => {
    const a = await space();
    const b = await space();
    const ruleA = await addRule(a, oneOf("Сільпо", "АТБ"));
    await loadsOver(a, 2);
    const inB = await loadsOver(b, 2);
    expect(inB.seen[0]).toEqual([]);
    const ruleB = await addRule(b, oneOf("Сільпо", "АТБ"));
    const again = await loadsOver(b, 2);
    expect(again.seen[0]!.map((r) => (r as { id: string }).id)).toEqual([ruleB]);
    expect((await loadsOver(a, 1)).seen[0]!.map((r) => (r as { id: string }).id)).toEqual([ruleA]);
  });

  it("BUD-14@main-flows FR 1: a change that was rolled back is not served to the next job", async () => {
    const householdId = await space();
    const id = await addRule(householdId, oneOf("Сільпо", "АТБ"));
    await loadsOver(householdId, 1);
    await expect(
      db.databases.for("categorization").inHousehold(householdId, async (q) => {
        await q.query(
          `UPDATE rules SET conditions = $3::jsonb, version = version + 1 WHERE household_id = $1 AND id = $2`,
          [householdId, id, JSON.stringify(oneOf("Нове", "Інше"))],
        );
        await rulesTx(q).rulesForNew!(householdId);
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    const after = await loadsOver(householdId, 2);
    expect(JSON.stringify(after.seen[0])).toContain("Сільпо");
    expect(JSON.stringify(after.seen[0])).not.toContain("Нове");
  });

  it("BUD-14@main-flows FR 1: applyRulesToNew reads the rules through the cache", async () => {
    // The unit-level proof: the function asks `rulesForNew` when the port has it, `rules` otherwise.
    const asked: string[] = [];
    const port = {
      rules: async () => (asked.push("rules"), []),
      rulesForNew: async () => (asked.push("rulesForNew"), []),
    };
    const deps = {
      inputs: {
        inputs: async (_h: string, ids: readonly string[]) =>
          new Map(ids.map((id) => [id, { id, eligible: true, createdAt: undefined }])),
      },
      names: { names: async () => new Map() },
    };
    const outcome = await applyRulesToNew(
      {} as never,
      port as never,
      deps as never,
      randomUUID(),
      randomUUID(),
    );
    expect(outcome).toBe("none");
    expect(asked).toEqual(["rulesForNew"]);
  });
});
describe("BUD-14@main-flows FR 1: the digest covers every field of the cached rules (security review #1848)", () => {
  it.each([
    ["conditions", `conditions = '[{"field":"merchant","operator":"equals","value":"Метро"}]'::jsonb`],
    ["enabled", `enabled = NOT enabled`],
    ["category", `category_id = gen_random_uuid()`],
    ["accounts", `account_ids = ARRAY[gen_random_uuid()]`],
    ["tags", `tags = ARRAY['синтетичний']`],
    ["origin", `origin = 'history'`],
    ["creation time", `created_at = created_at - interval '1 day'`],
  ])(
    "BUD-14@main-flows FR 1: a change of the %s with the version unchanged is loaded again at once",
    async (_field, set) => {
      const householdId = await space();
      await addRule(householdId, oneOf("Сільпо", "АТБ"));
      const before = await loadsOver(householdId, 1);
      await db.databases
        .for("categorization")
        .inHousehold(householdId, (q) =>
          q.query(`UPDATE rules SET ${set} WHERE household_id = $1`, [householdId]),
        );
      const after = await loadsOver(householdId, 1);
      expect(after.loads).toBe(1);
      expect(JSON.stringify(after.seen[0])).not.toBe(JSON.stringify(before.seen[0]));
    },
  );
});
