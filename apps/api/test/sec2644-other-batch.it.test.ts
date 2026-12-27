import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { batchesTx } from "../src/modules/import-sessions/adapters/db/store.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** Security review of #2644 (ENG-08@engine FR 6): a file answered under another batch's id. Everything is invented. */
const AT = new Date("2026-11-20T10:00:00Z");
let db: RealModulesDatabase;
beforeAll(async () => {
  db = await setupRealModules(3);
});
afterAll(async () => {
  await db?.close();
});

describe("ENG-08@engine FR 6: answers are kept only under the file's own batch", () => {
  it("ENG-08@engine FR 6: another batch of the space does not overwrite a file's kept answers", async () => {
    const actor = randomUUID();
    const { householdId } = await householdSpaces(db).ensureFirstSpace({
      accountId: actor,
      displayName: "Synthetic",
    });
    const [own, other, file] = [randomUUID(), randomUUID(), randomUUID()];
    const imports = db.databases.for("import-sessions");
    await imports.inHousehold(householdId, async (q) => {
      for (const [id, creator] of [
        [own, actor],
        [other, randomUUID()],
      ])
        await q.query(
          `INSERT INTO batches (household_id, id, state, created_by, version, created_at, last_action_at)
           VALUES ($1, $2, 'parsed', $3, 1, $4, $4)`,
          [householdId, id, creator, AT],
        );
      await q.query(
        `INSERT INTO batch_files (household_id, id, batch_id, position, file_name, rejection_code)
         VALUES ($1, $2, $3, 1, 'synthetic.csv', 'UNSUPPORTED_FORMAT')`,
        [householdId, file, own],
      );
    });
    const save = (batch: string, byte: number) =>
      imports.inHousehold(householdId, (q) =>
        batchesTx(q).saveEngineAnswers(batch, file, new Uint8Array([byte]), AT),
      );
    await save(own, 1);
    await save(other, 2).catch(() => undefined);
    const kept = await imports.inHousehold(householdId, (q) => batchesTx(q).engineAnswers(file));
    expect([...kept!]).toEqual([1]);
  });
});
