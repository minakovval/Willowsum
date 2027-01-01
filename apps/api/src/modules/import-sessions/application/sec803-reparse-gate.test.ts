import { describe, expect, it } from "vitest";
import { createReparseGate, ParseRateLimited, ReparseBusy } from "./index.ts";

/** Security review of #803 (#624): the re-parses of a space are bounded per hour and at once; other spaces are apart. */
describe("Security review #803: the re-parse gate", () => {
  it("IMP-07@poc FR 8, #624: the space's parses of the hour and its re-parses together stay within the ceiling", () => {
    let t = 0;
    const gate = createReparseGate(3, 2, () => t);
    gate.enter("a", 1)();
    expect(() => gate.enter("a", 1)()).not.toThrow();
    expect(() => gate.enter("a", 1)).toThrow(ParseRateLimited);
    expect(() => gate.enter("b", 1)()).not.toThrow();
    t = 3_600_000;
    expect(() => gate.enter("a", 1)()).not.toThrow();
  });

  it("IMP-07@poc FR 8, #624: at most two re-parses of a space at once; one let go admits the next", () => {
    const gate = createReparseGate(200, 2, () => 0);
    const first = gate.enter("a", 0);
    gate.enter("a", 0);
    expect(() => gate.enter("a", 0)).toThrow(ReparseBusy);
    expect(() => gate.enter("b", 0)).not.toThrow();
    first();
    first();
    expect(() => gate.enter("a", 0)).not.toThrow();
    expect(() => gate.enter("a", 0)).toThrow(ReparseBusy);
  });

  it("IMP-19@main-flows FR 2: a work over several files takes the hour's room of each, and one turn", () => {
    const gate = createReparseGate(7, 2, () => 0);
    const first = gate.enter("a", 1, 3);
    expect(() => gate.enter("a", 1, 4)).toThrow(ParseRateLimited);
    // Refused: nothing was taken of the room, and one file still fits beside the three.
    const second = gate.enter("a", 0, 2);
    expect(() => gate.enter("a", 0)).toThrow(ReparseBusy);
    first();
    second();
    expect(() => gate.enter("a", 2)).toThrow(ParseRateLimited);
    expect(() => gate.enter("a", 1)).not.toThrow();
  });
});
