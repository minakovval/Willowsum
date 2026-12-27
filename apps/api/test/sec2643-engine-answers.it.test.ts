import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EngineAnswers } from "../src/modules/file-parsers/index.ts";
import { createSpaceKeys, type SpaceKeys } from "../src/modules/household/index.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { batchesTx } from "../src/modules/import-sessions/adapters/db/store.ts";
import {
  answersPlain,
  engineAnswersPurpose,
} from "../src/modules/import-sessions/application/engine-answers.ts";
import {
  requestParse,
  storedAnswers,
  type ParseBatchesTx,
} from "../src/modules/import-sessions/application/parse.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** Security review of #2643 (ENG-08@engine FR 6): the kept answers on a real PostgreSQL. Everything is invented. */
const AT = new Date("2026-11-20T10:00:00Z");
const ANSWERS: EngineAnswers = { tables: { "1": { number: "comma", year: 2026 } } };
let db: RealModulesDatabase;
let keys: SpaceKeys;

beforeAll(async () => {
  db = await setupRealModules(3);
  keys = createSpaceKeys(
    db.databases.for("household"),
    createAuditLog(db.databases.for("audit")),
    localKeyManagement(),
  );
});
afterAll(async () => {
  await db?.close();
});

const inSpace =
  (householdId: string) =>
  <T>(work: (tx: ParseBatchesTx) => Promise<T>): Promise<T> =>
    db.databases.for("import-sessions").inHousehold(householdId, (q) => work(batchesTx(q)));
const ports = {
  open: (h: string, purpose: string, sealed: Uint8Array) => keys.openBytes(h, purpose, sealed),
};
/** The tables' answers kept with a file; undefined — none. */
const kept = async (householdId: string, fileId: string) =>
  (await inSpace(householdId)((tx) => storedAnswers(tx, ports, householdId, fileId))).tables;

/** A space with a batch of two files, the answers kept with both. */
async function answered(beside?: { readonly actor: string; readonly householdId: string }) {
  const actor = beside?.actor ?? randomUUID();
  const { householdId } =
    beside ?? (await householdSpaces(db).ensureFirstSpace({ accountId: actor, displayName: "Synthetic" }));
  const [batch, first, second] = [randomUUID(), randomUUID(), randomUUID()];
  await db.databases.for("import-sessions").inHousehold(householdId, async (q) => {
    await q.query(
      `INSERT INTO batches (household_id, id, state, created_by, version, created_at, last_action_at)
       VALUES ($1, $2, 'parsed', $3, 1, $4, $4)`,
      [householdId, batch, actor, AT],
    );
  });
  for (const [i, id] of [first, second].entries()) {
    const sealed = await keys.sealBytes(householdId, engineAnswersPurpose(id), answersPlain(ANSWERS));
    await inSpace(householdId)(async (tx) => {
      await tx.insertFile({
        id,
        batchId: batch,
        position: i + 1,
        fileName: "synthetic.csv",
        fileId: randomUUID(),
        format: "csv",
        sizeBytes: 10,
        rejectionCode: null,
        contentSha256: String(i).repeat(64),
        createdAt: AT,
      } as never);
      await tx.saveEngineAnswers(batch, id, sealed, AT);
    });
  }
  return { actor, householdId, batch, first, second };
}
const parse = (s: Awaited<ReturnType<typeof answered>>, files: string[]) =>
  inSpace(s.householdId)((tx) =>
    requestParse(
      { newId: randomUUID, now: () => AT, engineVersion: "27" } as never,
      tx,
      s.actor,
      s.batch,
      files.map((fileId) => ({ fileId })),
    ),
  );

describe("ENG-08@engine FR 6: the answers kept with a file", () => {
  it("ENG-08@engine FR 6: they open for their own file and space only", async () => {
    const [mine, other] = [await answered(), await answered()];
    await expect(kept(mine.householdId, mine.first)).resolves.toEqual(ANSWERS.tables);
    // Another space sees no row, not a refusal.
    await expect(kept(other.householdId, mine.first)).resolves.toBeUndefined();
    const sealed = (await inSpace(mine.householdId)((tx) => tx.engineAnswers(mine.first)))!;
    expect(Buffer.from(sealed).toString("utf8")).not.toContain("comma");
    // The bytes of one file laid under another do not open.
    await inSpace(mine.householdId)((tx) => tx.saveEngineAnswers(mine.batch, mine.second, sealed, AT));
    await expect(kept(mine.householdId, mine.second)).rejects.toMatchObject({ code: "SEALED_VALUE_INVALID" });
    // Another space cannot keep answers with this file.
    await expect(
      inSpace(other.householdId)((tx) => tx.saveEngineAnswers(mine.batch, mine.first, sealed, AT)),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("ENG-08@engine FR 6: a parse of a named file keeps them, of the whole batch deletes them", async () => {
    const [named, whole] = [await answered(), await answered()];
    // Another batch of the same space keeps its own.
    const other = await answered(whole);
    await parse(named, [named.first]);
    await expect(kept(named.householdId, named.first)).resolves.toEqual(ANSWERS.tables);
    await parse(whole, []);
    await expect(kept(whole.householdId, whole.first)).resolves.toBeUndefined();
    await expect(kept(whole.householdId, whole.second)).resolves.toBeUndefined();
    await expect(kept(other.householdId, other.first)).resolves.toEqual(ANSWERS.tables);
  });

  it("ENG-08@engine FR 6: they go with a removed file and with a deleted batch", async () => {
    const s = await answered();
    await inSpace(s.householdId)((tx) => tx.removeFile(s.batch, s.first));
    await expect(kept(s.householdId, s.first)).resolves.toBeUndefined();
    await expect(kept(s.householdId, s.second)).resolves.toEqual(ANSWERS.tables);
    await inSpace(s.householdId)(async (tx) => {
      await tx.markDeleting(s.batch, AT);
      await tx.dropBatch(s.batch);
    });
    await expect(kept(s.householdId, s.second)).resolves.toBeUndefined();
  });
});
