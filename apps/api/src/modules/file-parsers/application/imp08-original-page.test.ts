import { describe, expect, it } from "vitest";
import { ORIGINAL_LIMITS, originalPage } from "./original-rows.ts";

const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));

describe("IMP-08@PoC FR 4: a page of the original's cells (grid, bounded, plain text)", () => {
  it("IMP-08@PoC FR 4: the rows are the file's lines numbered from 1 with the header row, preamble lines included", () => {
    const page = originalPage(bytes(["Виписка;", "Дата;Сума", "01.03.2026;10.00"]), {}, 1);
    expect(page.rows.map((r) => r.row)).toEqual([1, 2, 3]);
    expect(page).toMatchObject({ lines: 3, pages: 1, headerRow: 2, columns: 2, width: 2 });
  });

  it("IMP-08@PoC FR 4: controls and direction characters become blanks, a long cell is cut, a short row is padded", () => {
    const line = `a\u0007b‮c;${"x".repeat(ORIGINAL_LIMITS.cellChars + 5)}`;
    const page = originalPage(bytes(["Дата;Сума;Опис", line, "q;w;e;r"]), { delimiter: ";" }, 1);
    expect(page.rows[1]!.cells[0]).toBe("a b c");
    expect(page.rows[1]!.cells[1]).toBe(`${"x".repeat(ORIGINAL_LIMITS.cellChars)}…`);
    expect(page.rows[1]!.cells[2]).toBe("");
    expect(page.rows[0]!.cells).toHaveLength(4);
  });

  it("IMP-08@PoC FR 4: only the first columns are shown and the width tells that more were cut", () => {
    const wide = Array.from({ length: ORIGINAL_LIMITS.columns + 7 }, (_, i) => `c${i}`).join(";");
    const page = originalPage(bytes([wide, wide]), { delimiter: ";" }, 1);
    expect(page.columns).toBe(ORIGINAL_LIMITS.columns);
    expect(page.width).toBe(ORIGINAL_LIMITS.columns + 7);
    expect(page.rows[0]!.cells).toHaveLength(ORIGINAL_LIMITS.columns);
  });

  it("IMP-08@PoC FR 4: a page past the end is empty and a page below 1 is refused", () => {
    expect(originalPage(bytes(["a;b", "1;2"]), {}, 2).rows).toEqual([]);
    expect(() => originalPage(bytes(["a;b"]), {}, 0)).toThrow();
  });
});
