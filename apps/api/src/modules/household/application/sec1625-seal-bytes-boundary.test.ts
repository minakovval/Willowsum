import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SEAL_BYTES_MAX, sealBytes, type SpaceKeysDeps } from "./space-keys.ts";

/**
 * Security review of #1625 (IMP-19@main-flows FR 2, NFR-01 FR 4): a payload of exactly SEAL_BYTES_MAX passes the
 * size check (it fails later, at the key, here a stub that throws); one byte more fails at the size.
 */
const keyless = new Proxy({} as SpaceKeysDeps, {
  get() {
    throw new Error("key taken");
  },
});

describe("Security review of #1625: SEAL_BYTES_MAX is inclusive", () => {
  it("IMP-19@main-flows FR 2: a payload of exactly SEAL_BYTES_MAX reaches the key step", async () => {
    await expect(
      sealBytes(keyless, randomUUID(), "parse:pr1625", new Uint8Array(SEAL_BYTES_MAX)),
    ).rejects.toThrow(/key taken/);
  });
});
