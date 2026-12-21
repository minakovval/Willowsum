import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { maskTail } from "./FilesStep.tsx";
import { markedRowOf } from "./OriginalPane.tsx";

/**
 * DS-01@poc FR 17, AC10 (row 21 ґ of wave 3): the row an account was read from is marked in the original of the file.
 * The PoC question «Оберіть рахунок» on the step of files that carried the original beside it is gone in main-flows
 * (IMP-08@main-flows FR 3: no account choice on «Файли»; the original opens from each question of «Перевірка», FR 12);
 * the mark of the pane stays. Synthetic rows only.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "import.css"), "utf8");

describe("DS-01@poc FR 17, AC10: the row the account was read from is marked in the original", () => {
  it("DS-01@poc AC10: the tint and the bar of the mark in the original come from tokens", () => {
    expect(css).toMatch(
      /\.imp-orig-grid tr\[data-mark\] th \{[^}]*box-shadow: inset 3px 0 0 var\(--ws-link\)/,
    );
  });

  it("DS-01@poc FR 17: the marked row is the first row holding the tail, found without case; the tail is the last 4 characters of the mask", () => {
    const rows = [
      { row: 7, cells: ["a", "b"] },
      { row: 8, cells: ["iban", "ua99…ABcd"] },
      { row: 9, cells: ["x", "ua99…ABcd"] },
    ];
    expect(markedRowOf(rows, "abCD")).toBe(8);
    expect(markedRowOf(rows, "0000")).toBeNull();
    expect(markedRowOf(rows, " ")).toBeNull();
    expect(maskTail("…1180")).toBe("1180");
    expect(maskTail("••12")).toBe("12");
    expect(maskTail(undefined)).toBeNull();
  });
});
