import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { leakNumber, leakText } from "./leak-text.ts";

const SUPPORT_ID = "b0aa96e35cf687db5000e7f6ea3e05b9";

describe("leakText: the body of a leak check without its random fields (#563)", () => {
  it("drops the random supportId, so a short number in it is not a leak", () => {
    const body = JSON.stringify({ code: "NOT_FOUND", supportId: SUPPORT_ID });
    expect(body).toContain("5000");
    expect(leakText(body)).not.toContain("5000");
    expect(leakText(body)).toContain("NOT_FOUND");
  });

  it("keeps a supportId that is not the random hex id, and every other field, byte for byte", () => {
    expect(leakText(JSON.stringify({ supportId: "Visa 5000.00" }))).toContain("5000");
    expect(leakText(JSON.stringify({ requestId: SUPPORT_ID, traceId: SUPPORT_ID }))).toContain("5000");
    expect(leakText('{"code":"X","balance":12345678901234567890}')).toContain("12345678901234567890");
  });

  it("still holds a real leak in any other field, at any depth", () => {
    const top = JSON.stringify({ code: "NOT_FOUND", detail: "Visa 5000.00", supportId: SUPPORT_ID });
    const deep = JSON.stringify({ errors: [{ field: "x", message: "5000" }], supportId: SUPPORT_ID });
    expect(leakText(top)).toContain("5000");
    expect(leakText(deep)).toContain("5000");
  });

  it("returns a body that is not JSON as it is", () => {
    expect(leakText("plain 5000 text")).toBe("plain 5000 text");
  });
});

describe("leakNumber: a whole number, never a piece of an id or a timestamp (flaky-tests register)", () => {
  it("matches every serialisation of the value", () => {
    for (const body of [
      '{"a":"500"}',
      '{"a":500}',
      '{"a":"500.00"}',
      "total 500",
      '{"a":"-500.00"}',
      '{"a":-500}',
    ])
      expect(body).toMatch(leakNumber("500"));
  });

  it("does not match a piece of a uuid, a hex trace id, a timestamp or a longer number", () => {
    for (const body of [
      "00000000-0000-4000-8000-000000000500",
      "0050000a-0000-4000-8000-000000000000",
      '{"supportId":"a500b500c500d500e500f500a500b500"}',
      "2026-12-03T10:00:00.500Z",
      "00000000-500a-4000-8000-000000000000",
      "2026-500",
      '{"a":"5000"}',
      '{"a":"1500"}',
    ])
      expect(body).not.toMatch(leakNumber("500"));
  });

  it("never fails on a random uuid, and still sees a leak next to it", () => {
    for (let i = 0; i < 2000; i++) expect(randomUUID()).not.toMatch(leakNumber("500", "431", "4321", "1000"));
    expect(`{"id":"${randomUUID()}","amount":"4321"}`).toMatch(leakNumber("4321"));
    expect(leakText('{"supportId":"' + "5".repeat(32) + '","x":"4321"}')).toMatch(leakNumber("4321"));
  });
});

describe("sec907: leakNumber still sees a negative amount (security review of #907)", () => {
  // sec269 and sec725 hide the out leg «-500.00»: the old `not.toContain("500")` caught it, a leakNumber that
  // refuses a dash before the number does not. A dash counts as glued only after a letter or a digit (a uuid, a date).
  it("matches the value with a minus sign, as a string and as a JSON number", () => {
    for (const body of ['{"amount":"-500.00"}', '{"a":-500}', "total -500"])
      expect(body).toMatch(leakNumber("500"));
  });
});
