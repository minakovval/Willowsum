import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localErasureLog } from "../src/platform/adapters/erasure-log/index.ts";
import { erasureRoleName } from "../src/platform/modules/rules.ts";
import { personWithSpace, rowCount } from "./erasure-helpers.ts";
import { apiDir, realModules, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of PR #2531 (NFR-16@cloud FR 9): the output of the owner's script when the database refuses or the
 * connection string is malformed, and a re-application that stops part-way. Synthetic values, made at run time.
 */
const run = promisify(execFile);
let db: RealModulesDatabase;
let dir: string;
beforeAll(async () => {
  db = await setupRealModules(2);
  dir = mkdtempSync(path.join(tmpdir(), "ws-sec2531-"));
});
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await db?.close();
});

async function reapply(databaseUrl = db.url): Promise<{ code: number; stdout: string; stderr: string }> {
  const url = new URL(db.url);
  const password = new URL(db.context.connectionString!).password;
  const env = {
    PATH: process.env["PATH"],
    DATABASE_URL: databaseUrl,
    WS_DB_HOST: url.hostname,
    WS_DB_PORT: url.port || "5432",
    WS_DB_NAME: url.pathname.slice(1),
    WS_DB_SSL: "false",
    WS_DB_PROBE_PASSWORD: password,
    WS_DB_CONTEXT_PASSWORD: password,
    ...Object.fromEntries(
      realModules.map((m) => [`WS_DB_PASSWORD_${m.replaceAll("-", "_").toUpperCase()}`, password]),
    ),
    WS_ERASURE_LOG_DIR: dir,
  };
  return run(process.execPath, [path.join(apiDir, "scripts/erasure.ts"), "reapply"], {
    cwd: apiDir,
    env,
  }).then(
    (done) => ({ code: 0, ...done }),
    (error: unknown) => error as { code: number; stdout: string; stderr: string },
  );
}

describe("NFR-16@cloud FR 9 (security): the owner's reapply", () => {
  it("NFR-16@cloud FR 9: a database error that quotes a value stops the run without the value; the repeat erases the restored person and no one else", async () => {
    const person = await personWithSpace(db, "sec-restored");
    const neighbour = await personWithSpace(db, "sec-neighbour");
    const before = await rowCount(db, neighbour.householdId);
    expect(await rowCount(db, person.householdId)).toBeGreaterThan(0);
    // The state after a restore: the log says «completed», the database still holds the person.
    const ids = { requestId: randomUUID(), accountId: person.accountId, householdIds: [person.householdId] };
    const at = new Date().toISOString();
    const log = localErasureLog({ dir });
    await log.append({ kind: "requested", ...ids, at, dueAt: at });
    await log.append({ kind: "completed", ...ids, at });

    const canary = `canary-${randomUUID()}@example.test`;
    await db.owner.query(
      `CREATE FUNCTION public.sec2531() RETURNS trigger LANGUAGE plpgsql AS
         $f$ BEGIN RAISE EXCEPTION 'value ${canary}' USING ERRCODE = '23505', DETAIL = '${canary}'; END $f$`,
    );
    await db.owner.query(
      `CREATE TRIGGER sec2531 BEFORE DELETE ON ledger.postings FOR EACH STATEMENT EXECUTE FUNCTION public.sec2531()`,
    );
    const failed = await reapply();
    await db.owner.query(`DROP TRIGGER sec2531 ON ledger.postings`);
    await db.owner.query(`DROP FUNCTION public.sec2531()`);
    expect(failed.code).toBe(1);
    expect(failed.stdout).toBe("");
    expect(failed.stderr).toContain("(23505)");
    expect(failed.stderr).toContain("reapply NOT completed");
    expect(failed.stderr).not.toContain(canary);
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1) AND rolcanlogin`,
      [realModules.map(erasureRoleName)],
    );
    expect(rows[0]!.n).toBe(0);

    const again = await reapply();
    expect(JSON.parse(again.stdout)).toEqual({ reapplied: 1 });
    expect(await rowCount(db, person.householdId)).toBe(0);
    expect(await rowCount(db, neighbour.householdId)).toBe(before);
  });

  it("NFR-16@cloud FR 9: a malformed or unreachable DATABASE_URL never prints a part of the password", async () => {
    const canary = `synthetic${randomUUID().slice(0, 8)}`;
    // An unescaped «/» in the password ends the host there: a bad port, or the password's digits as a port.
    for (const secret of [`${canary}/x`, `1/${canary}`, `%zz${canary}`, `${canary}%ff`]) {
      const failed = await reapply(`postgres://ws_migrate:${secret}@127.0.0.1:1/x`);
      expect(failed.code, secret).toBe(1);
      expect(failed.stdout + failed.stderr, secret).not.toContain(canary);
    }
  });
});
