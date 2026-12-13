import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "./sha256.ts";

describe("sha256Hex (pure digest for the IMP-18 fingerprint)", () => {
  it("equals node:crypto SHA-256 for texts around the block borders and non-ASCII", () => {
    const texts = [
      "",
      "abc",
      "Кава ☕",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(63),
      "a".repeat(64),
      "a".repeat(1000),
    ];
    for (const t of texts) expect(sha256Hex(t)).toBe(createHash("sha256").update(t, "utf8").digest("hex"));
  });
});
