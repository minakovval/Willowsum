import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { FAKE_KEY_ID, startFakeOci, type FakeOci } from "../../platform/adapters/kms/fake-oci.ts";
import { ociVaultKeyManagement } from "../../platform/adapters/kms/index.ts";
import { createAuditLog } from "../audit/index.ts";
import { createHouseholdSpaces, createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "./index.ts";

/**
 * ARC-06@beta FR 3, CICD-12@cloud FR 7 on a real PostgreSQL and the fake Oracle cloud (no real cloud is called): the
 * space keys wrapped by the vault adapter are rewrapped by the daily task after the vault's key version rotates —
 * without downtime, each move in the space's log — and the old version can then be retired.
 */
let db: RealModulesDatabase;
let fake: FakeOci;
let spaces: HouseholdSpaces;
let keys: SpaceKeys;

beforeAll(async () => {
  db = await setupRealModules(5);
  fake = await startFakeOci();
  const kms = ociVaultKeyManagement({
    keyId: FAKE_KEY_ID,
    cryptoEndpoint: `${fake.base}/crypto`,
    managementEndpoint: `${fake.base}/mgmt`,
    imdsBase: `${fake.base}/imds`,
    authBase: () => `${fake.base}/auth`,
    now: () => new Date(fake.clock.now),
    policy: { timeoutMs: 5000, retry: { maxAttempts: 1 } },
  });
  const audit = createAuditLog(db.databases.for("audit"));
  spaces = createHouseholdSpaces(db.databases.for("household"), audit, kms);
  keys = createSpaceKeys(db.databases.for("household"), audit, kms);
}, 90_000);

afterAll(async () => {
  await fake?.close();
  await db?.close();
});

describe("ARC-06@beta FR 3: the daily rewrap follows a rotation of the vault's key version", () => {
  it("ARC-06@beta FR 3: after a rotation values still open; the daily task rewraps to the new version; then the old one can be retired", async () => {
    const { householdId } = await spaces.ensureFirstSpace({
      accountId: randomUUID(),
      displayName: "Олена Ротація",
    });
    const sealed = await keys.seal(householdId, "iban", "UA00 0000 0000 0000 0000 0000 0000 0");
    const row = async () =>
      (
        await db.owner.query<{ master_key_version: string; wrapped_key: string }>(
          `SELECT master_key_version, wrapped_key FROM household.space_keys WHERE household_id = $1`,
          [householdId],
        )
      ).rows[0]!;
    const before = await row();
    expect(before.master_key_version).toBe(fake.versions[0]);

    const next = fake.rotate();
    // No downtime: before the rewrap, the old wrap still opens.
    expect(await keys.open(householdId, "iban", sealed)).toBe("UA00 0000 0000 0000 0000 0000 0000 0");

    const result = await keys.rewrapAll();
    expect(result.failed).toBe(0);
    expect(result.rewrapped).toBeGreaterThanOrEqual(1);
    const after = await row();
    expect(after.master_key_version).toBe(next);
    expect(after.wrapped_key).not.toBe(before.wrapped_key);

    fake.retire(before.master_key_version);
    expect(await keys.open(householdId, "iban", sealed)).toBe("UA00 0000 0000 0000 0000 0000 0000 0");
    expect((await keys.rewrapAll()).rewrapped).toBe(0);
  });
});
