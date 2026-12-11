import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  decryptField,
  encryptField,
  newSpaceKey,
  sealedBytes,
  unwrapStored,
} from "../src/modules/household/application/space-keys.ts";
import { DATA_KEY_BYTES, localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { householdA, householdB } from "./http.ts";

/**
 * NFR-01@PoC FR 1 (envelope encryption: AES-256, a data key of its own for every space, wrapped by the master
 * key held by the KMS port), on the fixed-label test KMS. Values are synthetic.
 */
const kms = localKeyManagement();
const IBAN = ["UA21", "3223", "1300", "0002", "6007", "2335", "6600", "1"].join(" ");

describe("NFR-01@PoC FR 1: envelope encryption", () => {
  it("NFR-01@PoC FR 1: every space gets a data key of its own — 256 bits, random, and stored only wrapped", async () => {
    const [a1, a2, b] = [
      await newSpaceKey(kms, householdA),
      await newSpaceKey(kms, householdA),
      await newSpaceKey(kms, householdB),
    ];
    const keys = [a1, a2, b].map((k) => k.wrappedKey);
    expect(new Set(keys).size).toBe(3);
    for (const k of [a1, b]) {
      expect(k.masterKeyVersion).toMatch(/^local-\d+$/);
      expect(k).not.toHaveProperty("dataKey");
      expect(k).not.toHaveProperty("plaintext");
    }
    const opened = await unwrapStored(kms, householdA, a1);
    expect(opened.length).toBe(DATA_KEY_BYTES);
    expect(DATA_KEY_BYTES * 8).toBe(256);
    // The stored wrap is not the key: it carries the nonce and the tag besides, and does not contain the key.
    const wrap = Buffer.from(a1.wrappedKey, "base64url");
    expect(wrap.length).toBeGreaterThan(DATA_KEY_BYTES);
    expect(wrap.includes(opened)).toBe(false);
    // Another space's data key is another key.
    const otherKey = await unwrapStored(kms, householdB, b);
    expect(Buffer.compare(opened, otherKey)).not.toBe(0);
  });

  it("NFR-01@PoC FR 1: the wrap of one space cannot be unwrapped for another, nor after a change of a byte", async () => {
    const key = await newSpaceKey(kms, householdA);
    await expect(unwrapStored(kms, householdB, key)).rejects.toMatchObject({ kind: "rejected" });
    const bytes = Buffer.from(key.wrappedKey, "base64url");
    bytes[bytes.length - 1]! ^= 1;
    await expect(
      unwrapStored(kms, householdA, { ...key, wrappedKey: bytes.toString("base64url") }),
    ).rejects.toMatchObject({ kind: "rejected" });
  });

  it("NFR-01@PoC FR 1: the master key is reached only through the KMS port — no source outside the port's adapters reads a key from the environment, and the only variable they read is the key file's path", () => {
    const root = fileURLToPath(new URL("../src", import.meta.url));
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? sources(join(dir, e.name))
          : e.name.endsWith(".ts") && !/\.test\.ts$/.test(e.name)
            ? [join(dir, e.name)]
            : [],
      );
    const readers = new Set<string>();
    for (const file of sources(root)) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/WS_[A-Z_]*(?:MASTER|KMS)[A-Z_]*/g))
        readers.add(`${relative(root, file)} ${m[0]}`);
    }
    for (const r of readers) {
      expect(r, "only the KMS adapters name a KMS variable").toMatch(
        /^(platform\/adapters\/kms|platform\/config)\//,
      );
      expect(r).not.toMatch(/MASTER/);
    }
    // The key file's path, and the three settings of the OCI Vault adapter (ids and endpoints, no secret).
    expect([...new Set([...readers].map((r) => r.split(" ")[1]))].sort()).toEqual([
      "WS_KMS_CRYPTO_ENDPOINT",
      "WS_KMS_KEY_FILE",
      "WS_KMS_KEY_ID",
      "WS_KMS_MANAGEMENT_ENDPOINT",
    ]);
  });

  it("NFR-01@PoC FR 1: a sensitive value is sealed with AES-256-GCM bound to its space and field; the ciphertext hides it and any change is refused", () => {
    const key = randomBytes(DATA_KEY_BYTES);
    const sealed = encryptField(key, householdA, "iban", IBAN);
    expect(sealed.startsWith("ws1.")).toBe(true);
    expect(sealed).not.toContain(IBAN.slice(0, 8));
    const bytes = sealedBytes(sealed);
    expect(decryptField(key, householdA, "iban", bytes)).toBe(IBAN);
    // The same value is sealed differently each time (a fresh nonce).
    expect(encryptField(key, householdA, "iban", IBAN)).not.toBe(sealed);
    // Another space, another field, another key, a flipped byte: refused, never a wrong value.
    const refuses = (fn: () => unknown) =>
      expect(fn).toThrowError(expect.objectContaining({ code: "SEALED_VALUE_INVALID" }));
    refuses(() => decryptField(key, householdB, "iban", bytes));
    refuses(() => decryptField(key, householdA, "passport", bytes));
    refuses(() => decryptField(randomBytes(DATA_KEY_BYTES), householdA, "iban", bytes));
    const flipped = Buffer.from(bytes);
    flipped[flipped.length - 1]! ^= 1;
    refuses(() => decryptField(key, householdA, "iban", flipped));
    // Not AES-256: a 128-bit key is refused.
    refuses(() => decryptField(randomBytes(16), householdA, "iban", bytes));
  });
});
