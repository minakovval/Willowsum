import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { linkKey, signLink, signSubject, verifyLink, verifySubject } from "./signed-link.ts";

const key = linkKey(randomBytes(32));
const h = "11111111-1111-4111-8111-111111111111";
const f = "22222222-2222-4222-8222-222222222222";
const now = new Date("2026-11-17T10:00:00Z");

const spellings = (exp: string): string[] => [
  `0${exp}`,
  `00${exp}`,
  `${"0".repeat(14 - exp.length + 1)}${exp}`,
  "0",
  `+${exp}`,
  `${exp}.0`,
  `${exp}e0`,
  ` ${exp}`,
  `${exp} `,
  `0x${Number(exp).toString(16)}`,
  `${exp}0`,
  `${exp.slice(0, -1)}`,
  "9".repeat(16),
];

describe("sec #1157: one spelling of the expiry per link (NFR-12@PoC FR 4)", () => {
  it("file link: every other spelling of the expiry is refused; the original opens", () => {
    const { token } = signLink(key, { householdId: h, fileId: f }, now);
    const [v, id, exp, sig] = token.split(".") as [string, string, string, string];
    expect(verifyLink(key, h, token, now)).toBe(f);
    for (const e of spellings(exp)) expect(verifyLink(key, h, `${v}.${id}.${e}.${sig}`, now), e).toBeNull();
  });
  it("subject link: every other spelling of the expiry is refused; the original opens", () => {
    const { token } = signSubject(key, "import-error", { householdId: h, subjectId: f }, now);
    const [k, id, exp, sig] = token.split(".") as [string, string, string, string];
    expect(verifySubject(key, "import-error", h, token, now)).toBe(f);
    for (const e of spellings(exp))
      expect(verifySubject(key, "import-error", h, `${k}.${id}.${e}.${sig}`, now), e).toBeNull();
  });
  it("subject link: anchors and kind hold — no prefix, suffix, newline or foreign kind opens it", () => {
    const { token } = signSubject(key, "import-error", { householdId: h, subjectId: f }, now);
    for (const t of [`${token}\n`, `\n${token}`, `x${token}`, `${token}A`, `${token}.`, token.toUpperCase()])
      expect(verifySubject(key, "import-error", h, t, now), JSON.stringify(t)).toBeNull();
    expect(verifySubject(key, "v1", h, token, now)).toBeNull();
    expect(verifySubject(key, "other", h, token, now)).toBeNull();
    expect(verifyLink(key, h, token, now)).toBeNull();
  });
});
