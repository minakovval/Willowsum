import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SEAL_BYTES_MAX, sealBytes, type SpaceKeysDeps } from "./space-keys.ts";

/**
 * Security review of #1612 (IMP-19@main-flows FR 2, NFR-01 FR 4): the ceiling of one sealed payload is checked before
 * any key is taken.
 */
const untouched = new Proxy({} as SpaceKeysDeps, {
  get() {
    throw new Error("no key may be taken for a payload over the ceiling");
  },
});

describe("Security review of #1612: SEAL_BYTES_MAX", () => {
  it("IMP-19@main-flows FR 2: a payload one byte over SEAL_BYTES_MAX is refused before the space's key is opened", async () => {
    await expect(
      sealBytes(untouched, randomUUID(), "parse:pr1612", new Uint8Array(SEAL_BYTES_MAX + 1)),
    ).rejects.toThrow(/at most/);
  });

  it("IMP-19@main-flows FR 2: the ceiling of one sealed payload is 256 MiB", () => {
    expect(SEAL_BYTES_MAX).toBe(256 * 1024 * 1024);
  });
});
