import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSmokeAccounts } from "../src/modules/identity/index.ts";
import type { HouseholdFreeDatabase } from "../src/platform/http/route.ts";
import { apiDir, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * CICD-05@cloud FR 4, security review of #2225: the smoke account command on a real PostgreSQL never takes over or
 * changes an account a person made, also when the sign-up wins the race, and its mark opens nothing.
 */
const PASSWORD = `synthetic-${randomBytes(12).toString("hex")}`;
const NAME = "Перевірка випуску";
let db: RealModulesDatabase;

const accounts = (wrap: (d: HouseholdFreeDatabase) => HouseholdFreeDatabase = (d) => d) =>
  createSmokeAccounts({
    db: wrap(db.databases.for("identity")),
    audit: createAuditLog(db.databases.for("audit")),
  });
const row = async (email: string) =>
  (
    await db.owner.query<{ row: string }>(
      `SELECT a::text AS row FROM identity.accounts a WHERE email_normalized = $1`,
      [email],
    )
  ).rows.map((r) => r.row);

beforeAll(async () => {
  db = await setupRealModules(4);
}, 120_000);
afterAll(async () => {
  await db?.close();
});

describe("CICD-05@cloud FR 4: the smoke account never takes a person's account", () => {
  it("CICD-05@cloud FR 4: a sign-up that commits between the look-up and the insert keeps its row unchanged", async () => {
    const email = "race@example.invalid";
    let before: string[] = [];
    let transactions = 0;
    const result = await accounts((real) => ({
      ...real,
      transaction: async (work) => {
        if (++transactions === 2) {
          await db.owner.query(
            `INSERT INTO identity.accounts (email, email_normalized, display_name, password_hash)
             VALUES ($1, $1, 'Стороння Людина', '$argon2id$synthetic')`,
            [email],
          );
          before = await row(email);
        }
        return real.transaction(work);
      },
    })).ensure({ email, password: PASSWORD, displayName: NAME });
    expect(result).toEqual({ kind: "refused", reason: "not-ours" });
    expect(before).toHaveLength(1);
    expect(await row(email)).toEqual(before);
  });

  it("CICD-05@cloud FR 4: two runs at once make one account", async () => {
    const input = { email: "twice@example.invalid", password: PASSWORD, displayName: NAME };
    const [a, b] = await Promise.all([accounts().ensure(input), accounts().ensure(input)]);
    expect([a, b].map((r) => r.kind)).toEqual(["ready", "ready"]);
    expect([a, b].filter((r) => r.kind === "ready" && r.created)).toHaveLength(1);
    expect(await row(input.email)).toHaveLength(1);
  });

  it("CICD-05@cloud FR 4: a new address with a password or an address that sign-up refuses makes no account", async () => {
    for (const [email, password] of [
      ["weak@example.invalid", "qzx7"],
      ["not-an-address", PASSWORD],
    ] as const) {
      expect(await accounts().ensure({ email, password, displayName: NAME })).toEqual({
        kind: "refused",
        reason: "invalid",
      });
      expect(await row(email)).toEqual([]);
    }
  });

  it("CICD-05@cloud FR 4: only the command's own store reads or writes the mark, so sign-in, limits and permissions cannot depend on it", () => {
    const src = join(apiDir, "src");
    const users = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(ts|sql)$/.test(f) && !f.endsWith(".test.ts"))
      .filter((f) => /release_check|releaseCheck/.test(readFileSync(join(src, f), "utf8")))
      .map((f) => relative(src, join(src, f)))
      .sort();
    expect(users).toEqual([
      "modules/identity/adapters/db/migrations/0009_smoke_account.sql",
      "modules/identity/adapters/db/smoke-account.ts",
      "modules/identity/application/smoke-account.ts",
    ]);
  });
});
