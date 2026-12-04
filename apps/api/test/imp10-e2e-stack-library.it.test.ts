import pg from "pg";
import { describe, expect, it } from "vitest";
import { HOLDER_PID_ENV, LOCK_DATABASE, LOCK_NAME } from "../../../tools/test-guards/cluster-lock.mjs";
import { readTemplateSources } from "../scripts/lib/import-library.ts";
import { LOCK_HOLDER_SQL } from "../scripts/lib/local-dev.ts";
import { startE2eApi } from "./e2e-support.ts";

/**
 * #1124, #1125 (acceptance pass #1122, S2): the end-to-end stack stands for the deployed app (NFR-07), but it never
 * ran the deploy's library load (IMP-10@PoC FR 3: «завантажуються в бібліотеку ідемпотентним скриптом під час
 * розгортання»). With an empty library no bank template was matched (AC10), the engine read each statement alone:
 * Raiffeisen's «Обороти» row became a rejected operation (110 rows against 109) and Revolut's REVERTED rows were
 * imported as expenses (142 operations, the balance 58,00 € short). The stack now loads the library after the
 * migrations, before its API and worker start.
 */
describe("IMP-10@PoC AC10: the end-to-end stack holds the library as a deployed app does (#1124, #1125)", () => {
  it("IMP-10@PoC AC10: once the stack is up, every template file of the repository is in the library, published as its file says", async () => {
    // This integration run holds the cluster lock already (the integration config's globalSetup in CI, `pnpm db:test
    // run` locally): name its session, or startE2eApi waits for a lock the run releases only after this test.
    const admin = new pg.Client({ connectionString: process.env["DATABASE_URL"] });
    await admin.connect();
    const holder = await admin
      .query<{ pid: number }>(LOCK_HOLDER_SQL, [LOCK_NAME, LOCK_DATABASE])
      .finally(() => admin.end());
    const before = process.env[HOLDER_PID_ENV];
    process.env[HOLDER_PID_ENV] = String(holder.rows[0]?.pid ?? before ?? "");
    const api = await startE2eApi("http://localhost:5173").finally(() => {
      if (before === undefined) delete process.env[HOLDER_PID_ENV];
      else process.env[HOLDER_PID_ENV] = before;
    });
    try {
      const owner = new pg.Client({ connectionString: api.databaseUrl });
      await owner.connect();
      try {
        const { rows } = await owner.query<{
          key: string;
          version: number;
          state: string;
          auto_apply: boolean;
        }>("SELECT key, version, state, auto_apply FROM import_recipes.library_templates ORDER BY key");
        const files = readTemplateSources()
          .map(
            (s) => JSON.parse(s.text) as { key: string; version: number; status: string; autoApply: boolean },
          )
          .sort((a, b) => a.key.localeCompare(b.key));
        expect(rows.map((r) => [r.key, r.version, r.state, r.auto_apply])).toEqual(
          files.map((f) => [f.key, f.version, f.status, f.autoApply]),
        );
        for (const key of ["raiffeisen-ua.account.csv", "revolut.account.csv"])
          expect(rows.find((r) => r.key === key)?.state, key).toBe("published");
      } finally {
        await owner.end();
      }
    } finally {
      await api.stop();
    }
  }, 120_000);
});
