// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  asDesignV1,
  colorValue,
  CONTRAST_MINIMUM,
  contrastRatio,
  cssDeclarations,
  designTokens,
} from "../tokens/index.ts";

/**
 * DS-07@ds items 6, 7 and DS-16@ds FR11 (CHT-01@ds FR3, AC10, AC11) — the stylesheet of the line chart in design
 * v2 (release ds, row C6 part 1, Q-108), read as the FilterBar and Table tests of this release do (jsdom resolves no
 * `var()`); design v1 must keep none of these rules. The 1280 px picture is the gallery screenshot in the PR body.
 */
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
const tokensCss = read("tokens.css");
const componentsCss = read("components.css");
const all = cssDeclarations(componentsCss);
const v1 = cssDeclarations(asDesignV1(componentsCss, tokensCss));
const V2 = '[data-design="v2"]';
const PX = (n: number) => `${n}px`;

/** The declarations of the rules whose selector list holds exactly `selector`. */
function rule(selector: string, list = all): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of list)
    if (d.atRules.length === 0 && d.selector.split(",").some((p) => p.trim() === selector))
      out[d.property] = d.value;
  return out;
}
const token = (name: string) => new RegExp(`--ws-${name}:\\s*([^;]+);`).exec(tokensCss)?.[1];

describe("DS-16@ds FR11, CHT-01@ds FR3: the line and the area under it (design v2)", () => {
  it("DS-16@ds FR11, DS-07@ds FR6, FR7: the first series is `chart-cat-1` at the token `chart-line`", () => {
    expect(rule(`${V2} .ws-chart-line[data-tone="brand-2"]`).stroke).toBe("var(--ws-chart-cat-1)");
    expect(rule(`${V2} .ws-chart-line[data-weight="line"]`)["stroke-width"]).toBe("var(--ws-chart-line)");
    expect(token("chart-line")).toBe(PX(2.5));
  });

  it("DS-16@ds FR11, DS-07@ds FR6, FR7: the area is the gradient `chart-area`, 18 % at the line and 2 % at the time axis", () => {
    expect(rule(`${V2} .ws-chart-area`).fill).toBe("var(--ws-chart-area-fill)");
    expect([token("chart-area-top"), token("chart-area-bottom")]).toEqual([`${0.18}`, `${0.02}`]);
  });

  it("DS-16@ds FR11, DS-07@ds FR6, FR7: the legend swatch of the first series is `chart-cat-1`", () => {
    expect(rule(`${V2} .ws-chart-swatch-stroke[data-tone="brand-2"]`).stroke).toBe("var(--ws-chart-cat-1)");
    expect(rule(`${V2} .ws-chart-swatch-marker[data-tone="brand-2"]`).fill).toBe("var(--ws-chart-cat-1)");
  });

  it('DS-16@ds FR11: outside `[data-design="v2"]` the new classes have one rule only — the v2 step circle is hidden', () => {
    const outside = all.filter(
      (d) =>
        !d.selector.includes(V2) &&
        /ws-chart-(area|step-dot|marker-(last|minor|v1|v2|point)|swatch-stroke|swatch-marker|line\b)/.test(
          d.selector,
        ),
    );
    expect(outside.map((d) => `${d.selector}|${d.property}|${d.value}`)).toEqual([
      ".ws-chart-marker-v2|display|none",
    ]);
    expect(v1.length).toBeGreaterThan(0);
  });
});

describe("DS-16@ds FR11, CHT-01@ds AC10, AC11, Q-108: step points and the last marker (design v2)", () => {
  it("CHT-01@ds AC10, Q-108: step dots and the minor mark of a series left out are hidden, the last marker is `chart-marker-last`", () => {
    expect(rule(`${V2} .ws-chart-step-dot`).display).toBe("none");
    expect(rule(`${V2} .ws-chart-marker-minor`).display).toBe("none");
    expect(rule(`${V2} .ws-chart-marker-last[data-marker="circle"]`).r).toBe("var(--ws-chart-marker-last)");
    expect(rule(`${V2} .ws-chart-marker-last`)["stroke-width"]).toBe(PX(2));
    expect(token("chart-marker-last")).toBe(PX(5.5));
  });

  it("CHT-01@ds AC11, Q-108: the step point is a circle `chart-point` with a `surface-200` outline, shown only at the step", () => {
    expect(rule(".ws-chart-marker-v2").display).toBe("none");
    const point = rule(`${V2} .ws-chart-marker-v2`);
    expect(point.display).toBe("inline");
    expect(point.r).toBe("var(--ws-chart-point)");
    expect(point.stroke).toBe("var(--ws-surface-200)");
    expect(point["stroke-width"]).toBe(PX(2));
    expect(rule(`${V2} .ws-chart-marker-v1.ws-chart-marker-point`).display).toBe("none");
    expect(token("chart-point")).toBe(PX(5));
  });
});

describe("NFR-08@ds FR3, DS-16@ds FR11: the line colour against its ground in both themes (design v2)", () => {
  const v2 = designTokens("v2");
  const ratio = (ground: string, theme: "light" | "dark") =>
    contrastRatio(colorValue(v2, "chart-cat-1", theme)!, colorValue(v2, ground, theme)!);

  it("NFR-08@ds FR3: the line and the markers of `chart-cat-1` are at least 3 : 1 on the card in the light theme and on the page in both", () => {
    expect(ratio("surface-200", "light")).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    expect(ratio("surface-100", "light")).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    expect(ratio("surface-100", "dark")).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
  });

  it("NFR-08@ds FR3: on a dark card (`surface-200`) the line and the markers of `chart-cat-1` are at least 3 : 1 too — v2 lightens the dark value, v1 and the light value stay (value table: tokens.test.ts)", () => {
    expect(ratio("surface-200", "dark")).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    const v1 = designTokens("v1");
    expect(colorValue(v1, "chart-cat-1", "dark")).not.toBe(colorValue(v2, "chart-cat-1", "dark"));
    expect(colorValue(v1, "chart-cat-1", "light")).toBe(colorValue(v2, "chart-cat-1", "light"));
    expect(
      contrastRatio(colorValue(v1, "chart-cat-1", "dark")!, colorValue(v1, "surface-200", "dark")!),
    ).toBeLessThan(CONTRAST_MINIMUM.ui);
  });
});
