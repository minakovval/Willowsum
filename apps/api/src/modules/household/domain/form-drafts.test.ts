import { describe, expect, it } from "vitest";
import { DRAFT_FORMS, draftDepthAllowed, isDraftFormKey } from "./form-drafts.ts";

const ID = "01890a5d-ac96-774b-bcce-b302099a8057";

describe("ACC-04@accounts FR 3: which forms have a server draft", () => {
  it("ACC-04@accounts FR 3: a form of a record needs its id, a new form takes none; nothing else is a key", () => {
    expect(isDraftFormKey("transaction.new")).toBe(true);
    expect(isDraftFormKey(`account.edit:${ID}`)).toBe(true);
    for (const key of [
      "account.edit",
      `transaction.new:${ID}`,
      "account.edit:my account",
      `account.edit:${ID}:x`,
      "account.edit:",
      "Transaction.new",
      "constructor",
      "",
    ])
      expect(isDraftFormKey(key), key).toBe(false);
  });

  it("ACC-04@accounts FR 3: no sign-in or security form is on the list", () => {
    for (const form of DRAFT_FORMS.keys())
      expect(form).not.toMatch(/sign|password|email|step-up|clear|not-me|token|code|profile|auth/);
  });

  it("ACC-04@accounts FR 3: a payload is bounded by depth", () => {
    expect(draftDepthAllowed({ a: [{ b: "x" }] })).toBe(true);
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 100_000; i++) deep = { d: deep };
    expect(draftDepthAllowed(deep)).toBe(false);
  });
});
