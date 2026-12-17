import { describe, expect, it } from "vitest";
import { ECB_MAX_LAG_DAYS, ecbIsCurrent } from "./index.ts";

describe("VAL-05@accounts: which source serves a pair", () => {
  it("VAL-05@accounts FR 3: the ECB's day is current while it trails the NBU's by at most 3 calendar days (a weekend), not 4", () => {
    expect(ECB_MAX_LAG_DAYS).toBe(3);
    expect(ecbIsCurrent("2026-11-12", "2026-11-12")).toBe(true);
    expect(ecbIsCurrent("2026-11-13", "2026-11-16")).toBe(true); // Friday's ECB, Monday's NBU
    expect(ecbIsCurrent("2026-11-12", "2026-11-16")).toBe(false); // four days behind
    expect(ecbIsCurrent("2026-11-13", "2026-11-12")).toBe(true); // ahead is never stale
  });
});
