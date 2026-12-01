import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SIGNED_LINK_MAX_TTL_MS } from "../domain/index.ts";
import { linkKey, signLink, signSubject, verifyLink, verifySubject } from "./signed-link.ts";

const key = linkKey(randomBytes(32));
const householdId = randomUUID();
const subjectId = randomUUID();
const now = new Date("2026-12-01T10:00:00Z");
const later = (ms: number) => new Date(now.getTime() + ms);

describe("IMP-14@PoC FR 3: the signed link of an error file", () => {
  it("IMP-14@PoC FR 3: lives 15 minutes and never longer; opens only for the space it was made for", () => {
    const { token, expiresAt } = signSubject(key, "ef", { householdId, subjectId }, now);
    expect(expiresAt.getTime() - now.getTime()).toBe(SIGNED_LINK_MAX_TTL_MS);
    expect(verifySubject(key, "ef", householdId, token, later(SIGNED_LINK_MAX_TTL_MS - 1))).toBe(subjectId);
    expect(verifySubject(key, "ef", householdId, token, later(SIGNED_LINK_MAX_TTL_MS))).toBeNull();
    expect(verifySubject(key, "ef", randomUUID(), token, now)).toBeNull();
    expect(() =>
      signSubject(key, "ef", { householdId, subjectId }, now, SIGNED_LINK_MAX_TTL_MS + 1),
    ).toThrow();
  });

  it("IMP-14@PoC FR 3: a token of another kind, a file's link and a tampered one never open", () => {
    const { token } = signSubject(key, "ef", { householdId, subjectId }, now);
    expect(verifySubject(key, "xx", householdId, token, now)).toBeNull();
    const tamperedLast = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    expect(verifySubject(key, "ef", householdId, tamperedLast, now)).toBeNull();
    expect(verifySubject(key, "ef", householdId, token.replace(/^ef/, "xx"), now)).toBeNull();
    // A file's link is not an error-file link and the other way round.
    const file = signLink(key, { householdId, fileId: subjectId }, now);
    expect(verifySubject(key, "ef", householdId, file.token, now)).toBeNull();
    expect(verifyLink(key, householdId, token.replace(/^ef/, "v1"), now)).toBeNull();
    expect(verifyLink(key, householdId, token, now)).toBeNull();
    expect(() => signSubject(key, "v1", { householdId, subjectId }, now)).toThrow();
  });

  it("IMP-14@PoC FR 3: the token fits a path parameter of 100 characters", () => {
    expect(signSubject(key, "ef", { householdId, subjectId }, now).token.length).toBeLessThanOrEqual(100);
  });
});
