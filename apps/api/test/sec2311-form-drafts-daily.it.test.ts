import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { draftHasCardNumber } from "../src/modules/household/domain/form-drafts.ts";
import { schedulerDailyTasks } from "../src/wiring.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ACC-04@accounts FR 3 (security review of PR #2311): the scheduler's own task list, the one main.ts runs, removes the
 * expired drafts of every space. Synthetic data only.
 */
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 22, 10, 0, 0);
let db: RealModulesDatabase;

beforeAll(async () => {
  db = await setupRealModules(4);
});

afterAll(async () => {
  await db?.close();
});

describe("ACC-04@accounts FR 3: drafts and the daily tasks (security review of #2311)", () => {
  it("ACC-04@accounts FR 3: the scheduler's daily task removes the expired drafts of every space and keeps the live ones", async () => {
    const spaces = householdSpaces(db);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { householdId } = await spaces.ensureFirstSpace({
        accountId: randomUUID(),
        displayName: "Олена Чернеткова",
      });
      ids.push(householdId);
      for (const [key, expires] of [
        ["transaction.new", NOW],
        ["goal.new", NOW + 1],
      ] as const)
        await db.owner.query(
          `INSERT INTO household.space_form_drafts (household_id, account_id, form_key, sealed_payload, saved_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [householdId, randomUUID(), key, Buffer.alloc(40), new Date(expires - 7 * DAY), new Date(expires)],
        );
    }
    const task = schedulerDailyTasks({
      databases: db.databases,
      audit: createAuditLog(db.databases.for("audit")),
      spaces,
      now: () => NOW,
    }).find((x) => x.name === "household.form-drafts");
    expect(task).toBeDefined();
    await task!.run();
    const { rows } = await db.owner.query<{ household_id: string; form_key: string }>(
      `SELECT household_id, form_key FROM household.space_form_drafts`,
    );
    expect(rows.map((r) => r.household_id).sort()).toEqual([...ids].sort());
    expect(rows.every((r) => r.form_key === "goal.new")).toBe(true);
  });

  it("ACC-04@accounts FR 3: a full card number sent as a JSON number is refused too", () => {
    const digits = Number(["4111", "1111", "1111", "1111"].join(""));
    expect(draftHasCardNumber("account.new", { number: digits })).toBe(true);
  });
});
