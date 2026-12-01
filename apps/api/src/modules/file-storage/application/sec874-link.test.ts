import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SIGNED_LINK_MAX_TTL_MS } from "../domain/index.ts";
import { linkKey, signLink, signSubject, verifyLink, verifySubject } from "./signed-link.ts";

const key = linkKey(randomBytes(32));
const hh = randomUUID();
const id = randomUUID();
const now = new Date("2026-12-01T10:00:00Z");
const at = (ms: number) => new Date(now.getTime() + ms);

describe("SEC874: the subject link", () => {
  const { token } = signSubject(key, "ef", { householdId: hh, subjectId: id }, now);
  it("opens for its space and kind only", () => {
    expect(verifySubject(key, "ef", hh, token, at(1))).toBe(id);
    expect(verifySubject(key, "ef", randomUUID(), token, at(1))).toBeNull();
    expect(verifySubject(key, "xx", hh, token, at(1))).toBeNull();
    expect(verifySubject(linkKey(randomBytes(32)), "ef", hh, token, at(1))).toBeNull();
  });
  it("expiry: last millisecond opens, the expiry instant and after do not, and a ttl above 15 minutes is refused", () => {
    expect(verifySubject(key, "ef", hh, token, at(SIGNED_LINK_MAX_TTL_MS - 1))).toBe(id);
    expect(verifySubject(key, "ef", hh, token, at(SIGNED_LINK_MAX_TTL_MS))).toBeNull();
    expect(verifySubject(key, "ef", hh, token, at(SIGNED_LINK_MAX_TTL_MS + 1))).toBeNull();
    expect(() =>
      signSubject(key, "ef", { householdId: hh, subjectId: id }, now, SIGNED_LINK_MAX_TTL_MS + 1),
    ).toThrow();
    expect(() => signSubject(key, "ef", { householdId: hh, subjectId: id }, now, 0)).toThrow();
  });
  it("a token whose expiry was moved later, a swapped subject or a mangled signature never opens", () => {
    const [k, s, e, sig] = token.split(".") as [string, string, string, string];
    expect(verifySubject(key, "ef", hh, `${k}.${s}.${Number(e) + 1000}.${sig}`, at(1))).toBeNull();
    expect(verifySubject(key, "ef", hh, `${k}.${randomUUID()}.${e}.${sig}`, at(1))).toBeNull();
    const flip = sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A");
    expect(verifySubject(key, "ef", hh, `${k}.${s}.${e}.${flip}`, at(1))).toBeNull();
    expect(verifySubject(key, "ef", hh, `${k}.${s}.${e}.${sig.slice(0, 42)}`, at(1))).toBeNull();
    expect(verifySubject(key, "ef", hh, "", at(1))).toBeNull();
  });
  it("a token far in the future (signed with a long expiry by a key holder) is refused for living too long", () => {
    const far = signSubject(key, "ef", { householdId: hh, subjectId: id }, at(10 * SIGNED_LINK_MAX_TTL_MS));
    expect(verifySubject(key, "ef", hh, far.token, now)).toBeNull();
  });
  it("a file link never opens as a subject and a subject link never opens as a file; kind v1 is refused; short key refused", () => {
    const f = signLink(key, { householdId: hh, fileId: id }, now);
    expect(verifySubject(key, "v1", hh, f.token, at(1))).toBeNull();
    expect(verifyLink(key, hh, token, at(1))).toBeNull();
    expect(() => signSubject(key, "v1", { householdId: hh, subjectId: id }, now)).toThrow();
    expect(() => linkKey(randomBytes(31))).toThrow();
  });
});
