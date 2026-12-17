import { describe, expect, it } from "vitest";
import { fit } from "./services.ts";

describe("DAT-01@accounts FR 7: the audit entries of saved views", () => {
  it("DAT-01@accounts FR 7: an audit value longer than 1000 characters is cut with «…», never inside a surrogate pair", () => {
    expect(fit(null)).toBeNull();
    expect(fit("x".repeat(1000))).toBe("x".repeat(1000));
    const cut = fit("x".repeat(1200))!;
    expect(cut).toHaveLength(1000);
    expect(cut.endsWith("…")).toBe(true);
    const pair = fit(`${"x".repeat(998)}🍷${"y".repeat(10)}`)!;
    expect(pair).toBe(`${"x".repeat(998)}…`);
  });
});
