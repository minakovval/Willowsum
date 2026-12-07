import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuditErasure } from "../src/modules/audit/index.ts";
import { createLedgerErasure } from "../src/modules/ledger/index.ts";
import { personWithSpace, rowCount, withTestErasureDatabases } from "./erasure-helpers.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-15@PoC FR 11 and criterion «Незмінність журналів» (0 successful changes of the journal and the audit log)
 * on a real PostgreSQL: UPDATE, DELETE and TRUNCATE are refused by the database for the module role, the owner of
 * the tables and the superuser alike; the only deletion is the erasure of a whole space. Synthetic data.
 */
let db: RealModulesDatabase;

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code ?? "error",
  );

beforeAll(async () => {
  db = await setupRealModules(3);
});

afterAll(async () => {
  await db?.close();
});

const JOURNALS = ["ledger.entries", "ledger.postings", "audit.entries"] as const;

describe("NFR-15@PoC FR 11: the journal and the audit log are protected from change and removal in the database", () => {
  it("NFR-15@PoC FR 11: UPDATE, DELETE and TRUNCATE on the entries and postings of the journal and on the audit entries are refused to the superuser", async () => {
    const person = await personWithSpace(db, "journals");
    const before = await rowCount(db, person.householdId);
    for (const table of JOURNALS) {
      const rows = await db.owner.query(`SELECT 1 FROM ${table} WHERE household_id = $1`, [
        person.householdId,
      ]);
      expect(rows.rowCount, table).toBeGreaterThan(0);
      expect(
        await code(db.owner.query(`UPDATE ${table} SET household_id = household_id`)),
        `${table} UPDATE`,
      ).toBe("42501");
      expect(
        await code(db.owner.query(`DELETE FROM ${table} WHERE household_id = $1`, [person.householdId])),
        `${table} DELETE`,
      ).toBe("42501");
      // Refused either by the privilege (42501) or, for a table other tables point to, as not supported (0A000).
      expect(["42501", "0A000"], `${table} TRUNCATE`).toContain(
        await code(db.owner.query(`TRUNCATE ${table}`)),
      );
    }
    expect(await rowCount(db, person.householdId)).toBe(before);
  });

  it("NFR-15@PoC FR 11: the module's own role, bound to the space, cannot change or remove its journal rows either", async () => {
    const person = await personWithSpace(db, "module-role");
    const before = await rowCount(db, person.householdId);
    const run = (module: "ledger" | "audit", sql: string) =>
      code(db.databases.for(module).inHousehold(person.householdId, (q) => q.query(sql)));
    expect({
      ledgerUpdate: await run("ledger", `UPDATE postings SET seq = seq`),
      ledgerDelete: await run("ledger", `DELETE FROM entries`),
      auditUpdate: await run("audit", `UPDATE entries SET action = 'update'`),
      auditDelete: await run("audit", `DELETE FROM entries`),
    }).toEqual({
      ledgerUpdate: "42501",
      ledgerDelete: "42501",
      auditUpdate: "42501",
      auditDelete: "42501",
    });
    expect(await rowCount(db, person.householdId)).toBe(before);
  });

  it("NFR-15@PoC FR 11: audit entries are deleted only within the final erasure of the whole space — the other space keeps its entries", async () => {
    const mine = await personWithSpace(db, "erased");
    const other = await personWithSpace(db, "kept");
    const otherBefore = await rowCount(db, other.householdId);
    expect(otherBefore).toBeGreaterThan(0);
    const result = await withTestErasureDatabases(db, async (era) => ({
      ledger: await createLedgerErasure(era.for("ledger")).eraseHousehold(mine.householdId),
      audit: await createAuditErasure(era.for("audit")).eraseHousehold(mine.householdId),
    }));
    expect(result.audit.entries).toBeGreaterThan(0);
    const left = await db.owner.query(
      `SELECT count(*)::int AS n FROM audit.entries WHERE household_id = $1`,
      [mine.householdId],
    );
    expect(left.rows[0]!.n).toBe(0);
    expect(await rowCount(db, other.householdId)).toBe(otherBefore);
  });
});
