// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colorValue, CONTRAST_MINIMUM, contrastRatio, designTokens, THEMES } from "@willowsum/ui/tokens";
import { describe, expect, it } from "vitest";

/**
 * BUD-17@poc FR 2, GRID-00@poc FR 19 (design v2, owner 2026-12-29; replaces the dotted underline of 2026-12-28): at rest
 * an editable plan cell has no frame, no fill and no underline; the frame (3 : 1) and the fill come with hover and focus.
 * The totals stand on a grey ground. Design v1 and the read-only cells are unchanged.
 */
const css = readFileSync(fileURLToPath(new URL("./plan.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
const CELL = '[data-design="v2"] .plan-cell';
const TABLE = '[data-design="v2"] .plan-table';
const v2 = designTokens("v2");
const tone = (name: string, theme: (typeof THEMES)[number]) => colorValue(v2, name, theme)!;

describe("BUD-17@poc FR 2: the editable plan cell in design v2", () => {
  it("BUD-17@poc FR 2: at rest there is no frame, no fill and no underline", () => {
    const rest = rule(`${CELL}:not([readonly])`);
    expect(rest).toContain("background: transparent");
    expect(rest).not.toContain("border");
    expect(rule(".plan-cell")).toContain("solid transparent");
  });

  it("GRID-00@poc FR 19: an abbreviated amount keeps its dotted underline at rest", () => {
    expect(rule(".plan-cell[data-abbreviated]")).toContain("border-block-end: 1px dotted currentColor");
    expect(css).not.toMatch(/data-design="v2"\] \.plan-cell\[data-abbreviated\]/);
  });

  it("BUD-17@poc FR 2: hover and focus draw a solid frame and the fill; a read-only cell stays borderless", () => {
    const hover = rule(`${CELL}:not([readonly]):hover`);
    expect(hover).toContain("border-style: solid");
    expect(hover).toContain("border-color: var(--ws-border-control)");
    expect(hover).toContain("background: var(--ws-surface-inset)");
    expect(rule(`${CELL}:not([readonly]):focus-visible`)).toContain("border-color: var(--ws-brand)");
    expect(rule(".plan-cell:focus-visible")).toContain(
      "outline: var(--ws-focus-ring-width) solid var(--ws-focus)",
    );
    expect(css).not.toMatch(/\[readonly\]\s*\{[^}]*border-color/);
  });

  it("BUD-17@poc FR 2: the hover frame is 3 : 1 to the ground of a row, in both themes", () => {
    for (const theme of THEMES)
      expect(contrastRatio(tone("border-control", theme), tone("surface-200", theme))).toBeGreaterThanOrEqual(
        CONTRAST_MINIMUM.ui,
      );
  });
});

describe("BUD-17@poc FR 1: the grounds of the plan table in design v2", () => {
  it("BUD-17@poc FR 1: the totals are grey; the names of the rows and groups are on the card's ground", () => {
    expect(rule(`${TABLE} :is(.plan-section, .plan-unallocated) :is(th, td)`)).toContain(
      "background: var(--ws-surface-300)",
    );
    // Opaque, so the sticky first column hides the months that scroll under it; the header row is not in this rule.
    expect(rule(`${TABLE} :is(.plan-row, .plan-group) th`)).toContain("background: var(--ws-surface-200)");
    expect(rule(".plan-table th.plan-name")).toContain("position: sticky");
  });

  it("BUD-17@poc FR 1: the text on the grey ground is 4.5 : 1 in both themes", () => {
    for (const theme of THEMES)
      for (const ink of ["ink", "ink-muted", "loss", "link"])
        expect(contrastRatio(tone(ink, theme), tone("surface-300", theme))).toBeGreaterThanOrEqual(
          CONTRAST_MINIMUM.text,
        );
  });
});
