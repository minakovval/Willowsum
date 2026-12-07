import { createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { linkKey, signLink, signSubject, verifySubject } from "./signed-link.ts";

const key = linkKey(randomBytes(32));
const h = "11111111-1111-4111-8111-111111111111";
const f = "22222222-2222-4222-8222-222222222222";
const now = new Date("2026-11-17T10:00:00Z");

describe("sec #1195: subject-link guards that the anchors test does not reach", () => {
  it("a tampered signature is refused", () => {
    const { token } = signSubject(key, "import-error", { householdId: h, subjectId: f }, now);
    const [k, id, exp, sig] = token.split(".") as [string, string, string, string];
    const bad = `${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
    expect(verifySubject(key, "import-error", h, `${k}.${id}.${exp}.${bad}`, now)).toBeNull();
  });
  it("a token whose expiry is beyond the 15 minute limit is refused even when signed", () => {
    const { token } = signSubject(key, "import-error", { householdId: h, subjectId: f }, now, 15 * 60_000);
    expect(verifySubject(key, "import-error", h, token, now)).toBe(f);
    const late = new Date(now.getTime() - 60_000);
    expect(verifySubject(key, "import-error", h, token, late)).toBeNull();
  });
  it("a file link never opens as a subject link of kind v1", () => {
    const { token } = signLink(key, { householdId: h, fileId: f }, now);
    expect(verifySubject(key, "v1", h, token, now)).toBeNull();
  });
  it("a correctly signed token of an upper-case or over-long kind is refused (the kind shape is pinned by the regex)", () => {
    const exp = now.getTime() + 60_000;
    for (const kind of ["IMPORT-ERROR", "a".repeat(17)]) {
      const sig = createHmac("sha256", key.bytes).update(`${kind}|${h}|${f}|${exp}`).digest("base64url");
      expect(verifySubject(key, kind, h, `${kind}.${f}.${exp}.${sig}`, now), kind).toBeNull();
    }
  });
  it("a correctly signed token of an upper-case kind is refused (the kind shape is pinned by the regex)", () => {
    const exp = now.getTime() + 60_000;
    for (const kind of ["Import-error", "iMPORT-ERROR"]) {
      const sig = createHmac("sha256", key.bytes).update(`${kind}|${h}|${f}|${exp}`).digest("base64url");
      expect(verifySubject(key, kind, h, `${kind}.${f}.${exp}.${sig}`, now), kind).toBeNull();
    }
  });
});
