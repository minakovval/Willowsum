import { describe, expect, it } from "vitest";
import { parsePercent } from "./percent.ts";

describe("CMP-02@ds: rate fields", () => {
  it("CMP-02@ds AC25: «12,5 %», «12,5%» and «12.5» are the rate 12.5", () => {
    for (const text of ["12,5 %", "12,5%", "12.5", " 12,5\u00a0% "]) expect(parsePercent(text)).toBe("12.5");
    expect(parsePercent("07")).toBe("7");
    expect(parsePercent("100,00 %")).toBe("100.00");
    expect(parsePercent("7,1234", 4)).toBe("7.1234");
    for (const text of ["", "%", "100,1", "101", "7,125", "-1", "12%%", "сім"])
      expect(parsePercent(text), text).toBeNull();
  });
});
