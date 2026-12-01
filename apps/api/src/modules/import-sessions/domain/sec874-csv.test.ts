import { describe, expect, it } from "vitest";
import { csvCell } from "./error-file.ts";

describe("SEC874: CSV formula neutralisation (NFR-15@PoC item 19)", () => {
  for (const c of ["=", "+", "-", "@", "\t", "\r"])
    it(`a cell that starts with ${JSON.stringify(c)} gets a leading apostrophe`, () => {
      expect(csvCell(`${c}1+1`).replace(/^"/, "")).toMatch(/^'/);
    });
  for (const ws of [" ", "  ", " ", "\n", "\t "])
    for (const d of ["=", "+", "-", "@"])
      it(`${d} after the whitespace ${JSON.stringify(ws)} is neutralised`, () => {
        const out = csvCell(`${ws}${d}HYPERLINK("x")`);
        const inner = (out.startsWith('"') ? out.slice(1) : out).replace(/^[\s\u00a0]+/, "");
        expect(inner).not.toMatch(/^[=+\-@]/);
      });
  it("inside a quoted cell the apostrophe is inside the quotes", () => {
    expect(csvCell("=1,2")).toBe(`"'=1,2"`);
    expect(csvCell(" =1,2")).toBe(`"' =1,2"`);
  });
});
