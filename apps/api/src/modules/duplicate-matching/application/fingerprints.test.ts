import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "./fingerprints.ts";

describe("sha256Hex (digest of the IMP-18 fingerprint, by node:crypto outside the domain)", () => {
  it("is the lower-case hex SHA-256 of the UTF-8 text", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    for (const t of ["", "Кава ☕", "a".repeat(64)])
      expect(sha256Hex(t)).toBe(createHash("sha256").update(t, "utf8").digest("hex"));
  });
});
