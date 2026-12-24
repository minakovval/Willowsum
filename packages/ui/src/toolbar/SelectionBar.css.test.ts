// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "../tokens/contrast.ts";
import { colors } from "../tokens/color.ts";

const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8");
const base = readFileSync(fileURLToPath(new URL("../styles/base.css", import.meta.url)), "utf8");

describe("CMP-73@poc SelectionBar styles", () => {
  it("CMP-73@poc FR «Розміри і стиль»: the bar is a `brand` surface, so its ring is the shared on-brand ring (DS-06 FR 7), 3 px, 2 px offset, at least 3 : 1 on brand in both themes", () => {
    const tsx = readFileSync(fileURLToPath(new URL("./SelectionBar.tsx", import.meta.url)), "utf8");
    expect(tsx).toContain('className="ws-selection-bar ws-surface-brand"');
    // No ring colour of its own: the one rule lives in base.css.
    expect(css).not.toMatch(/\.ws-selection-bar[^{]*:focus-visible/);
    expect(base).toMatch(/\.ws-surface-brand\s*\{[^}]*--ws-focus-ring-color:\s*var\(--ws-on-brand\)/);
    expect(base).toMatch(
      /:focus-visible\s*\{[^}]*outline:\s*var\(--ws-focus-ring-width\) solid var\(--ws-focus-ring-color\)/,
    );
    expect(base).toMatch(/outline-offset:\s*var\(--ws-focus-ring-offset\)/);
    for (const theme of ["light", "dark"] as const)
      expect(contrastRatio(colors["on-brand"][theme], colors.brand[theme])).toBeGreaterThanOrEqual(3);
  });

  it("CMP-73@poc FR «Розміри і стиль»: the menu on surface-200 inside the bar keeps the `focus` ring, at least 3 : 1 on surface-200 (DS-06 FR 7)", () => {
    expect(base).toMatch(
      /\.ws-surface-brand :is\([^)]*\.ws-menu[^)]*\)\s*\{[^}]*--ws-focus-ring-color:\s*var\(--ws-focus\)/,
    );
    for (const theme of ["light", "dark"] as const)
      expect(contrastRatio(colors.focus[theme], colors["surface-200"][theme])).toBeGreaterThanOrEqual(3);
  });

  it("CMP-73@poc: several sums wrap onto more lines; a bar with one sum stays on one", () => {
    const several = ":has(.ws-selection-sum ~ .ws-selection-sum)";
    expect(css).toContain(
      `.ws-toolbar.ws-selection-bar${several},\n.ws-selection-bar${several} :is(.ws-toolbar-start, .ws-selection-sum) {\n  flex-wrap: wrap;`,
    );
  });
});

/**
 * Board DS13 «Таблиця» (design v2, decision 38 «the board wins»): CMP-73 and CMP-60 have no ds view, so the board's
 * values are checked here. The colours are `color-mix(in srgb, on-brand p%, brand)`.
 */
describe("CMP-73 SelectionBar and CMP-60 ListToolbar, design v2", () => {
  const mix = (a: string, b: string, share: number) =>
    `#${[1, 3, 5]
      .map((i) =>
        Math.round(parseInt(a.slice(i, i + 2), 16) * share + parseInt(b.slice(i, i + 2), 16) * (1 - share))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;

  it("CMP-73 board DS13: the sum and the see-through action keep 4.5 : 1 on the bar in both themes", () => {
    expect(css).toMatch(/color-mix\(in srgb, var\(--ws-on-brand\) 80%, var\(--ws-brand\)\)/);
    expect(css).toMatch(/color-mix\(in srgb, var\(--ws-on-brand\) 14%, var\(--ws-brand\)\)/);
    for (const theme of ["light", "dark"] as const) {
      const brand = colors.brand[theme];
      const on = colors["on-brand"][theme];
      expect(contrastRatio(mix(on, brand, 0.8), brand), `${theme} sum`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(on, mix(on, brand, 0.14)), `${theme} action`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("CMP-73 board DS13: the see-through action writes in `on-brand`", () => {
    expect(css).toMatch(
      /\[data-design="v2"\] \.ws-selection-actions:not\(\[aria-disabled="true"\]\) \{\s*background: color-mix\(in srgb, var\(--ws-on-brand\) 14%, var\(--ws-brand\)\);\s*color: var\(--ws-on-brand\);/,
    );
  });

  it("CMP-73@poc: design v1 keeps its sum and its action (the board's values are scoped to v2)", () => {
    const v1 = (selector: string) => css.split(`\n${selector} {`)[1]!.split("}")[0]!;
    expect(v1(".ws-selection-sum")).not.toMatch(/color/);
    expect(v1(".ws-selection-actions")).toMatch(/background: var\(--ws-surface-200\)/);
    // Every use of the two board mixes stands in a v2 rule.
    for (const share of ["80%", "14%"]) {
      const mixed = `color-mix(in srgb, var(--ws-on-brand) ${share}, var(--ws-brand))`;
      for (const part of css.split(mixed).slice(0, -1))
        expect(part.slice(part.lastIndexOf("}"))).toContain('[data-design="v2"] .ws-selection');
    }
  });

  it("CMP-73 board DS13: the action is 32 px with the 44 px hit area, radius `radius-control`, weight 500", () => {
    expect(css).toMatch(
      /\[data-design="v2"\] \.ws-selection-actions \{\s*block-size: var\(--ws-space-6\);\s*border-radius: var\(--ws-radius-control, var\(--ws-radius-md\)\);\s*font-weight: 500;\s*\}/,
    );
    expect(css).toMatch(
      /\[data-design="v2"\] \.ws-selection-actions::after \{\s*inset-block: calc\(\(var\(--ws-space-6\) - var\(--ws-touch-target\)\) \/ 2\);/,
    );
  });

  it("CMP-60 board DS13: 10 px between the controls at the start, `space-1` between the icon buttons at the end", () => {
    expect(css).toMatch(
      /\[data-design="v2"\] \.ws-toolbar:not\(\.ws-selection-bar\) \.ws-toolbar-start \{\s*gap: calc\(var\(--ws-space-2\) \+ var\(--ws-space-1\) \/ 2\);/,
    );
    expect(css).toMatch(
      /\[data-design="v2"\] \.ws-toolbar:not\(\.ws-selection-bar\) \.ws-toolbar-end \{\s*gap: var\(--ws-space-1\);/,
    );
  });
});
