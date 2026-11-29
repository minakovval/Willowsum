import { describe, expect, it } from "vitest";
import { rateNote } from "./payoff.ts";

/** BUD-19@PoC FR 9, EC3 (security review of #800): the note follows the loan's field; a card never has it. */
describe("BUD-19@PoC EC3: the note of a calculation", () => {
  it("BUD-19@PoC EC3: a card has no note even with a stale field on; a loan has it only when the field is true", () => {
    expect(rateNote({ kind: "credit-card", rateVariable: true })).toBeNull();
    expect(rateNote({ kind: "loan", rateVariable: true })).toBe("variable-rate");
    expect(rateNote({ kind: "loan", rateVariable: false })).toBeNull();
    expect(rateNote({ kind: "loan" })).toBeNull();
  });
});
