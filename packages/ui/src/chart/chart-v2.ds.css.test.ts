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
 * Release ds, row C6 part 2 (board DS15): the v2 stylesheet of the bar and budget charts, the chart tokens (DS-16@ds
 * FR18) and the dark category colours (#2165). Read as `LineChart.ds.css.test.ts` does; design v1 keeps none of it.
 */
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
const tokensCss = read("tokens.css");
const componentsCss = read("components.css");
const all = cssDeclarations(componentsCss);
const V2 = '[data-design="v2"]';
const PX = (n: number) => `${n}px`;

function rule(selector: string, list = all): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of list)
    if (d.atRules.length === 0 && d.selector.split(",").some((p) => p.trim() === selector))
      out[d.property] = d.value;
  return out;
}
const token = (name: string) => new RegExp(`--ws-${name}:\\s*([^;]+);`).exec(tokensCss)?.[1];

describe("DS-16@ds FR11, FR18: the chart tokens and the components that name them", () => {
  it("DS-16@ds FR18: `chart-line`, `chart-area`, `chart-point` and `chart-marker-last` have the values of the table", () => {
    expect([
      token("chart-line"),
      token("chart-area-top"),
      token("chart-area-bottom"),
      token("chart-point"),
      token("chart-marker-last"),
    ]).toEqual([PX(2.5), `${0.18}`, `${0.02}`, PX(5), PX(5.5)]);
  });

  it("DS-16@ds FR18: the rules of the lines, the area and the markers name the tokens, not values", () => {
    expect(rule(`${V2} .ws-chart-line[data-weight="line"]`)["stroke-width"]).toBe("var(--ws-chart-line)");
    expect(rule(`${V2} .ws-chart-area`).fill).toBe("var(--ws-chart-area-fill)");
    expect(rule(`${V2} .ws-chart-marker-v2`).r).toBe("var(--ws-chart-point)");
    expect(rule(`${V2} .ws-chart-marker-last[data-marker="circle"]`).r).toBe("var(--ws-chart-marker-last)");
  });

  it("DS-16@ds FR11: in v2 the bars and swatches of the first series are `chart-cat-1`", () => {
    expect(rule(`${V2} .ws-chart`)["--ws-brand-2"]).toBe("var(--ws-chart-cat-1)");
  });

  it("DS-16@ds FR11: in v2 a limit is drawn as caps instead of the stepped line, and the label stands above its cap", () => {
    expect(rule(".ws-chart-caps").display).toBe("none");
    expect(rule(`${V2} .ws-chart-caps`).display).toBe("inline");
    expect(rule(`${V2} .ws-chart-step-path`).display).toBe("none");
    expect(rule(`${V2} .ws-chart-value`).transform).toContain("var(--ws-chart-cap-lift");
    const v1 = cssDeclarations(asDesignV1(componentsCss, tokensCss));
    expect(rule(".ws-chart-step-path", v1)).toEqual({});
    expect(rule(".ws-chart-value", v1).transform).toBeUndefined();
  });
});

describe("DS-16@ds FR11: the legend of a capped line (board DS15)", () => {
  it("DS-16@ds FR11: in v2 the swatch of a capped line has no marker, as the caps have none", () => {
    const selector = `${V2} .ws-chart-legend-item[data-capped] .ws-chart-swatch-marker`;
    expect(rule(selector).display).toBe("none");
    expect(rule(`${V2} .ws-chart-marker-alone`).display).toBeUndefined();
  });
});

describe("NFR-08@ds FR3: the dark category colours on a card (#2165)", () => {
  const v1 = designTokens("v1");
  const v2 = designTokens("v2");

  it.each(["chart-cat-1", "chart-cat-5", "chart-cat-6"])(
    "NFR-08@ds FR3: `%s` is at least 3 : 1 on the dark card (`surface-200`) in v2; the light value and v1 stay",
    (name) => {
      expect(
        contrastRatio(colorValue(v2, name, "dark")!, colorValue(v2, "surface-200", "dark")!),
      ).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
      expect(colorValue(v1, name, "dark")).not.toBe(colorValue(v2, name, "dark"));
      expect(colorValue(v1, name, "light")).toBe(colorValue(v2, name, "light"));
    },
  );

  it("NFR-08@ds FR3: the eight categorical colours stay different from each other in the dark theme", () => {
    const values = Array.from({ length: 8 }, (_, i) => colorValue(v2, `chart-cat-${i + 1}`, "dark"));
    expect(new Set(values).size).toBe(values.length);
  });
});
