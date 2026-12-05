import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSpaceTodays, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** sec1233 (ARC-03@PoC FR 7): today(space) reads only the asked space's zone; an unknown space is an error, not a default. */
const MOMENT = Date.parse("2026-10-20T22:30:00Z");
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;

beforeAll(async () => {
  db = await setupRealModules(2);
  spaces = householdSpaces(db);
});
afterAll(async () => {
  await db?.close();
});

const newSpace = async (timeZone: string) =>
  (await spaces.ensureFirstSpace({ accountId: randomUUID(), displayName: "Ганна Синтетична", timeZone }))
    .householdId;

describe("sec1233: createSpaceTodays", () => {
  it("each space gets the date of its own zone, never another space's", async () => {
    const la = await newSpace("America/Los_Angeles");
    const kyiv = await newSpace("Europe/Kyiv");
    const todays = createSpaceTodays(db.databases.for("household"), () => MOMENT);
    expect(await todays.today(la)).toBe("2026-10-20");
    expect(await todays.today(kyiv)).toBe("2026-10-21");
  });

  it("an unknown space rejects (no default zone, no other space's zone)", async () => {
    await newSpace("America/Los_Angeles");
    const todays = createSpaceTodays(db.databases.for("household"), () => MOMENT);
    await expect(todays.today(randomUUID())).rejects.toThrow("no such space");
  });
});
