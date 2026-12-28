// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colorValue, CONTRAST_MINIMUM, contrastRatio, designTokens, THEMES } from "@willowsum/ui/tokens";
import { describe, expect, it } from "vitest";

/**
 * BUD-17@poc FR 2 (design v2, owner 2026-12-28; replaces the resting border of issue #2115): at rest an editable plan
 * cell has no frame and no fill, only a dotted underline that is 3 : 1 to the surfaces; the frame and the fill come with
 * hover and focus. Design v1 and the read-only cells are unchanged.
 */
const css = readFileSync(fileURLToPath(new URL("./plan.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
const CELL = '[data-design="v2"] .plan-cell';
const v2 = designTokens("v2");
const tone = (name: string, theme: (typeof THEMES)[number]) => colorValue(v2, name, theme)!;

describe("BUD-17@poc FR 2: the editable plan cell in design v2", () => {
  it("BUD-17@poc FR 2: at rest there is no frame and no fill, only a dotted underline", () => {
    const rest = rule(`${CELL}:not([readonly])`);
    expect(rest).toContain("border-block-end-style: dotted");
    expect(rest).toContain("border-block-end-color: var(--ws-border-control)");
    expect(rest).toContain("background: transparent");
    expect(rest).not.toMatch(/\bborder(-color)?:/);
    expect(rule(".plan-cell")).toContain("solid transparent");
    expect(rule(`${CELL}[data-abbreviated]:not([readonly])`)).toContain("currentColor");
  });

  it("BUD-17@poc FR 2: hover and focus draw the frame and the fill; a read-only cell stays borderless", () => {
    expect(rule(`${CELL}:not([readonly]):hover`)).toContain("border-color: var(--ws-border-control)");
    expect(rule(`${CELL}:not([readonly]):hover`)).toContain("background: var(--ws-surface-inset)");
    expect(rule(`${CELL}:not([readonly]):focus-visible`)).toContain("border-color: var(--ws-brand)");
    expect(css).not.toMatch(/\[readonly\]\s*\{[^}]*border-color/);
  });

  it("BUD-17@poc FR 2: the underline is 3 : 1 to the surfaces the cell stands on, in both themes", () => {
    for (const theme of THEMES)
      for (const ground of ["surface-100", "surface-200"])
        expect(contrastRatio(tone("border-control", theme), tone(ground, theme))).toBeGreaterThanOrEqual(
          CONTRAST_MINIMUM.ui,
        );
  });
});
