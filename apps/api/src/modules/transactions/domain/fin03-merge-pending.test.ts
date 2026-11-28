import { describe, expect, it } from "vitest";
import { waitsForBank } from "./duplicates.ts";

/**
 * «Об'єднати» of a manual transaction and the bank's «Очікує» one (FIN-03@PoC FR 38; owner, 2026-11-28, question 2 —
 * a): not before the bank posts it. Pure; the API's scenario is apps/api/test/fin03-unmerge-pending.it.test.ts.
 */
const side = (source: "manual" | "imported", status: "posted" | "pending") => ({ source, status });

describe("FIN-03@PoC FR 38: a manual one and the bank's «Очікує» one wait for the bank", () => {
  it("FIN-03@PoC FR 38: the bank's one pending — whatever the manual one's state, the merge waits", () => {
    expect(waitsForBank(side("imported", "pending"), side("manual", "posted"))).toBe(true);
    expect(waitsForBank(side("imported", "pending"), side("manual", "pending"))).toBe(true);
  });

  it("FIN-03@PoC FR 38: the bank has posted it — the merge goes on", () => {
    expect(waitsForBank(side("imported", "posted"), side("manual", "posted"))).toBe(false);
    expect(waitsForBank(side("imported", "posted"), side("manual", "pending"))).toBe(false);
  });

  it("FIN-03@PoC FR 38: two manual or two imported ones are no such pair (FR 11 decides them as before)", () => {
    expect(waitsForBank(side("manual", "pending"), side("manual", "posted"))).toBe(false);
    expect(waitsForBank(side("imported", "pending"), side("imported", "posted"))).toBe(false);
  });
});
