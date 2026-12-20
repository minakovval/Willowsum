// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colorValue, CONTRAST_MINIMUM, contrastRatio, designTokens, THEMES } from "@willowsum/ui/tokens";
import { describe, expect, it } from "vitest";

/**
 * Issue #2115, the E2 baseline finding «input.plan-cell 1.05 : 1»: in design v2 an editable plan cell has its edge drawn
 * in `border-control` (3 : 1 to the row), not a transparent border around a fill that is 1.05 : 1 to it. Design v1 and
 * the read-only cells are unchanged.
 */
const css = readFileSync(fileURLToPath(new URL("./plan.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
const V2 = '[data-design="v2"]';
const v2 = designTokens("v2");
const tone = (name: string, theme: (typeof THEMES)[number]) => colorValue(v2, name, theme)!;

describe("issue #2115: the editable plan cell edge (design v2)", () => {
  it("#2115: an editable cell has a `border-control` border in design v2, the focus ring keeps `brand`, a read-only cell stays borderless", () => {
    expect(rule(`${V2} .plan-cell:not([readonly])`)).toContain("border-color: var(--ws-border-control)");
    expect(rule(`${V2} .plan-cell:not([readonly]):focus-visible`)).toContain("border-color: var(--ws-brand)");
    expect(rule(`${V2} .plan-cell[data-abbreviated]:not([readonly])`)).toContain("currentColor");
    expect(rule(".plan-cell")).toContain("solid transparent");
    expect(css).not.toMatch(/\[readonly\]\s*\{[^}]*border-color/);
  });

  it("#2115: the border is 3 : 1 to the surfaces the cell stands on, in both themes", () => {
    for (const theme of THEMES)
      for (const ground of ["surface-100", "surface-200"])
        expect(contrastRatio(tone("border-control", theme), tone(ground, theme))).toBeGreaterThanOrEqual(
          CONTRAST_MINIMUM.ui,
        );
  });
});
