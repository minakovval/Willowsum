import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { derivationsRun, spaceHistoryIds } from "../src/modules/categorization/adapters/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-21@main-flows G7 part 2 on a real PostgreSQL: the learning set's ids (FR 5) and the stored total of a rule (FR 7).
 * Every id is synthetic.
 */
let db: RealModulesDatabase;
const spaceOf = async () =>
  (await householdSpaces(db).ensureFirstSpace({ accountId: randomUUID(), displayName: "Олена Синтетична" }))
    .householdId;

beforeAll(async () => {
  db = await setupRealModules(2);
});
afterAll(async () => {
  await db?.close();
});

async function categorise(householdId: string, rows: readonly [string, string | null, string][]) {
  await db.databases.for("categorization").inHousehold(householdId, async (q) => {
    for (const [transactionId, categoryId, source] of rows)
      await q.query(
        `INSERT INTO transaction_categories (household_id, transaction_id, category_id, source) VALUES ($1, $2, $3, $4)`,
        [householdId, transactionId, categoryId, source],
      );
  });
}

describe("BUD-21@main-flows FR 5: the ids of the learning set", () => {
  it("BUD-21@main-flows FR 5: only the category «з файлу» of this space, in id order, paged by keyset", async () => {
    const mine = await spaceOf();
    const other = await spaceOf();
    const cat = randomUUID();
    const ids = Array.from({ length: 5 }, () => randomUUID()).sort();
    await categorise(mine, [
      [ids[0]!, cat, "file"],
      [ids[1]!, cat, "manual"],
      [ids[2]!, cat, "file"],
      [ids[3]!, null, "none"],
      [ids[4]!, cat, "file"],
    ]);
    await categorise(other, [[randomUUID(), cat, "file"]]);
    const read = spaceHistoryIds(db.databases.for("categorization"));
    const first = await read(mine, null, 2);
    const second = await read(mine, first[1]!.transactionId, 2);
    expect([...first, ...second].map((r) => r.transactionId)).toEqual([ids[0], ids[2], ids[4]]);
    expect(second).toHaveLength(1);
  });
});

describe("BUD-21@main-flows FR 7: the stored total of a rule", () => {
  it("BUD-21@main-flows FR 7: a suggestion's totals per currency come back as written; an older row has none", async () => {
    const householdId = await spaceOf();
    const run = derivationsRun(db.databases.for("categorization"));
    const batchId = randomUUID();
    const id = randomUUID();
    const categoryId = randomUUID();
    const base = {
      kind: "confident" as const,
      conditions: [],
      categoryId,
      matched: 5,
      agreeing: 5,
      since: null,
      tags: [],
      rows: [1],
      exceptions: [],
      mcc: null,
    };
    await run(householdId, async (tx) => {
      await tx.insertRun(householdId, {
        id,
        batchId,
        actorAccountId: randomUUID(),
        status: "running",
        count: 5,
        processed: 0,
        createdAt: Date.now(),
        endedAt: null,
      });
      await tx.finish(
        householdId,
        id,
        "completed",
        [
          {
            ...base,
            totals: [
              { currency: "EUR", amount: "1.20" },
              { currency: "UAH", amount: "1234.50" },
            ],
          },
        ],
        Date.now(),
      );
    });
    // A suggestion written by the code before the column (its INSERT lists no totals).
    await db.databases.for("categorization").inHousehold(householdId, (q) =>
      q.query(
        `INSERT INTO history_suggestions (household_id, derivation_id, ordinal, kind, conditions, category_id, matched,
                                          agreeing, tags, evidence_rows, exception_rows)
         VALUES ($1, $2, 2, 'confident', '[]'::jsonb, $3, 3, 3, '{}', '{}', '{}')`,
        [householdId, id, categoryId],
      ),
    );
    const stored = await run(householdId, (tx) => tx.suggestions(householdId, id));
    expect(stored.map((s) => s.totals)).toEqual([
      [
        { currency: "EUR", amount: "1.20" },
        { currency: "UAH", amount: "1234.50" },
      ],
      [],
    ]);
  });
});
